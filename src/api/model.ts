/**
 * 模型接口 —— 对应 Rust `ipc/commands/model_cmd.rs`。
 * 进度走事件 `hm://model-progress`（见 `api/events.ts` 的 MODEL_PROGRESS）。
 */
import { call } from "@/utils/tauri";
import type { ModelView } from "@/api/types";

export function modelList(): Promise<ModelView[]> {
  return call<ModelView[]>("model_list");
}

/** 开始下载（立刻返回；进度看事件） */
export function modelDownload(id: string): Promise<void> {
  return call<void>("model_download", { id });
}

export function modelRemove(id: string): Promise<void> {
  return call<void>("model_remove", { id });
}

/** 登记一个本地目录（tab = gesture / voice；kind = hand / gesture / face / asr） */
export function modelAddLocal(
  tab: "gesture" | "voice",
  kind: "hand" | "gesture" | "face" | "asr",
  dir: string,
  title?: string,
): Promise<ModelView> {
  return call<ModelView>("model_add_local", { tab, kind, dir, title: title ?? null });
}

export function modelOpenDir(id: string): Promise<void> {
  return call<void>("model_open_dir", { id });
}
