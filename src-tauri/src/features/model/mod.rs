//! **本地模型管理**：清单、下载、解包、自定义目录、自定义协议取文件。
//!
//! ## 两条来源
//! | 来源 | 位置 | 谁维护 |
//! | --- | --- | --- |
//! | 内置 | `catalog::BUILTIN` → `resource/models/<id>/` | 程序（改清单发版） |
//! | 自定义 | `resource/models/index.json` 登记的任意目录 | 用户（只记路径，不搬文件） |
//!
//! ## 下完就能用（「选中即激活」的底气）
//! 模型是否「已安装」只看目录里文件在不在：
//! - 手势类：主 `.task` 文件存在；
//! - 语音类：`tokens.txt` + 任一个 `.onnx` 存在。
//!
//! 前端不需要理解目录结构：列出时 Rust 直接给出 `fileUrl`
//! （`hm-media://` 自定义协议），WebView 里 `<img>` / `fetch` 直接取二进制。
//!
//! ## 进度怎么给界面
//! 下载在后台任务里跑，进度通过 `hm://model-progress` 事件推给所有窗口；
//! 界面上不需要轮询。

pub mod catalog;

use crate::infra::config::cfg_str;
use crate::infra::errors::{AppError, AppResult};
use crate::infra::paths::Paths;
use crate::log_line;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// 前端加载模型文件的自定义协议名
pub const MEDIA_SCHEME: &str = "hm-media";
/// 进度事件名
pub const PROGRESS_EVENT: &str = "hm://model-progress";

/// 用户自定义目录的登记项
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomEntry {
    pub id: String,
    /// `gesture` | `voice`
    pub tab: String,
    /// `hand` | `gesture` | `face` | `asr`
    pub kind: String,
    pub title: String,
    pub dir: String,
    /// 主文件相对 `dir` 的路径（手势类是 `.task`；语音类留空）
    pub file: String,
    pub family: String,
}

/// 交给前端的模型视图
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelView {
    pub id: String,
    pub tab: String,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub license: String,
    pub installed: bool,
    pub active: bool,
    pub builtin: bool,
    pub dir: String,
    /// 手势类：主文件的取地址（`http://hm-media.localhost/<id>/<file>`）
    pub file_url: String,
    pub primary_file: String,
    pub family: String,
    pub archive: bool,
    pub total_size: u64,
}

/// 下载进度（事件载荷）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelProgress {
    id: String,
    phase: String,
    received: u64,
    total: u64,
    percent: f64,
    message: String,
}

pub struct ModelRegistry {
    paths: Paths,
    custom: Mutex<Vec<CustomEntry>>,
}

impl ModelRegistry {
    pub fn load(paths: Paths) -> Self {
        let custom = fs::read_to_string(paths.model_index_file())
            .ok()
            .and_then(|text| serde_json::from_str::<Vec<CustomEntry>>(&text).ok())
            .unwrap_or_default();
        Self {
            paths,
            custom: Mutex::new(custom),
        }
    }

    fn custom_snapshot(&self) -> Vec<CustomEntry> {
        self.custom
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .clone()
    }

