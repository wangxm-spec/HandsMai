//! 语音命令：设备列表、录音开关、停止并识别。
//!
//! 开麦克风（cpal 枚举 / 等流就绪，最长 4 秒）和停录后的 ASR 转写（加载模型 + 识别，
//! 可能好几秒）都是典型的阻塞活，全部 async + [`blocking`]：不能占着主线程，
//! 否则语音手势松开的那一刻整个界面都会卡住。

use crate::features::voice;
use crate::infra::errors::{AppError, AppResult};
use crate::ipc::blocking;
use crate::kernel::state::AppState;
use std::sync::Arc;
use tauri::{AppHandle, State};

/// 麦克风列表（硬件配置页）
#[tauri::command]
pub async fn voice_devices() -> AppResult<Vec<String>> {
    blocking(move || Ok(voice::input_devices())).await
}

/// 开始录音（若上一次还没停，先停掉丢弃）
#[tauri::command]
pub async fn voice_record_start(
    state: State<'_, Arc<AppState>>,
    mic_name: Option<String>,
    gain: Option<f32>,
) -> AppResult<()> {
    let state = state.inner().clone();
    blocking(move || {
        let mut slot = state.voice.lock().unwrap_or_else(|err| err.into_inner());
        if let Some(old) = slot.take() {
            let _ = voice::stop_recording(old);
        }
        let session =
            voice::start_recording(mic_name.as_deref().unwrap_or(""), gain.unwrap_or(1.0))?;
        *slot = Some(session);
        Ok(())
    })
    .await
}

/// 停止录音并识别，返回识别文字（可能为空串）
#[tauri::command]
pub async fn voice_record_stop(state: State<'_, Arc<AppState>>) -> AppResult<String> {
    let state = state.inner().clone();
    blocking(move || {
        let session = state
            .voice
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .take()
            .ok_or_else(|| AppError::invalid("当前没有正在进行的录音"))?;
        voice::finish_recording(&state, session)
    })
    .await
}

/// 取消录音（丢弃本次采样，不识别）
#[tauri::command]
pub async fn voice_record_cancel(state: State<'_, Arc<AppState>>) -> AppResult<()> {
    let state = state.inner().clone();
    blocking(move || {
        if let Some(session) = state
            .voice
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .take()
        {
            let _ = voice::stop_recording(session);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn voice_is_recording(state: State<'_, Arc<AppState>>) -> bool {
    state
        .voice
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .is_some()
        || state
            .streaming
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .is_some()
}

/// 开始流式录音 + 实时识别（逐句出字走 `hm://voice-partial` 事件）
#[tauri::command]
pub async fn voice_stream_start(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    mic_name: Option<String>,
    gain: Option<f32>,
) -> AppResult<()> {
    let state = state.inner().clone();
    blocking(move || {
        let mut slot = state
            .streaming
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        if let Some(old) = slot.take() {
            let _ = old.stop();
        }
        let session = voice::start_streaming_session(
            app,
            state.clone(),
            mic_name.as_deref().unwrap_or(""),
            gain.unwrap_or(1.0),
        )?;
        *slot = Some(session);
        Ok(())
    })
    .await
}

/// 停止流式识别：flush 尾巴句（`final_ = true`）后返回
#[tauri::command]
pub async fn voice_stream_stop(state: State<'_, Arc<AppState>>) -> AppResult<()> {
    let state = state.inner().clone();
    blocking(move || {
        let session = state
            .streaming
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .take()
            .ok_or_else(|| AppError::invalid("当前没有正在进行的流式识别"))?;
        session.stop()
    })
    .await
}

/// 取消流式识别（丢弃尾巴句）
#[tauri::command]
pub async fn voice_stream_cancel(state: State<'_, Arc<AppState>>) -> AppResult<()> {
    let state = state.inner().clone();
    blocking(move || {
        // 丢弃会话即可：stop_tx 被 drop，处理线程退出，尾巴句不再 emit
        let _ = state
            .streaming
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .take();
        Ok(())
    })
    .await
}
