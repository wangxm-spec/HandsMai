//! **窗体管理**：主窗、配置窗、调试窗、截图浮层、钉图窗、取景框窗。
//!
//! 全部窗体共用一个 `index.html`，靠 hash 路由区分页面
//! （`#/main`、`#/settings`、`#/debug`、`#/shot`、`#/pin`、`#/frame`）。
//!
//! | 窗体 | label | 形态 |
//! | --- | --- | --- |
//! | 主窗 | `main` | 无边框、可拖拽；关闭 = 隐藏到托盘 |
//! | 配置窗 | `settings` | 无边框、可缩放；关闭 = 隐藏到托盘 |
//! | 调试窗 | `debug` | 无边框、可缩放；关闭 = 隐藏到托盘 |
//! | 截图浮层 | `shot` | 无边框、置顶、不进任务栏；物理像素铺满虚拟屏幕 |
//! | 钉图窗 | `pin-<id>` | 透明、置顶、无边框、不进任务栏；物理像素贴在选区原位 |
//! | 取景框 | `shot-frame` | 透明、置顶、鼠标穿透、不进任务栏；铺满虚拟屏幕 |
//!
//! ⚠️ 截图浮层 / 钉图 / 取景框的尺寸与位置一律走 `PhysicalSize` / `PhysicalPosition`：
//! 抓屏拿到的是物理像素，字面数字就是图内像素，不能再被 DPI 缩放乘一遍。

use crate::features::capture;
use crate::infra::errors::{AppError, AppResult};
use crate::kernel::state::AppState;
use std::sync::Arc;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

/// 窗口 label 常量
pub const LABEL_MAIN: &str = "main";
pub const LABEL_SETTINGS: &str = "settings";
pub const LABEL_DEBUG: &str = "debug";
pub const LABEL_SHOT: &str = "shot";
pub const LABEL_FRAME: &str = "shot-frame";
pub const LABEL_BLACKOUT: &str = "blackout";

fn route_url(route: &str) -> WebviewUrl {
    // 与 Echo 同口径：`WebviewUrl::App("index.html#/xxx")`，
    // 开发期由 dev server 接住，发布期读打包资源。
    WebviewUrl::App(format!("index.html#{}", route).into())
}

fn scale_of(app: &AppHandle) -> f64 {
    app.primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor.scale_factor())
        .filter(|value| *value > 0.0)
        .unwrap_or(1.0)
}

/// 开一个「已有就显示并聚焦，没有才建」的普通窗
///
/// ⚠️ **只能在非主线程调用**（命令层走 `ipc::blocking`，托盘 / 单实例回调都另起线程）：
/// `WebviewWindowBuilder::build()` 在 Windows 上要把创建请求投递给主事件循环再等结果
/// （`tauri-runtime-wry` 的 `Context::create_window`），在 WebView2 的 IPC 回调（主线程）里
/// 直接调会和主循环互相等 —— 表现就是窗口空白、整程序卡死，过一会儿才恢复。
fn open_single(
    app: &AppHandle,
    label: &str,
    route: &str,
    title: &str,
    width: f64,
    height: f64,
    min_width: f64,
    min_height: f64,
) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    // ⚠️ 不要在单个窗体上设 `additional_browser_args`（wry 的 WebView2 实现要求同目录下所有
    // webview 的浏览器参数一致，否则第二个窗口会报 ERROR_INVALID_STATE / 0x8007139F 建不出来）。
    // 防后台定时器节流的参数统一由 `lib.rs` 里的 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS 环境变量给出。
    WebviewWindowBuilder::new(app, label, route_url(route))
        .title(title)
        .inner_size(width, height)
        .min_inner_size(min_width, min_height)
        .decorations(false)
        .transparent(false)
        .resizable(true)
        .shadow(true)
        .build()
        .map_err(|err| AppError::other(format!("创建窗口失败：{}", err)))?;
    Ok(())
}

/// 主窗（轻量状态窗：识别状态、开始 / 暂停、最近截图、打开配置）
pub fn open_main(app: &AppHandle) -> AppResult<()> {
    open_single(
        app, LABEL_MAIN, "/main", "HandsMai", 480.0, 720.0, 420.0, 560.0,
    )
}

/// 配置窗
pub fn open_settings(app: &AppHandle) -> AppResult<()> {
    open_single(
        app,
        LABEL_SETTINGS,
        "/settings",
        "HandsMai 配置",
        1180.0,
        780.0,
        980.0,
        640.0,
    )
}

/// 调试窗
pub fn open_debug(app: &AppHandle) -> AppResult<()> {
    open_single(
        app,
        LABEL_DEBUG,
        "/debug",
        "HandsMai 调试",
        1100.0,
        740.0,
        920.0,
        620.0,
    )
}

/// 关闭指定 label 的窗口（不存在时静默成功）
pub fn close_label(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.close();
    }
}

/* ═══════════════════════ 截图浮层 ═══════════════════════ */