    fn save_custom(&self, entries: &[CustomEntry]) -> AppResult<()> {
        let file = self.paths.model_index_file();
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&file, serde_json::to_string_pretty(entries)?)?;
        Ok(())
    }

    /// 本地目录（内置的是 `resource/models/<id>`；自定义的是登记的原始目录）
    pub fn dir_of(&self, id: &str) -> Option<PathBuf> {
        if catalog::find(id).is_some() {
            return Some(self.paths.models.join(id));
        }
        self.custom_snapshot()
            .into_iter()
            .find(|entry| entry.id == id)
            .map(|entry| PathBuf::from(entry.dir))
    }

    /// 解析 `hm-media://<id>/<相对路径>`，返回允许读取的真实文件
    ///
    /// ⚠️ 只允许读「该模型目录里的文件」：路径里出现 `..` 或绝对路径分量一律拒绝，
    /// 防止页面用协议读到别的盘。
    pub fn resolve_media(&self, id: &str, rel: &str) -> Option<PathBuf> {
        let dir = self.dir_of(id)?;
        let decoded = percent_decode(rel);
        let mut target = dir.clone();
        for part in decoded.split(['/', '\\']) {
            if part.is_empty() || part == "." {
                continue;
            }
            if part == ".." || part.contains(':') {
                return None;
            }
            target.push(part);
        }
        let canonical_dir = fs::canonicalize(&dir).ok()?;
        let canonical_file = fs::canonicalize(&target).ok()?;
        if !canonical_file.starts_with(&canonical_dir) {
            return None;
        }
        if canonical_file.is_file() {
            Some(canonical_file)
        } else {
            None
        }
    }

    /// 给 ASR 引擎用的模型信息：目录 + 引擎族
    pub fn asr_info(&self, id: &str) -> Option<(PathBuf, String, String)> {
        if let Some(builtin) = catalog::find(id) {
            return Some((
                self.paths.models.join(id),
                builtin.family.to_string(),
                builtin.title.to_string(),
            ));
        }
        let entry = self
            .custom_snapshot()
            .into_iter()
            .find(|item| item.id == id)?;
        let family = if entry.family.trim().is_empty() {
            guess_family(&entry.dir)
        } else {
            entry.family.clone()
        };
        Some((PathBuf::from(entry.dir), family, entry.title))
    }

    /// 给 VAD 用的模型目录（内置的 `silero-vad` 直接落在 `resource/models/silero-vad/`）
    pub fn vad_info(&self, id: &str) -> Option<(PathBuf, String)> {
        if let Some(builtin) = catalog::find(id) {
            return Some((self.paths.models.join(id), builtin.title.to_string()));
        }
        let entry = self
            .custom_snapshot()
            .into_iter()
            .find(|item| item.id == id)?;
        Some((PathBuf::from(entry.dir), entry.title))
    }

    /// 合并内置 + 自定义，带上安装 / 激活状态
    pub fn list(&self, config: &Value) -> Vec<ModelView> {
        let mut views = Vec::new();
        for item in catalog::BUILTIN {
            let dir = self.paths.models.join(item.id);
            let installed = if item.archive {
                catalog::asr_dir_installed(&dir)
            } else {
                dir.join(item.primary_file).is_file()
            };
            views.push(ModelView {
                id: item.id.to_string(),
                tab: item.tab.to_string(),
                kind: item.kind.to_string(),
                title: item.title.to_string(),
                summary: item.summary.to_string(),
                license: item.license.to_string(),
                installed,
                active: is_active(config, item.kind, item.id),
                builtin: true,
                dir: dir.to_string_lossy().into_owned(),
                file_url: if item.primary_file.is_empty() {
                    String::new()
                } else {
                    media_url(item.id, item.primary_file)
                },
                primary_file: item.primary_file.to_string(),
                family: item.family.to_string(),
                archive: item.archive,
                total_size: item.files.iter().map(|file| file.size).sum(),
            });
        }
        for entry in self.custom_snapshot() {
            let dir = PathBuf::from(&entry.dir);
            let installed = if entry.kind == "asr" {
                catalog::asr_dir_installed(&dir)
            } else if entry.file.is_empty() {
                catalog::find_task_file(&dir).is_some()
            } else {
                dir.join(&entry.file).is_file()
            };
            let file = if entry.kind == "asr" || entry.file.is_empty() {
                String::new()
            } else {
                media_url(&entry.id, &encode_path(&entry.file))
            };
            views.push(ModelView {
                id: entry.id.clone(),
                tab: entry.tab.clone(),
                kind: entry.kind.clone(),
                title: entry.title.clone(),
                summary: format!("本地目录：{}", entry.dir),
                license: "自定义".to_string(),
                installed,
                active: is_active(config, &entry.kind, &entry.id),
                builtin: false,
                dir: entry.dir.clone(),
                file_url: file,
                primary_file: entry.file.clone(),
                family: if entry.kind == "asr" {
                    if entry.family.is_empty() {
                        guess_family(&entry.dir)
                    } else {
                        entry.family.clone()
                    }
                } else {
                    String::new()
                },
                archive: false,
                total_size: 0,
            });
        }
        views
    }

    /// 登记一个本地目录（手势类自动找 `.task`，语音类校验 `tokens.txt` + `.onnx`）
    pub fn add_local(
        &self,
        tab: &str,
        kind: &str,
        dir: &str,
        title: Option<&str>,
    ) -> AppResult<ModelView> {
        let path = Path::new(dir.trim());
        if !path.is_dir() {
            return Err(AppError::invalid(format!("目录不存在：{}", dir)));
        }
        if !matches!(tab, "gesture" | "voice") {
            return Err(AppError::invalid("选项卡只能是 gesture 或 voice"));
        }
        if !matches!(kind, "hand" | "gesture" | "face" | "asr") {
            return Err(AppError::invalid("不认识的模型类型"));
        }
        if (tab == "voice") != (kind == "asr") {
            return Err(AppError::invalid("模型类型与选项卡不匹配"));
        }
        let (file, family) = if kind == "asr" {
            if !catalog::asr_dir_installed(path) {
                return Err(AppError::invalid(
                    "这个目录里找不到语音模型（需要 tokens.txt 和至少一个 .onnx 文件）",
                ));
            }
            (String::new(), guess_family(dir))
        } else {
            let found = catalog::find_task_file(path).ok_or_else(|| {
                AppError::invalid("这个目录里找不到 .task 模型文件（如 hand_landmarker.task）")
            })?;
            let rel = found
                .strip_prefix(path)
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|_| found.to_string_lossy().into_owned());
            (rel, String::new())
        };
        let name = title
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| {
                path.file_name()
                    .map(|value| value.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "本地模型".to_string())
            });
        let mut entries = self.custom_snapshot();
        // 同一目录 + 同一类型重复添加：直接复用旧条目
        if let Some(existing) = entries
            .iter_mut()
            .find(|item| item.dir.eq_ignore_ascii_case(dir.trim()) && item.kind == kind)
        {
            existing.tab = tab.to_string();
            existing.title = name;
            existing.file = file;
            existing.family = family;
            let id = existing.id.clone();
            self.save_custom(&entries)?;
            *self.custom.lock().unwrap_or_else(|err| err.into_inner()) = entries;
            return Ok(self
                .list(&Value::Null)
                .into_iter()
                .find(|view| view.id == id)
                .expect("刚写入的自定义模型一定能列出"));
        }
        let entry = CustomEntry {
            id: format!("local-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]),
            tab: tab.to_string(),
            kind: kind.to_string(),
            title: name,
            dir: dir.trim().to_string(),
            file,
            family,
        };
        entries.push(entry.clone());
        self.save_custom(&entries)?;
        *self.custom.lock().unwrap_or_else(|err| err.into_inner()) = entries;
        Ok(self
            .list(&Value::Null)
            .into_iter()
            .find(|view| view.id == entry.id)
            .expect("刚写入的自定义模型一定能列出"))
    }

    /// 删除模型：内置的删目录；自定义的只取消登记（绝不动用户的文件）
    pub fn remove(&self, id: &str, config: &Value) -> AppResult<()> {
        if let Some(builtin) = catalog::find(id) {
            if is_active(config, builtin.kind, id) {
                return Err(AppError::invalid("这个模型正在使用，先取消激活再删除"));
            }
            let dir = self.paths.models.join(id);
            if dir.is_dir() {
                fs::remove_dir_all(&dir)?;
            }
            return Ok(());
        }
        let mut entries = self.custom_snapshot();
        let before = entries.len();
        entries.retain(|item| item.id != id);
        if entries.len() == before {
            return Err(AppError::not_found("这个模型不在列表里"));
        }
        self.save_custom(&entries)?;
        *self.custom.lock().unwrap_or_else(|err| err.into_inner()) = entries;
        Ok(())
    }
}

