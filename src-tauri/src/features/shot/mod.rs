//! **截图业务**：抓屏入库 → 开浮层 → 结果存放 / 复制 / 另存 / 钉图 → 历史管理。
//!
//! 与 Echo 内置截图工具同一条流水线，入口是命令（语音指令「截屏」/ 自定义手势动作 `shot` / 按钮）：
//!
//! ```text
//! trigger(crop)
//!   抓整块虚拟屏幕 → PNG 入库 → 记住预裁矩形（预选）→ 开全屏浮层（#/shot）
//!   → 浮层里调选区 / 标注 → store_result(裁剪结果)
//!       ├ 完成 / 复制 / 钉图 / 另存 → commit 写进 runtime/shots（暂时存放）→ 关浮层
//!       └ 取消 → 不写历史，关浮层
//! ```
//!
//! 手势截图只保留反手取景（`save_cam`）：把摄像头画面里框住的矩形直接存入暂存区，不开浮层。
//! 取景框窗（`frame_update`）还承担两件事：反手取景的实时预览，以及一正一反 L 形手的红框提示
//! （`highlight`，只锁定红框、不截图）。
//! ## 两条取图地址
//! - `hm-shot://`：浮层 / 钉图 / 主界面历史栏用 `<img :src>` 直接取 PNG；
//! - 处理结果（裁剪 + 标注后的图）走 IPC 回来，通常只有几十到几百 KB。

pub mod store;

use crate::features::capture::{self, codec, ScreenRect};
use crate::infra::errors::{AppError, AppResult};
use crate::kernel::state::{AppState, FramePayload};
use crate::log_line;
use base64::Engine;
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

/// 取图自定义协议名
pub const SHOT_SCHEME: &str = "hm-shot";

/// 暂存区（历史）变化时推给主窗的事件
pub const SHOTS_EVENT: &str = "hm://shots-changed";

/// 图内像素坐标的预裁矩形
#[derive(Debug, Clone, Copy, Serialize, serde::Deserialize)]
pub struct CropRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// 交给前端的「这一张图」元信息
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShotMeta {
    pub id: String,
    /// 页面 `<img src>` / `fetch` 的取图地址
    pub url: String,
    pub width: u32,
    pub height: u32,
    /// 抓屏时虚拟屏幕原点（物理像素，多显示器可能为负）
    pub screen_x: i32,
    pub screen_y: i32,
    /// 屏幕缩放（逻辑像素 → 物理像素）
    pub scale: f64,
    pub at: i64,
    /// 手势预选的裁剪区域（图内像素）；普通截图没有
    pub precrop: Option<CropRect>,
}

/// 历史列表项（给界面）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryView {
    pub id: String,
    pub url: String,
    pub width: u32,
    pub height: u32,
    pub at: i64,
}

pub fn scheme_url(id: &str) -> String {
    format!("http://{}.localhost/{}", SHOT_SCHEME, id)
}

fn primary_scale(app: &AppHandle) -> f64 {
    app.primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor.scale_factor())
        .filter(|value| *value > 0.0)
        .unwrap_or(1.0)
}

fn state_of(app: &AppHandle) -> AppResult<Arc<AppState>> {
    app.try_state::<Arc<AppState>>()
        .map(|state| state.inner().clone())
        .ok_or_else(|| AppError::other("后台状态还没装配好"))
}

pub fn meta_of(
    app: &AppHandle,
    state: &AppState,
    image: &store::ShotImage,
    precrop: Option<CropRect>,
) -> ShotMeta {
    let (screen_x, screen_y, _, _) = state.shots.last_capture();
    ShotMeta {
        id: image.id.clone(),
        url: scheme_url(&image.id),
        width: image.width,
        height: image.height,
        screen_x,
        screen_y,
        scale: primary_scale(app),
        at: image.at,
        precrop,
    }
}

/// **开始一次区域截图**
///
/// `crop` 是虚拟屏幕物理像素坐标的预裁矩形（手势算出来的）；
/// `None` = 整屏，等用户在浮层里自己拉框。
pub fn trigger(app: &AppHandle, crop: Option<ScreenRect>) -> AppResult<ShotMeta> {
    let state = state_of(app)?;
    // 取景框 / 语音 HUD 还挂着的话先藏起来，别把它们自己截进图里
    crate::kernel::window::hide_frame(app);
    crate::kernel::window::hide_hud(app);
    let screen = capture::grab_virtual_screen().map_err(AppError::other)?;
    let png = codec::encode_png_rgba(&screen.rgba, screen.width, screen.height)?;
    let id = state.shots.new_id();
    let image = state.shots.insert(id, png, screen.width, screen.height);
    state.shots.set_last_capture(screen.bounds());

    // 预裁矩形 → 图内像素（夹回屏幕范围）
    let precrop = crop.and_then(|rect| {
        let left = rect.x.max(screen.x);
        let top = rect.y.max(screen.y);
        let right = (rect.x + rect.w as i32).min(screen.x + screen.width as i32);
        let bottom = (rect.y + rect.h as i32).min(screen.y + screen.height as i32);
        let w = (right - left) as f64;
        let h = (bottom - top) as f64;
        if w < 8.0 || h < 8.0 {
            return None;
        }
        Some(CropRect {
            x: (left - screen.x) as f64,
            y: (top - screen.y) as f64,
            w,
            h,
        })
    });
    *state.precrop.lock().unwrap_or_else(|err| err.into_inner()) = precrop;

    log_line!(
        "[shot] 已抓屏 {}×{} @({}, {})，存为 {}，预裁 {:?}",
        screen.width,
        screen.height,
        screen.x,
        screen.y,
        image.id,
        precrop
    );

    // 浮层是真桌面截图铺满，先把它摆到虚拟屏幕范围再加载页面
    crate::kernel::window::open_shot_overlay(app, &image.id)?;
    // 通知主窗识别引擎：截图浮层已打开，先别把语音 HUD 推回来（别盖住浮层工具栏）
    let _ = app.emit("hm://shot-overlay", true);
    Ok(meta_of(app, &state, &image, precrop))
}

