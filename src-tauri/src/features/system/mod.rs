//! **系统能力**：开机启动、打开目标、焦点判断、屏幕信息、程序信息。
//!
//! 这一层是「手势 / 语音指令」真正落地的手：打开程序、判断能不能自动输入、
//! 屏幕坐标换算都在这里。

use crate::infra::errors::{AppError, AppResult};
use serde::Serialize;
use std::path::PathBuf;

/// 程序信息（关于作者页）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub author: String,
    pub github: String,
    pub identifier: String,
    pub root: String,
    pub models_dir: String,
    pub shots_dir: String,
    pub log_dir: String,
    /// 运行平台：`windows` / `macos`（界面按它切换平台相关文案）
    pub platform: String,
}

/// 屏幕几何（光标映射 / 截图手势共用）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenInfo {
    /// 虚拟屏幕原点（物理像素，多显示器时可能为负）
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    /// 主屏缩放（逻辑像素 → 物理像素）
    pub scale: f64,
}

/// 本机硬件概况（硬件配置页「推荐设置」用）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareInfo {
    /// 逻辑处理器数
    pub cpu_cores: u32,
    /// 物理内存（MB）
    pub memory_mb: u64,
}

/// 读 CPU 核数与总内存
pub fn hardware_info() -> HardwareInfo {
    let cpu_cores = std::thread::available_parallelism()
        .map(|value| value.get() as u32)
        .unwrap_or(1);
    #[cfg(windows)]
    let memory_mb = {
        use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut status = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        if unsafe { GlobalMemoryStatusEx(&mut status) }.is_ok() {
            status.ullTotalPhys / (1024 * 1024)
        } else {
            0
        }
    };
    #[cfg(target_os = "macos")]
    let memory_mb = {
        let mut bytes: u64 = 0;
        let mut len = std::mem::size_of::<u64>();
        let ok = unsafe {
            libc::sysctlbyname(
                b"hw.memsize\0".as_ptr().cast(),
                (&mut bytes as *mut u64).cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        } == 0;
        if ok {
            bytes / (1024 * 1024)
        } else {
            0
        }
    };
    #[cfg(not(any(windows, target_os = "macos")))]
    let memory_mb = 0;
    HardwareInfo {
        cpu_cores,
        memory_mb,
    }
}

/// 当前前台焦点是否在「可以输入文字」的控件里
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFocus {
    pub focused: bool,
    pub caret: bool,
    pub title: String,
    pub class: String,
    /// 前台就是我们自己（HandsMai 窗口）时为 true —— 不往自己的窗口里打字
    pub own_window: bool,
}

pub fn app_info(paths: &crate::infra::paths::Paths) -> AppInfo {
    AppInfo {
        name: "HandsMai".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        author: "王小明".to_string(),
        github: "https://github.com/wangxm-spec/HandsMai".to_string(),
        identifier: "wang.xming.handsmai".to_string(),
        root: paths.root.to_string_lossy().into_owned(),
        models_dir: paths.models.to_string_lossy().into_owned(),
        shots_dir: paths.shots.to_string_lossy().into_owned(),
        log_dir: paths.log_app.to_string_lossy().into_owned(),
        platform: std::env::consts::OS.to_string(),
    }
}

/* ═══════════════════════ 开机启动（注册表 Run） ═══════════════════════ */

#[cfg(windows)]
const AUTOSTART_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const AUTOSTART_VALUE: &str = "HandsMai";

/// macOS 登录启动：`~/Library/LaunchAgents/wang.xming.handsmai.plist`
#[cfg(target_os = "macos")]
fn macos_launch_agent_file() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| {
        PathBuf::from(home)
            .join("Library")
            .join("LaunchAgents")
            .join("wang.xming.handsmai.plist")
    })
}

#[cfg(target_os = "macos")]
fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// 写 / 删 HKCU 的 Run 项（Windows）或 LaunchAgent plist（macOS），都不需要管理员权限
pub fn set_autostart(enabled: bool) -> AppResult<()> {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let key = hkcu
            .open_subkey_with_flags(AUTOSTART_KEY, winreg::enums::KEY_SET_VALUE)
            .map_err(|err| AppError::io("打开开机启动注册表项失败", err))?;
        if enabled {
            let exe = std::env::current_exe()?;
            let command = format!("\"{}\"", exe.display());
            key.set_value(AUTOSTART_VALUE, &command)
                .map_err(|err| AppError::io("写入开机启动失败", err))?;
        } else {
            // 值本来就不存在时忽略
            let _ = key.delete_value(AUTOSTART_VALUE);
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let file = macos_launch_agent_file()
            .ok_or_else(|| AppError::other("找不到用户主目录，无法设置开机启动"))?;
        if enabled {
            let exe = std::env::current_exe()?;
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir)
                    .map_err(|err| AppError::io("创建 LaunchAgents 目录失败", err))?;
            }
            let program = xml_escape(&exe.to_string_lossy());
            let plist = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
<plist version=\"1.0\">\n\
<dict>\n\
  <key>Label</key><string>wang.xming.handsmai</string>\n\
  <key>ProgramArguments</key>\n\
  <array><string>{program}</string></array>\n\
  <key>RunAtLoad</key><true/>\n\
  <key>ProcessType</key><string>Interactive</string>\n\
</dict>\n\
</plist>\n"
            );
            std::fs::write(&file, plist)
                .map_err(|err| AppError::io("写入开机启动配置失败", err))?;
        } else {
            match std::fs::remove_file(&file) {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => return Err(AppError::io("移除开机启动配置失败", err)),
            }
        }
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = enabled;
        Err(AppError::other("当前系统不支持开机启动"))
    }
}

