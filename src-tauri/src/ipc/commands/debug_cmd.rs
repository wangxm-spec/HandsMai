//! 调试命令：识别到手势动作时抓一帧画面存盘，供后期回看排查误触 / 误判。
//!
//! 前端在动作触发时把当前工作画布 `toDataURL` 成 PNG 后调 [`debug_save_snapshot`]，
//! 这里解码写进 `runtime/snapshots/<时间戳>_<动作>.png`，并 append 一行到
//! `runtime/snapshots/index.log`。快照只增不删，用户自己到目录里清理。

use crate::features::capture::codec;
use crate::features::system;
use crate::infra::errors::AppResult;
use crate::ipc::blocking;
use crate::kernel::state::AppState;
use std::io::Write;
use std::sync::Arc;
use tauri::State;

/// 快照目录绝对路径（调试窗口显示用）
#[tauri::command]
pub fn debug_snapshots_dir(state: State<'_, Arc<AppState>>) -> String {
    state.paths.snapshots.to_string_lossy().into_owned()
}

/// 在资源管理器里打开快照目录
#[tauri::command]
pub async fn debug_open_snapshots(state: State<'_, Arc<AppState>>) -> AppResult<()> {
    let dir = state.paths.snapshots.clone();
    blocking(move || {
        std::fs::create_dir_all(&dir)?;
        system::reveal_path(&dir.to_string_lossy())
    })
    .await
}

/// 保存一张动作快照。`label` 是动作类型（如 `左键单击` / `握拳拖拽`），
/// 返回落盘文件名（不含目录），写失败只记日志不影响识别主流程。
#[tauri::command]
pub async fn debug_save_snapshot(
    state: State<'_, Arc<AppState>>,
    data_url: String,
    label: String,
) -> AppResult<String> {
    let state = state.inner().clone();
    blocking(move || save_snapshot(&state, &data_url, &label)).await
}

fn save_snapshot(state: &AppState, data_url: &str, label: &str) -> AppResult<String> {
    let png = codec::bytes_from_data_url(data_url)?;
    let dir = &state.paths.snapshots;
    std::fs::create_dir_all(dir)?;

    // 文件名：毫秒时间戳 + 动作名（清洗掉路径分隔符 / 空白，避免写盘异常）
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let safe: String = label
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\n' | '\r' | '\t' => '_',
            ' ' => '_',
            other => other,
        })
        .collect();
    let file_name = format!("{}_{}.png", ts, safe);
    let file_path = dir.join(&file_name);
    std::fs::write(&file_path, &png)?;

    // 索引行：时间戳 + 动作 + 文件名
    let index_path = dir.join("index.log");
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&index_path)?;
    writeln!(f, "{}\t{}\t{}", ts, label, file_name)?;

    Ok(file_name)
}
