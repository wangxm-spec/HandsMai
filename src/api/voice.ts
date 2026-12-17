/**
 * 语音接口 —— 对应 Rust `ipc/commands/voice_cmd.rs`。
 */
import { call } from "@/utils/tauri";

/** 麦克风列表（Rust cpal 侧的名称） */
export function voiceDevices(): Promise<string[]> {
  return call<string[]>("voice_devices");
}

/** 开始录音（micName 为空用默认麦克风） */
export function voiceRecordStart(micName?: string, gain?: number): Promise<void> {
  return call<void>("voice_record_start", { micName: micName ?? null, gain: gain ?? null });
}

/** 停止录音并识别，返回文字（可能为空串） */
export function voiceRecordStop(): Promise<string> {
  return call<string>("voice_record_stop");
}

export function voiceRecordCancel(): Promise<void> {
  return call<void>("voice_record_cancel");
}

export function voiceIsRecording(): Promise<boolean> {
  return call<boolean>("voice_is_recording");
}

/* —— 流式（实时出字）—— */

/** 一句部分识别结果（`hm://voice-partial` 事件载荷） */
export interface VoicePartial {
  text: string;
  /** true = 整段结束的尾巴句；false = 说话中途的逐句 */
  final: boolean;
}

/** 开始流式录音 + 实时识别（逐句出字走 `hm://voice-partial` 事件） */
export function voiceStreamStart(micName?: string, gain?: number): Promise<void> {
  return call<void>("voice_stream_start", { micName: micName ?? null, gain: gain ?? null });
}

/** 停止流式识别：flush 尾巴句后返回 */
export function voiceStreamStop(): Promise<void> {
  return call<void>("voice_stream_stop");
}

/** 取消流式识别：丢弃尾巴句 */
export function voiceStreamCancel(): Promise<void> {
  return call<void>("voice_stream_cancel");
}
