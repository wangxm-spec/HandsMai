//! 彩蛋命令：竖中指 → 全屏黑屏提示。
//!
//! 手势引擎在最高优先级识别「手背朝镜头 + 竖中指」，保持 2 秒后触发；
//! 单手 → 显示「不许骂人！」，双手 → 显示「你还骂人！」；手势不再做就取消。
//! 这是隐藏彩蛋，不写进动作列表 / 配置，只走这两个命令。

use crate::infra::errors::AppResult;
use crate::ipc::blocking;
use crate::kernel::state::AppState;
use crate::kernel::window;
use std::sync::Arc;
use tauri::{AppHandle, State};

/// 显示黑屏彩蛋（`text` 为空表示仅隐藏）
#[tauri::command]
pub async fn easter_egg_show(app: AppHandle, text: String) -> AppResult<()> {
    blocking(move || window::open_blackout(&app, &text)).await
}

/// 隐藏黑屏彩蛋
#[tauri::command]
pub async fn easter_egg_hide(app: AppHandle) -> AppResult<()> {
    blocking(move || {
        window::hide_blackout(&app);
        Ok(())
    })
    .await
}

/// 当前黑屏文字（黑屏页面挂载时主动拉一次，避免建窗时事件早发丢失）
#[tauri::command]
pub fn easter_egg_state(state: State<'_, Arc<AppState>>) -> Option<String> {
    state
        .blackout_text
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .clone()
}
