//! 全局键鼠钩子（Windows 用 Win32 低级钩子，macOS 用 CoreGraphics CGEventTap）：**只在录制期间安装，停止即卸载**。
//!
//! 不用 `rdev::listen` 的原因：它没有停止接口，装一次就永久挂着 WH_KEYBOARD_LL / WH_MOUSE_LL。
//! 低级钩子挂上之后，系统里每一次鼠标、键盘事件都要等我们进程的钩子线程回调完才继续，
//! 只要进程有一点负载（识别、模型加载、WebView 渲染…），整机的鼠标键盘都会跟着发涩。
//! 录制是低频操作，用完就卸，平时系统输入不经过我们。

use super::RawEvent;
use crate::features::macros::recorder;

#[cfg(windows)]
mod imp {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::mpsc;
    use std::sync::Mutex;
    use std::thread::JoinHandle;
    use std::time::Duration;
    use windows::Win32::Foundation::{HINSTANCE, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx,
        KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN, WM_KEYUP,
        WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEHWHEEL, WM_MOUSEMOVE,
        WM_MOUSEWHEEL, WM_QUIT, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    /// 钩子线程 id（0 = 没装钩子）
    static HOOK_THREAD: AtomicU32 = AtomicU32::new(0);
    static THREAD: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

    /// 虚拟键码 → `MacroStep.key` 里的名字（与历史宏兼容，沿用 rdev 那套命名）
    fn key_name(vk: u32) -> String {
        let name = match vk {
            0x08 => "Backspace",
            0x09 => "Tab",
            0x0D => "Return",
            0x10 => "ShiftLeft",
            0x11 => "ControlLeft",
            0x12 => "Alt",
            0x13 => "Pause",
            0x14 => "CapsLock",
            0x1B => "Escape",
            0x20 => "Space",
            0x21 => "PageUp",
            0x22 => "PageDown",
            0x23 => "End",
            0x24 => "Home",
            0x25 => "LeftArrow",
            0x26 => "UpArrow",
            0x27 => "RightArrow",
            0x28 => "DownArrow",
            0x2C => "PrintScreen",
            0x2D => "Insert",
            0x2E => "Delete",
            0x30..=0x39 => return format!("Num{}", vk - 0x30),
            0x41..=0x5A => return format!("Key{}", (vk as u8) as char),
            0x5B => "MetaLeft",
            0x5C => "MetaRight",
            0x60..=0x69 => return format!("Kp{}", vk - 0x60),
            0x70..=0x7B => return format!("F{}", vk - 0x6F),
            0x90 => "NumLock",
            0x91 => "ScrollLock",
            0xA0 => "ShiftLeft",
            0xA1 => "ShiftRight",
            0xA2 => "ControlLeft",
            0xA3 => "ControlRight",
            0xA4 => "Alt",
            0xA5 => "AltGr",
            0xBA => "SemiColon",
            0xBB => "Equal",
            0xBC => "Comma",
            0xBD => "Minus",
            0xBE => "Dot",
            0xBF => "Slash",
            0xC0 => "BackQuote",
            0xDB => "LeftBracket",
            0xDC => "BackSlash",
            0xDD => "RightBracket",
            0xDE => "Quote",
            // 生僻键：用虚拟键码兜底，回放时 enigo 直接按 VK 发送
            other => return format!("vk:{}", other),
        };
        name.to_string()
    }

    unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let info = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
            let msg = wparam.0 as u32;
            let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
            let up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
            if down || up {
                recorder().handle_event(RawEvent::Key {
                    name: key_name(info.vkCode),
                    down,
                });
            }
        }
        CallNextHookEx(None, code, wparam, lparam)
    }

    unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
            let msg = wparam.0 as u32;
            match msg {
                WM_MOUSEMOVE => recorder().handle_event(RawEvent::Move {
                    x: info.pt.x,
                    y: info.pt.y,
                }),
                WM_LBUTTONDOWN => recorder().handle_event(RawEvent::Button {
                    button: "left",
                    down: true,
                }),
                WM_LBUTTONUP => recorder().handle_event(RawEvent::Button {
                    button: "left",
                    down: false,
                }),
                WM_RBUTTONDOWN => recorder().handle_event(RawEvent::Button {
                    button: "right",
                    down: true,
                }),
                WM_RBUTTONUP => recorder().handle_event(RawEvent::Button {
                    button: "right",
                    down: false,
                }),
                WM_MBUTTONDOWN => recorder().handle_event(RawEvent::Button {
                    button: "middle",
                    down: true,
                }),
                WM_MBUTTONUP => recorder().handle_event(RawEvent::Button {
                    button: "middle",
                    down: false,
                }),
                WM_MOUSEWHEEL => {
                    let delta = ((info.mouseData >> 16) as i16) as i32;
                    if delta != 0 {
                        recorder().handle_event(RawEvent::Wheel {
                            dx: 0,
                            dy: round_wheel(delta),
                        });
                    }
                }
                WM_MOUSEHWHEEL => {
                    let delta = ((info.mouseData >> 16) as i16) as i32;
                    if delta != 0 {
                        recorder().handle_event(RawEvent::Wheel {
                            dx: round_wheel(delta),
                            dy: 0,
                        });
                    }
                }
                _ => {}
            }
        }
        CallNextHookEx(None, code, wparam, lparam)
    }

    /// 滚轮原始增量（120 = 一格）→ 格数；触摸板的小增量也保证至少 1
    fn round_wheel(delta: i32) -> i32 {
        let steps = delta / 120;
        if steps == 0 {
            delta.signum()
        } else {
            steps
        }
    }

    fn hook_thread(ready_tx: mpsc::Sender<Result<(), String>>) {
        let tid = unsafe { GetCurrentThreadId() };
        HOOK_THREAD.store(tid, Ordering::SeqCst);
        unsafe {
            let module = GetModuleHandleW(None)
                .ok()
                .map(|handle| HINSTANCE(handle.0));
            let keyboard = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), module, 0);
            let mouse = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), module, 0);
            let (keyboard, mouse) = match (keyboard, mouse) {
                (Ok(keyboard), Ok(mouse)) => (keyboard, mouse),
                (keyboard, mouse) => {
                    if let Ok(hook) = keyboard {
                        let _ = UnhookWindowsHookEx(hook);
                    }
                    if let Ok(hook) = mouse {
                        let _ = UnhookWindowsHookEx(hook);
                    }
                    HOOK_THREAD.store(0, Ordering::SeqCst);
                    let _ = ready_tx.send(Err("安装全局键鼠钩子失败（可能被安全软件拦截）".into()));
                    return;
                }
            };
            let _ = ready_tx.send(Ok(()));
            // 低级钩子要求所在线程有消息循环；收到 WM_QUIT（来自 uninstall）就退出
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
            let _ = UnhookWindowsHookEx(keyboard);
            let _ = UnhookWindowsHookEx(mouse);
        }
        // 只清自己的 id：F10 停录后马上又开始新一轮录制时，可能已经有新的钩子线程了
        let _ = HOOK_THREAD.compare_exchange(tid, 0, Ordering::SeqCst, Ordering::SeqCst);
    }

    pub fn install() -> Result<(), String> {
        let mut guard = THREAD.lock().unwrap_or_else(|err| err.into_inner());
        if HOOK_THREAD.load(Ordering::SeqCst) != 0 {
            return Ok(());
        }
        if let Some(old) = guard.take() {
            let _ = old.join();
        }
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        let handle = std::thread::Builder::new()
            .name("handsmai-macro-hook".into())
            .spawn(move || hook_thread(ready_tx))
            .map_err(|err| format!("启动钩子线程失败：{}", err))?;
        match ready_rx.recv_timeout(Duration::from_secs(2)) {
            Ok(Ok(())) => {
                *guard = Some(handle);
                Ok(())
            }
            Ok(Err(err)) => {
                let _ = handle.join();
                Err(err)
            }
            Err(_) => {
                let _ = handle.join();
                Err("安装全局键鼠钩子超时".into())
            }
        }
    }

    pub fn uninstall() {
        let tid = HOOK_THREAD.swap(0, Ordering::SeqCst);
        if tid != 0 {
            let _ = unsafe { PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0)) };
        }
        let current = unsafe { GetCurrentThreadId() };
        let handle = THREAD.lock().unwrap_or_else(|err| err.into_inner()).take();
        if let Some(handle) = handle {
            // 在钩子线程里（按 F10 停止录制）不能 join 自己，回调返回后线程会自己退出
            if current != tid {
                let _ = handle.join();
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use core_foundation::runloop::{kCFRunLoopCommonModes, CFRunLoop};
    use core_graphics::event::{
        CGEvent, CGEventFlags, CGEventTap, CGEventTapLocation, CGEventTapOptions,
        CGEventTapPlacement, CGEventType, CallbackResult, EventField,
    };
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;
    use std::sync::Mutex;
    use std::thread::{JoinHandle, ThreadId};

    static RUN_LOOP: Mutex<Option<CFRunLoop>> = Mutex::new(None);
    static THREAD: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);
    static THREAD_ID: Mutex<Option<ThreadId>> = Mutex::new(None);
    static INSTALLED: AtomicBool = AtomicBool::new(false);

    /// macOS 虚拟键码 → `MacroStep.key` 里的名字（与 Windows 侧保持同一套命名）
    fn key_name(code: u16) -> String {
        let name = match code {
            0x00 => "KeyA".to_string(),
            0x01 => "KeyS".to_string(),
            0x02 => "KeyD".to_string(),
            0x03 => "KeyF".to_string(),
            0x04 => "KeyH".to_string(),
            0x05 => "KeyG".to_string(),
            0x06 => "KeyZ".to_string(),
            0x07 => "KeyX".to_string(),
            0x08 => "KeyC".to_string(),
            0x09 => "KeyV".to_string(),
            0x0B => "KeyB".to_string(),
            0x0C => "KeyQ".to_string(),
            0x0D => "KeyW".to_string(),
            0x0E => "KeyE".to_string(),
            0x0F => "KeyR".to_string(),
            0x10 => "KeyY".to_string(),
            0x11 => "KeyT".to_string(),
            0x12 => "Num1".to_string(),
            0x13 => "Num2".to_string(),
            0x14 => "Num3".to_string(),
            0x15 => "Num4".to_string(),
            0x16 => "Num6".to_string(),
            0x17 => "Num5".to_string(),
            0x18 => "Equal".to_string(),
            0x19 => "Num9".to_string(),
            0x1A => "Num7".to_string(),
            0x1B => "Minus".to_string(),
            0x1C => "Num8".to_string(),
            0x1D => "Num0".to_string(),
            0x1E => "RightBracket".to_string(),
            0x1F => "KeyO".to_string(),
            0x20 => "KeyU".to_string(),
            0x21 => "LeftBracket".to_string(),
            0x22 => "KeyI".to_string(),
            0x23 => "KeyP".to_string(),
            0x25 => "KeyL".to_string(),
            0x26 => "KeyJ".to_string(),
            0x27 => "Quote".to_string(),
            0x28 => "KeyK".to_string(),
            0x29 => "SemiColon".to_string(),
            0x2A => "BackSlash".to_string(),
            0x2B => "Comma".to_string(),
            0x2C => "Slash".to_string(),
            0x2D => "KeyN".to_string(),
            0x2E => "KeyM".to_string(),
            0x2F => "Dot".to_string(),
            0x30 => "Tab".to_string(),
            0x31 => "Space".to_string(),
            0x32 => "BackQuote".to_string(),
            0x33 => "Backspace".to_string(),
            0x35 => "Escape".to_string(),
            0x24 => "Return".to_string(),
            0x4C => "Return".to_string(),
            0x41 => "Kp.".to_string(),
            0x43 => "Kp+".to_string(),
            0x4B => "Kp/".to_string(),
            0x4E => "Kp-".to_string(),
            0x52 => "Kp0".to_string(),
            0x53 => "Kp1".to_string(),
            0x54 => "Kp2".to_string(),
            0x55 => "Kp3".to_string(),
            0x56 => "Kp4".to_string(),
            0x57 => "Kp5".to_string(),
            0x58 => "Kp6".to_string(),
            0x59 => "Kp7".to_string(),
            0x5B => "Kp8".to_string(),
            0x5C => "Kp9".to_string(),
            0x60 => "F5".to_string(),
            0x61 => "F6".to_string(),
            0x62 => "F7".to_string(),
            0x63 => "F3".to_string(),
            0x64 => "F8".to_string(),
            0x65 => "F9".to_string(),
            0x67 => "F11".to_string(),
            0x6D => "F10".to_string(),
            0x6F => "F12".to_string(),
            0x73 => "Home".to_string(),
            0x74 => "PageUp".to_string(),
            0x75 => "Delete".to_string(),
            0x76 => "F4".to_string(),
            0x77 => "End".to_string(),
            0x78 => "F2".to_string(),
            0x79 => "PageDown".to_string(),
            0x7A => "F1".to_string(),
            0x7B => "LeftArrow".to_string(),
            0x7C => "RightArrow".to_string(),
            0x7D => "DownArrow".to_string(),
            0x7E => "UpArrow".to_string(),
            0x48 => "VolumeUp".to_string(),
            0x49 => "VolumeDown".to_string(),
            0x4A => "VolumeMute".to_string(),
            // 生僻键：用 macOS 虚拟键码兜底（enigo 的 Key::Other 在 macOS 上就是键码）
            other => format!("vk:{}", other),
        };
        name
    }

    /// 修饰键（FlagsChanged）→ (录下来的名字, 对应 flag)
    fn modifier_of(code: u16) -> Option<(&'static str, CGEventFlags)> {
        match code {
            0x36 => Some(("MetaRight", CGEventFlags::CGEventFlagCommand)),
            0x37 => Some(("MetaLeft", CGEventFlags::CGEventFlagCommand)),
            0x38 => Some(("ShiftLeft", CGEventFlags::CGEventFlagShift)),
            0x39 => Some(("CapsLock", CGEventFlags::CGEventFlagAlphaShift)),
            0x3A => Some(("Alt", CGEventFlags::CGEventFlagAlternate)),
            0x3B => Some(("ControlLeft", CGEventFlags::CGEventFlagControl)),
            0x3C => Some(("ShiftRight", CGEventFlags::CGEventFlagShift)),
            0x3D => Some(("AltGr", CGEventFlags::CGEventFlagAlternate)),
            0x3E => Some(("ControlRight", CGEventFlags::CGEventFlagControl)),
            _ => None,
        }
    }

    fn point_to_pixels(event: &CGEvent) -> (i32, i32) {
        let location = event.location();
        let scale = crate::features::capture::screen_scale();
        (
            (location.x * scale).round() as i32,
            (location.y * scale).round() as i32,
        )
    }

    fn handle_event(kind: CGEventType, event: &CGEvent) {
        let rec = recorder();
        match kind {
            CGEventType::KeyDown | CGEventType::KeyUp => {
                let code = event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE) as u16;
                rec.handle_event(RawEvent::Key {
                    name: key_name(code),
                    down: matches!(kind, CGEventType::KeyDown),
                });
            }
            CGEventType::FlagsChanged => {
                let code = event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE) as u16;
                if let Some((name, flag)) = modifier_of(code) {
                    let down = event.get_flags().contains(flag);
                    rec.handle_event(RawEvent::Key {
                        name: name.to_string(),
                        down,
                    });
                }
            }
            CGEventType::MouseMoved
            | CGEventType::LeftMouseDragged
            | CGEventType::RightMouseDragged
            | CGEventType::OtherMouseDragged => {
                let (x, y) = point_to_pixels(event);
                rec.handle_event(RawEvent::Move { x, y });
            }
            CGEventType::LeftMouseDown | CGEventType::LeftMouseUp => {
                rec.handle_event(RawEvent::Button {
                    button: "left",
                    down: matches!(kind, CGEventType::LeftMouseDown),
                });
            }
            CGEventType::RightMouseDown | CGEventType::RightMouseUp => {
                rec.handle_event(RawEvent::Button {
                    button: "right",
                    down: matches!(kind, CGEventType::RightMouseDown),
                });
            }
            CGEventType::OtherMouseDown | CGEventType::OtherMouseUp => {
                let number = event.get_integer_value_field(EventField::MOUSE_EVENT_BUTTON_NUMBER);
                if number == 2 {
                    rec.handle_event(RawEvent::Button {
                        button: "middle",
                        down: matches!(kind, CGEventType::OtherMouseDown),
                    });
                }
            }
            CGEventType::ScrollWheel => {
                let dy = event
                    .get_integer_value_field(EventField::SCROLL_WHEEL_EVENT_POINT_DELTA_AXIS_1)
                    as i32;
                let dx = event
                    .get_integer_value_field(EventField::SCROLL_WHEEL_EVENT_POINT_DELTA_AXIS_2)
                    as i32;
                if dx != 0 || dy != 0 {
                    rec.handle_event(RawEvent::Wheel { dx, dy });
                }
            }
            _ => {}
        }
    }

    fn hook_thread(ready_tx: mpsc::Sender<Result<(), String>>) {
        let events = vec![
            CGEventType::KeyDown,
            CGEventType::KeyUp,
            CGEventType::FlagsChanged,
            CGEventType::MouseMoved,
            CGEventType::LeftMouseDragged,
            CGEventType::RightMouseDragged,
            CGEventType::OtherMouseDragged,
            CGEventType::LeftMouseDown,
            CGEventType::LeftMouseUp,
            CGEventType::RightMouseDown,
            CGEventType::RightMouseUp,
            CGEventType::OtherMouseDown,
            CGEventType::OtherMouseUp,
            CGEventType::ScrollWheel,
        ];
        // ListenOnly：只旁听，不拦截系统正常键鼠；回调里必须快进快出
        let tap = CGEventTap::new(
            CGEventTapLocation::HID,
            CGEventTapPlacement::HeadInsertEventTap,
            CGEventTapOptions::ListenOnly,
            events,
            |_proxy, kind, event| {
                handle_event(kind, event);
                CallbackResult::Keep
            },
        );
        let tap = match tap {
            Ok(tap) => tap,
            Err(()) => {
                let _ = ready_tx.send(Err(
                    "安装全局键鼠监听失败：请在「系统设置 → 隐私与安全性 → 辅助功能」里允许 HandsMai"
                        .into(),
                ));
                return;
            }
        };
        let source = match tap.mach_port().create_runloop_source(0) {
            Ok(source) => source,
            Err(()) => {
                let _ = ready_tx.send(Err("创建键鼠监听事件源失败".into()));
                return;
            }
        };
        let run_loop = CFRunLoop::get_current();
        run_loop.add_source(&source, unsafe { kCFRunLoopCommonModes });
        tap.enable();
        *RUN_LOOP.lock().unwrap_or_else(|err| err.into_inner()) = Some(run_loop);
        *THREAD_ID.lock().unwrap_or_else(|err| err.into_inner()) =
            Some(std::thread::current().id());
        INSTALLED.store(true, Ordering::SeqCst);
        let _ = ready_tx.send(Ok(()));
        CFRunLoop::run_current();
        INSTALLED.store(false, Ordering::SeqCst);
        *RUN_LOOP.lock().unwrap_or_else(|err| err.into_inner()) = None;
        // tap / source 在这里析构，事件监听随之注销
    }

    pub fn install() -> Result<(), String> {
        let mut guard = THREAD.lock().unwrap_or_else(|err| err.into_inner());
        if INSTALLED.load(Ordering::SeqCst) {
            return Ok(());
        }
        if let Some(old) = guard.take() {
            let _ = old.join();
        }
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        let handle = std::thread::Builder::new()
            .name("handsmai-macro-hook".into())
            .spawn(move || hook_thread(ready_tx))
            .map_err(|err| format!("启动钩子线程失败：{}", err))?;
        match ready_rx.recv_timeout(std::time::Duration::from_secs(2)) {
            Ok(Ok(())) => {
                *guard = Some(handle);
                Ok(())
            }
            Ok(Err(err)) => {
                let _ = handle.join();
                Err(err)
            }
            Err(_) => {
                let _ = handle.join();
                Err("安装全局键鼠监听超时".into())
            }
        }
    }

    pub fn uninstall() {
        if let Some(run_loop) = RUN_LOOP
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .take()
        {
            run_loop.stop();
        }
        let hook_tid = THREAD_ID
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .take();
        let handle = THREAD.lock().unwrap_or_else(|err| err.into_inner()).take();
        if let Some(handle) = handle {
            // 在钩子线程里（按 F10 停止录制）不能 join 自己
            if hook_tid != Some(std::thread::current().id()) {
                let _ = handle.join();
            }
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    pub fn install() -> Result<(), String> {
        Err("全局键鼠录制暂不支持当前系统".into())
    }

    pub fn uninstall() {}
}

pub use imp::{install, uninstall};
