//! 绿色版目录解析：所有路径的唯一入口。
//!
//! ```text
//! <根目录>/
//! ├─ config/settings.json       程序配置（跟着程序走，绿色版）
//! ├─ resource/models/<id>/      本地模型（手势 / 人脸 / 语音）
//! ├─ resource/models/index.json 用户自己加进来的本地目录（只登记路径，不搬文件）
//! └─ runtime/
//!    ├─ log/app/YYYY-MM-DD.log  按日日志
//!    ├─ shots/<id>.png + history.json   截图的「暂时存放」
//!    └─ snapshots/<ts>_<label>.png + index.log   调试动作快照（抓帧）
//! ```
//!
//! 根目录的取法：
//! - 环境变量 `HANDSMAI_ROOT` 优先（调试 / 便携部署时想换盘符用）；
//! - 开发期（`cargo tauri dev`）：`src-tauri` 的上一级（即仓库根）；
//! - Windows 发布版：exe 所在目录（绿色版）；
//! - macOS 发布版：`~/Library/Application Support/HandsMai`（DMG 拖进 Applications 后
//!   `.app` 包内不可写，且 App Translocation 下路径随机，必须放用户数据目录）。
//!
//! ⚠️ 模型目录**不随包分发**，用户自己下载 / 拷贝进来，卸载升级都不动它。

use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct Paths {
    /// 程序根目录（绿色版根）
    pub root: PathBuf,
    /// 用户资源区
    pub resource: PathBuf,
    /// 本地模型目录：`resource/models/<id>/`
    pub models: PathBuf,
    /// 文本配置目录
    pub config: PathBuf,
    /// 运行时产物
    pub runtime: PathBuf,
    /// 按日日志
    pub log_app: PathBuf,
    /// 截图的临时存放与历史
    pub shots: PathBuf,
    /// 调试动作快照（识别到手势动作时抓的一帧画面，供排查误触 / 误判）
    pub snapshots: PathBuf,
}

impl Paths {
    /// 解析根目录（不创建任何东西）
    pub fn resolve() -> Self {
        let root = resolve_root();
        Self::from_root(root)
    }

    pub fn from_root(root: impl Into<PathBuf>) -> Self {
        let root = root.into();
        let resource = root.join("resource");
        let runtime = root.join("runtime");
        Self {
            models: resource.join("models"),
            config: root.join("config"),
            log_app: runtime.join("log").join("app"),
            shots: runtime.join("shots"),
            snapshots: runtime.join("snapshots"),
            resource,
            runtime,
            root,
        }
    }

    /// 首次启动时把目录建全（幂等）
    pub fn ensure_dirs(&self) -> std::io::Result<()> {
        for dir in [
            &self.resource,
            &self.models,
            &self.config,
            &self.runtime,
            &self.log_app,
            &self.shots,
            &self.snapshots,
        ] {
            std::fs::create_dir_all(dir)?;
        }
        Ok(())
    }

    pub fn settings_file(&self) -> PathBuf {
        self.config.join("settings.json")
    }

    pub fn model_index_file(&self) -> PathBuf {
        self.models.join("index.json")
    }

    pub fn shot_history_file(&self) -> PathBuf {
        self.shots.join("history.json")
    }
}

fn resolve_root() -> PathBuf {
    if let Ok(value) = std::env::var("HANDSMAI_ROOT") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if cfg!(debug_assertions) {
        // `CARGO_MANIFEST_DIR` 是编译期常量 = src-tauri 目录
        if let Some(parent) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
            return parent.to_path_buf();
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("HandsMai");
        }
    }
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."))
}
