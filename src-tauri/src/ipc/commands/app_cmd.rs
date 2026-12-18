//! 应用级命令：配置读写、启动引导、窗口开关、系统能力、动作执行。
//!
//! 全部 async（见 `ipc/mod.rs`）：**开窗口、写配置、调 `cmd start` / 资源管理器、
//! 执行动作都可能阻塞**，统一丢到 [`blocking`] 里跑；主线程只收发 IPC。

use crate::features::action;
use crate::features::model::ModelView;
use crate::features::system::{self, AppInfo, HardwareInfo, ScreenInfo, TextFocus};
use crate::infra::config::is_configured;
use crate::infra::errors::{AppError, AppResult};
use crate::ipc::blocking;
use crate::kernel::state::AppState;
use crate::kernel::{
    tray, window, window::LABEL_DEBUG, window::LABEL_MAIN, window::LABEL_SETTINGS,
};
use serde::Serialize;
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

/// 启动引导：一次把界面需要的全部初始数据给全（省得前端连发五六个请求）
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub configured: bool,
    pub settings: Value,
    pub info: AppInfo,
    pub screen: ScreenInfo,
    pub models: Vec<ModelView>,
    pub suspended: bool,
    /// 当前窗口 label（前端判断自己是谁）
    pub window_label: String,
}

#[tauri::command]
pub async fn app_bootstrap(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> AppResult<Bootstrap> {
    let state = state.inner().clone();
    let window_label = window.label().to_string();
    drop(window);
    blocking(move || {
        let settings = state.config.snapshot();
        Ok(Bootstrap {
            configured: is_configured(&settings),
            info: system::app_info(&state.paths),
            screen: system::screen_info(&app),
            models: state.models.list(&settings),
            suspended: state.is_suspended(),
            settings,
            window_label,
        })
    })
    .await
}

#[tauri::command]
pub fn config_get(state: State<'_, Arc<AppState>>) -> Value {
    state.config.snapshot()
}

/// 保存配置：写盘 + 同步开机启动 + 通知其它窗口刷新
#[tauri::command]
pub async fn config_save(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    config: Value,
) -> AppResult<Value> {
    let state = state.inner().clone();
    let saved = blocking(move || {
        let saved = state.config.replace(config)?;
        let want = saved
            .pointer("/system/autostart")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if want != system::get_autostart() {
            if let Err(err) = system::set_autostart(want) {
                crate::log_line!("[app] 同步开机启动失败：{}", err);
            }
        }
        Ok(saved)
    })
    .await?;
    let _ = app.emit("hm://config-changed", &saved);
    Ok(saved)
}

#[tauri::command]
pub fn app_info(state: State<'_, Arc<AppState>>) -> AppInfo {
    system::app_info(&state.paths)
}

#[tauri::command]
pub async fn screen_info(app: AppHandle) -> AppResult<ScreenInfo> {
    blocking(move || Ok(system::screen_info(&app))).await
}

/// 打开 / 聚焦某个内置窗口：`main` / `settings` / `debug`
///
/// ⚠️ 必须在阻塞线程里调 `WebviewWindowBuilder::build()`（见 `ipc/mod.rs` 顶部说明），
/// 否则第一次开第二个窗口时 WebView2 环境还在初始化，会空白卡死。
#[tauri::command]
pub async fn app_open(app: AppHandle, kind: String) -> AppResult<()> {
    blocking(move || match kind.as_str() {
        "main" => window::open_main(&app),
        "settings" => window::open_settings(&app),
        "debug" => window::open_debug(&app),
        other => Err(AppError::invalid(format!("不认识的窗口：{}", other))),
    })
    .await
}

/// 关闭自己：主窗 / 配置 / 调试是隐藏（驻留托盘），浮层与钉图直接销毁
#[tauri::command]
pub async fn app_close_self(app: AppHandle, window: tauri::WebviewWindow) -> AppResult<()> {
    let label = window.label().to_string();
    let is_debug = label == LABEL_DEBUG;
    let closing = label.clone();
    blocking(move || {
        if matches!(closing.as_str(), LABEL_MAIN | LABEL_SETTINGS | LABEL_DEBUG) {
            window.hide()?;
        } else {
            window.close()?;
        }
        Ok(())
    })
    .await?;
    if is_debug {
        let _ = app.emit("hm://window-hidden", label);
    }
    Ok(())
}

#[tauri::command]
pub fn app_quit(app: AppHandle) {
    tray::quit(&app);
}

/// 主界面「暂停 / 继续识别」：暂停时前端引擎不再往下发输入事件
#[tauri::command]
pub fn app_set_suspended(state: State<'_, Arc<AppState>>, suspended: bool) -> bool {
    state.set_suspended(suspended);
    suspended
}

#[tauri::command]
pub async fn app_reveal(path: String) -> AppResult<()> {
    blocking(move || system::reveal_path(&path)).await
}

/// 打开 WebView 开发者工具（仅开发构建 / 启用 `devtools` feature 时可用）
#[tauri::command]
pub async fn app_open_devtools(window: tauri::WebviewWindow) -> AppResult<()> {
    #[cfg(any(debug_assertions, feature = "devtools"))]
    {
        blocking(move || {
            window.open_devtools();
            Ok(())
        })
        .await
    }
    #[cfg(not(any(debug_assertions, feature = "devtools")))]
    {
        let _ = window;
        Err(AppError::other("发布版未启用开发者工具"))
    }
}

#[tauri::command]
pub async fn app_frontend_log(line: String) -> AppResult<()> {
    blocking(move || {
        crate::log_line!("[ui] {}", line);
        Ok(())
    })
    .await
}

/// 执行一个动作对象（自定义手势 / 语音指令共用）
#[tauri::command]
pub async fn action_run(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    action: Value,
) -> AppResult<String> {
    let state = state.inner().clone();
    blocking(move || action::run_action(&app, &state, &action)).await
}

#[tauri::command]
pub async fn app_text_focus() -> AppResult<TextFocus> {
    blocking(move || Ok(system::text_focus())).await
}

/// 是否处于远程控制 / 远程会话（RDP 或 ToDesk / 向日葵等远程工具在运行；离开自动黑屏让位用）
#[tauri::command]
pub async fn app_remote_active() -> AppResult<bool> {
    blocking(move || Ok(system::remote_active())).await
}

/// 本机 CPU / 内存概况（硬件配置页「推荐设置」用）
#[tauri::command]
pub async fn system_hardware_info() -> AppResult<HardwareInfo> {
    blocking(move || Ok(system::hardware_info())).await
}
