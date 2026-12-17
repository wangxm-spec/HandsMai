/**
 * 自定义手势匹配：**录三遍**取平均做模板，实时逐帧比对。
 *
 * ## 两种手势
 * - **单姿势 `pose`**：三遍各取一帧特征向量 → 求平均模板；实时帧与模板的平均逐点距离
 *   小于阈值即命中（连续命中 `holdMs` 防抖）。
 * - **连续动作 `sequence`**：每遍录一串帧，线性重采样成 12 帧 → 三遍逐帧平均成模板；
 *   实时维护最近 12 个采样帧的滑动窗口，与模板逐帧平均距离小于阈值即命中。
 *   比对是「整段窗口对整段模板」，所以动作快一点慢一点都能对上（线性重采样把时间轴拉齐）。
 *
 * ## 阈值
 * 距离单位是「手掌尺寸归一化后的平均逐点位移」：
 * - 同一个人同一姿势重复录三遍，距离通常在 0.05~0.12；
 * - 不同手势之间通常 > 0.3。
 * 所以单姿势默认阈值 0.24、连续动作默认 0.3，用户可以在手势里单独调。
 */

import type { CustomGesture } from "@/api/types";
import { resampleFrames, sequenceDistance, vectorDistance } from "@/engine/geometry";

/** 连续动作模板 / 实时窗口的帧数 */
export const SEQUENCE_FRAMES = 12;
/** 录制遍数 */
export const RECORD_TAKES = 3;
/** 单姿势默认阈值 */
export const POSE_THRESHOLD = 0.24;
/** 连续动作默认阈值 */
export const SEQUENCE_THRESHOLD = 0.3;
/** 触发后的冷却（毫秒） */
const COOLDOWN_MS = 900;

export interface CustomMatch {
  gesture: CustomGesture;
  distance: number;
}

/** 三遍单姿势样本 → 平均模板 */
export function averagePoseSamples(samples: number[][][]): number[] | null {
  const vectors = samples
    .map((take) => take[0])
    .filter((vector): vector is number[] => Array.isArray(vector) && vector.length > 0);
  if (vectors.length === 0) return null;
  const dims = vectors[0].length;
  const out = new Array<number>(dims).fill(0);
  for (const vector of vectors) {
    if (vector.length !== dims) continue;
    for (let i = 0; i < dims; i += 1) out[i] += vector[i];
  }
  for (let i = 0; i < dims; i += 1) out[i] /= vectors.length;
  return out;
}

/** 三遍连续动作样本 → 固定 12 帧的平均模板 */
export function buildSequenceTemplate(samples: number[][][]): number[][] {
  const takes = samples
    .filter((take) => take.length > 0)
    .map((take) => resampleFrames(take, SEQUENCE_FRAMES));
  if (takes.length === 0) return [];
  const out: number[][] = [];
  for (let frame = 0; frame < SEQUENCE_FRAMES; frame += 1) {
    const vectors = takes.map((take) => take[frame]).filter((vector) => vector.length > 0);
    if (vectors.length === 0) {
      out.push([]);
      continue;
    }
    const dims = vectors[0].length;
    const avg = new Array<number>(dims).fill(0);
    for (const vector of vectors) {
      for (let i = 0; i < dims; i += 1) avg[i] += vector[i];
    }
    for (let i = 0; i < dims; i += 1) avg[i] /= vectors.length;
    out.push(avg);
  }
  return out;
}

/** 实时帧采样间隔（毫秒）：12 帧 ≈ 0.96 秒的动作 */
export const SAMPLE_INTERVAL_MS = 80;

/** 把连续录制的原始帧压成模板存储格式（存的是重采样后的 12 帧） */
export function normalizeSequenceTake(frames: number[][]): number[][] {
  return resampleFrames(frames, SEQUENCE_FRAMES);
}

export class CustomGestureMatcher {
  private poseItems: { gesture: CustomGesture; template: number[]; threshold: number }[] = [];
  private sequenceItems: { gesture: CustomGesture; template: number[][]; threshold: number }[] = [];
  private window: number[][] = [];
  private lastFired = new Map<string, number>();

  setGestures(gestures: CustomGesture[]): void {
    this.poseItems = [];
    this.sequenceItems = [];
    for (const gesture of gestures) {
      if (!gesture.enabled) continue;
      if (!Array.isArray(gesture.samples) || gesture.samples.length === 0) continue;
      if (gesture.kind === "pose") {
        const template = averagePoseSamples(gesture.samples);
        if (template) {
          this.poseItems.push({
            gesture,
            template,
            threshold: gesture.threshold ?? POSE_THRESHOLD,
          });
        }
      } else {
        const template = buildSequenceTemplate(gesture.samples);
        if (template.length > 0) {
          this.sequenceItems.push({
            gesture,
            template,
            threshold: gesture.threshold ?? SEQUENCE_THRESHOLD,
          });
        }
      }
    }
    for (const id of [...this.lastFired.keys()]) {
      if (!gestures.some((gesture) => gesture.id === id)) this.lastFired.delete(id);
    }
  }

  /** 实时采样一帧（每 `SAMPLE_INTERVAL_MS` 调一次） */
  pushWindowSample(vector: number[]): void {
    this.window.push(vector);
    if (this.window.length > SEQUENCE_FRAMES) this.window.shift();
  }

  clearWindow(): void {
    this.window = [];
  }

  private canFire(gesture: CustomGesture, now: number): boolean {
    const last = this.lastFired.get(gesture.id) ?? 0;
    return now - last >= COOLDOWN_MS;
  }

  private markFired(gesture: CustomGesture, now: number): void {
    this.lastFired.set(gesture.id, now);
  }

  /** 单姿势匹配：当前帧向量与所有姿势模板比，取最近且低于阈值的 */
  matchPose(vector: number[], now: number): CustomMatch | null {
    let best: CustomMatch | null = null;
    for (const item of this.poseItems) {
      if (!this.canFire(item.gesture, now)) continue;
      const distance = vectorDistance(vector, item.template);
      if (distance <= item.threshold && (!best || distance < best.distance)) {
        best = { gesture: item.gesture, distance };
      }
    }
    if (best) this.markFired(best.gesture, now);
    return best;
  }

  /** 连续动作匹配：窗口满 12 帧才比 */
  matchSequence(now: number): CustomMatch | null {
    if (this.window.length < SEQUENCE_FRAMES) return null;
    let best: CustomMatch | null = null;
    for (const item of this.sequenceItems) {
      if (!this.canFire(item.gesture, now)) continue;
      const distance = sequenceDistance(item.template, this.window);
      if (distance <= item.threshold && (!best || distance < best.distance)) {
        best = { gesture: item.gesture, distance };
      }
    }
    if (best) {
      this.markFired(best.gesture, now);
      // 触发后清空窗口，避免同一次动作在滑出窗口前反复命中
      this.window = [];
    }
    return best;
  }
}

/** 给界面看的手势摘要（一句话说明它绑定干什么） */
export function describeGestureKind(kind: CustomGesture["kind"]): string {
  return kind === "pose" ? "单姿势" : "连续动作";
}
