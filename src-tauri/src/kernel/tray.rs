//! 托盘：关掉主窗 / 配置窗之后程序还活着，靠它把窗口叫回来、或真正退出。

use crate::infra::errors::AppResult;
use crate::kernel::state::AppState;
use crate::kernel::window;
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

/// 托盘回调运行在主线程里：建窗（WebView2 初始化）必须换一条线程做（见 `kernel/window.rs` 注释）
fn open_off_main_thread<F>(app: &AppHandle, open: F)
where
    F: FnOnce(&AppHandle) -> AppResult<()> + Send + 'static,
{
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(err) = open(&app) {
            crate::log_line!("[tray] 打开窗口失败：{}", err);
        }
    });
}

pub fn create(app: &AppHandle) -> AppResult<()> {
    let main_item = MenuItem::with_id(app, "tray-main", "打开主界面", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "tray-settings", "配置", true, None::<&str>)?;
    let debug_item = MenuItem::with_id(app, "tray-debug", "调试", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "tray-quit", "退出 HandsMai", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&main_item, &settings_item, &debug_item, &sep, &quit_item],
    )?;

    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| crate::infra::errors::AppError::other("缺少应用图标，托盘建不起来"))?;

    TrayIconBuilder::with_id("handsmai-tray")
        .icon(icon)
        .tooltip("HandsMai —— 手势与语音控制电脑")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-main" => open_off_main_thread(app, |app| window::open_main(app)),
            "tray-settings" => open_off_main_thread(app, |app| window::open_settings(app)),
            "tray-debug" => open_off_main_thread(app, |app| window::open_debug(app)),
            "tray-quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // 左键单击托盘图标：把主窗叫出来（未配置时主窗不存在，就开配置窗）
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                let configured = app
                    .try_state::<Arc<AppState>>()
                    .map(|state| crate::infra::config::is_configured(&state.config.snapshot()))
                    .unwrap_or(false);
                if configured {
                    open_off_main_thread(app, |app| window::open_main(app));
                } else {
                    open_off_main_thread(app, |app| window::open_settings(app));
                }
            }
        })
        .build(app)?;
    Ok(())
}

/// 真正退出：置位退出标志（窗口关闭不再被拦），然后退出消息循环
pub fn quit(app: &AppHandle) {
    if let Some(state) = app.try_state::<Arc<AppState>>() {
        state.set_quitting();
    }
    crate::log_line!("[app] 用户从托盘退出");
    app.exit(0);
}
