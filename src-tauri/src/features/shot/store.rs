//! **截图库**：内存里的当前截图 + `runtime/shots/` 里的「暂时存放」历史。
//!
//! 与 Echo 的 `features/tools/store.rs` 一个口径：
//! - 刚抓到的整屏图、裁剪标注完的结果图都放内存（`HashMap<id, ShotImage>`），
//!   页面用 `hm-shot://` 直接取 PNG，不走 base64；
//! - 用户点「完成 / 复制 / 钉图 / 另存」之后，结果图才写进 `runtime/shots/<id>.png`
//!   并登记进 `history.json`（最多 60 张，超出删最旧的）；
//! - 进程重启后历史还在（「暂时存放」），用户可以随时从主界面的截图栏重新打开或清除。

use crate::infra::errors::{AppError, AppResult};
use crate::infra::paths::Paths;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// 历史最多留多少张
const HISTORY_LIMIT: usize = 60;
/// 内存里最多留多少张（整屏 PNG 几 MB，不能无限涨）
const MEMORY_LIMIT: usize = 12;

#[derive(Debug, Clone)]
pub struct ShotImage {
    pub id: String,
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub at: i64,
}

/// 历史列表项（给界面 + 协议层）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryItem {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub at: i64,
}

struct Inner {
    images: HashMap<String, Arc<ShotImage>>,
    order: Vec<String>,
    latest: Option<String>,
    history: Vec<HistoryItem>,
    /// 最近一次抓屏的虚拟屏幕范围（物理像素）
    last_capture: (i32, i32, u32, u32),
}

pub struct ShotStore {
    paths: Paths,
    inner: Mutex<Inner>,
}

fn now_ms() -> i64 {
    chrono::Local::now().timestamp_millis()
}

impl ShotStore {
    pub fn load(paths: Paths) -> Self {
        let history: Vec<HistoryItem> = fs::read_to_string(paths.shot_history_file())
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        // 磁盘文件被手工删过的条目直接剔除
        let history = history
            .into_iter()
            .filter(|item| histories_path(&paths, &item.id).is_file())
            .collect();
        Self {
            paths,
            inner: Mutex::new(Inner {
                images: HashMap::new(),
                order: Vec::new(),
                latest: None,
                history,
                last_capture: (0, 0, 0, 0),
            }),
        }
    }

    pub fn new_id(&self) -> String {
        format!("s{}", &uuid::Uuid::new_v4().simple().to_string()[..10])
    }

    /// 存一张 PNG 到内存（并设为当前最新）
    pub fn insert(&self, id: String, png: Vec<u8>, width: u32, height: u32) -> Arc<ShotImage> {
        let image = Arc::new(ShotImage {
            id: id.clone(),
            png,
            width,
            height,
            at: now_ms(),
        });
        let mut inner = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        inner.images.insert(id.clone(), image.clone());
        inner.order.push(id.clone());
        inner.latest = Some(id);
        // 超出内存上限：丢最旧的（历史里有的还能从盘上读回来）
        while inner.order.len() > MEMORY_LIMIT {
            let old = inner.order.remove(0);
            if inner.latest.as_deref() == Some(old.as_str()) {
                continue;
            }
            inner.images.remove(&old);
        }
        image
    }

    pub fn latest(&self) -> Option<Arc<ShotImage>> {
        let inner = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        inner
            .latest
            .as_ref()
            .and_then(|id| inner.images.get(id).cloned())
    }

    /// 取一张图：先查内存，再查历史磁盘文件
    pub fn get(&self, id: &str) -> Option<Arc<ShotImage>> {
        {
            let inner = self.inner.lock().unwrap_or_else(|err| err.into_inner());
            if let Some(image) = inner.images.get(id) {
                return Some(image.clone());
            }
            if let Some(item) = inner.history.iter().find(|item| item.id == id) {
                if let Ok(png) = fs::read(histories_path(&self.paths, id)) {
                    return Some(Arc::new(ShotImage {
                        id: item.id.clone(),
                        png,
                        width: item.width,
                        height: item.height,
                        at: item.at,
                    }));
                }
            }
        }
        None
    }

    /// 从历史里读回来并设为当前（`shot_open` 用）
    pub fn open_from_history(&self, id: &str) -> AppResult<Arc<ShotImage>> {
        let png = fs::read(histories_path(&self.paths, id))
            .map_err(|_| AppError::not_found("这张截图已经不在了（可能被清理掉了）"))?;
        let inner = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        let Some(item) = inner.history.iter().find(|item| item.id == id).cloned() else {
            return Err(AppError::not_found("历史里没有这张截图"));
        };
        drop(inner);
        Ok(self.insert(item.id, png, item.width, item.height))
    }

    pub fn set_last_capture(&self, bounds: (i32, i32, u32, u32)) {
        self.inner
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .last_capture = bounds;
    }

    pub fn last_capture(&self) -> (i32, i32, u32, u32) {
        self.inner
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .last_capture
    }

    /// 把结果图写进 `runtime/shots/` 并登记历史（重复提交同 id 不重复登记）
    pub fn commit(&self, id: &str) -> AppResult<()> {
        let image = self
            .get(id)
            .ok_or_else(|| AppError::not_found("要存放的截图找不到了"))?;
        fs::create_dir_all(&self.paths.shots)?;
        let path = histories_path(&self.paths, id);
        if !path.is_file() {
            fs::write(&path, &image.png)?;
        }
        let mut inner = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        if !inner.history.iter().any(|item| item.id == id) {
            inner.history.push(HistoryItem {
                id: image.id.clone(),
                width: image.width,
                height: image.height,
                at: image.at,
            });
        }
        // 超出上限：从最旧的开始删文件
        while inner.history.len() > HISTORY_LIMIT {
            let old = inner.history.remove(0);
            let _ = fs::remove_file(histories_path(&self.paths, &old.id));
            inner.images.remove(&old.id);
        }
        self.write_history(&inner)?;
        Ok(())
    }

    pub fn history(&self) -> Vec<HistoryItem> {
        let inner = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        let mut list = inner.history.clone();
        list.reverse();
        list
    }

    pub fn history_delete(&self, id: &str) -> AppResult<()> {
        let mut inner = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        inner.history.retain(|item| item.id != id);
        inner.images.remove(id);
        let _ = fs::remove_file(histories_path(&self.paths, id));
        self.write_history(&inner)?;
        Ok(())
    }

    pub fn history_clear(&self) -> AppResult<()> {
        let mut inner = self.inner.lock().unwrap_or_else(|err| err.into_inner());
        for item in inner.history.drain(..) {
            let _ = fs::remove_file(histories_path(&self.paths, &item.id));
        }
        inner.images.clear();
        inner.order.clear();
        inner.latest = None;
        self.write_history(&inner)?;
        Ok(())
    }

    /// 协议层取图：内存优先，其次历史文件
    pub fn png_of(&self, id: &str) -> Option<Vec<u8>> {
        if let Some(image) = self.get(id) {
            return Some(image.png.clone());
        }
        fs::read(histories_path(&self.paths, id)).ok()
    }

    fn write_history(&self, inner: &Inner) -> AppResult<()> {
        fs::create_dir_all(&self.paths.shots)?;
        let text = serde_json::to_string_pretty(&inner.history)?;
        fs::write(self.paths.shot_history_file(), text)?;
        Ok(())
    }
}

fn histories_path(paths: &Paths, id: &str) -> PathBuf {
    // id 来自内部生成 / 历史列表，仍然过滤一下路径分隔符，防止拼出奇怪路径
    let safe: String = id
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-' || *ch == '_')
        .collect();
    paths.shots.join(format!("{}.png", safe))
}
