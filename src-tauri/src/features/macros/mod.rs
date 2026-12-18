//! **操作录制**：Win32 全局键鼠低级钩子（`hook.rs`）实录步骤，回放走统一输入层（`enigo`）。
//!
//! ## 录到什么
//! | 步骤 | 字段 | 说明 |
//! | --- | --- | --- |
//! | `key` | `key` `down` | 键盘按下 / 抬起（`KeyA`、`ControlLeft`、`Return`…；生僻键是 `vk:<虚拟键码>`） |
//! | `button` | `button` `down` | 鼠标按下 / 抬起（`left` / `right` / `middle`） |
//! | `move` | `x` `y` | 鼠标移动（绝对屏幕坐标，按 25ms / 4px 节流，不记每一像素） |
//! | `wheel` | `dx` `dy` | 滚轮（格数） |
//! | `wait` | `delayMs` | 纯等待（界面里可手动插入） |
//! | `text` | `text` | 直接打一段文字（界面里可手动插入） |
//!
//! 每条都带 `delayMs` = 距上一步的等待，回放按它 sleep。
//!
//! ## 停止键
//! 录制中按 **F10** 停止（不会把 F10 自己记进步骤），同时发 `hm://macro-record-stopped`
//! 事件；界面上也有「停止录制」按钮。
//!
//! ## 钩子只在录制期间安装
//! 低级钩子挂着的时候，整机每一次键鼠输入都要经过我们的钩子线程；不用时必须卸掉
//! （见 `hook.rs` 顶部说明）。

mod hook;

use crate::features::input;
use crate::infra::errors::{AppError, AppResult};
use enigo::{Direction, Key, Keyboard};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// 录制停止时推给前端的事件
pub const STOPPED_EVENT: &str = "hm://macro-record-stopped";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum MacroStep {
    Key {
        key: String,
        down: bool,
        delay_ms: u64,
    },
    Button {
        button: String,
        down: bool,
        delay_ms: u64,
    },
    Move {
        x: i32,
        y: i32,
        delay_ms: u64,
    },
    Wheel {
        dx: i32,
        dy: i32,
        delay_ms: u64,
    },
    Text {
        text: String,
        delay_ms: u64,
    },
    Wait {
        delay_ms: u64,
    },
}

impl MacroStep {
    pub fn delay_ms(&self) -> u64 {
        match self {
            MacroStep::Key { delay_ms, .. }
            | MacroStep::Button { delay_ms, .. }
            | MacroStep::Move { delay_ms, .. }
            | MacroStep::Wheel { delay_ms, .. }
            | MacroStep::Text { delay_ms, .. }
            | MacroStep::Wait { delay_ms } => *delay_ms,
        }
    }
}

/// 钩子线程送进来的原始事件（键名已翻译好）
pub(crate) enum RawEvent {
    Key { name: String, down: bool },
    Button { button: &'static str, down: bool },
    Move { x: i32, y: i32 },
    Wheel { dx: i32, dy: i32 },
}

pub struct MacroRecorder {
    active: AtomicBool,
    steps: Mutex<Vec<MacroStep>>,
    last_time: Mutex<Instant>,
    last_move: Mutex<(Instant, i32, i32)>,
    app: Mutex<Option<tauri::AppHandle>>,
}

static RECORDER: OnceLock<Arc<MacroRecorder>> = OnceLock::new();

pub fn recorder() -> Arc<MacroRecorder> {
    RECORDER
        .get_or_init(|| {
            Arc::new(MacroRecorder {
                active: AtomicBool::new(false),
                steps: Mutex::new(Vec::new()),
                last_time: Mutex::new(Instant::now()),
                last_move: Mutex::new((Instant::now() - Duration::from_secs(1), 0, 0)),
                app: Mutex::new(None),
            })
        })
        .clone()
}

impl MacroRecorder {
    pub fn attach_app(&self, app: tauri::AppHandle) {
        *self.app.lock().unwrap_or_else(|err| err.into_inner()) = Some(app);
    }