/// 当前该处理的那张图（浮层挂载时问一次；`id` 为空就取最新那张）
pub fn current(app: &AppHandle, id: Option<&str>) -> AppResult<ShotMeta> {
    let state = state_of(app)?;
    let wanted = id.map(str::trim).filter(|value| !value.is_empty());
    let image = match wanted {
        Some(id) => state
            .shots
            .get(id)
            .ok_or_else(|| AppError::not_found("这张截图找不到了（可能已经关闭）"))?,
        None => state
            .shots
            .latest()
            .ok_or_else(|| AppError::not_found("现在没有正在处理的截图"))?,
    };
    let precrop = if wanted.is_none() {
        *state.precrop.lock().unwrap_or_else(|err| err.into_inner())
    } else {
        None
    };
    Ok(meta_of(app, &state, &image, precrop))
}

/// 从历史里重新打开一张图（进浮层，可以再次裁剪 / 标注）
pub fn open_history(app: &AppHandle, id: &str) -> AppResult<ShotMeta> {
    let state = state_of(app)?;
    let image = state.shots.open_from_history(id)?;
    // 历史图重新打开时屏幕原点按当前虚拟屏幕重新对齐
    let bounds = capture::virtual_screen_bounds();
    state
        .shots
        .set_last_capture((bounds.x, bounds.y, bounds.w, bounds.h));
    *state.precrop.lock().unwrap_or_else(|err| err.into_inner()) = None;
    crate::kernel::window::open_shot_overlay(app, &image.id)?;
    let _ = app.emit("hm://shot-overlay", true);
    Ok(meta_of(app, &state, &image, None))
}

/// 浮层把「裁剪 + 标注后的结果」存回来（PNG data URL），拿到新 id
pub fn store_result(
    app: &AppHandle,
    data_url: &str,
    origin_id: Option<&str>,
) -> AppResult<ShotMeta> {
    let state = state_of(app)?;
    let png = codec::bytes_from_data_url(data_url)?;
    let (_, width, height) = codec::decode_png(&png)?;
    let id = state.shots.new_id();
    // 结果图沿用原图的抓屏原点（钉图定位用）
    if let Some(origin) = origin_id {
        let _ = origin;
    }
    let image = state.shots.insert(id, png, width, height);
    Ok(meta_of(app, &state, &image, None))
}

/// 「完成 / 复制 / 钉图 / 另存」之后的统一落盘：写进 `runtime/shots` 历史
pub fn commit(app: &AppHandle, id: &str) -> AppResult<()> {
    let state = state_of(app)?;
    state.shots.commit(id)?;
    let _ = app.emit(SHOTS_EVENT, id);
    log_line!("[shot] 已存入截图暂存区：{}", id);
    Ok(())
}

/// 关闭浮层
pub fn close_overlay(app: &AppHandle) -> AppResult<()> {
    crate::kernel::window::close_label(app, "shot");
    // 浮层关闭：语音 HUD 可以恢复（下一次语音状态事件到达时页面会重新显示）
    let _ = app.emit("hm://shot-overlay", false);
    Ok(())
}

/// 复制图片到系统剪贴板
pub fn copy_image(app: &AppHandle, id: &str) -> AppResult<String> {
    let state = state_of(app)?;
    let image = state
        .shots
        .get(id)
        .ok_or_else(|| AppError::not_found("要复制的截图找不到了"))?;
    let (rgba, width, height) = codec::decode_png(&image.png)?;
    let mut clipboard =
        arboard::Clipboard::new().map_err(|err| AppError::io("打开剪贴板失败", err))?;
    clipboard
        .set_image(arboard::ImageData {
            width: width as usize,
            height: height as usize,
            bytes: std::borrow::Cow::Owned(rgba),
        })
        .map_err(|err| AppError::io("写剪贴板失败", err))?;
    Ok("已复制到剪贴板".to_string())
}

