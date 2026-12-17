//! 输入命令：手势引擎每帧调用的鼠标 / 键盘 / 滚轮注入。
//!
//! - `input_move` / `input_button` / `input_scroll`：每帧都调，必须保持同步、极轻
//!   （只做一次 SendInput，不读盘不开线程），顺序也不能乱；
//! - `input_text` / `input_keys` / `input_media` / `input_clipboard`：可能较慢
//!   （长文本逐字注入、剪贴板被别的程序占用时会等），走 async + [`blocking`]。

use crate::features::input;
use crate::features::system::{self, TextFocus};
use crate::infra::errors::AppResult;
use crate::ipc::blocking;

#[tauri::command]
pub fn input_move(x: i32, y: i32) -> AppResult<()> {
    input::move_mouse(x, y)
}

#[tauri::command]
pub fn input_button(button: String, action: String) -> AppResult<()> {
    input::mouse_button(&button, &action)
}

#[tauri::command]
pub fn input_scroll(dx: i32, dy: i32) -> AppResult<()> {
    input::scroll(dx, dy)
}

/// Ctrl + 滚轮缩放（手指张合手势）：`dy` 正 = 放大，负 = 缩小
#[tauri::command]
pub fn input_zoom(dy: i32) -> AppResult<()> {
    input::scroll_zoom(dy)
}

#[tauri::command]
pub async fn input_keys(spec: String) -> AppResult<()> {
    blocking(move || input::key_chord(&spec)).await
}

#[tauri::command]
pub async fn input_text(text: String) -> AppResult<()> {
    blocking(move || input::type_text(&text)).await
}

#[tauri::command]
pub async fn input_media(key: String) -> AppResult<()> {
    blocking(move || input::media_key(&key)).await
}

#[tauri::command]
pub async fn input_clipboard(text: String) -> AppResult<()> {
    blocking(move || input::clipboard_write(&text)).await
}

#[tauri::command]
pub async fn input_clipboard_get() -> AppResult<String> {
    blocking(input::clipboard_read).await
}

#[tauri::command]
pub fn input_cursor() -> AppResult<(i32, i32)> {
    input::cursor_position()
}

#[tauri::command]
pub fn input_text_focus() -> TextFocus {
    system::text_focus()
}
