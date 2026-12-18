//! HandsMai —— 手势与语音控制电脑（Tauri v2 + Vue 3 + tauri-plugin-mediapipe + enigo）。
//!
//! ## 启动顺序
//! 1. 解析绿色版根目录 → 建 `config/`、`resource/models/`、`runtime/{log,shots}/`
//! 2. 初始化按日日志 `runtime/log/app/YYYY-MM-DD.log`
//! 3. 读配置、模型登记表、截图历史
//! 4. 挂托盘（主窗 / 配置 / 调试 / 退出）
//! 5. **进入即启动**：已配置（激活了手部模型）→ 开主窗并自动启动识别；
//!    没配置 → 直接开配置窗（前端自动落到「模型配置」引导下载 / 激活）
//!
//! ## 模块分层（依赖单向）
//! - `infra/`    基础设施：路径、日志、配置、错误
//! - `kernel/`   机制：全局状态、窗体、托盘
//! - `features/` 业务：模型、系统、输入、语音、截屏、操作录制、动作执行器
//! - `ipc/`      边界：Tauri 命令
//!
//! ## 自定义协议
//! - `hm-media://`  本地模型文件（WebView 里 tasks-vision 直接 fetch）
//! - `hm-shot://`   截图 PNG（浮层 / 钉图 / 历史栏 `<img :src>`）
//!
//! ⚠️ 这两个协议响应都带 `Access-Control-Allow-Origin: *`：
//! WebView2 里页面源是 `http://tauri.localhost`，取另一个 `http://*.localhost` 属于跨源，
//! 不带这个头 fetch 会直接被 CORS 拦掉。

mod features;
mod infra;
mod ipc;
mod kernel;

use features::capture::codec;
use features::model;
use features::shot;
use infra::config::is_configured;
use infra::paths::Paths;
use kernel::state::AppState;
use kernel::window::{LABEL_DEBUG, LABEL_MAIN, LABEL_SETTINGS};
use std::sync::Arc;
use tauri::http::{Request, Response, StatusCode};
use tauri::{Emitter, Manager, WindowEvent};