    pub fn is_recording(&self) -> bool {
        self.active.load(Ordering::SeqCst)
    }

    /// 开始录制：清空上一次的步骤、安装钩子（已装则复用）
    pub fn start(&self) -> AppResult<()> {
        {
            let mut steps = self.steps.lock().unwrap_or_else(|err| err.into_inner());
            steps.clear();
        }
        *self.last_time.lock().unwrap_or_else(|err| err.into_inner()) = Instant::now();
        *self.last_move.lock().unwrap_or_else(|err| err.into_inner()) =
            (Instant::now() - Duration::from_secs(1), 0, 0);
        hook::install().map_err(AppError::other)?;
        self.active.store(true, Ordering::SeqCst);
        Ok(())
    }

    /// 停止录制、卸载钩子并返回步骤
    pub fn stop(&self) -> Vec<MacroStep> {
        self.active.store(false, Ordering::SeqCst);
        hook::uninstall();
        self.snapshot()
    }

    /// 取当前步骤（录制中也能看）
    pub fn snapshot(&self) -> Vec<MacroStep> {
        self.steps
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .clone()
    }

    fn take_delay(&self) -> u64 {
        let now = Instant::now();
        let mut last = self.last_time.lock().unwrap_or_else(|err| err.into_inner());
        let delay = now.saturating_duration_since(*last).as_millis().min(10_000) as u64;
        *last = now;
        delay
    }

    fn push(&self, step: MacroStep) {
        let mut steps = self.steps.lock().unwrap_or_else(|err| err.into_inner());
        // 防止用户录太久把内存撑爆（约 20 分钟的高频操作）
        if steps.len() < 20_000 {
            steps.push(step);
        }
    }

