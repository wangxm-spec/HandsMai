/**
 * 彩蛋接口 —— 对应 Rust `ipc/commands/easter_cmd.rs`。
 *
 * 竖中指彩蛋：隐藏功能，不进动作列表 / 配置，只被手势引擎内部调用。
 */
import { call } from "@/utils/tauri";

/** 显示黑屏彩蛋（铺满多屏），中间显示 `text` */
export function easterEggShow(text: string): Promise<void> {
  return call<void>("easter_egg_show", { text });
}

/** 隐藏黑屏彩蛋 */
export function easterEggHide(): Promise<void> {
  return call<void>("easter_egg_hide");
}

/** 当前黑屏文字（页面挂载时拉一次，兜底建窗时事件早发丢失） */
export function easterEggState(): Promise<string | null> {
  return call<string | null>("easter_egg_state");
}