/// 构建图片 / 二进制响应（带 CORS 头）
fn binary_response(status: StatusCode, body: Vec<u8>, content_type: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Access-Control-Allow-Origin", "*")
        .header("Cache-Control", "no-store")
        .body(body)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn media_response(app: &tauri::AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let state = match ipc::state_of(app) {
        Ok(state) => state,
        Err(_) => return binary_response(StatusCode::NOT_FOUND, Vec::new(), "text/plain"),
    };
    match model::serve_media(&state, request.uri().path()) {
        Some(bytes) => binary_response(StatusCode::OK, bytes, "application/octet-stream"),
        None => binary_response(StatusCode::NOT_FOUND, Vec::new(), "text/plain"),
    }
}

fn shot_response(app: &tauri::AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let state = match ipc::state_of(app) {
        Ok(state) => state,
        Err(_) => return binary_response(StatusCode::NOT_FOUND, Vec::new(), "text/plain"),
    };
    let path = request.uri().path().trim_start_matches('/');
    let id = path.split('/').next().unwrap_or("");
    match state.shots.png_of(id) {
        Some(bytes) => binary_response(StatusCode::OK, bytes, "image/png"),
        None => binary_response(StatusCode::NOT_FOUND, Vec::new(), "text/plain"),
    }
}

/// 全部命令注册表（新增命令改这里）
macro_rules! handsmai_commands {
    () => {
        tauri::generate_handler![
            // —— 应用 ——
            ipc::commands::app_cmd::app_bootstrap,
            ipc::commands::app_cmd::config_get,
            ipc::commands::app_cmd::config_save,
            ipc::commands::app_cmd::app_info,
            ipc::commands::app_cmd::screen_info,
            ipc::commands::app_cmd::app_open,
            ipc::commands::app_cmd::app_close_self,
            ipc::commands::app_cmd::app_quit,
            ipc::commands::app_cmd::app_set_suspended,
            ipc::commands::app_cmd::app_reveal,
            ipc::commands::app_cmd::app_open_devtools,
            ipc::commands::app_cmd::app_frontend_log,
            ipc::commands::app_cmd::app_text_focus,
            ipc::commands::app_cmd::app_remote_active,
            ipc::commands::app_cmd::system_hardware_info,
            ipc::commands::app_cmd::action_run,
            // —— 模型 ——
            ipc::commands::model_cmd::model_list,
            ipc::commands::model_cmd::model_download,
            ipc::commands::model_cmd::model_remove,
            ipc::commands::model_cmd::model_add_local,
            ipc::commands::model_cmd::model_open_dir,
            // —— 截图 ——
            ipc::commands::shot_cmd::shot_trigger,
            ipc::commands::shot_cmd::shot_current,
            ipc::commands::shot_cmd::shot_open,
            ipc::commands::shot_cmd::shot_store_result,
            ipc::commands::shot_cmd::shot_commit,
            ipc::commands::shot_cmd::shot_copy,
            ipc::commands::shot_cmd::shot_save,
            ipc::commands::shot_cmd::shot_pin,
            ipc::commands::shot_cmd::shot_close_overlay,
            ipc::commands::shot_cmd::shot_history,
            ipc::commands::shot_cmd::shot_history_delete,
            ipc::commands::shot_cmd::shot_history_clear,
            ipc::commands::shot_cmd::shot_frame_update,
            ipc::commands::shot_cmd::shot_frame_hide,
            ipc::commands::shot_cmd::shot_save_cam,
            ipc::commands::shot_cmd::shot_frame_state,
            ipc::commands::shot_cmd::shot_precrop,
            // —— 输入 ——
            ipc::commands::input_cmd::input_move,
            ipc::commands::input_cmd::input_button,
            ipc::commands::input_cmd::input_scroll,
            ipc::commands::input_cmd::input_zoom,
            ipc::commands::input_cmd::input_keys,
            ipc::commands::input_cmd::input_text,
            ipc::commands::input_cmd::input_media,
            ipc::commands::input_cmd::input_clipboard,
            ipc::commands::input_cmd::input_clipboard_get,
            ipc::commands::input_cmd::input_cursor,
            ipc::commands::input_cmd::input_text_focus,
            // —— 语音 ——
            ipc::commands::voice_cmd::voice_devices,
            ipc::commands::voice_cmd::voice_record_start,
            ipc::commands::voice_cmd::voice_record_stop,
            ipc::commands::voice_cmd::voice_record_cancel,
            ipc::commands::voice_cmd::voice_is_recording,
            ipc::commands::voice_cmd::voice_stream_start,
            ipc::commands::voice_cmd::voice_stream_stop,
            ipc::commands::voice_cmd::voice_stream_cancel,
            // —— 操作录制 ——
            ipc::commands::macro_cmd::macro_record_start,
            ipc::commands::macro_cmd::macro_record_stop,
            ipc::commands::macro_cmd::macro_record_snapshot,
            ipc::commands::macro_cmd::macro_is_recording,
            ipc::commands::macro_cmd::macro_play,
            // —— 调试 ——
            ipc::commands::debug_cmd::debug_save_snapshot,
            ipc::commands::debug_cmd::debug_snapshots_dir,
            ipc::commands::debug_cmd::debug_open_snapshots,
            // —— 彩蛋（隐藏，不进动作列表 / 配置） ——
            ipc::commands::easter_cmd::easter_egg_show,
            ipc::commands::easter_cmd::easter_egg_hide,
            ipc::commands::easter_cmd::easter_egg_state,
        ]
    };
}

pub fn run() {
    // 主窗会被藏到托盘，识别循环靠 `setTimeout` 驱动：不加这几个参数，WebView2 会把后台
    // 页面的定时器降频到 1 秒一次，手势就卡住了。
    // 走环境变量而不是 wry 的 `additional_browser_args`：后者只给单个窗体加参数时，
    // 同一 user data 目录下的其它窗体参数不同，WebView2 会直接拒绝创建（0x8007139F）。
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows",
        );
    }
    tauri::Builder::default()
        // single-instance 必须是第一个注册的插件（Tauri 要求）
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 第二次启动只把主窗叫出来；建窗换线程（同 tray / 命令层的口径）
            let app = app.clone();
            std::thread::spawn(move || {
                let _ = kernel::window::open_main(&app);
            });
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_mediapipe::init())
        // 异步协议：读模型 / 截图文件是阻塞 IO（几十 MB 的模型、4K 截图），
        // 同步协议处理器会在主线程里读盘，加载模型 / 打开浮层时界面就会顿一下
        .register_asynchronous_uri_scheme_protocol("hm-media", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(media_response(&app, &request));
            });
        })
        .register_asynchronous_uri_scheme_protocol("hm-shot", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(shot_response(&app, &request));
            });
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let paths = Paths::resolve();
            if let Err(err) = paths.ensure_dirs() {
                eprintln!("[HandsMai] 创建目录失败：{}", err);
            }
            infra::logger::init(&paths.log_app);
            crate::log_line!(
                "[app] HandsMai {} 启动，根目录 {}",
                env!("CARGO_PKG_VERSION"),
                paths.root.display()
            );

            let state = Arc::new(AppState::new(paths));
            // 开机启动开关与注册表对齐一次（用户可能手工删了注册表项）
            let want_autostart = state
                .config
                .snapshot()
                .pointer("/system/autostart")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            if want_autostart != features::system::get_autostart() {
                let _ = features::system::set_autostart(want_autostart);
            }
            features::macros::recorder().attach_app(handle.clone());
            app.manage(state.clone());

            if let Err(err) = kernel::tray::create(&handle) {
                crate::log_line!("[app] 托盘创建失败：{}", err);
            }

            // 取景框窗隐藏预建：它是一层透明鼠标穿透全屏窗，第一次比 L 形手势时
            // 才建会卡一下；建窗统一放后台线程（见 `kernel/window.rs` 的说明），
            // 等主事件循环转起来、首窗稳定后再建。
            let frame_handle = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(400));
                if let Err(err) = kernel::window::ensure_frame(&frame_handle) {
                    crate::log_line!("[app] 预创建取景框失败：{}", err);
                }
            });

            // 语音 HUD 窗隐藏预建：同样是透明鼠标穿透全屏窗，第一次有语音输入时
            // 才建会闪一下；错开取景框的创建时间，等主事件循环稳了再建。
            let hud_handle = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(700));
                if let Err(err) = kernel::window::ensure_hud(&hud_handle) {
                    crate::log_line!("[app] 预创建语音 HUD 失败：{}", err);
                }
            });

            let settings = state.config.snapshot();
            if is_configured(&settings) {
                let _ = kernel::window::open_main(&handle);
            } else {
                crate::log_line!("[app] 还没有激活手部模型：直接打开配置窗");
                let _ = kernel::window::open_settings(&handle);
            }
            if settings
                .pointer("/system/debugOnStart")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false)
            {
                // 启动时的第二扇窗同样不能在主线程里同步建（WebView2 环境还在初始化）
                let debug_handle = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(260));
                    if let Err(err) = kernel::window::open_debug(&debug_handle) {
                        crate::log_line!("[app] 打开调试窗失败：{}", err);
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let label = window.label();
                // 主窗 / 配置窗 / 调试窗：点关闭只是藏到托盘，退出走托盘菜单
                if matches!(label, LABEL_MAIN | LABEL_SETTINGS | LABEL_DEBUG) {
                    let quitting = window
                        .app_handle()
                        .try_state::<Arc<AppState>>()
                        .map(|state| state.is_quitting())
                        .unwrap_or(false);
                    if !quitting {
                        api.prevent_close();
                        let _ = window.hide();
                        // 调试窗藏起来后它的引擎必须停（否则还在后台开着摄像头跑模型）
                        if label == LABEL_DEBUG {
                            let _ = window.app_handle().emit("hm://window-hidden", label);
                        }
                    }
                }
            }
        })
        .invoke_handler(handsmai_commands!())
        .run(tauri::generate_context!())
        .expect("HandsMai 启动失败");
}

// 让 codec 的模块被引用到（语音模型 / 测试以后也可能用到编解码）
#[allow(dead_code)]
fn _keep_codec_linked() {
    let _ = codec::bytes_from_data_url;
    let _ = shot::SHOT_SCHEME;
}
