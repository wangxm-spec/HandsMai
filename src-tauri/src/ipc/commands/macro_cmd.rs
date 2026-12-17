//! 操作录制命令：开始 / 停止 / 查看步骤 / 回放。

use crate::features::macros::{self, MacroStep};
use crate::infra::errors::{AppError, AppResult};
use crate::ipc::blocking;

/// 开始录制：安装 Win32 全局键鼠钩子（只在录制期间安装，停止即卸载）
#[tauri::command]
pub async fn macro_record_start() -> AppResult<()> {
    blocking(move || macros::recorder().start()).await
}

/// 停止录制并拿回步骤（要等钩子线程收尾）
#[tauri::command]
pub async fn macro_record_stop() -> AppResult<Vec<MacroStep>> {
    blocking(move || Ok(macros::recorder().stop())).await
}

#[tauri::command]
pub fn macro_record_snapshot() -> Vec<MacroStep> {
    macros::recorder().snapshot()
}

#[tauri::command]
pub fn macro_is_recording() -> bool {
    macros::recorder().is_recording()
}

/// 回放一组步骤（后台线程执行，立刻返回）
#[tauri::command]
pub fn macro_play(steps: Vec<MacroStep>) -> AppResult<()> {
    if steps.is_empty() {
        return Err(AppError::invalid("没有可回放的步骤"));
    }
    std::thread::Builder::new()
        .name("handsmai-macro-play".into())
        .spawn(move || {
            if let Err(err) = macros::playback(&steps) {
                crate::log_line!("[macro] 回放失败：{}", err);
            }
        })
        .map_err(|err| AppError::io("启动回放线程失败", err))?;
    Ok(())
}