/// 开全屏截图浮层（先把旧的浮层拆掉，保证每次都是干净的新页）
pub fn open_shot_overlay(app: &AppHandle, id: &str) -> AppResult<()> {
    if let Some(old) = app.get_webview_window(LABEL_SHOT) {
        let _ = old.destroy();
    }
    let bounds = capture::virtual_screen_bounds();
    let window = WebviewWindowBuilder::new(app, LABEL_SHOT, route_url(&format!("/shot?id={}", id)))
        .title("HandsMai 截图")
        .inner_size(800.0, 600.0)
        .decorations(false)
        .transparent(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .focused(true)
        .build()
        .map_err(|err| AppError::other(format!("打开截图浮层失败：{}", err)))?;
    place_physical(&window, bounds.x, bounds.y, bounds.w, bounds.h);
    let _ = window.set_always_on_top(true);
    let _ = window.set_focus();
    Ok(())
}

fn place_physical(window: &WebviewWindow, x: i32, y: i32, width: u32, height: u32) {
    let _ = window.set_position(PhysicalPosition::new(x, y));
    let _ = window.set_size(PhysicalSize::new(width.max(1), height.max(1)));
}

/* ═══════════════════════ 钉图窗 ═══════════════════════ */

/// 在选区原位开一个置顶小窗（`x,y` 是虚拟屏幕物理像素，`w,h` 是图内像素）
pub fn open_pin(app: &AppHandle, id: &str, x: i32, y: i32, w: u32, h: u32) -> AppResult<()> {
    let label = format!("pin-{}", id);
    if let Some(old) = app.get_webview_window(&label) {
        let _ = old.close();
    }
    let scale = scale_of(app);
    // 页面是按 CSS 像素画图的：窗口逻辑尺寸 = 物理像素 / 缩放
    let logical_w = (w as f64 / scale).max(16.0);
    let logical_h = (h as f64 / scale).max(16.0);
    let window = WebviewWindowBuilder::new(app, &label, route_url(&format!("/pin?id={}", id)))
        .title("HandsMai 钉图")
        .inner_size(logical_w, logical_h)
        .min_inner_size(24.0, 24.0)
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .focused(false)
        .build()
        .map_err(|err| AppError::other(format!("打开钉图窗失败：{}", err)))?;
    place_physical(&window, x, y, w, h);
    Ok(())
}

/* ═══════════════════════ 取景框 ═══════════════════════ */

/// 保证取景框窗存在（初次创建时隐藏；显示由 `show_frame` 做）
pub fn ensure_frame(app: &AppHandle) -> AppResult<()> {
    if app.get_webview_window(LABEL_FRAME).is_some() {
        return Ok(());
    }
    let bounds = capture::virtual_screen_bounds();
    let window = WebviewWindowBuilder::new(app, LABEL_FRAME, route_url("/frame"))
        .title("HandsMai 取景框")
        .inner_size(800.0, 600.0)
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|err| AppError::other(format!("创建取景框窗失败：{}", err)))?;
    place_physical(&window, bounds.x, bounds.y, bounds.w, bounds.h);
    // 鼠标穿透：用户的手势取景时鼠标还能正常操作底下的窗口
    let _ = window.set_ignore_cursor_events(true);
    Ok(())
}

pub fn show_frame(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL_FRAME) {
        let _ = window.show();
    }
}

pub fn hide_frame(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL_FRAME) {
        let _ = window.hide();
    }
}

/* ═══════════════════════ 黑屏彩蛋 ═══════════════════════ */

/// 开黑屏窗（不存在才建，已存在直接置顶显示）：铺满**整个虚拟屏幕**（多屏也全盖），
/// 不透明纯黑、置顶、不进任务栏。文字由前端页面渲染，这里负责把窗摆好、把文字写进
/// state（供页面挂载时拉取）并发事件（供已挂载页面实时刷新）。
pub fn open_blackout(app: &AppHandle, text: &str) -> AppResult<()> {
    let bounds = capture::virtual_screen_bounds();
    // 文字先写进 state：页面挂载时会用 `easter_egg_state` 主动拉一次，
    // 避免「建窗时页面还没 load 完，事件早发丢失」导致首次黑屏没字。
    if let Some(state) = app.try_state::<Arc<AppState>>() {
        *state
            .blackout_text
            .lock()
            .unwrap_or_else(|err| err.into_inner()) = Some(text.to_string());
    }
    if let Some(window) = app.get_webview_window(LABEL_BLACKOUT) {
        // 多屏 / 分辨率可能变过：重新铺满再显示，避免黑屏只盖住一块
        place_physical(&window, bounds.x, bounds.y, bounds.w, bounds.h);
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit("hm://blackout-text", text);
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, LABEL_BLACKOUT, route_url("/blackout"))
        .title("")
        .inner_size(800.0, 600.0)
        .decorations(false)
        .transparent(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .focused(true)
        .build()
        .map_err(|err| AppError::other(format!("打开黑屏窗失败：{}", err)))?;
    place_physical(&window, bounds.x, bounds.y, bounds.w, bounds.h);
    let _ = window.set_always_on_top(true);
    let _ = window.set_focus();
    // 建窗后事件大概率早于页面 load 到达，但 state 已存好，页面挂载时兜底拉取
    let _ = app.emit("hm://blackout-text", text);
    Ok(())
}

/// 藏起黑屏窗（手势结束）
pub fn hide_blackout(app: &AppHandle) {
    if let Some(state) = app.try_state::<Arc<AppState>>() {
        *state
            .blackout_text
            .lock()
            .unwrap_or_else(|err| err.into_inner()) = None;
    }
    if let Some(window) = app.get_webview_window(LABEL_BLACKOUT) {
        let _ = window.hide();
    }
}
