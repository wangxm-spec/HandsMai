//! 抓屏：把整块虚拟屏幕（所有显示器并起来那一块）抓成 RGBA。
//!
//! 做法与 Echo 的内置截图工具一致：`BitBlt` 抓 DWM 合成之后的桌面，
//! 浮层上铺的就是这张「冻结的桌面」。截图手势里的预裁矩形、两手取景框，
//! 都只是在整张虚拟屏幕上算一个矩形（`crop`），不改变抓屏这一层。
//!
//! ⚠️ 边界：独占全屏游戏、DRM 受保护内容会抓到黑块，这是 GDI 的固有限制。
//! macOS 走 `CGDisplayCreateImage`（主屏物理像素；首次使用需要在系统设置里允许「屏幕录制」）。

pub mod codec;

/// 抓下来的一整块虚拟屏幕
#[derive(Debug, Clone)]
pub struct Capture {
    /// 屏幕原点 x（物理像素，多显示器时可能是负数）
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    /// RGBA8，长度 = 宽 × 高 × 4
    pub rgba: Vec<u8>,
}

impl Capture {
    /// 屏幕范围元组：`(x, y, 宽, 高)`（物理像素）
    pub fn bounds(&self) -> (i32, i32, u32, u32) {
        (self.x, self.y, self.width, self.height)
    }
}

/// 屏幕上的一个矩形（物理像素）
#[derive(Debug, Clone, Copy, serde::Serialize, serde::Deserialize)]
pub struct ScreenRect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

/// 虚拟屏幕范围（物理像素）
pub fn virtual_screen_bounds() -> ScreenRect {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
            SM_YVIRTUALSCREEN,
        };
        let x = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
        let y = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
        let w = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(0) as u32;
        let h = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(0) as u32;
        ScreenRect { x, y, w, h }
    }
    #[cfg(target_os = "macos")]
    {
        use core_graphics::display::CGDisplay;
        let display = CGDisplay::main();
        // 以主屏物理像素为统一的「虚拟屏幕」坐标系（原点 0,0）；输入注入 / 浮层定位
        // 都按这个范围反算回 macOS 的逻辑点，见 `screen_scale` 与 `features::input`。
        ScreenRect {
            x: 0,
            y: 0,
            w: display.pixels_wide().max(0) as u32,
            h: display.pixels_high().max(0) as u32,
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        ScreenRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
        }
    }
}

/// macOS 主屏缩放（物理像素 / 逻辑点）；Windows 上恒为 1（坐标本来就是物理像素）
#[cfg(target_os = "macos")]
pub fn screen_scale() -> f64 {
    use core_graphics::display::CGDisplay;
    let display = CGDisplay::main();
    let logical_w = display.bounds().size.width;
    let pixels_w = display.pixels_wide() as f64;
    if logical_w > 0.0 && pixels_w > 0.0 {
        (pixels_w / logical_w).max(1.0)
    } else {
        1.0
    }
}

