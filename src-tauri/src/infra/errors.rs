//! 统一错误类型。
//!
//! 前端 `utils/tauri.ts` 认的就是 `{ kind, code, message, need_relogin }` 这个形状，
//! 所以命令层一律返回 `AppResult<T>`，不要把裸 `String` 混进来。

use serde::Serialize;
use std::fmt;

#[derive(Debug, Clone, Serialize)]
pub struct AppError {
    /// 出错的大类：`other` / `io` / `not_found` / `invalid` / `busy`
    pub kind: String,
    pub code: i32,
    /// 给用户看的中文说明
    pub message: String,
    pub need_relogin: bool,
}

impl AppError {
    pub fn new(kind: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            code: 0,
            message: message.into(),
            need_relogin: false,
        }
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self::new("other", message)
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid", message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new("not_found", message)
    }

    pub fn io(context: impl Into<String>, err: impl fmt::Display) -> Self {
        let context = context.into();
        Self::new("io", format!("{}：{}", context, err))
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AppError {}

impl From<String> for AppError {
    fn from(value: String) -> Self {
        Self::other(value)
    }
}

impl From<&str> for AppError {
    fn from(value: &str) -> Self {
        Self::other(value)
    }
}

impl From<std::io::Error> for AppError {
    fn from(value: std::io::Error) -> Self {
        Self::new("io", value.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(value: serde_json::Error) -> Self {
        Self::new("invalid", format!("数据格式不对：{}", value))
    }
}

impl From<tauri::Error> for AppError {
    fn from(value: tauri::Error) -> Self {
        Self::other(value.to_string())
    }
}

impl From<reqwest::Error> for AppError {
    fn from(value: reqwest::Error) -> Self {
        Self::other(format!("网络请求失败：{}", value))
    }
}

pub type AppResult<T> = Result<T, AppError>;
