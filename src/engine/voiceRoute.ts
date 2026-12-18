/**
 * 语音识别结果的路由：**先指令、再输入、最后剪贴板兜底**。
 *
 * | 顺序 | 条件 | 行为 |
 * | --- | --- | --- |
 * | 1 | 命中「语音指令」里的任一关键词（不论焦点在哪） | 执行该指令绑定的动作（打开程序 / 按键 / 宏 / 截图…） |
 * | 2 | 没命中指令，前台焦点在可输入的控件里（`autoType` 开着） | `enigo` 逐字符输入识别文字（可选取回车） |
 * | 3 | 没命中指令、焦点不在输入框，且 `copyWhenNoFocus` 开着 | 把文字写进剪贴板，避免白说一遍 |
 * | 4 | 以上都不满足 | 只提示，不动作 |
 *
 * ⚠️ 焦点判断在 Rust 侧（`system::text_focus`）：前台是 HandsMai 自己时返回 `focused=false`，
 * 所以语音不会把字打进我们自己的设置页。
 */

import { runAction } from "@/api/app";
import { clipboardWrite, inputKeys, inputText, inputTextFocus } from "@/api/input";
import type { VoiceCommand, VoiceSettings } from "@/api/types";

export type VoiceRouteKind = "empty" | "command" | "typed" | "copied" | "skipped" | "failed";

export interface VoiceRouteResult {
  kind: VoiceRouteKind;
  /** 识别到的原文 */
  text: string;
  /** 给事件流 / 提示的一句话 */
  message: string;
  command?: VoiceCommand;
}

/** 去掉空白与标点、转小写（口语识别常带标点，指令匹配要宽容） */
export function normalizeSpeech(text: string): string {
  return text
    .replace(/[\s，。、！？,.!?~·；;：:"'“”‘’（）()【】\[\]《》<>-]/g, "")
    .toLowerCase();
}

/** 在指令表里找命中项：关键词包含匹配，命中多个时取**关键词最长**的那个 */
export function matchVoiceCommand(text: string, commands: VoiceCommand[]): VoiceCommand | null {
  const normalized = normalizeSpeech(text);
  if (!normalized) return null;
  let best: { command: VoiceCommand; score: number } | null = null;
  for (const command of commands) {
    if (command.enabled === false) continue;
    const keywords = [command.phrase, ...command.keywords]
      .map(normalizeSpeech)
      .filter((keyword) => keyword.length > 0);
    for (const keyword of keywords) {
      if (normalized.includes(keyword) && (!best || keyword.length > best.score)) {
        best = { command, score: keyword.length };
      }
    }
  }
  return best?.command ?? null;
}

/** 主入口：识别完一段话后调用 */
export async function routeVoiceText(raw: string, settings: VoiceSettings): Promise<VoiceRouteResult> {
  const text = raw.trim();
  if (!text) {
    return { kind: "empty", text: "", message: "没有识别到内容" };
  }

  // ① 命中语音指令 → 直接执行（不管当前焦点在不在输入框，指令优先）
  const command = matchVoiceCommand(text, settings.commands);
  if (command) {
    try {
      const message = await runAction(command.action);
      return {
        kind: "command",
        text,
        command,
        message: message || `已执行指令「${command.phrase}」`,
      };
    } catch (error) {
      return {
        kind: "failed",
        text,
        command,
        message: `指令「${command.phrase}」执行失败：${(error as Error).message ?? error}`,
      };
    }
  }

  // ② 不是指令 → 有文本输入焦点就自动输入（用户明确要求：指令之外的识别文本输出到焦点）
  let focus: Awaited<ReturnType<typeof inputTextFocus>>;
  try {
    focus = await inputTextFocus();
  } catch (error) {
    return {
      kind: "failed",
      text,
      message: `获取输入焦点失败：${(error as Error).message ?? error}`,
    };
  }
  if (focus.focused) {
    if (!settings.autoType) {
      return {
        kind: "skipped",
        text,
        message: "焦点在输入框，但未开启「自动输入文字」",
      };
    }
    try {
      await inputText(text);
      if (settings.enterAfterType) await inputKeys("Enter");
      return {
        kind: "typed",
        text,
        message: focus.title ? `已输入到「${focus.title}」` : "已输入文字",
      };
    } catch (error) {
      return {
        kind: "failed",
        text,
        message: `自动输入失败：${(error as Error).message ?? error}`,
      };
    }
  }

  // ③ 兜底：没有输入焦点时写剪贴板
  if (settings.copyWhenNoFocus) {
    try {
      await clipboardWrite(text);
      return { kind: "copied", text, message: "焦点不在输入框，已复制到剪贴板" };
    } catch (error) {
      return {
        kind: "failed",
        text,
        message: `写剪贴板失败：${(error as Error).message ?? error}`,
      };
    }
  }

  return { kind: "skipped", text, message: "焦点不在输入框，未输入（也没有开启剪贴板兜底）" };
}
