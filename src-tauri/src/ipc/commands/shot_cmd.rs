//! 截图命令：浮层页面 `#/shot`、钉图页面 `#/pin`、主界面历史栏共用。
//!
//! 抓屏 / 编解码 / 开浮层 / 写盘 / 剪贴板都可能是慢活，全部 async + [`blocking`]，
//! 避免点一次截图或完成截图时把主线程冻住（`shot::trigger` 里还要建浮层窗口）。

use crate::features::capture::ScreenRect;
use crate::features::shot::{self, CropRect, HistoryView, ShotMeta};
use crate::infra::errors::AppResult;
use crate::ipc::blocking;
use crate::kernel::state::{AppState, FramePayload};
use std::sync::Arc;
use tauri::{AppHandle, State};

/// 开始一次截图（`crop` 为空 = 整屏；手势调用时带预裁矩形）
#[tauri::command]
pub async fn shot_trigger(app: AppHandle, crop: Option<ScreenRect>) -> AppResult<ShotMeta> {
    blocking(move || shot::trigger(&app, crop)).await
}

#[tauri::command]
pub async fn shot_current(app: AppHandle, id: Option<String>) -> AppResult<ShotMeta> {
    blocking(move || shot::current(&app, id.as_deref())).await
}

#[tauri::command]
pub async fn shot_open(app: AppHandle, id: String) -> AppResult<ShotMeta> {
    blocking(move || shot::open_history(&app, &id)).await
}

/// 浮层把裁剪 / 标注后的结果存回来（PNG data URL）
#[tauri::command]
pub async fn shot_store_result(
    app: AppHandle,
    data_url: String,
    origin_id: Option<String>,
) -> AppResult<ShotMeta> {
    blocking(move || shot::store_result(&app, &data_url, origin_id.as_deref())).await
}

#[tauri::command]
pub async fn shot_commit(app: AppHandle, id: String) -> AppResult<()> {
    blocking(move || shot::commit(&app, &id)).await
}

#[tauri::command]
pub async fn shot_copy(app: AppHandle, id: String) -> AppResult<String> {
    blocking(move || shot::copy_image(&app, &id)).await
}

#[tauri::command]
pub async fn shot_save(app: AppHandle, id: String, path: String) -> AppResult<String> {
    blocking(move || shot::save_to(&app, &id, &path)).await
}

#[tauri::command]
pub async fn shot_pin(app: AppHandle, id: String, x: i32, y: i32) -> AppResult<()> {
    blocking(move || shot::pin_image(&app, &id, x, y)).await
}

#[tauri::command]
pub async fn shot_close_overlay(app: AppHandle) -> AppResult<()> {
    blocking(move || shot::close_overlay(&app)).await
}

#[tauri::command]
pub async fn shot_history(app: AppHandle, limit: Option<usize>) -> AppResult<Vec<HistoryView>> {
    let limit = limit.unwrap_or(60);
    blocking(move || shot::history(&app, limit)).await
}

#[tauri::command]
pub async fn shot_history_delete(app: AppHandle, id: String) -> AppResult<()> {
    blocking(move || shot::history_delete(&app, &id)).await
}

#[tauri::command]
pub async fn shot_history_clear(app: AppHandle) -> AppResult<()> {
    blocking(move || shot::history_clear(&app)).await
}

/// 更新取景框（手势每 45~70ms 调一次：只改状态 + 推送事件；取景框窗已预建）
#[tauri::command]
pub async fn shot_frame_update(
    app: AppHandle,
    rect: ScreenRect,
    mode: Option<String>,
    locked: Option<bool>,
) -> AppResult<()> {
    shot::frame_update(
        &app,
        rect,
        mode.as_deref().unwrap_or("camera"),
        locked.unwrap_or(false),
    )
}

#[tauri::command]
pub async fn shot_frame_hide(app: AppHandle) -> AppResult<()> {
    shot::frame_hide(&app)
}

/// 反手双手框选：把摄像头画面裁出的矩形（PNG data URL）直接存入暂存区
#[tauri::command]
pub async fn shot_save_cam(app: AppHandle, data_url: String) -> AppResult<ShotMeta> {
    blocking(move || shot::save_cam(&app, &data_url)).await
}

/// 取景框当前状态（取景框页面挂载时补一次）
#[tauri::command]
pub fn shot_frame_state(app: AppHandle) -> Option<FramePayload> {
    shot::frame_state(&app)
}

/// 预裁区域（目前浮层通过 `shot_current` 的 `precrop` 拿，命令保留给调试）
#[allow(dead_code)]
#[tauri::command]
pub fn shot_precrop(state: State<'_, Arc<AppState>>) -> Option<CropRect> {
    *state.precrop.lock().unwrap_or_else(|err| err.into_inner())
}
