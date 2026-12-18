//! **输入注入**：手势与语音通过 `enigo` 驱动鼠标键盘。
//!
//! ## 光标移动不走 `Enigo`
//! 手势移动光标每帧都要调一次；`Enigo::new` 每次都要初始化平台输入环境，
//! 逐帧现建既浪费又占主线程。光标绝对定位：
//! - Windows：`SetCursorPos` / `GetCursorPos`；
//! - macOS：`CGWarpMouseCursorPosition` / 查当前光标位置后按主屏缩放换算。
//! 点击、滚轮、键盘、文字这些低频操作才现建 `Enigo`。
//!
//! ## 坐标口径
//! 一律是**虚拟屏幕物理像素**（与抓屏、`cursor_position` 同一套），
//! 前端用 `screen_info` 拿虚拟屏幕范围再做映射；macOS 上在进出本模块时按
//! 主屏缩放换算成 CoreGraphics 逻辑点（`capture::screen_scale`）。

use crate::infra::errors::{AppError, AppResult};
#[cfg(not(target_os = "macos"))]
use enigo::Button;
use enigo::{Axis, Direction, Enigo, Key, Keyboard, Mouse, Settings};

thread_local! {
    /// 每个工作线程复用一个 `Enigo`：构造时要初始化平台输入环境（Windows 上是 COM），
    /// 点击 / 滚动 / 缩放 / 按键每次都现建实例会明显拖慢动作执行。
    static ENIGO: std::cell::RefCell<Option<Enigo>> = std::cell::RefCell::new(None);
}

/// 借出本线程的 `Enigo`（首次用到时才构造）
pub(crate) fn with_enigo<T>(run: impl FnOnce(&mut Enigo) -> AppResult<T>) -> AppResult<T> {
    ENIGO.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.is_none() {
            *slot = Some(
                Enigo::new(&Settings::default())
                    .map_err(|err| AppError::other(format!("初始化输入器失败：{}", err)))?,
            );
        }
        match slot.as_mut() {
            Some(enigo) => run(enigo),
            None => Err(AppError::other("初始化输入器失败")),
        }
    })
}

fn wrap(result: enigo::InputResult<()>) -> AppResult<()> {
    result.map_err(|err| AppError::other(format!("模拟输入失败：{}", err)))
}

/// 当前鼠标位置（屏幕物理像素）
pub fn cursor_position() -> AppResult<(i32, i32)> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::POINT;
        use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
        let mut point = POINT::default();
        unsafe {
            GetCursorPos(&mut point)
                .map_err(|err| AppError::other(format!("读取鼠标位置失败：{}", err)))?;
        }
        return Ok((point.x, point.y));
    }
    #[cfg(target_os = "macos")]
    {
        use core_graphics::event::CGEvent;
        use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
        let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
            .map_err(|_| AppError::other("读取鼠标位置失败（创建事件源失败）"))?;
        let event = CGEvent::new(source)
            .map_err(|_| AppError::other("读取鼠标位置失败（创建事件失败）"))?;
        let point = event.location();
        let scale = crate::features::capture::screen_scale();
        return Ok((
            (point.x * scale).round() as i32,
            (point.y * scale).round() as i32,
        ));
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        with_enigo(|enigo| {
            enigo
                .location()
                .map_err(|err| AppError::other(format!("读取鼠标位置失败：{}", err)))
        })
    }
}

/// 鼠标移到绝对坐标
pub fn move_mouse(x: i32, y: i32) -> AppResult<()> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::SetCursorPos;
        unsafe {
            SetCursorPos(x, y).map_err(|err| AppError::other(format!("移动鼠标失败：{}", err)))?;
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        use core_graphics::display::CGDisplay;
        use core_graphics::geometry::CGPoint;
        let scale = crate::features::capture::screen_scale();
        let point = CGPoint::new((x as f64 / scale).round(), (y as f64 / scale).round());
        CGDisplay::warp_mouse_cursor_position(point)
            .map_err(|err| AppError::other(format!("移动鼠标失败：{}", err)))?;
        return Ok(());
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        with_enigo(|enigo| wrap(enigo.move_mouse(x, y, enigo::Coordinate::Abs)))
    }
}

/// 鼠标按键：`left` / `right` / `middle`；`action` = `click` / `down` / `up`
pub fn mouse_button(button: &str, action: &str) -> AppResult<()> {
    let name = match button {
        "right" => "right",
        "middle" => "middle",
        "left" | "" => "left",
        other => return Err(AppError::invalid(format!("不认识的鼠标键：{}", other))),
    };
    let direction = match action {
        "down" => Direction::Press,
        "up" => Direction::Release,
        "click" | "" => Direction::Click,
        other => return Err(AppError::invalid(format!("不认识的按键动作：{}", other))),
    };
    #[cfg(target_os = "macos")]
    {
        return macos_mouse_button(name, direction);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let button = match name {
            "right" => Button::Right,
            "middle" => Button::Middle,
            _ => Button::Left,
        };
        with_enigo(|enigo| wrap(enigo.button(button, direction)))
    }
}