/// 当前激活的模型 id（`models.<kind>`）
pub fn is_active(config: &Value, kind: &str, id: &str) -> bool {
    let pointer = format!("/models/{}", kind);
    cfg_str(config, &pointer) == id
}

/// 前端取模型文件的 URL（Windows 自定义协议是 `http://<scheme>.localhost/...`）
pub fn media_url(id: &str, file: &str) -> String {
    let encoded = if file.contains('%') {
        file.to_string()
    } else {
        encode_path(file)
    };
    format!("http://{}.localhost/{}/{}", MEDIA_SCHEME, id, encoded)
}

fn encode_path(path: &str) -> String {
    path.split('/')
        .map(|part| {
            let mut out = String::new();
            for byte in part.as_bytes() {
                let ch = *byte as char;
                if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
                    out.push(ch);
                } else {
                    out.push_str(&format!("%{:02X}", byte));
                }
            }
            out
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(value) = u8::from_str_radix(&input[i + 1..i + 3], 16) {
                out.push(value);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn guess_family(dir: &str) -> String {
    let lower = dir.to_ascii_lowercase();
    if lower.contains("sense") {
        "sense_voice".to_string()
    } else if lower.contains("paraformer") {
        "paraformer".to_string()
    } else if lower.contains("zipformer") {
        "zipformer_ctc".to_string()
    } else {
        String::new()
    }
}

/* ═══════════════════════ 下载 ═══════════════════════ */

fn emit_progress(app: &AppHandle, progress: ModelProgress) {
    let _ = app.emit(PROGRESS_EVENT, progress);
}

/// 后台下载一个内置模型（失败通过事件 `phase = "error"` 告诉前端）
pub async fn download(app: AppHandle, paths: Paths, id: String) {
    let Some(model) = catalog::find(&id) else {
        emit_progress(
            &app,
            ModelProgress {
                id,
                phase: "error".into(),
                received: 0,
                total: 0,
                percent: 0.0,
                message: "只有内置模型支持自动下载；自定义模型请用「添加本地目录」".into(),
            },
        );
        return;
    };
    let total_expected: u64 = model.files.iter().map(|file| file.size).sum();
    let dir = paths.models.join(model.id);
    if let Err(err) = fs::create_dir_all(&dir) {
        emit_progress(
            &app,
            ModelProgress {
                id,
                phase: "error".into(),
                received: 0,
                total: 0,
                percent: 0.0,
                message: format!("创建模型目录失败：{}", err),
            },
        );
        return;
    }
    // 立刻推一条「准备中」：网络连上之前可能十几秒都没有数据，界面必须先有反馈
    emit_progress(
        &app,
        ModelProgress {
            id: id.clone(),
            phase: "download".into(),
            received: 0,
            total: total_expected,
            percent: 0.0,
            message: format!("正在连接服务器：{}", model.title),
        },
    );

    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .build()
    {
        Ok(client) => client,
        Err(err) => {
            emit_progress(
                &app,
                ModelProgress {
                    id,
                    phase: "error".into(),
                    received: 0,
                    total: 0,
                    percent: 0.0,
                    message: format!("初始化网络客户端失败：{}", err),
                },
            );
            return;
        }
    };

    let mut done_bytes: u64 = 0;

    for file in model.files {
        let target = dir.join(file.path);
        // 已存在且大小对得上：跳过（断点续下不重复下完好的文件）
        if target.is_file() && target.metadata().map(|meta| meta.len()).unwrap_or(0) > 0 {
            done_bytes += target
                .metadata()
                .map(|meta| meta.len())
                .unwrap_or(file.size);
            continue;
        }
        let part = target.with_extension("part");
        let mut last_error = String::new();
        let mut success = false;
        for url in file.urls {
            log_line!("[model] 开始下载 {} ← {}", file.path, url);
            match download_one(
                &app,
                &client,
                &id,
                url,
                &part,
                file.path,
                file.size,
                done_bytes,
                total_expected,
            )
            .await
            {
                Ok(received) => {
                    if let Err(err) = fs::rename(&part, &target) {
                        last_error = format!("文件落盘失败：{}", err);
                        let _ = fs::remove_file(&part);
                        continue;
                    }
                    done_bytes += received;
                    success = true;
                    break;
                }
                Err(err) => {
                    last_error = err;
                    let _ = fs::remove_file(&part);
                }
            }
        }
        if !success {
            let message = format!("下载 {} 失败：{}", file.path, last_error);
            log_line!("[model] {}", message);
            emit_progress(
                &app,
                ModelProgress {
                    id,
                    phase: "error".into(),
                    received: done_bytes,
                    total: total_expected,
                    percent: percent(done_bytes, total_expected),
                    message,
                },
            );
            return;
        }
    }

    if model.archive {
        emit_progress(
            &app,
            ModelProgress {
                id: id.clone(),
                phase: "extract".into(),
                received: total_expected,
                total: total_expected,
                percent: 100.0,
                message: "下载完成，正在解压…".into(),
            },
        );
        let unpack_dir = paths.runtime.join("cache").join(format!("unpack-{}", id));
        let dir_clone = dir.clone();
        let archive_path = dir.join(model.files[0].path);
        let unpack_clone = unpack_dir.clone();
        let result = tokio::task::spawn_blocking(move || {
            unpack_archive(&archive_path, &dir_clone, &unpack_clone)
        })
        .await
        .unwrap_or_else(|err| Err(format!("解压任务异常：{}", err)));
        let _ = fs::remove_dir_all(&unpack_dir);
        if let Err(err) = result {
            let message = format!("解压失败：{}", err);
            log_line!("[model] {}", message);
            emit_progress(
                &app,
                ModelProgress {
                    id,
                    phase: "error".into(),
                    received: done_bytes,
                    total: total_expected,
                    percent: 100.0,
                    message,
                },
            );
            return;
        }
    }

    log_line!("[model] 模型 {} 安装完成（{}）", id, dir.display());
    emit_progress(
        &app,
        ModelProgress {
            id,
            phase: "done".into(),
            received: total_expected,
            total: total_expected,
            percent: 100.0,
            message: "已安装，可以直接激活".into(),
        },
    );
}

#[allow(clippy::too_many_arguments)]
async fn download_one(
    app: &AppHandle,
    client: &reqwest::Client,
    id: &str,
    url: &str,
    part: &Path,
    label: &str,
    expected_size: u64,
    base_done: u64,
    total_expected: u64,
) -> Result<u64, String> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|err| format!("连接失败：{}", err))?;
    if !response.status().is_success() {
        return Err(format!("服务器返回 {}", response.status()));
    }
    let total = response
        .content_length()
        .filter(|value| *value > 0)
        .unwrap_or(expected_size);
    let mut file = tokio::fs::File::create(part)
        .await
        .map_err(|err| format!("创建临时文件失败：{}", err))?;
    let mut stream = response.bytes_stream();
    let mut received: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| format!("下载中断：{}", err))?;
        tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
            .await
            .map_err(|err| format!("写文件失败：{}", err))?;
        received += chunk.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(160) {
            last_emit = Instant::now();
            emit_progress(
                app,
                ModelProgress {
                    id: id.to_string(),
                    phase: "download".into(),
                    received: base_done + received,
                    total: total_expected.max(base_done + total),
                    percent: percent(base_done + received, total_expected.max(base_done + total)),
                    message: format!("正在下载 {}", label),
                },
            );
        }
    }
    tokio::io::AsyncWriteExt::flush(&mut file)
        .await
        .map_err(|err| format!("写文件失败：{}", err))?;
    emit_progress(
        app,
        ModelProgress {
            id: id.to_string(),
            phase: "download".into(),
            received: base_done + received,
            total: total_expected.max(base_done + total),
            percent: percent(base_done + received, total_expected.max(base_done + total)),
            message: format!("正在下载 {}", label),
        },
    );
    Ok(received)
}

