//! 命令层入口：所有 `#[tauri::command]` 都在 `ipc/commands/` 里。
//!
//! ## 为什么命令基本都是 `async fn` + [`blocking`]
//! 同步命令（`fn`）是在 **主线程**（WebView2 的 IPC 回调）里直接跑的：只要里面有一点
//! 慢活（读盘、开窗口、剪贴板、ASR 转写…），整个程序的界面就会一起卡住；
//! 更糟的是在同步命令里调 `WebviewWindowBuilder::build()` —— wry 明确要求
//! **从别的线程建窗**（它要把创建消息投递给主事件循环再等结果），在主线程里建窗
//! 会和 WebView2 的初始化互相等，表现就是「窗口空白、卡死，过一会儿才好」。
//!
//! 所以命令统一写成 `async fn`，慢活丢进 [`blocking`]（tokio 的阻塞线程池）：
//! 主线程只负责收发消息，窗口创建也会经由事件循环的代理正常排队。

pub mod commands;

use crate::infra::errors::{AppError, AppResult};
use crate::kernel::state::AppState;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

/// 从 AppHandle 取全局状态（命令 / 协议 / 事件回调共用）
pub(crate) fn state_of(app: &AppHandle) -> AppResult<Arc<AppState>> {
    app.try_state::<Arc<AppState>>()
        .map(|state| state.inner().clone())
        .ok_or_else(|| AppError::other("后台状态还没装配好"))
}

/// 把可能阻塞的工作丢到阻塞线程池，等结果回来（async 命令里用）
///
/// `work` 返回 `AppResult<T>`：`Ok` 走正常结果，`Err` 原样作为命令错误回给前端。
pub async fn blocking<T, F>(work: F) -> AppResult<T>
where
    F: FnOnce() -> AppResult<T> + Send + 'static,
    T: Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(work).await {
        Ok(result) => result,
        Err(err) => Err(AppError::other(format!("后台任务异常：{}", err))),
    }
}
