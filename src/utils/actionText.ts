/**
 * 动作的一句话说明（自定义手势列表 / 语音指令表 / 录制宏引用都用它）。
 */
import type { Action, MacroDef } from "@/api/types";

export const ACTION_TYPES: { value: Action["type"]; label: string }[] = [
  { value: "launch", label: "打开程序 / 文件 / 网址" },
  { value: "keys", label: "发送快捷键" },
  { value: "media", label: "媒体键" },
  { value: "macro", label: "回放操作录制" },
  { value: "window", label: "打开 HandsMai 窗口" },
  { value: "shot", label: "开始截图" },
  { value: "text", label: "输入一段文字" },
  { value: "wait", label: "等待" },
  { value: "none", label: "不执行动作" },
];

export const MEDIA_KEYS: { value: string; label: string }[] = [
  { value: "playpause", label: "播放 / 暂停" },
  { value: "next", label: "下一首" },
  { value: "prev", label: "上一首" },
  { value: "mute", label: "静音切换" },
  { value: "volumeup", label: "音量 +" },
  { value: "volumedown", label: "音量 −" },
];

export const WINDOW_OPTIONS: { value: "main" | "settings" | "debug"; label: string }[] = [
  { value: "main", label: "主界面" },
  { value: "settings", label: "配置" },
  { value: "debug", label: "调试界面" },
];

/** 切换动作类型时的默认值（尽量保留旧参数） */
export function defaultAction(type: Action["type"], previous?: Action): Action {
  switch (type) {
    case "launch":
      return { type: "launch", target: previous?.type === "launch" ? previous.target : "" };
    case "keys":
      return { type: "keys", keys: previous?.type === "keys" ? previous.keys : [] };
    case "media":
      return { type: "media", key: previous?.type === "media" ? previous.key : "playpause" };
    case "macro":
      return { type: "macro", macroId: previous?.type === "macro" ? previous.macroId : "" };
    case "window":
      return { type: "window", window: previous?.type === "window" ? previous.window : "settings" };
    case "shot":
      return { type: "shot" };
    case "text":
      return { type: "text", text: previous?.type === "text" ? previous.text : "" };
    case "wait":
      return { type: "wait", ms: previous?.type === "wait" ? previous.ms : 500 };
    default:
      return { type: "none" };
  }
}

export function describeAction(action: Action | undefined, macros: MacroDef[] = []): string {
  if (!action) return "未绑定动作";
  switch (action.type) {
    case "launch":
      return action.target ? `打开 ${action.target}` : "打开（还没填目标）";
    case "keys":
      return action.keys.length > 0 ? `发送 ${action.keys.join("、")}` : "发送快捷键（还没填）";
    case "media": {
      const label = MEDIA_KEYS.find((item) => item.value === action.key)?.label ?? action.key;
      return `媒体键：${label}`;
    }
    case "macro": {
      const macro = macros.find((item) => item.id === action.macroId);
      return macro ? `回放宏「${macro.name}」` : "回放宏（未选择）";
    }
    case "window":
      return `打开窗口：${WINDOW_OPTIONS.find((item) => item.value === action.window)?.label ?? action.window}`;
    case "shot":
      return "开始截图";
    case "text":
      return action.text ? `输入文字「${action.text}」` : "输入文字（空）";
    case "wait":
      return `等待 ${action.ms} 毫秒`;
    default:
      return "不执行动作";
  }
}