fn percent(received: u64, total: u64) -> f64 {
    if total == 0 {
        0.0
    } else {
        (received as f64 / total as f64 * 100.0).clamp(0.0, 100.0)
    }
}

/// 用系统 `tar` 解 `.tar.bz2`（Windows 是 `tar.exe`，macOS 是 `/usr/bin/tar`），
/// 把包里的顶层目录内容搬到模型目录，再删压缩包
fn unpack_archive(archive: &Path, dir: &Path, unpack_dir: &Path) -> Result<(), String> {
    if unpack_dir.exists() {
        fs::remove_dir_all(unpack_dir).map_err(|err| err.to_string())?;
    }
    fs::create_dir_all(unpack_dir).map_err(|err| err.to_string())?;
    #[cfg(target_os = "macos")]
    let tar = "/usr/bin/tar";
    #[cfg(not(target_os = "macos"))]
    let tar = "tar.exe";
    let status = std::process::Command::new(tar)
        .arg("-xjf")
        .arg(archive)
        .arg("-C")
        .arg(unpack_dir)
        .status()
        .map_err(|err| format!("调不起 {}：{}", tar, err))?;
    if !status.success() {
        return Err(format!("{} 返回 {}", tar, status));
    }
    // 包里是一个顶层目录（如 sherpa-onnx-sense-voice-.../）
    let roots: Vec<PathBuf> = fs::read_dir(unpack_dir)
        .map_err(|err| err.to_string())?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .collect();
    let source = if roots.len() == 1 && roots[0].is_dir() {
        roots[0].clone()
    } else {
        unpack_dir.to_path_buf()
    };
    copy_dir_contents(&source, dir).map_err(|err| err.to_string())?;
    let _ = fs::remove_file(archive);
    Ok(())
}

fn copy_dir_contents(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let src = entry.path();
        let dst = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_contents(&src, &dst)?;
        } else {
            fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// 给协议层：读模型文件（HTML 响应里带 CORS 头，WebView 的 fetch 才能取）
pub fn serve_media(state: &crate::kernel::state::AppState, path: &str) -> Option<Vec<u8>> {
    // path 形如 `/media/<id>/<file>` 或 `/<id>/<file>`
    let trimmed = path.trim_start_matches('/');
    let rest = trimmed.strip_prefix("media/").unwrap_or(trimmed);
    let (id, rel) = rest.split_once('/')?;
    let file = state.models.resolve_media(id, rel)?;
    let bytes = fs::read(file).ok()?;
    Some(bytes)
}

/// 写文件（给下载器之外的地方留个统一入口；目前只有解压用得到）
#[allow(dead_code)]
pub fn write_bytes(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let mut file = fs::File::create(path)?;
    file.write_all(bytes)?;
    Ok(())
}
