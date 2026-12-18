/**
 * **语音 HUD 悬浮层**的数据契约。
 *
 * 主窗识别引擎把当前语音状态 / 预激活进度压成 `HudPayload`，通过 Tauri 事件
 * `hm://hud-state` 推给透明置顶的 HUD 窗（`#/hud`）；HUD 窗只在桌面右下角画
 * 语音识别圆环和语音面板，不跑识别、不持有引擎状态。
 *
 * ⚠️ 这个文件只放类型与常量：HUD 页面 import 它不会把 `runtime.ts` 的引擎单例带进来。
 */

/** 主窗 → HUD 窗的状态事件 */
export const HUD_EVENT = "hm://hud-state";

/** 语音 HUD 只关心「小指靠嘴蓄力（voice）」和「👍 / 👎 保持（decision）」进度 */
export type HudProgressKind = "voice" | "decision" | "";

export interface HudVoiceState {
  /** 正在聆听（录音） */
  listening: boolean;
  /** 识别完的文字待确认 */
  pending: boolean;
  /** 已结束聆听 / 已确认，识别结果还没回来 */
  awaiting: boolean;
  text: string;
}

export interface HudPayload {
  /** 用户是否开启 HUD（系统配置 → 语音 HUD 浮动窗） */
  enabled: boolean;
  /** 当前是否应该显示（语音聆听 / 识别中 / 待确认 / 蓄力保持） */
  active: boolean;
  /** 预激活进度 0~1（小指靠嘴蓄力 / 👍👎 保持） */
  progress: number;
  progressKind: HudProgressKind;
  voice: HudVoiceState;
}

/** HUD 页面的兜底空状态（HUD 窗刚建好还没收到事件时用） */
export function emptyHudPayload(): HudPayload {
  return {
    enabled: true,
    active: false,
    progress: 0,
    progressKind: "",
    voice: { listening: false, pending: false, awaiting: false, text: "" },
  };
}
