/**
 * 操作录制接口 —— 对应 Rust `ipc/commands/macro_cmd.rs`。
 */
import { call } from "@/utils/tauri";
import type { MacroStep } from "@/api/types";

/** 录制停止时后端推来的事件（按 F10 或点停止都会触发） */
export const MACRO_STOPPED_EVENT = "hm://macro-record-stopped";

export function macroRecordStart(): Promise<void> {
  return call<void>("macro_record_start");
}

/** 停止录制并拿到步骤（如果是按 F10 停的，事件里已经带了一份） */
export function macroRecordStop(): Promise<MacroStep[]> {
  return call<MacroStep[]>("macro_record_stop");
}

export function macroRecordSnapshot(): Promise<MacroStep[]> {
  return call<MacroStep[]>("macro_record_snapshot");
}

export function macroIsRecording(): Promise<boolean> {
  return call<boolean>("macro_is_recording");
}

/** 回放一组步骤（后台线程） */
export function macroPlay(steps: MacroStep[]): Promise<void> {
  return call<void>("macro_play", { steps });
}
