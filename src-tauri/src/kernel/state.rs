//! 全局状态：配置、模型、截图库、录音会话、ASR 缓存。
//!
//! 放在 `Arc<AppState>` 里交给 Tauri `manage`：命令层拿 `State<'_, Arc<AppState>>`，
//! 后台任务（下载 / 录音线程 / 宏回放）克隆一份 `Arc` 就能跨线程用。

use crate::features::model::ModelRegistry;
use crate::features::shot::store::ShotStore;
use crate::features::shot::CropRect;
use crate::features::voice::{StreamingSession, VoiceSession};
use crate::infra::config::SettingsStore;
use crate::infra::paths::Paths;
use serde::Serialize;
use sherpa_onnx::OfflineRecognizer;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// 取景框页面用的一帧状态（物理像素相对虚拟屏幕原点 + 屏幕缩放）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FramePayload {
    /// 相对虚拟屏幕左上角的物理像素
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    /// 虚拟屏幕原点（页面换算回屏幕坐标时用不到，调试用）
    pub origin_x: i32,
    pub origin_y: i32,
    pub scale: f64,
    pub visible: bool,
    /// 取景目标：`camera` = 反手双手食指拍摄像头（框内实时预览）；`highlight` = L 形红框提示（不截图）
    pub mode: String,
    /// 取景框是否已锁定（稳定后锁定；拍摄像头锁定后拇指按 = 快门，红框提示只锁定不截图）
    pub locked: bool,
}

/// 最近一次加载成功的 ASR 引擎
pub struct AsrCache {
    pub model_id: String,
    pub recognizer: Arc<OfflineRecognizer>,
}

pub struct AppState {
    pub paths: Paths,
    pub config: SettingsStore,
    pub models: ModelRegistry,
    pub shots: ShotStore,
    /// 手势预选的裁剪区域（浮层页面加载时取走）
    pub precrop: Mutex<Option<CropRect>>,
    /// 取景框当前状态
    pub frame: Mutex<Option<FramePayload>>,
    /// 黑屏彩蛋当前文字（黑屏页面挂载时拉取，避免建窗时事件早发丢失）
    pub blackout_text: Mutex<Option<String>>,
    /// ASR 引擎缓存（只留最近一份）
    pub asr: Mutex<Option<AsrCache>>,
    /// 当前正在进行的录音会话
    pub voice: Mutex<Option<VoiceSession>>,
    /// 当前正在进行的流式录音 + 实时识别会话
    pub streaming: Mutex<Option<StreamingSession>>,
    /// 正在下载中的模型 id（防连点重复下载）
    pub downloads: Mutex<HashSet<String>>,
    /// 退出标志：为 true 时窗口的 CloseRequested 不再拦截
    pub quitting: AtomicBool,
    /// 手势总开关（主界面「暂停识别」）
    pub suspended: AtomicBool,
}

impl AppState {
    pub fn new(paths: Paths) -> Self {
        let config = SettingsStore::load(paths.clone());
        let models = ModelRegistry::load(paths.clone());
        let shots = ShotStore::load(paths.clone());
        Self {
            paths,
            config,
            models,
            shots,
            precrop: Mutex::new(None),
            frame: Mutex::new(None),
            blackout_text: Mutex::new(None),
            asr: Mutex::new(None),
            voice: Mutex::new(None),
            streaming: Mutex::new(None),
            downloads: Mutex::new(HashSet::new()),
            quitting: AtomicBool::new(false),
            suspended: AtomicBool::new(false),
        }
    }

    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    pub fn set_quitting(&self) {
        self.quitting.store(true, Ordering::SeqCst);
    }

    pub fn is_suspended(&self) -> bool {
        self.suspended.load(Ordering::SeqCst)
    }

    pub fn set_suspended(&self, value: bool) {
        self.suspended.store(value, Ordering::SeqCst);
    }
}