#[cfg(windows)]
pub fn grab_virtual_screen() -> Result<Capture, String> {
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, CAPTUREBLT,
        DIB_RGB_COLORS, HBITMAP, HGDIOBJ, SRCCOPY,
    };

    // SAFETY：整段是「取屏幕 DC → 抓到内存位图 → 读像素 → 按逆序释放」，
    // 每条失败路径都先释放句柄再返回；`bgra` 缓冲区尺寸按位图头精确分配。
    unsafe {
        let bounds = virtual_screen_bounds();
        if bounds.w == 0 || bounds.h == 0 {
            return Err("拿不到屏幕尺寸（可能有显示器刚被拔掉）".to_string());
        }
        let width = bounds.w as i32;
        let height = bounds.h as i32;

        let screen_dc = GetDC(None);
        if screen_dc.0.is_null() {
            return Err("拿不到屏幕的设备上下文（GetDC 失败）".to_string());
        }
        let mem_dc = CreateCompatibleDC(Some(screen_dc));
        if mem_dc.0.is_null() {
            ReleaseDC(None, screen_dc);
            return Err("创建内存设备上下文失败".to_string());
        }
        let bitmap: HBITMAP = CreateCompatibleBitmap(screen_dc, width, height);
        if bitmap.0.is_null() {
            let _ = DeleteDC(mem_dc);
            ReleaseDC(None, screen_dc);
            return Err("创建位图失败（屏幕太大？）".to_string());
        }
        let old: HGDIOBJ = SelectObject(mem_dc, HGDIOBJ(bitmap.0));

        // CAPTUREBLT：把分层窗口（半透明窗、置顶小工具）也抓进来
        let blt = BitBlt(
            mem_dc,
            0,
            0,
            width,
            height,
            Some(screen_dc),
            bounds.x,
            bounds.y,
            SRCCOPY | CAPTUREBLT,
        );

        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            // 负数 = 自上而下存（省得读完再翻行）
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: 0,
            ..Default::default()
        };
        let mut bgra = vec![0u8; bounds.w as usize * bounds.h as usize * 4];
        let lines = if blt.is_ok() {
            GetDIBits(
                mem_dc,
                bitmap,
                0,
                bounds.h,
                Some(bgra.as_mut_ptr() as *mut core::ffi::c_void),
                &mut info,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };

        SelectObject(mem_dc, old);
        let _ = DeleteObject(HGDIOBJ(bitmap.0));
        let _ = DeleteDC(mem_dc);
        ReleaseDC(None, screen_dc);

        if blt.is_err() {
            return Err(format!("抓屏失败（BitBlt）：{:?}", blt.err()));
        }
        if lines == 0 {
            return Err("抓屏失败（GetDIBits 没读到像素）".to_string());
        }

        Ok(Capture {
            x: bounds.x,
            y: bounds.y,
            width: bounds.w,
            height: bounds.h,
            // GDI 给 BGRA 且 alpha 是 0，转 RGBA 并补不透明
            rgba: bgra_to_rgba(&bgra),
        })
    }
}

#[cfg(target_os = "macos")]
pub fn grab_virtual_screen() -> Result<Capture, String> {
    use core_graphics::display::CGDisplay;

    let display = CGDisplay::main();
    let image = display.image().ok_or_else(|| {
        "抓屏失败（请在「系统设置 → 隐私与安全性 → 屏幕录制」里允许 HandsMai）".to_string()
    })?;
    let width = image.width();
    let height = image.height();
    let row_bytes = image.bytes_per_row();
    let data = image.data();
    let raw = data.bytes();
    if width == 0 || height == 0 || image.bits_per_pixel() != 32 || row_bytes < width * 4 {
        return Err("抓屏失败（不支持的屏幕像素格式）".to_string());
    }
    if raw.len() < row_bytes * height {
        return Err("抓屏失败（像素数据不完整）".to_string());
    }

    // macOS 的屏图像素是 BGRA（little-endian + premultipliedFirst），逐行转成 RGBA
    let mut rgba = vec![0u8; width * height * 4];
    for y in 0..height {
        let src_row = &raw[y * row_bytes..y * row_bytes + width * 4];
        let dst_row = &mut rgba[y * width * 4..(y + 1) * width * 4];
        for (src, dst) in src_row.chunks_exact(4).zip(dst_row.chunks_exact_mut(4)) {
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];
            dst[3] = 255;
        }
    }

    Ok(Capture {
        x: 0,
        y: 0,
        width: width as u32,
        height: height as u32,
        rgba,
    })
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn grab_virtual_screen() -> Result<Capture, String> {
    Err("当前系统暂不支持截屏".to_string())
}

/// BGRA（alpha 可能是 0）→ RGBA（alpha = 255）
pub fn bgra_to_rgba(bgra: &[u8]) -> Vec<u8> {
    let mut rgba = vec![0u8; bgra.len()];
    for (src, dst) in bgra.chunks_exact(4).zip(rgba.chunks_exact_mut(4)) {
        dst[0] = src[2];
        dst[1] = src[1];
        dst[2] = src[0];
        dst[3] = 255;
    }
    rgba
}