/// macOS：直接用 CoreGraphics 发鼠标按键事件
///
/// 不用 enigo 的 `button()`：它用 `NSEvent::mouseLocation` 与 `CGDisplayPixelsHigh`
/// 拼坐标，Retina 屏上 Y 会错位；这里从当前 CGEvent 取真实逻辑点坐标，并自带连击计数。
#[cfg(target_os = "macos")]
fn macos_mouse_button(name: &str, direction: Direction) -> AppResult<()> {
    use core_graphics::event::{
        CGEvent, CGEventTapLocation, CGEventType, CGMouseButton, EventField,
    };
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    static LAST_CLICK: Mutex<Option<(String, Instant, i64)>> = Mutex::new(None);

    let (down_type, up_type, cg_button, number) = match name {
        "right" => (
            CGEventType::RightMouseDown,
            CGEventType::RightMouseUp,
            CGMouseButton::Right,
            None,
        ),
        "middle" => (
            CGEventType::OtherMouseDown,
            CGEventType::OtherMouseUp,
            CGMouseButton::Center,
            Some(2i64),
        ),
        _ => (
            CGEventType::LeftMouseDown,
            CGEventType::LeftMouseUp,
            CGMouseButton::Left,
            None,
        ),
    };

    let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .map_err(|_| AppError::other("创建鼠标事件源失败"))?;
    let probe = CGEvent::new(source.clone())
        .map_err(|_| AppError::other("读取鼠标位置失败（创建事件失败）"))?;
    let point = probe.location();

    let click_state = {
        let mut last = LAST_CLICK.lock().unwrap_or_else(|err| err.into_inner());
        if matches!(&direction, Direction::Release) {
            // 松开沿用按下时的连击序号（拖动时间可能超过双击间隔，不能重新计数）
            match last.as_ref() {
                Some((last_name, _, count)) if last_name == name => *count,
                _ => 1,
            }
        } else {
            let now = Instant::now();
            let next = match last.as_ref() {
                Some((last_name, at, count))
                    if last_name == name
                        && now.duration_since(*at) < Duration::from_millis(500) =>
                {
                    count + 1
                }
                _ => 1,
            };
            *last = Some((name.to_string(), now, next));
            next
        }
    };

    let send = |event_type: CGEventType| -> AppResult<()> {
        let event = CGEvent::new_mouse_event(source.clone(), event_type, point, cg_button)
            .map_err(|_| AppError::other("创建鼠标按键事件失败"))?;
        if let Some(number) = number {
            event.set_integer_value_field(EventField::MOUSE_EVENT_BUTTON_NUMBER, number);
        }
        event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, click_state);
        event.post(CGEventTapLocation::HID);
        Ok(())
    };

    match direction {
        Direction::Press => send(down_type)?,
        Direction::Release => send(up_type)?,
        Direction::Click => {
            send(down_type)?;
            send(up_type)?;
        }
    }
    Ok(())
}

/// 滚轮：`dy` 正 = 向上滚，`dx` 正 = 向右滚
pub fn scroll(dx: i32, dy: i32) -> AppResult<()> {
    with_enigo(|enigo| {
        if dy != 0 {
            wrap(enigo.scroll(dy, Axis::Vertical))?;
        }
        if dx != 0 {
            wrap(enigo.scroll(dx, Axis::Horizontal))?;
        }
        Ok(())
    })
}

/// Ctrl + 滚轮（缩放）：按住 Control 滚轮再松开
///
/// `dy` 正 = 放大（滚轮向上），负 = 缩小（滚轮向下）。
/// ⚠️ enigo 的 `scroll` 方向与我们相反（它正数 = 向下滚），所以这里取负号，
/// 否则张掌 / 攥拳的放大缩小会反过来。
pub fn scroll_zoom(dy: i32) -> AppResult<()> {
    if dy == 0 {
        return Ok(());
    }
    with_enigo(|enigo| {
        wrap(enigo.key(Key::Control, Direction::Press))?;
        let scrolled = wrap(enigo.scroll(-dy, Axis::Vertical));
        let released = wrap(enigo.key(Key::Control, Direction::Release));
        scrolled?;
        released?;
        Ok(())
    })
}

