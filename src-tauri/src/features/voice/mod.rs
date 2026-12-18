//! **语音输入**：麦克风采集（`cpal`）+ 离线识别（`sherpa-onnx`）。
//!
//! ## 一次语音输入的生命周期
//! ```text
//! 打电话手势 + 小拇指靠近嘴唇（前端每帧判定）
//!   → 满足 holdMs → voice_record_start(麦克风, 增益)
//!   → 松开小指 / 手离开嘴 → voice_record_stop()
//!        停流 → 取 PCM → 重采样到 16k → 喂给当前激活的 ASR 模型 → 文本
//!   → 前端按「语音指令表 → 自动输入 → 复制兜底」路由
//! ```
//!
//! ## 为什么采集放在独立线程里
//! `cpal::Stream` 在 Windows 上不是 `Send`，不能放进全局状态。
//! 所以 `start` 起一个线程：线程里建流、播放、等停止信号，停完把采样通过管道送回来。
//! 全局状态里只放两个 channel 端点（都是 `Send`）。
//!
//! ## ASR 引擎缓存
//! 加载一次模型要几百毫秒到两秒，按「模型 id」缓存最近用的一份；切换模型时重建。

use crate::features::model::catalog;
use crate::infra::config::cfg_str;
use crate::infra::errors::{AppError, AppResult};
use crate::kernel::state::AppState;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::Serialize;
use sherpa_onnx::{
    OfflineParaformerModelConfig, OfflineRecognizer, OfflineRecognizerConfig,
    OfflineSenseVoiceModelConfig, OfflineZipformerCtcModelConfig, SileroVadModelConfig,
    VadModelConfig, VoiceActivityDetector,
};
use std::path::Path;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// 语音实时出字：每识别完一句就推给前端的部分结果事件
pub const VOICE_PARTIAL_EVENT: &str = "hm://voice-partial";

/// 识别统一用 16 kHz 单声道
const TARGET_RATE: u32 = 16_000;

pub(crate) struct Recorded {
    pub(crate) samples: Vec<f32>,
    pub(crate) sample_rate: u32,
}

/// 一次录音会话（只放 channel 端点，保证 `Send`）
pub struct VoiceSession {
    stop_tx: mpsc::Sender<()>,
    done_rx: mpsc::Receiver<Result<Recorded, String>>,
}

/// 可用的麦克风名称列表（硬件配置页用）
pub fn input_devices() -> Vec<String> {
    let host = cpal::default_host();
    match host.input_devices() {
        Ok(devices) => devices
            .filter_map(|device| device.name().ok())
            .collect::<Vec<_>>(),
        Err(_) => Vec::new(),
    }
}

/// 给前端的「一句」部分识别结果（`hm://voice-partial`）
#[derive(Debug, Clone, Serialize)]
pub struct VoicePartial {
    /// 这一句的文本（`is_final = true` 且 `text` 为空 = 整段结束但没识别到任何文字）
    pub text: String,
    /// true = 整段结束；false = 说话中途的逐句。停止时总会发一个 `is_final = true` 的结束事件
    #[serde(rename = "final")]
    pub is_final: bool,
}

/// 建一个 VAD 断句器（silero）。`dir` 是模型目录。
pub fn open_vad(dir: &Path) -> AppResult<VoiceActivityDetector> {
    let model = catalog::find_vad_model_file(dir)
        .ok_or_else(|| AppError::invalid(format!("VAD 目录里没有 .onnx：{}", dir.display())))?;
    let mut config = VadModelConfig::default();
    config.silero_vad = SileroVadModelConfig {
        model: Some(model.to_string_lossy().into_owned()),
        threshold: 0.5,
        min_silence_duration: 0.4,
        min_speech_duration: 0.25,
        window_size: 512,
        max_speech_duration: 20.0,
    };
    config.sample_rate = 16_000;
    config.num_threads = 1;
    config.debug = false;
    VoiceActivityDetector::create(&config, 30.0)
        .ok_or_else(|| AppError::other(format!("VAD 加载失败：{}", dir.display())))
}