/// 另存为（前端用保存对话框拿到路径）
pub fn save_to(app: &AppHandle, id: &str, path: &str) -> AppResult<String> {
    let state = state_of(app)?;
    let image = state
        .shots
        .get(id)
        .ok_or_else(|| AppError::not_found("要保存的截图找不到了"))?;
    let target = std::path::Path::new(path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    std::fs::write(target, &image.png)?;
    Ok(path.to_string())
}

/// 钉在顶层：在选区原来的屏幕位置开一个小窗
pub fn pin_image(app: &AppHandle, id: &str, x: i32, y: i32) -> AppResult<()> {
    let state = state_of(app)?;
    let image = state
        .shots
        .get(id)
        .ok_or_else(|| AppError::not_found("要钉住的截图找不到了"))?;
    crate::kernel::window::open_pin(app, &image.id, x, y, image.width, image.height)
}

/// 历史列表（新的在前）
pub fn history(app: &AppHandle, limit: usize) -> AppResult<Vec<HistoryView>> {
    let state = state_of(app)?;
    let limit = limit.clamp(1, 200);
    Ok(state
        .shots
        .history()
        .into_iter()
        .take(limit)
        .map(|item| HistoryView {
            url: scheme_url(&item.id),
            id: item.id,
            width: item.width,
            height: item.height,
            at: item.at,
        })
        .collect())
}

pub fn history_delete(app: &AppHandle, id: &str) -> AppResult<()> {
    let state = state_of(app)?;
    state.shots.history_delete(id)?;
    let _ = app.emit(SHOTS_EVENT, id);
    Ok(())
}

pub fn history_clear(app: &AppHandle) -> AppResult<()> {
    let state = state_of(app)?;
    state.shots.history_clear()?;
    let _ = app.emit(SHOTS_EVENT, "");
    Ok(())
}

/* ═══════════════════════ 两手取景框 ═══════════════════════ */

/// 更新取景框（指尖围出的矩形，虚拟屏幕物理像素）
///
/// 取景框窗是透明的置顶全屏窗，鼠标穿透；页面画「红色矩形框」（camera 模式框内铺实时预览）。
/// `mode`：`camera` = 反手双手食指拍摄像头；`highlight` = 一正一反 L 形红框提示（只锁定、不截图）。
/// `locked` = 已稳定锁定。
pub fn frame_update(app: &AppHandle, rect: ScreenRect, mode: &str, locked: bool) -> AppResult<()> {
    let state = state_of(app)?;
    let bounds = capture::virtual_screen_bounds();
    let payload = FramePayload {
        x: rect.x - bounds.x,
        y: rect.y - bounds.y,
        w: rect.w,
        h: rect.h,
        origin_x: bounds.x,
        origin_y: bounds.y,
        scale: primary_scale(app),
        visible: true,
        mode: if mode == "highlight" {
            "highlight".into()
        } else {
            "camera".into()
        },
        locked,
    };
    *state.frame.lock().unwrap_or_else(|err| err.into_inner()) = Some(payload.clone());
    crate::kernel::window::ensure_frame(app)?;
    crate::kernel::window::show_frame(app);
    let _ = app.emit("hm://frame-rect", payload);
    Ok(())
}

/// 藏起取景框（手势中途消失）
pub fn frame_hide(app: &AppHandle) -> AppResult<()> {
    let state = state_of(app)?;
    if let Some(slot) = state
        .frame
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .as_mut()
    {
        slot.visible = false;
    }
    crate::kernel::window::hide_frame(app);
    if let Some(payload) = state
        .frame
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .clone()
    {
        let _ = app.emit("hm://frame-rect", payload);
    }
    Ok(())
}

/// 取景框当前状态（取景框页面挂载时补一次，避免错过创建时的事件）
pub fn frame_state(app: &AppHandle) -> Option<FramePayload> {
    app.try_state::<Arc<AppState>>().and_then(|state| {
        state
            .frame
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .clone()
    })
}

/// 反手双手框选：把摄像头画面裁出的矩形（前端传 PNG data URL）直接存入截图暂存区
pub fn save_cam(app: &AppHandle, data_url: &str) -> AppResult<ShotMeta> {
    let state = state_of(app)?;
    let png = codec::bytes_from_data_url(data_url)?;
    let (_, width, height) = codec::decode_png(&png)?;
    if width < 8 || height < 8 {
        return Err(AppError::invalid("裁出的摄像头画面太小"));
    }
    let id = state.shots.new_id();
    let image = state.shots.insert(id, png, width, height);
    state
        .shots
        .set_last_capture((0, 0, width, height));
    state.shots.commit(&image.id)?;
    let _ = app.emit(SHOTS_EVENT, image.id.clone());
    log_line!("[shot] 摄像头画面框选已保存 {}×{} → {}", width, height, image.id);
    Ok(meta_of(app, &state, &image, None))
}

/// 截图结果图的 data URL 编码（测试 / 调试用）
#[allow(dead_code)]
pub fn encode_data_url(png: &[u8]) -> String {
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    )
}