/// 键名 → enigo 按键
///
/// 支持的写法：`ctrl` / `shift` / `alt` / `meta`(win)、`enter`、`esc`、
/// `tab`、`space`、`backspace`、`delete`、方向键、`home` / `end` /
/// `pageup` / `pagedown`、`f1`..`f12`、单个字符、媒体键。
pub fn parse_key(name: &str) -> AppResult<Key> {
    let lower = name.trim().to_ascii_lowercase();
    let key = match lower.as_str() {
        "ctrl" | "control" | "lctrl" => Key::Control,
        "shift" => Key::Shift,
        "alt" | "option" => Key::Alt,
        "meta" | "win" | "super" | "cmd" | "command" => Key::Meta,
        "enter" | "return" => Key::Return,
        "esc" | "escape" => Key::Escape,
        "tab" => Key::Tab,
        "space" => Key::Space,
        "backspace" | "bksp" => Key::Backspace,
        "delete" | "del" => Key::Delete,
        "insert" | "ins" => {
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
        "up" | "uparrow" => Key::UpArrow,
        "down" | "downarrow" => Key::DownArrow,
        "left" | "leftarrow" => Key::LeftArrow,
        "right" | "rightarrow" => Key::RightArrow,
        "home" => Key::Home,
        "end" => Key::End,
        "pageup" | "pgup" => Key::PageUp,
        "pagedown" | "pgdn" => Key::PageDown,
        "capslock" => Key::CapsLock,
        // VK_SNAPSHOT（PrintScreen）：enigo 没有具名枚举，用虚拟键码
        "printscreen" | "prtsc" => Key::Other(0x2C),
        "playpause" | "play" => Key::MediaPlayPause,
        "next" | "nexttrack" => Key::Other(0xB0),
        "prev" | "prevtrack" => Key::Other(0xB1),
        "mute" => Key::VolumeMute,
        "volumeup" | "volup" => Key::VolumeUp,
        "volumedown" | "voldown" => Key::VolumeDown,
        _ => {
            if let Some(rest) = lower.strip_prefix('f') {
                if let Ok(index) = rest.parse::<u8>() {
                    match index {
                        1 => Key::F1,
                        2 => Key::F2,
                        3 => Key::F3,
                        4 => Key::F4,
                        5 => Key::F5,
                        6 => Key::F6,
                        7 => Key::F7,
                        8 => Key::F8,
                        9 => Key::F9,
                        10 => Key::F10,
                        11 => Key::F11,
                        12 => Key::F12,
                        _ => return Err(AppError::invalid(format!("不认识的按键：{}", name))),
                    }
                } else {
                    return Err(AppError::invalid(format!("不认识的按键：{}", name)));
                }
            } else if lower.chars().count() == 1 {
                Key::Unicode(lower.chars().next().unwrap())
            } else {
                return Err(AppError::invalid(format!("不认识的按键：{}", name)));
            }
        }
    };
    Ok(key)
}

/// 发送一个组合键：`"Ctrl+C"`、`"Alt+Tab"`、`"Enter"`、`"F5"`
pub fn key_chord(spec: &str) -> AppResult<()> {
    let parts: Vec<&str> = spec
        .split('+')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() {
        return Err(AppError::invalid("组合键是空的"));
    }
    let mut keys = Vec::with_capacity(parts.len());
    for part in &parts {
        keys.push(parse_key(part)?);
    }
    with_enigo(|enigo| {
        for key in &keys {
            wrap(enigo.key(*key, Direction::Press))?;
        }
        for key in keys.iter().rev() {
            wrap(enigo.key(*key, Direction::Release))?;
        }
        Ok(())
    })
}

/// 逐字符输入文字（中文走 `Key::Unicode`，不依赖输入法）
pub fn type_text(text: &str) -> AppResult<()> {
    if text.is_empty() {
        return Ok(());
    }
    with_enigo(|enigo| wrap(enigo.text(text)))
}

/// 写一段文本到系统剪贴板（语音识别兜底 / 界面右键复制）
pub fn clipboard_write(text: &str) -> AppResult<()> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|err| AppError::other(format!("打开剪贴板失败：{}", err)))?;
    clipboard
        .set_text(text.to_string())
        .map_err(|err| AppError::other(format!("写剪贴板失败：{}", err)))
}

/// 读系统剪贴板里的文本（界面右键粘贴用）
pub fn clipboard_read() -> AppResult<String> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|err| AppError::other(format!("打开剪贴板失败：{}", err)))?;
    match clipboard.get_text() {
        Ok(text) => Ok(text),
        Err(arboard::Error::ContentNotAvailable) => Ok(String::new()),
        Err(err) => Err(AppError::other(format!("读取剪贴板失败：{}", err))),
    }
}

/// 媒体键：`playpause` / `next` / `prev` / `mute` / `volumeup` / `volumedown`
pub fn media_key(name: &str) -> AppResult<()> {
    key_chord(name)
}