/// 注册表里现在是不是开着
pub fn get_autostart() -> bool {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        hkcu.open_subkey(AUTOSTART_KEY)
            .ok()
            .and_then(|key| key.get_value::<String, _>(AUTOSTART_VALUE).ok())
            .is_some()
    }
    #[cfg(target_os = "macos")]
    {
        macos_launch_agent_file().is_some_and(|file| file.exists())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        false
    }
}

/* ═══════════════════════ 打开目标 ═══════════════════════ */

/// 打开程序 / 文件 / 文件夹 / 网址
///
/// 走 `cmd /C start "" <目标>`：`start` 的第一对引号是窗口标题，
/// 所以空标题 `""` 不能省（否则带空格的路径会被当成标题、什么也不打开）。
/// `CREATE_NO_WINDOW` 避免闪一个黑框。
pub fn open_target(target: &str) -> AppResult<()> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid("打开目标不能为空"));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|err| AppError::io("启动目标失败", err))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let mut command = std::process::Command::new("open");
        let is_path = trimmed.starts_with('/')
            || trimmed.starts_with('~')
            || std::path::Path::new(trimmed).exists();
        let is_url = trimmed.contains("://") || trimmed.starts_with("mailto:");
        if is_path || is_url || trimmed.ends_with(".app") {
            // `open` 是直接 exec，不会像 shell 那样展开 `~`
            if let Some(rest) = trimmed.strip_prefix("~/") {
                if let Some(home) = std::env::var_os("HOME") {
                    command.arg(PathBuf::from(home).join(rest));
                } else {
                    command.arg(trimmed);
                }
            } else {
                command.arg(trimmed);
            }
        } else {
            // 应用名（Calculator / TextEdit / Finder …）走 `open -a`
            command.args(["-a", trimmed]);
        }
        command
            .spawn()
            .map_err(|err| AppError::io("启动目标失败", err))?;
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = trimmed;
        Err(AppError::other("当前系统不支持打开目标"))
    }
}

/// 在资源管理器（macOS 为访达）里定位一个目录 / 文件
pub fn reveal_path(path: &str) -> AppResult<()> {
    let path = PathBuf::from(path);
    if !path.exists() {
        return Err(AppError::not_found(format!(
            "路径不存在：{}",
            path.display()
        )));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut command = std::process::Command::new("explorer.exe");
        if path.is_dir() {
            command.arg(&path);
        } else {
            command.arg(format!("/select,{}", path.display()));
        }
        command
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|err| AppError::io("打开资源管理器失败", err))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let mut command = std::process::Command::new("open");
        if path.is_dir() {
            command.arg(&path);
        } else {
            command.arg("-R").arg(&path);
        }
        command
            .spawn()
            .map_err(|err| AppError::io("打开访达失败", err))?;
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = path;
        Err(AppError::other("当前系统不支持定位文件"))
    }
}

/* ═══════════════════════ 焦点判断 ═══════════════════════ */

