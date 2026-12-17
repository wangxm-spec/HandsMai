/**
 * 截图接口 —— 对应 Rust `ipc/commands/shot_cmd.rs`。
 *
 * 浮层页面 `#/shot`、钉图页面 `#/pin`、主界面历史栏共用。
 */
import { call } from "@/utils/tauri";
import type { FramePayload, HistoryView, ScreenRect, ShotMeta } from "@/api/types";

/** 事件名：取景框矩形更新 / 取景框状态 */
export const FRAME_EVENT = "hm://frame-rect";

/** 开始一次截图（crop 为空 = 整屏） */
export function shotTrigger(crop?: ScreenRect | null): Promise<ShotMeta> {
  return call<ShotMeta>("shot_trigger", { crop: crop ?? null });
}

/** 当前该处理的图（id 为空取最新） */
export function shotCurrent(id?: string): Promise<ShotMeta> {
  return call<ShotMeta>("shot_current", { id: id ?? null });
}

/** 从历史里重新打开一张图 */
export function shotOpen(id: string): Promise<ShotMeta> {
  return call<ShotMeta>("shot_open", { id });
}

/** 把裁剪 / 标注后的结果存回来（PNG data URL） */
export function shotStoreResult(dataUrl: string, originId?: string): Promise<ShotMeta> {
  return call<ShotMeta>("shot_store_result", { dataUrl, originId: originId ?? null });
}

export function shotCommit(id: string): Promise<void> {
  return call<void>("shot_commit", { id });
}

export function shotCopy(id: string): Promise<string> {
  return call<string>("shot_copy", { id });
}

export function shotSave(id: string, path: string): Promise<string> {
  return call<string>("shot_save", { id, path });
}

/** 钉在顶层（x, y 是虚拟屏幕物理像素） */
export function shotPin(id: string, x: number, y: number): Promise<void> {
  return call<void>("shot_pin", { id, x, y });
}

export function shotCloseOverlay(): Promise<void> {
  return call<void>("shot_close_overlay");
}

export function shotHistory(limit = 60): Promise<HistoryView[]> {
  return call<HistoryView[]>("shot_history", { limit });
}

export function shotHistoryDelete(id: string): Promise<void> {
  return call<void>("shot_history_delete", { id });
}

export function shotHistoryClear(): Promise<void> {
  return call<void>("shot_history_clear");
}

/** 更新取景框（矩形为虚拟屏幕物理像素；mode 区分拍摄像头 / L 形红框提示；locked = 已锁定） */
export function shotFrameUpdate(
  rect: ScreenRect,
  mode: "camera" | "highlight" = "camera",
  locked = false,
): Promise<void> {
  return call<void>("shot_frame_update", { rect, mode, locked });
}

/** 反手双手框选：把摄像头画面裁出的矩形（PNG data URL）直接存入暂存区 */
export function shotSaveCam(dataUrl: string): Promise<ShotMeta> {
  return call<ShotMeta>("shot_save_cam", { dataUrl });
}

export function shotFrameHide(): Promise<void> {
  return call<void>("shot_frame_hide");
}

/** 取景框页面挂载时补一次当前状态 */
export function shotFrameState(): Promise<FramePayload | null> {
  return call<FramePayload | null>("shot_frame_state");
}
