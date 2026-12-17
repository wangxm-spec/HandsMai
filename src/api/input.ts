/**
 * 输入注入接口 —— 对应 Rust `ipc/commands/input_cmd.rs`。
 * 坐标一律是虚拟屏幕物理像素。
 */
import { call } from "@/utils/tauri";
import type { TextFocus } from "@/api/types";

export function inputMove(x: number, y: number): Promise<void> {
  return call<void>("input_move", { x: Math.round(x), y: Math.round(y) });
}

/** button: left / right / middle；action: click / down / up */
export function inputButton(
  button: "left" | "right" | "middle",
  action: "click" | "down" | "up",
): Promise<void> {
  return call<void>("input_button", { button, action });
}

/** dy 正 = 向上滚，dx 正 = 向右滚 */
export function inputScroll(dx: number, dy: number): Promise<void> {
  return call<void>("input_scroll", { dx: Math.round(dx), dy: Math.round(dy) });
}

/** Ctrl + 滚轮缩放：dy 正 = 放大，负 = 缩小 */
export function inputZoom(dy: number): Promise<void> {
  return call<void>("input_zoom", { dy: Math.round(dy) });
}

/** 组合键：`"Ctrl+C"` */
export function inputKeys(spec: string): Promise<void> {
  return call<void>("input_keys", { spec });
}

/** 逐字符输入（支持中文，不走输入法） */
export function inputText(text: string): Promise<void> {
  return call<void>("input_text", { text });
}

export function inputMedia(key: string): Promise<void> {
  return call<void>("input_media", { key });
}

export function inputCursor(): Promise<[number, number]> {
  return call<[number, number]>("input_cursor");
}

export function inputTextFocus(): Promise<TextFocus> {
  return call<TextFocus>("input_text_focus");
}

/** 写文本到剪贴板（Rust 侧 arboard） */
export function clipboardWrite(text: string): Promise<void> {
  return call<void>("input_clipboard", { text });
}

/** 读取剪贴板文本（自定义右键菜单粘贴用） */
export function clipboardRead(): Promise<string> {
  return call<string>("input_clipboard_get");
}