/// 流式会话：录音线程持续采集 → 采样经 channel 交给处理线程 → VAD 切句 → 逐句识别 → 推事件。
///
/// 与「整段录完再识别」的 [`VoiceSession`] 不同，这里采到的采样**实时**流走，
/// 每识别完一句就 `emit(VOICE_PARTIAL_EVENT)` 一次，前端逐句显示。
pub struct StreamingSession {
    stop: Arc<std::sync::atomic::AtomicBool>,
    done_rx: mpsc::Receiver<Result<(), String>>,
}

/// 开始流式录音 + 实时识别。
///
/// `asr` 是已经加载好的识别器；`vad` 为 `None` 时退化为整段累积（松开才识别一次）。
/// 全程后台线程干活，这里只等麦克风流就绪（最长 4 秒）。
#[allow(clippy::too_many_arguments)]
pub fn start_streaming(
    app: AppHandle,
    mic_name: &str,
    gain: f32,
    asr: Arc<OfflineRecognizer>,
    vad: Option<VoiceActivityDetector>,
) -> AppResult<StreamingSession> {
    let mic_name = mic_name.trim().to_string();
    let gain = if gain.is_finite() && gain > 0.0 {
        gain.min(8.0)
    } else {
        1.0
    };
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let (done_tx, done_rx) = mpsc::channel::<Result<(), String>>();
    // 采样块通道：录音线程往里推（带设备采样率），处理线程往外拉
    let (chunk_tx, chunk_rx) = mpsc::channel::<(Vec<f32>, u32)>();

    // 处理线程：VAD 切句 + 逐句识别 + 推事件
    {
        let app = app.clone();
        let asr = asr.clone();
        let stop = stop.clone();
        std::thread::Builder::new()
            .name("handsmai-voice-stream".into())
            .spawn(move || {
                let result = run_stream_loop(&app, asr, vad, chunk_rx, &stop);
                let _ = done_tx.send(result);
            })
            .map_err(|err| AppError::io("启动识别处理线程失败", err))?;
    }

    // 录音线程：建流采集，回调里把采样块（带设备采样率）发到 channel
    {
        let stop = stop.clone();
        std::thread::Builder::new()
            .name("handsmai-voice-record".into())
            .spawn(move || {
                let built = build_stream_chunk(&mic_name, gain, chunk_tx);
                let (stream, _rate) = match built {
                    Ok(value) => {
                        if let Err(err) = value.0.play() {
                            let message = format!("启动麦克风失败：{}", err);
                            let _ = ready_tx.send(Err(message.clone()));
                            return;
                        }
                        let _ = ready_tx.send(Ok(()));
                        value
                    }
                    Err(err) => {
                        let _ = ready_tx.send(Err(err.clone()));
                        return;
                    }
                };
                // 轮询停止标志（也等 sender 被 drop）
                while !stop.load(std::sync::atomic::Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(10));
                }
                drop(stream);
            })
            .map_err(|err| AppError::io("启动录音线程失败", err))?;
    }

    match ready_rx.recv_timeout(Duration::from_secs(4)) {
        Ok(Ok(())) => Ok(StreamingSession { stop, done_rx }),
        Ok(Err(message)) => Err(AppError::other(message)),
        Err(_) => Err(AppError::other(
            "打开麦克风超时（设备被占用或没有输入设备）",
        )),
    }
}

