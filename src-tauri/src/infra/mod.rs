//! 基础设施层：路径、日志、配置、错误。
//!
//! 依赖方向是单向的：`infra` 不引用 `kernel` / `features` / `ipc`，
//! 上层要什么就从这里拿。

pub mod config;
pub mod errors;
pub mod logger;
pub mod paths;
