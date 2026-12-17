//! 「动作」统一执行器：自定义手势、语音指令、按钮都存同一套动作 JSON。
//!
//! | `type` | 参数 | 行为 |
//! | --- | --- | --- |
//! | `launch` | `target` | 打开程序 / 文件 / 文件夹 / 网址（`cmd /C start`） |
//! | `keys` | `keys: string[]` | 依次发送组合键（`Ctrl+C`、`Alt+Tab`、`F5`） |
//! | `media` | `key` | 媒体键：`playpause` `next` `prev` `mute` `volumeup` `volumedown` |
//! | `macro` | `macroId` | 回放操作录制里的某个宏（后台线程，不卡界面） |
//! | `window` | `window` | 打开 HandsMai 自己的窗口：`main` / `settings` / `debug` |
//! | `shot` | 无 | 立刻开始一次区域截图（浮层里自己拉框） |
//! | `text` | `text` | 直接打一段文字 |
//! | `wait` | `ms` | 等待（只对连续动作有意义） |
//! | `none` | 无 | 什么都不做 |

use crate::features::{input, macros as macro_feature, shot, system};
use crate::infra::errors::{AppError, AppResult};
use crate::kernel::state::AppState;
use crate::kernel::window;
use serde_json::Value;
use std::sync::Arc;
use tauri::AppHandle;

fn as_str<'a>(action: &'a Value, key: &str) -> Option<&'a str> {
    action
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
}

/// 执行一个动作，返回一句给人看的结果（用于事件流 / 提示）
pub fn run_action(app: &AppHandle, state: &Arc<AppState>, action: &Value) -> AppResult<String> {
    let kind = as_str(action, "type").unwrap_or("none");
    match kind {
        "none" | "" => Ok(String::new()),
        "launch" => {
            let target =
                as_str(action, "target").ok_or_else(|| AppError::invalid("动作缺少 target"))?;
            system::open_target(target)?;
            Ok(format!("已打开 {}", target))
        }
        "keys" => {
            let keys: Vec<String> = match action.get("keys") {
                Some(Value::Array(items)) => items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect(),
                Some(Value::String(single)) => vec![single.clone()],
                _ => Vec::new(),
            };
            if keys.is_empty() {
                return Err(AppError::invalid("动作里没有组合键"));
            }
            for spec in &keys {
                input::key_chord(spec)?;
            }
            Ok(format!("已发送 {}", keys.join("、")))
        }
        "media" => {
            let key = as_str(action, "key").ok_or_else(|| AppError::invalid("动作缺少 key"))?;
            input::media_key(key)?;
            Ok(format!("已发送媒体键 {}", key))
        }
        "macro" => {
            let macro_id =
                as_str(action, "macroId").ok_or_else(|| AppError::invalid("动作缺少 macroId"))?;
            let config = state.config.snapshot();
            let macro_item = config
                .get("macros")
                .and_then(Value::as_array)
                .and_then(|items| {
                    items
                        .iter()
                        .find(|item| item.get("id").and_then(Value::as_str) == Some(macro_id))
                })
                .cloned()
                .ok_or_else(|| AppError::not_found("找不到要回放的宏（可能已被删除）"))?;
            let steps_json = macro_item
                .get("steps")
                .cloned()
                .unwrap_or(Value::Array(Vec::new()));
            let steps: Vec<macro_feature::MacroStep> = serde_json::from_value(steps_json)
                .map_err(|err| AppError::invalid(format!("宏的步骤格式不对：{}", err)))?;
            let name = macro_item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("未命名宏")
                .to_string();
            let play_name = name.clone();
            std::thread::Builder::new()
                .name("handsmai-macro-play".into())
                .spawn(move || {
                    if let Err(err) = macro_feature::playback(&steps) {
                        crate::log_line!("[macro] 回放「{}」失败：{}", play_name, err);
                    }
                })
                .map_err(|err| AppError::io("启动回放线程失败", err))?;
            Ok(format!("已回放宏「{}」", name))
        }
        "window" => {
            let target = as_str(action, "window").unwrap_or("settings");
            match target {
                "main" => window::open_main(app)?,
                "settings" => window::open_settings(app)?,
                "debug" => window::open_debug(app)?,
                other => return Err(AppError::invalid(format!("不认识的窗口：{}", other))),
            }
            Ok(format!("已打开窗口 {}", target))
        }
        "shot" => {
            shot::trigger(app, None)?;
            Ok("已开始截图".to_string())
        }
        "text" => {
            let text = as_str(action, "text").ok_or_else(|| AppError::invalid("动作缺少 text"))?;
            input::type_text(text)?;
            Ok(format!("已输入 {}", text))
        }
        "wait" => {
            let ms = action
                .get("ms")
                .and_then(Value::as_u64)
                .unwrap_or(0)
                .min(10_000);
            std::thread::sleep(std::time::Duration::from_millis(ms));
            Ok(String::new())
        }
        other => Err(AppError::invalid(format!("不认识的动作类型：{}", other))),
    }
}
