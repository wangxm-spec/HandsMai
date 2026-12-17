/**
 * Tauri 调用封装（与 Echo 同一套口径）。
 *
 * Rust 侧的错误统一是 `{ kind, code, message, need_relogin }`，
 * 这里把它包成 `HmError`，前端只 catch 一种东西。
 */
import { invoke } from "@tauri-apps/api/core";

export interface HmErrorShape {
  kind: string;
  code: number;
  message: string;
  need_relogin: boolean;
}

export class HmError extends Error {
  readonly kind: string;
  readonly code: number;
  readonly needRelogin: boolean;

  constructor(payload: HmErrorShape) {
    super(payload.message || "未知错误");
    this.name = "HmError";
    this.kind = payload.kind || "other";
    this.code = payload.code ?? 0;
    this.needRelogin = Boolean(payload.need_relogin);
  }
}

/** 已知的英文 IPC 错误 → 中文 */
const ENGLISH_MESSAGES: { match: RegExp; text: string }[] = [
  {
    match: /^command\s+\S+\s+not found/i,
    text: "命令不存在：前后端版本可能不一致（后端是旧程序），请重新启动程序。",
  },
  {
    match: /failed to acquire webview reference/i,
    text: "窗口已经不在了（可能刚被关闭），请重新打开窗口再试。",
  },
  {
    match: /(webview|window)[^.]*not found/i,
    text: "窗口不存在，可能已经被关闭了。",
  },
  {
    match: /(webview|window) with label [^.]*already exists/i,
    text: "同名窗口已经打开了，请先关掉再重开。",
  },
];

function translateBackendMessage(message: string): string {
  const text = (message ?? "").trim();
  if (!text) return "操作失败（后端没有返回错误信息）";
  const hit = ENGLISH_MESSAGES.find((item) => item.match.test(text));
  return hit ? hit.text : message;
}

function normalizeError(raw: unknown): HmError {
  if (raw instanceof HmError) return raw;
  if (raw && typeof raw === "object") {
    const candidate = raw as Partial<HmErrorShape>;
    if (typeof candidate.message === "string") {
      return new HmError({
        kind: candidate.kind ?? "other",
        code: candidate.code ?? 0,
        message: translateBackendMessage(candidate.message),
        need_relogin: candidate.need_relogin ?? false,
      });
    }
  }
  return new HmError({
    kind: "other",
    code: 0,
    message: translateBackendMessage(typeof raw === "string" ? raw : "调用失败（未知错误）"),
    need_relogin: false,
  });
}

/** 是否运行在 Tauri 容器里（浏览器里跑 `vite` 时为 false） */
export function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 调用一个 Tauri 命令 */
export async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!inTauri()) {
    throw new HmError({
      kind: "other",
      code: 0,
      message: `当前不在 Tauri 容器中，无法调用命令 ${command}（请用 pnpm run 启动）`,
      need_relogin: false,
    });
  }
  try {
    return await invoke<T>(command, args);
  } catch (raw) {
    throw normalizeError(raw);
  }
}

/** 错误提示文案（把技术错误翻译成给人看的话） */
export function humanizeError(error: unknown): string {
  const err = normalizeError(error);
  return err.message;
}
