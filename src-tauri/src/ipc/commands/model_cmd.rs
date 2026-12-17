//! 模型命令：列表、下载、删除、登记本地目录。
//!
//! 全部是 async 命令（见 `ipc/mod.rs` 的说明）：列表 / 删除 / 登记都要读盘，
//! 放到阻塞线程池里，主线程只收回调结果。

use crate::features::model::{self, ModelView};
use crate::infra::errors::{AppError, AppResult};
use crate::ipc::blocking;
use crate::kernel::state::AppState;
use std::sync::Arc;
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn model_list(state: State<'_, Arc<AppState>>) -> AppResult<Vec<ModelView>> {
    let state = state.inner().clone();
    blocking(move || Ok(state.models.list(&state.config.snapshot()))).await
}

/// 开始下载（立刻返回；进度走 `hm://model-progress` 事件）
///
/// 同一个模型正在下载时重复点击直接忽略（`state.downloads` 去重），
/// 下载任务结束后由任务自己把 id 移出集合。
#[tauri::command]
pub async fn model_download(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
) -> AppResult<()> {
    let app_state = state.inner().clone();
    let paths = state.paths.clone();
    {
        let mut active = state
            .downloads
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        if !active.insert(id.clone()) {
            return Ok(());
        }
    }
    tauri::async_runtime::spawn(async move {
        model::download(app, paths, id.clone()).await;
        app_state
            .downloads
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .remove(&id);
    });
    Ok(())
}

#[tauri::command]
pub async fn model_remove(state: State<'_, Arc<AppState>>, id: String) -> AppResult<()> {
    let state = state.inner().clone();
    blocking(move || {
        let config = state.config.snapshot();
        state.models.remove(&id, &config)
    })
    .await
}

#[tauri::command]
pub async fn model_add_local(
    state: State<'_, Arc<AppState>>,
    tab: String,
    kind: String,
    dir: String,
    title: Option<String>,
) -> AppResult<ModelView> {
    let state = state.inner().clone();
    blocking(move || state.models.add_local(&tab, &kind, &dir, title.as_deref())).await
}

/// 在资源管理器里打开模型目录
#[tauri::command]
pub async fn model_open_dir(state: State<'_, Arc<AppState>>, id: String) -> AppResult<()> {
    let state = state.inner().clone();
    blocking(move || {
        let dir = state
            .models
            .dir_of(&id)
            .ok_or_else(|| AppError::not_found("找不到这个模型的目录"))?;
        std::fs::create_dir_all(&dir)?;
        crate::features::system::reveal_path(&dir.to_string_lossy())
    })
    .await
}