/// 流式处理循环：拉采样块 → VAD → 识别完成的句子 → emit
fn run_stream_loop(
    app: &AppHandle,
    asr: Arc<OfflineRecognizer>,
    mut vad: Option<VoiceActivityDetector>,
    chunk_rx: mpsc::Receiver<(Vec<f32>, u32)>,
    stop: &std::sync::atomic::AtomicBool,
) -> Result<(), String> {
    let mut pending: Vec<f32> = Vec::new();
    let limit = TARGET_RATE as usize * 120;
    loop {
        // 有采样就处理，没有就检查停止信号；停止时把剩余尾巴冲掉
        match chunk_rx.try_recv() {
            Ok((chunk, rate)) => {
                let mut samples = chunk;
                samples.retain(|value| value.is_finite());
                if samples.is_empty() {
                    continue;
                }
                let mono = resample_linear(&samples, rate, TARGET_RATE);
                match vad.as_mut() {
                    Some(vad) => {
                        vad.accept_waveform(&mono);
                        drain_vad(app, &asr, vad)?;
                    }
                    None => {
                        pending.extend_from_slice(&mono);
                        if pending.len() > limit {
                            let drop = pending.len() - limit;
                            pending.drain(..drop);
                        }
                    }
                }
            }
            Err(mpsc::TryRecvError::Empty) => {
                if stop.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(mpsc::TryRecvError::Disconnected) => break,
        }
    }
    // 停止：把最后一截没断开的也识别出来
    match vad.as_mut() {
        Some(vad) => {
            vad.flush();
            drain_vad(app, &asr, vad)?;
        }
        None => {
            if !pending.is_empty() {
                emit_text(app, &asr, 16_000, &pending, false)?;
            }
        }
    }
    // 无论有没有识别到文字，都补一个 `final = true` 的结束事件：
    // 前端靠它结束「识别中」并进入待确认；如果整段都没识别出文字，前端收到空的 final 会直接取消本次语音。
    // （之前空文本 / VAD 路径都不发 final，导致界面永远停在「语音识别中…」，👍 / 👎 也没反应。）
    let _ = app.emit(
        VOICE_PARTIAL_EVENT,
        VoicePartial {
            text: String::new(),
            is_final: true,
        },
    );
    Ok(())
}

/// 把 VAD 里排队的完整句子逐段识别并推给前端
fn drain_vad(
    app: &AppHandle,
    asr: &OfflineRecognizer,
    vad: &VoiceActivityDetector,
) -> Result<(), String> {
    while let Some(segment) = vad.front() {
        let samples = segment.samples().to_vec();
        drop(segment);
        emit_text(app, asr, 16_000, &samples, false)?;
        vad.pop();
    }
    Ok(())
}

/// 识别一段采样并（非空时）推 `hm://voice-partial`
fn emit_text(
    app: &AppHandle,
    asr: &OfflineRecognizer,
    sample_rate: u32,
    samples: &[f32],
    is_final: bool,
) -> Result<(), String> {
    let text = transcribe_samples(asr, sample_rate, samples)?;
    let text = clean_speech(text);
    if text.is_empty() {
        return Ok(());
    }
    let _ = app.emit(
        VOICE_PARTIAL_EVENT,
        VoicePartial {
            text,
            is_final,
        },
    );
    Ok(())
}

/// 清洗识别文本：去掉 sherpa 的特殊标记与首尾空白
fn clean_speech(text: String) -> String {
    text.replace("<|nospeech|>", "")
        .replace("<|NEUTRAL|>", "")
        .replace("<|HAPPY|>", "")
        .replace("<|SAD|>", "")
        .replace("<|ANGRY|>", "")
        .trim()
        .to_string()
}

/// 识别一段**已在内存里的单声道 f32**（复用现有 ASR 引擎，不重复加载）
fn transcribe_samples(
    asr: &OfflineRecognizer,
    sample_rate: u32,
    samples: &[f32],
) -> Result<String, String> {
    let sample_rate = if sample_rate == 0 {
        16_000
    } else {
        sample_rate
    };
    if samples.len() < (sample_rate as usize / 10).max(800) {
        return Ok(String::new());
    }
    let stream = asr.create_stream();
    stream.accept_waveform(sample_rate as i32, samples);
    asr.decode(&stream);
    Ok(stream
        .get_result()
        .map(|result| result.text.trim().to_string())
        .unwrap_or_default())
}

/// 建一个把采样块发到 channel 的输入流（录音线程用），返回 `(流, 设备采样率)`
fn build_stream_chunk(
    mic_name: &str,
    gain: f32,
    chunk_tx: mpsc::Sender<(Vec<f32>, u32)>,
) -> Result<(cpal::Stream, u32), String> {
    let host = cpal::default_host();
    let device = if mic_name.is_empty() {
        host.default_input_device()
            .ok_or_else(|| "系统里没有可用的麦克风".to_string())?
    } else {
        let mut found = None;
        if let Ok(devices) = host.input_devices() {
            for device in devices {
                if device.name().map(|name| name == mic_name).unwrap_or(false) {
                    found = Some(device);
                    break;
                }
            }
        }
        match found {
            Some(device) => device,
            None => host
                .default_input_device()
                .ok_or_else(|| format!("找不到麦克风「{}」，系统也没有默认输入设备", mic_name))?,
        }
    };
    let supported = device
        .default_input_config()
        .map_err(|err| format!("读取麦克风格式失败：{}", err))?;
    let sample_rate = supported.sample_rate().0;
    let channels = supported.channels().max(1) as usize;
    let config: cpal::StreamConfig = supported.clone().into();
    let err_fn = |err| {
        crate::log_line!("[voice] 麦克风流错误：{}", err);
    };

    let stream = match supported.sample_format() {
        cpal::SampleFormat::F32 => device.build_input_stream(
            &config,
            move |data: &[f32], _| {
                push_chunk(&chunk_tx, data, channels, sample_rate, gain, |value| value);
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &config,
            move |data: &[i16], _| {
                push_chunk(&chunk_tx, data, channels, sample_rate, gain, |value| {
                    value as f32 / 32768.0
                });
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::U16 => device.build_input_stream(
            &config,
            move |data: &[u16], _| {
                push_chunk(&chunk_tx, data, channels, sample_rate, gain, |value| {
                    (value as f32 - 32768.0) / 32768.0
                });
            },
            err_fn,
            None,
        ),
        other => return Err(format!("暂不支持这种麦克风采样格式：{:?}", other)),
    }
    .map_err(|err| format!("创建麦克风输入流失败：{}", err))?;

    Ok((stream, sample_rate))
}

/// 多声道交错数据 → 单声道 f32 块（按帧求平均），乘增益后发到 channel
fn push_chunk<T: Copy>(
    chunk_tx: &mpsc::Sender<(Vec<f32>, u32)>,
    data: &[T],
    channels: usize,
    sample_rate: u32,
    gain: f32,
    to_f32: impl Fn(T) -> f32,
) {
    let mut mono: Vec<f32> = Vec::with_capacity(data.len() / channels.max(1));
    match channels {
        0 => {}
        1 => mono.extend(data.iter().map(|&value| (to_f32(value) * gain).clamp(-1.0, 1.0))),
        count => {
            for frame in data.chunks_exact(count) {
                let sum: f32 = frame.iter().map(|&value| to_f32(value)).sum();
                mono.push(((sum / count as f32) * gain).clamp(-1.0, 1.0));
            }
        }
    }
    if mono.is_empty() {
        return;
    }
    // 满了就丢掉这一块：处理线程忙不过来时宁可不阻塞录音线程
    if chunk_tx.send((mono, sample_rate)).is_err() {
        // 处理线程已经退出，录音也快停了
    }
}

/// 开始录音：后台线程建流并采集；`mic_name` 为空用系统默认输入
pub fn start_recording(mic_name: &str, gain: f32) -> AppResult<VoiceSession> {
    let mic_name = mic_name.trim().to_string();
    let gain = if gain.is_finite() && gain > 0.0 {
        gain.min(8.0)
    } else {
        1.0
    };
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let (done_tx, done_rx) = mpsc::channel::<Result<Recorded, String>>();

    std::thread::Builder::new()
        .name("handsmai-voice-record".into())
        .spawn(move || {
            let buffer: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
            let built = build_stream(&mic_name, gain, buffer.clone());
            let (stream, sample_rate) = match built {
                Ok(value) => {
                    if let Err(err) = value.0.play() {
                        let message = format!("启动麦克风失败：{}", err);
                        let _ = ready_tx.send(Err(message.clone()));
                        let _ = done_tx.send(Err(message));
                        return;
                    }
                    let _ = ready_tx.send(Ok(()));
                    value
                }
                Err(err) => {
                    let _ = ready_tx.send(Err(err.clone()));
                    let _ = done_tx.send(Err(err));
                    return;
                }
            };
            // 等停止信号；sender 被 drop（应用退出）也会走到这里
            let _ = stop_rx.recv();
            drop(stream);
            let samples = buffer.lock().unwrap_or_else(|err| err.into_inner()).clone();
            let _ = done_tx.send(Ok(Recorded {
                samples,
                sample_rate,
            }));
        })
        .map_err(|err| AppError::io("启动录音线程失败", err))?;

    // 等线程把流建好（或报错），避免前端以为开始了其实麦克风打不开
    match ready_rx.recv_timeout(Duration::from_secs(4)) {
        Ok(Ok(())) => Ok(VoiceSession { stop_tx, done_rx }),
        Ok(Err(message)) => Err(AppError::other(message)),
        Err(_) => Err(AppError::other(
            "打开麦克风超时（设备被占用或没有输入设备）",
        )),
    }
}

/// 停止录音并取回录音结果（不转写；转写由 [`finish_recording`] 做）
pub(crate) fn stop_recording(session: VoiceSession) -> AppResult<Recorded> {
    let _ = session.stop_tx.send(());
    match session.done_rx.recv_timeout(Duration::from_secs(4)) {
        Ok(Ok(recorded)) => Ok(recorded),
        Ok(Err(message)) => Err(AppError::other(message)),
        Err(_) => Err(AppError::other("等待录音数据超时")),
    }
}

fn build_stream(
    mic_name: &str,
    gain: f32,
    buffer: Arc<Mutex<Vec<f32>>>,
) -> Result<(cpal::Stream, u32), String> {
    let host = cpal::default_host();
    let device = if mic_name.is_empty() {
        host.default_input_device()
            .ok_or_else(|| "系统里没有可用的麦克风".to_string())?
    } else {
        let mut found = None;
        if let Ok(devices) = host.input_devices() {
            for device in devices {
                if device.name().map(|name| name == mic_name).unwrap_or(false) {
                    found = Some(device);
                    break;
                }
            }
        }
        match found {
            Some(device) => device,
            // 配的麦克风拔了：退回默认设备，别让语音直接不可用
            None => host
                .default_input_device()
                .ok_or_else(|| format!("找不到麦克风「{}」，系统也没有默认输入设备", mic_name))?,
        }
    };
    let supported = device
        .default_input_config()
        .map_err(|err| format!("读取麦克风格式失败：{}", err))?;
    let sample_rate = supported.sample_rate().0;
    let channels = supported.channels().max(1) as usize;
    let config: cpal::StreamConfig = supported.clone().into();
    let err_fn = |err| {
        crate::log_line!("[voice] 麦克风流错误：{}", err);
    };

    let stream = match supported.sample_format() {
        cpal::SampleFormat::F32 => device.build_input_stream(
            &config,
            move |data: &[f32], _| {
                push_mono(&buffer, data, channels, gain, |value| value);
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &config,
            move |data: &[i16], _| {
                push_mono(&buffer, data, channels, gain, |value| {
                    value as f32 / 32768.0
                });
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::U16 => device.build_input_stream(
            &config,
            move |data: &[u16], _| {
                push_mono(&buffer, data, channels, gain, |value| {
                    (value as f32 - 32768.0) / 32768.0
                });
            },
            err_fn,
            None,
        ),
        other => return Err(format!("暂不支持这种麦克风采样格式：{:?}", other)),
    }
    .map_err(|err| format!("创建麦克风输入流失败：{}", err))?;

    Ok((stream, sample_rate))
}

/// 多声道交错数据 → 单声道 f32（按帧求平均），乘增益后追加进缓冲
fn push_mono<T: Copy>(
    buffer: &Arc<Mutex<Vec<f32>>>,
    data: &[T],
    channels: usize,
    gain: f32,
    to_f32: impl Fn(T) -> f32,
) {
    let mut guard = buffer.lock().unwrap_or_else(|err| err.into_inner());
    // 单次录音上限 120 秒，防止异常情况下内存无限涨
    if guard.len() > TARGET_RATE as usize * 2 * 120 {
        return;
    }
    match channels {
        0 => {}
        1 => guard.extend(
            data.iter()
                .map(|&value| (to_f32(value) * gain).clamp(-1.0, 1.0)),
        ),
        count => {
            for frame in data.chunks_exact(count) {
                let sum: f32 = frame.iter().map(|&value| to_f32(value)).sum();
                guard.push(((sum / count as f32) * gain).clamp(-1.0, 1.0));
            }
        }
    }
}

/// 停止录音 → 转写为文字（空音频 / 未激活模型时给出明确错误）
pub fn finish_recording(state: &AppState, session: VoiceSession) -> AppResult<String> {
    let recorded = stop_recording(session)?;
    transcribe(state, &recorded.samples, recorded.sample_rate, None)
}

impl StreamingSession {
    /// 停止流式会话：置停止标志，等处理线程把尾巴句 flush 完
    pub fn stop(self) -> AppResult<()> {
        self.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        match self.done_rx.recv_timeout(Duration::from_secs(8)) {
            Ok(Ok(())) => Ok(()),
            Ok(Err(message)) => Err(AppError::other(message)),
            Err(_) => Err(AppError::other("等待语音识别结束超时")),
        }
    }
}

/// 加载激活的 ASR + VAD 引擎并开始流式录音 + 实时识别。
///
/// 全程后台线程干活，这里只等麦克风流就绪；识别结果走 `hm://voice-partial` 事件。
pub fn start_streaming_session(
    app: AppHandle,
    state: Arc<AppState>,
    mic_name: &str,
    gain: f32,
) -> AppResult<StreamingSession> {
    let recognizer = ensure_recognizer(&state, None)?;
    let vad = {
        let config = state.config.snapshot();
        let id = cfg_str(&config, "/models/vad");
        if id.is_empty() {
            None
        } else {
            match state.models.vad_info(&id) {
                Some((dir, title)) => {
                    if catalog::vad_dir_installed(&dir) {
                        Some(open_vad(&dir).map_err(|err| {
                            AppError::invalid(format!("VAD 模型「{}」加载失败：{}", title, err))
                        })?)
                    } else {
                        crate::log_line!("[voice] VAD 模型「{}」文件不完整，退化为整段识别", title);
                        None
                    }
                }
                None => None,
            }
        }
    };
    start_streaming(app, mic_name, gain, recognizer, vad)
}

/// 转写一段单声道采样（`language` 只对 SenseVoice 有意义，`None` = auto）
pub fn transcribe(
    state: &AppState,
    samples: &[f32],
    sample_rate: u32,
    language: Option<&str>,
) -> AppResult<String> {
    if samples.len() < (sample_rate as usize / 10).max(800) {
        // 不到 0.1 秒：当成没说话，不报错
        return Ok(String::new());
    }
    let recognizer = ensure_recognizer(state, language)?;
    let mono = resample_linear(samples, sample_rate, TARGET_RATE);
    let stream = recognizer.create_stream();
    stream.accept_waveform(TARGET_RATE as i32, &mono);
    recognizer.decode(&stream);
    Ok(stream
        .get_result()
        .map(|result| result.text.trim().to_string())
        .unwrap_or_default())
}

fn ensure_recognizer(
    state: &AppState,
    language: Option<&str>,
) -> AppResult<Arc<OfflineRecognizer>> {
    let config = state.config.snapshot();
    let id = cfg_str(&config, "/models/asr").to_string();
    if id.is_empty() {
        return Err(AppError::invalid(
            "还没有激活语音识别模型，请到「模型配置 → 语音识别模型」里选中一个",
        ));
    }
    let (dir, family, title) = state
        .models
        .asr_info(&id)
        .ok_or_else(|| AppError::not_found("当前激活的语音模型不在列表里"))?;
    if !catalog::asr_dir_installed(&dir) {
        return Err(AppError::invalid(format!(
            "语音模型「{}」的文件不完整（需要 tokens.txt 和 .onnx）",
            title
        )));
    }
    {
        let guard = state.asr.lock().unwrap_or_else(|err| err.into_inner());
        if let Some(cache) = guard.as_ref() {
            if cache.model_id == id {
                return Ok(cache.recognizer.clone());
            }
        }
    }
    let recognizer = open_asr(&dir, &family, &title, language)?;
    let recognizer = Arc::new(recognizer);
    *state.asr.lock().unwrap_or_else(|err| err.into_inner()) =
        Some(crate::kernel::state::AsrCache {
            model_id: id,
            recognizer: recognizer.clone(),
        });
    Ok(recognizer)
}

fn open_asr(
    dir: &Path,
    family: &str,
    title: &str,
    language: Option<&str>,
) -> AppResult<OfflineRecognizer> {
    let tokens = dir.join("tokens.txt");
    if !tokens.is_file() {
        return Err(AppError::invalid(format!(
            "「{}」目录里没有 tokens.txt：{}",
            title,
            dir.display()
        )));
    }
    let model = catalog::find_asr_model_file(dir)
        .ok_or_else(|| AppError::invalid(format!("「{}」目录里没有 .onnx 模型", title)))?;

    let mut config = OfflineRecognizerConfig::default();
    config.model_config.tokens = Some(tokens.to_string_lossy().into_owned());
    let family = if family.trim().is_empty() {
        guess_family(title, &model.to_string_lossy())
    } else {
        family.trim().to_ascii_lowercase()
    };
    match family.as_str() {
        "sense_voice" | "sensevoice" => {
            config.model_config.sense_voice = OfflineSenseVoiceModelConfig {
                model: Some(model.to_string_lossy().into_owned()),
                language: Some(language.unwrap_or("auto").to_string()),
                use_itn: true,
            };
        }
        "paraformer" => {
            config.model_config.paraformer = OfflineParaformerModelConfig {
                model: Some(model.to_string_lossy().into_owned()),
            };
        }
        "zipformer_ctc" | "ctc" => {
            config.model_config.zipformer_ctc = OfflineZipformerCtcModelConfig {
                model: Some(model.to_string_lossy().into_owned()),
            };
        }
        other => {
            return Err(AppError::invalid(format!(
                "认不出语音模型的类型（{}）；在目录名里带上 sense / paraformer / zipformer 即可",
                other
            )))
        }
    }
    let threads = std::thread::available_parallelism()
        .map(|value| value.get() as i32)
        .unwrap_or(2);
    config.model_config.num_threads = (threads / 2).clamp(1, 4);

    OfflineRecognizer::create(&config)
        .ok_or_else(|| AppError::other(format!("「{}」加载失败（文件不全或版本不匹配）", title)))
        .map_err(|err| {
            crate::log_line!("[voice] {}", err);
            err
        })
}

fn guess_family(title: &str, path: &str) -> String {
    let lower = format!("{} {}", title, path).to_ascii_lowercase();
    if lower.contains("sense") {
        "sense_voice".to_string()
    } else if lower.contains("paraformer") {
        "paraformer".to_string()
    } else if lower.contains("zipformer") {
        "zipformer_ctc".to_string()
    } else {
        "sense_voice".to_string()
    }
}

/// 线性插值重采样（够语音识别用；16k 以下升采样同样适用）
pub fn resample_linear(samples: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == 0 || to == 0 || samples.is_empty() {
        return Vec::new();
    }
    if from == to {
        return samples.to_vec();
    }
    let ratio = from as f64 / to as f64;
    let out_len = ((samples.len() as f64) / ratio).floor() as usize;
    let mut out = Vec::with_capacity(out_len);
    for index in 0..out_len {
        let pos = index as f64 * ratio;
        let base = pos.floor() as usize;
        let frac = (pos - base as f64) as f32;
        let a = samples.get(base).copied().unwrap_or(0.0);
        let b = samples.get(base + 1).copied().unwrap_or(a);
        out.push(a + (b - a) * frac);
    }
    out
}