    /// 钩子回调入口（在钩子线程里执行，必须快进快出）
    pub(crate) fn handle_event(&self, event: RawEvent) {
        if !self.active.load(Ordering::SeqCst) {
            return;
        }
        match event {
            RawEvent::Key { name, down } => {
                if name == "F10" {
                    if down {
                        // F10 = 停止键，不记进步骤；uninstall 在钩子线程里不会 join 自己。
                        // 事件不能在钩子回调里直接 emit（eval 会等主线程，期间整机键盘都跟着卡），
                        // 另起线程去通知前端。
                        let steps = self.stop();
                        let app = self
                            .app
                            .lock()
                            .unwrap_or_else(|err| err.into_inner())
                            .clone();
                        std::thread::spawn(move || {
                            if let Some(app) = app {
                                use tauri::Emitter;
                                let _ = app.emit(STOPPED_EVENT, &steps);
                            }
                        });
                    }
                    return;
                }
                let delay = self.take_delay();
                self.push(MacroStep::Key {
                    key: name,
                    down,
                    delay_ms: delay,
                });
            }
            RawEvent::Button { button, down } => {
                let delay = self.take_delay();
                self.push(MacroStep::Button {
                    button: button.to_string(),
                    down,
                    delay_ms: delay,
                });
            }
            RawEvent::Move { x, y } => {
                let mut last = self.last_move.lock().unwrap_or_else(|err| err.into_inner());
                let now = Instant::now();
                // 节流：25ms 内或位移不到 4px 的移动不记
                if now.duration_since(last.0) < Duration::from_millis(25)
                    || ((x - last.1) as f64).powi(2) + ((y - last.2) as f64).powi(2) < 16.0
                {
                    return;
                }
                *last = (now, x, y);
                drop(last);
                let delay = self.take_delay();
                self.push(MacroStep::Move {
                    x,
                    y,
                    delay_ms: delay,
                });
            }
            RawEvent::Wheel { dx, dy } => {
                let delay = self.take_delay();
                self.push(MacroStep::Wheel {
                    dx,
                    dy,
                    delay_ms: delay,
                });
            }
        }
    }
}

/// 回放一组步骤（阻塞当前线程；由命令层丢到后台线程里跑）
pub fn playback(steps: &[MacroStep]) -> AppResult<()> {
    for step in steps {
        let delay = step.delay_ms().min(60_000);
        if delay > 0 {
            std::thread::sleep(Duration::from_millis(delay));
        }
        match step {
            MacroStep::Key { key, down, .. } => {
                let Some(key) = key_name_to_enigo(key) else {
                    continue;
                };
                let direction = if *down {
                    Direction::Press
                } else {
                    Direction::Release
                };
                input::with_enigo(|enigo| {
                    enigo
                        .key(key, direction)
                        .map_err(|err| AppError::other(format!("回放按键失败：{}", err)))
                })?;
            }
            MacroStep::Button { button, down, .. } => {
                input::mouse_button(button, if *down { "down" } else { "up" })?;
            }
            MacroStep::Move { x, y, .. } => {
                input::move_mouse(*x, *y)?;
            }
            MacroStep::Wheel { dx, dy, .. } => {
                input::scroll(*dx, *dy)?;
            }
            MacroStep::Text { text, .. } => {
                input::type_text(text)?;
            }
            MacroStep::Wait { .. } => {}
        }
    }
    Ok(())
}

/// 录下来的键名 → enigo 按键（`KeyA`、`ControlLeft`、`Return`、`vk:<虚拟键码>`）
fn key_name_to_enigo(name: &str) -> Option<Key> {
    let key = match name {
        "ControlLeft" | "ControlRight" => Key::Control,
        "ShiftLeft" | "ShiftRight" => Key::Shift,
        "Alt" | "AltGr" => Key::Alt,
        "MetaLeft" | "MetaRight" => Key::Meta,
        "Return" => Key::Return,
        "Escape" => Key::Escape,
        "Backspace" => Key::Backspace,
        "Tab" => Key::Tab,
        "Space" => Key::Space,
        "Delete" => Key::Delete,
        "Insert" => {
            // enigo 在 macOS 上不提供 Key::Insert；Mac 键盘 Insert 位置就是 Help（fn 键区）
            #[cfg(target_os = "macos")]
            {
                Key::Help
            }
            #[cfg(not(target_os = "macos"))]
            {
                Key::Insert
            }
        }
        "Home" => Key::Home,
        "End" => Key::End,
        "PageUp" => Key::PageUp,
        "PageDown" => Key::PageDown,
        "UpArrow" => Key::UpArrow,
        "DownArrow" => Key::DownArrow,
        "LeftArrow" => Key::LeftArrow,
        "RightArrow" => Key::RightArrow,
        "CapsLock" => Key::CapsLock,
        "F1" => Key::F1,
        "F2" => Key::F2,
        "F3" => Key::F3,
        "F4" => Key::F4,
        "F5" => Key::F5,
        "F6" => Key::F6,
        "F7" => Key::F7,
        "F8" => Key::F8,
        "F9" => Key::F9,
        "F11" => Key::F11,
        "F12" => Key::F12,
        "Minus" => Key::Unicode('-'),
        "Equal" => Key::Unicode('='),
        "LeftBracket" => Key::Unicode('['),
        "RightBracket" => Key::Unicode(']'),
        "BackSlash" => Key::Unicode('\\'),
        "SemiColon" => Key::Unicode(';'),
        "Quote" => Key::Unicode('\''),
        "BackQuote" => Key::Unicode('`'),
        "Comma" => Key::Unicode(','),
        "Dot" => Key::Unicode('.'),
        "Slash" => Key::Unicode('/'),
        _ => {
            if let Some(letter) = name.strip_prefix("Key") {
                let ch = letter.chars().next()?;
                Key::Unicode(ch.to_ascii_lowercase())
            } else if let Some(digit) = name.strip_prefix("Num") {
                let ch = digit.chars().next()?;
                Key::Unicode(ch)
            } else if let Some(digit) = name.strip_prefix("Kp") {
                let ch = digit.chars().next()?;
                Key::Unicode(ch)
            } else if let Some(code) = name.strip_prefix("vk:") {
                Key::Other(code.parse::<u32>().ok()?)
            } else {
                return None;
            }
        }
    };
    Some(key)
}