/// 前台焦点是不是在文本输入控件里
///
/// 判据（命中任一条即算「能打字」）：
/// 1. 焦点控件类名是 Edit / RichEdit / Scintilla / 浏览器可编辑文档；
/// 2. `GetGUIThreadInfo` 给出非空的 `hwndCaret`（有光标说明正在编辑）。
///
/// ⚠️ 前台是 HandsMai 自己的窗口时返回 `own_window = true`、`focused = false`：
/// 语音转出来的字绝不能打进我们自己的设置页。
pub fn text_focus() -> TextFocus {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetWindowTextW,
            GetWindowThreadProcessId, GUITHREADINFO,
        };
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.0.is_null() {
                return TextFocus {
                    focused: false,
                    caret: false,
                    title: String::new(),
                    class: String::new(),
                    own_window: false,
                };
            }
            let mut class_buf = [0u16; 256];
            let class_len = GetClassNameW(hwnd, &mut class_buf) as usize;
            let class = String::from_utf16_lossy(&class_buf[..class_len]);
            let mut title_buf = [0u16; 512];
            let title_len = GetWindowTextW(hwnd, &mut title_buf) as usize;
            let title = String::from_utf16_lossy(&title_buf[..title_len]);

            let own_window = title.contains("HandsMai") || {
                let mut pid = 0u32;
                GetWindowThreadProcessId(hwnd, Some(&mut pid));
                pid == std::process::id()
            };
            if own_window {
                return TextFocus {
                    focused: false,
                    caret: false,
                    title,
                    class,
                    own_window: true,
                };
            }

            let mut info = GUITHREADINFO {
                cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            let thread_id = GetWindowThreadProcessId(hwnd, None);
            let has_caret =
                GetGUIThreadInfo(thread_id, &mut info).is_ok() && !info.hwndCaret.0.is_null();

            let class_lower = class.to_ascii_lowercase();
            let class_editable = class_lower.contains("edit")
                || class_lower.contains("richedit")
                || class_lower.contains("scintilla")
                || class_lower.contains("chrome_renderwidgethosthwnd")
                || class_lower.contains("mozillawindowclass")
                || class_lower == "ttkontrl"
                || class_lower.contains("terminal");
            // 浏览器 / Electron 页面里 GetGUIThreadInfo 的 hwndCaret 往往为空，
            // 这时只能靠窗口类名兜底（浏览器里焦点可能在按钮上，允许误判——用户主动比了语音手势）
            let focused = has_caret || class_editable;
            TextFocus {
                focused,
                caret: has_caret,
                title,
                class,
                own_window: false,
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        macos_text_focus()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        TextFocus {
            focused: false,
            caret: false,
            title: String::new(),
            class: String::new(),
            own_window: false,
        }
    }
}

/// macOS：用辅助功能（Accessibility）拿当前焦点控件，判断是否是文本输入区域
///
/// 需要用户在「系统设置 → 隐私与安全性 → 辅助功能」里允许 HandsMai；
/// 未授权时直接按「不在输入框」处理（语音结果走剪贴板兜底）。
#[cfg(target_os = "macos")]
fn macos_text_focus() -> TextFocus {
    use accessibility_sys::{
        kAXFocusedUIElementAttribute, kAXRoleAttribute, kAXTitleAttribute, kAXWindowAttribute,
        AXUIElementCopyAttributeValue, AXUIElementCreateSystemWide, AXUIElementGetPid,
        AXUIElementRef,
    };
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::string::CFString;

    fn copy_attr(element: AXUIElementRef, attr: &str) -> Option<CFType> {
        let name = CFString::new(attr);
        let mut value = std::ptr::null();
        let err = unsafe {
            AXUIElementCopyAttributeValue(element, name.as_concrete_TypeRef(), &mut value)
        };
        if err == 0 && !value.is_null() {
            Some(unsafe { CFType::wrap_under_create_rule(value) })
        } else {
            None
        }
    }

    fn as_string(value: &CFType) -> String {
        value
            .downcast::<CFString>()
            .map(|string| string.to_string())
            .unwrap_or_default()
    }

    let empty = TextFocus {
        focused: false,
        caret: false,
        title: String::new(),
        class: String::new(),
        own_window: false,
    };

    unsafe {
        let system = CFType::wrap_under_create_rule(
            AXUIElementCreateSystemWide() as core_foundation::base::CFTypeRef
        );
        let Some(focused) = copy_attr(
            system.as_CFTypeRef() as AXUIElementRef,
            kAXFocusedUIElementAttribute,
        ) else {
            return empty;
        };
        let element = focused.as_CFTypeRef() as AXUIElementRef;
        let mut pid: i32 = 0;
        let _ = AXUIElementGetPid(element, &mut pid);
        let role = copy_attr(element, kAXRoleAttribute)
            .map(|value| as_string(&value))
            .unwrap_or_default();
        if pid == std::process::id() as i32 {
            return TextFocus {
                focused: false,
                caret: false,
                title: String::new(),
                class: role,
                own_window: true,
            };
        }
        let title = copy_attr(element, kAXWindowAttribute)
            .map(|window| {
                let window_ref = window.as_CFTypeRef() as AXUIElementRef;
                copy_attr(window_ref, kAXTitleAttribute)
                    .map(|value| as_string(&value))
                    .unwrap_or_default()
            })
            .unwrap_or_default();
        let editable = matches!(
            role.as_str(),
            "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField"
        );
        TextFocus {
            focused: editable,
            caret: editable,
            title,
            class: role,
            own_window: false,
        }
    }
}

/* ═══════════════════════ 屏幕信息 ═══════════════════════ */

pub fn screen_info(app: &tauri::AppHandle) -> ScreenInfo {
    let bounds = crate::features::capture::virtual_screen_bounds();
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor.scale_factor())
        .filter(|value| *value > 0.0)
        .unwrap_or(1.0);
    ScreenInfo {
        x: bounds.x,
        y: bounds.y,
        width: bounds.w,
        height: bounds.h,
        scale,
    }
}
