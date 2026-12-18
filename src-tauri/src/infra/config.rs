//! 程序配置：`config/settings.json`。
//!
//! 配置整体是一个 JSON 对象：Rust 只强类型读自己关心的几块（激活模型、系统开关），
//! 其余（手势映射、阈值、自定义手势、宏、语音指令）原样保存、原样交给前端，
//! 升级加字段不需要改 Rust 结构体。
//!
//! ⚠️ 第一次启动会写一份**默认配置**：里面是完整的默认映射与示例语音指令，
//! 前端拿到的永远是合并过默认值的对象（缺字段会被补上）。

use crate::infra::errors::{AppError, AppResult};
use crate::infra::paths::Paths;
use serde_json::{json, Value};
use std::fs;
use std::sync::Mutex;

/// 默认配置
pub fn default_settings() -> Value {
    // 默认语音指令里「打开计算器 / 记事本 / 资源管理器」按平台换成对应程序名
    #[cfg(target_os = "macos")]
    let (calc, notepad, explorer) = ("Calculator", "TextEdit", "Finder");
    #[cfg(not(target_os = "macos"))]
    let (calc, notepad, explorer) = ("calc.exe", "notepad.exe", "explorer.exe");
    json!({
        "system": {
            "autostart": false,
            "debugOnStart": false,
            "alwaysOnTop": false,
            "launchMain": true,
            "hud": true,
            "privacyBlank": true,
            "theme": "light"
        },
        "models": {
            "hand": "",
            "gesture": "",
            "face": "",
            "asr": "",
            "vad": ""
        },
        "hardware": {
            "cameraId": "",
            "cameraLabel": "",
            "mirror": true,
            "micName": "",
            "micGain": 1.0,
            "fps": 24,
            "width": 640,
            "height": 480
        },
        "gestures": {
            "enabled": {
                "cursor": true,
                "leftClick": true,
                "rightClick": true,
                "rightDrag": true,
                "drag": true,
                "scroll": true,
                "zoom": true,
                "voice": true,
                "shot": true,
                "highlight": true,
                "shh": true
            },
            "thresholds": {
                "thumbPress": 0.62,
                "scrollGain": 1.0,
                "cursorSmooth": 0.45,
                "lostCooldownMs": 300,
                "zoomCooldownMs": 2000,
                "voiceHoldMs": 220,
                "frameHoldMs": 380,
                "shhRatio": 0.62
            },
            "cursorMargin": 0.16,
            "cursorSpeed": 1.0,
            "swipeScroll": true,
            "shotUseBackOfHand": true,
            "shotCropMode": "fingertips",
            "shotMinCrop": 96
        },
        "voice": {
            "nearMouthRatio": 0.95,
            "holdMs": 240,
            "releaseDelayMs": 180,
            "autoType": true,
            "enterAfterType": false,
            "copyWhenNoFocus": true,
            "commands": [
                {
                    "id": "builtin-calc",
                    "phrase": "打开计算器",
                    "keywords": ["打开计算器", "计算器", "计算器打开"],
                    "action": { "type": "launch", "target": calc }
                },
                {
                    "id": "builtin-notepad",
                    "phrase": "打开记事本",
                    "keywords": ["打开记事本", "记事本"],
                    "action": { "type": "launch", "target": notepad }
                },
                {
                    "id": "builtin-explorer",
                    "phrase": "打开资源管理器",
                    "keywords": ["打开资源管理器", "我的电脑", "此电脑", "文件管理器"],
                    "action": { "type": "launch", "target": explorer }
                },
                {
                    "id": "builtin-settings",
                    "phrase": "打开配置",
                    "keywords": ["打开配置", "打开设置", "手势设置"],
                    "action": { "type": "window", "window": "settings" }
                },
                {
                    "id": "builtin-shot",
                    "phrase": "截屏",
                    "keywords": ["截屏", "截图", "屏幕截图"],
                    "action": { "type": "shot" }
                },
                {
                    "id": "builtin-mute",
                    "phrase": "静音",
                    "keywords": ["静音", "关闭声音", "声音关掉"],
                    "action": { "type": "media", "key": "mute" }
                }
            ]
        },
        "customGestures": [],
        "macros": [],
        "shot": {
            "frameBorder": 3,
            "autoCrop": true
        }
    })
}

/// 把用户配置合并进默认配置（对象递归合并；数组整体替换）
fn merge(base: &mut Value, extra: &Value) {
    match (base, extra) {
        (Value::Object(base_map), Value::Object(extra_map)) => {
            for (key, value) in extra_map {
                match base_map.get_mut(key) {
                    Some(slot) => merge(slot, value),
                    None => {
                        base_map.insert(key.clone(), value.clone());
                    }
                }
            }
        }
        (slot, value) => *slot = value.clone(),
    }
}

pub struct SettingsStore {
    paths: Paths,
    inner: Mutex<Value>,
}

impl SettingsStore {
    /// 读盘并合并默认值；损坏的配置备份成 `.bad` 再用默认值（不静默丢用户数据）
    pub fn load(paths: Paths) -> Self {
        let file = paths.settings_file();
        let mut value = default_settings();
        if let Ok(text) = fs::read_to_string(&file) {
            match serde_json::from_str::<Value>(&text) {
                Ok(parsed) if parsed.is_object() => merge(&mut value, &parsed),
                Ok(_) | Err(_) => {
                    let backup = file.with_extension("json.bad");
                    let _ = fs::copy(&file, &backup);
                    crate::infra::logger::app_line(format!(
                        "[config] settings.json 解析失败，已备份为 {} 并使用默认配置",
                        backup.display()
                    ));
                }
            }
        }
        let store = Self {
            paths,
            inner: Mutex::new(value),
        };
        let _ = store.write(&store.snapshot());
        store
    }

    pub fn snapshot(&self) -> Value {
        self.inner
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .clone()
    }

    /// 整体替换（同样与默认值合并，避免前端漏字段）
    pub fn replace(&self, incoming: Value) -> AppResult<Value> {
        if !incoming.is_object() {
            return Err(AppError::invalid("配置必须是一个 JSON 对象"));
        }
        let mut next = default_settings();
        merge(&mut next, &incoming);
        *self.inner.lock().unwrap_or_else(|err| err.into_inner()) = next.clone();
        self.write(&next)?;
        Ok(next)
    }

    fn write(&self, value: &Value) -> AppResult<()> {
        let file = self.paths.settings_file();
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent)?;
        }
        let text = serde_json::to_string_pretty(value)?;
        // 先写临时文件再改名：中途断电不会留下半截 JSON
        let temp = file.with_extension("json.tmp");
        fs::write(&temp, text)?;
        fs::rename(&temp, &file)?;
        Ok(())
    }
}

/// 从配置里取某个字符串路径：`models.hand`
pub fn cfg_str<'a>(value: &'a Value, pointer: &str) -> &'a str {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
}

/// 是否已完成配置：至少激活了手部关键点模型
pub fn is_configured(value: &Value) -> bool {
    !cfg_str(value, "/models/hand").is_empty()
}
