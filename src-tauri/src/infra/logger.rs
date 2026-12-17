//! 按日切分的文件日志：`runtime/log/app/YYYY-MM-DD.log`。
//!
//! 用 `OnceLock` 全局持有；没有初始化之前（比如单元测试）写日志是空操作。

use chrono::Local;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

struct DailyWriter {
    date: String,
    file: File,
}

struct Logger {
    dir: PathBuf,
    current: Mutex<Option<DailyWriter>>,
}

static LOGGER: OnceLock<Logger> = OnceLock::new();

/// 初始化日志目录（重复调用忽略）
pub fn init(dir: &Path) {
    let _ = fs::create_dir_all(dir);
    let _ = LOGGER.set(Logger {
        dir: dir.to_path_buf(),
        current: Mutex::new(None),
    });
}

/// 写一行应用日志（自动带时间戳）
pub fn app_line(line: impl AsRef<str>) {
    let Some(logger) = LOGGER.get() else {
        return;
    };
    let now = Local::now();
    let today = now.format("%Y-%m-%d").to_string();
    let mut guard = logger.current.lock().unwrap_or_else(|err| err.into_inner());
    let need_switch = guard.as_ref().map_or(true, |item| item.date != today);
    if need_switch {
        let path = logger.dir.join(format!("{}.log", today));
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        match OpenOptions::new().create(true).append(true).open(&path) {
            Ok(file) => *guard = Some(DailyWriter { date: today, file }),
            Err(_) => return,
        }
    }
    if let Some(current) = guard.as_mut() {
        let _ = writeln!(
            current.file,
            "[{}] {}",
            now.format("%H:%M:%S%.3f"),
            line.as_ref()
        );
        let _ = current.file.flush();
    }
}

/// 便捷宏：`log_line!("[shot] 已抓屏")`
#[macro_export]
macro_rules! log_line {
    ($($arg:tt)*) => {
        $crate::infra::logger::app_line(format!($($arg)*))
    };
}
