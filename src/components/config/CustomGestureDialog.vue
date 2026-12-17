<script setup lang="ts">
/**
 * **自定义手势录制 / 编辑弹窗**。
 *
 * 流程：打开摄像头（镜像画面，与引擎完全同一套特征）→ 选单姿势 / 连续动作 →
 * 录满三遍 → 命名、绑定动作、调阈值 → 保存到配置 `customGestures`。
 *
 * - 单姿势：每遍取当前帧的 63 维姿态向量（`samples = [[v], [v], [v]]`）；
 * - 连续动作：每遍连续采集约 1.6 秒的帧，用 `normalizeSequenceTake` 重采样成 12 帧。
 *
 * 保存时存的是**原始三遍样本**，模板平均在识别器里做（`CustomGestureMatcher`），
 * 这样以后改了平均 / 阈值策略不用重录。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { Action, CustomGesture } from "@/api/types";
import { useAppStore } from "@/stores/app";
import { openCamera, stopStream } from "@/engine/camera";
import {
  POSE_THRESHOLD,
  RECORD_TAKES,
  SEQUENCE_THRESHOLD,
  normalizeSequenceTake,
} from "@/engine/custom";
import { buildHandFeatures, describeHand, type HandFeatures } from "@/engine/geometry";
import { HandTracker } from "@/engine/hands";
import { defaultAction } from "@/utils/actionText";
import { humanizeError } from "@/utils/tauri";
import ActionEditor from "@/components/config/ActionEditor.vue";

const props = defineProps<{
  /** 编辑时就传原手势，新建时为 null */
  gesture: CustomGesture | null;
}>();

const emit = defineEmits<{
  (event: "close"): void;
  (event: "save", gesture: CustomGesture): void;
}>();

const KIND_TAG: Record<CustomGesture["kind"], string> = {
  pose: "单姿势",
  sequence: "连续动作",
};

const store = useAppStore();

const name = ref(props.gesture?.name ?? "");
const kind = ref<CustomGesture["kind"]>(props.gesture?.kind ?? "pose");
const action = ref<Action>(
  props.gesture?.action ? (JSON.parse(JSON.stringify(props.gesture.action)) as Action) : defaultAction("launch"),
);
const threshold = ref(
  props.gesture?.threshold ?? (kind.value === "pose" ? POSE_THRESHOLD : SEQUENCE_THRESHOLD),
);
/** 已录好的遍：每遍是一串帧（单姿势只有 1 帧） */
const takes = ref<number[][][]>(
  props.gesture ? (JSON.parse(JSON.stringify(props.gesture.samples)) as number[][][]) : [],
);

const previewCanvas = ref<HTMLCanvasElement | null>(null);
const loading = ref(true);
const errorText = ref("");
const statusText = ref("正在打开摄像头…");
const hasHand = ref(false);
const handText = ref("");
const recording = ref(false);
/** 连续动作采集进度 0~1 */
const progress = ref(0);
const countdown = ref(0);

const SEQUENCE_CAPTURE_MS = 1600;
const FRAME_MIN_MS = 32;

let stream: MediaStream | null = null;
let video: HTMLVideoElement | null = null;
let tracker: HandTracker | null = null;
let rafId = 0;
let disposed = false;
let latestVector: number[] | null = null;
let lastDetectAt = 0;
let captureFrames: number[][] = [];
let captureLastAt = 0;
let captureStartAt = 0;
let countdownTimer: number | null = null;

const takeCount = computed(() => takes.value.length);
const complete = computed(() => takeCount.value >= RECORD_TAKES);
const ready = computed(() => !loading.value && !errorText.value && hasHand.value);

function angleOptions(): { value: CustomGesture["kind"]; label: string; hint: string }[] {
  return [
    { value: "pose", label: "单姿势", hint: "摆好一个固定手势" },
    { value: "sequence", label: "连续动作", hint: "连续做一组动作（约 1.6 秒）" },
  ];
}

function setKind(next: CustomGesture["kind"]): void {
  if (kind.value === next) return;
  kind.value = next;
  takes.value = [];
  threshold.value = next === "pose" ? POSE_THRESHOLD : SEQUENCE_THRESHOLD;
  recording.value = false;
  progress.value = 0;
}

function pickHand(features: HandFeatures[]): HandFeatures | null {
  return features[0] ?? null;
}

function drawSkeleton(canvas: HTMLCanvasElement, hand: HandFeatures | null): void {
  const ctx = canvas.getContext("2d");
  if (!ctx || !hand) return;
  const w = canvas.width;
  const h = canvas.height;
  const color = hand.handedness === "Left" ? "#38bdf8" : "#a78bfa";
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, w / 240);
  ctx.lineCap = "round";
  const links: [number, number][] = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17],
  ];
  for (const [a, b] of links) {
    ctx.beginPath();
    ctx.moveTo(hand.landmarks[a].x * w, hand.landmarks[a].y * h);
    ctx.lineTo(hand.landmarks[b].x * w, hand.landmarks[b].y * h);
    ctx.stroke();
  }
  for (let i = 0; i < hand.landmarks.length; i += 1) {
    const p = hand.landmarks[i];
    const tip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    ctx.fillStyle = tip ? "#f97316" : "#ffffff";
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, tip ? 5 : 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

function loop(now: number): void {
  if (disposed) return;
  rafId = requestAnimationFrame(loop);
  const v = video;
  const canvas = previewCanvas.value;
  if (!v || !canvas || !tracker || v.readyState < 2 || v.videoWidth === 0) return;
  if (now - lastDetectAt < 40) return;
  lastDetectAt = now;

  const w = 480;
  const h = Math.round((w * v.videoHeight) / Math.max(1, v.videoWidth));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  // 镜像绘制（与引擎口径一致）
  ctx.save();
  ctx.translate(w, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(v, 0, 0, w, h);
  ctx.restore();

  const aspect = w / h;
  let hand: HandFeatures | null = null;
  try {
    const result = tracker.detect(canvas, now);
    const features = result.hands
      .map((item) => buildHandFeatures(item, aspect))
      .sort((a, b) => b.score - a.score);
    hand = pickHand(features);
  } catch {
    hand = null;
  }
  hasHand.value = Boolean(hand);
  if (hand) {
    latestVector = hand.vector;
    handText.value = describeHand(hand);
    drawSkeleton(canvas, hand);
  } else {
    latestVector = null;
    handText.value = "";
  }

  if (recording.value) {
    if (hand) {
      if (captureStartAt === 0) captureStartAt = now;
      if (now - captureLastAt >= FRAME_MIN_MS) {
        captureLastAt = now;
        captureFrames.push(hand.vector.slice());
      }
      progress.value = Math.min(1, (now - captureStartAt) / SEQUENCE_CAPTURE_MS);
      if (now - captureStartAt >= SEQUENCE_CAPTURE_MS) finishSequenceTake();
    } else {
      // 中途手离开画面：本遍作废
      recording.value = false;
      progress.value = 0;
      captureFrames = [];
      errorText.value = "录制中断：手离开了画面";
    }
  }
}

function beginTake(): void {
  if (countdown.value > 0 || recording.value) return;
  errorText.value = "";
  if (!tracker) {
    errorText.value = "手部模型还没加载好";
    return;
  }
  if (kind.value === "pose") {
    if (!latestVector) {
      errorText.value = "未检测到手";
      return;
    }
    takes.value.push([latestVector.slice()]);
    if (takes.value.length >= RECORD_TAKES) statusText.value = "三遍已录好，可以保存";
    return;
  }
  // 连续动作：先倒数再采集，给用户准备时间
  countdown.value = 3;
  countdownTimer = window.setInterval(() => {
    if (disposed) return;
    countdown.value -= 1;
    if (countdown.value <= 0) {
      if (countdownTimer !== null) window.clearInterval(countdownTimer);
      countdownTimer = null;
      startSequenceCapture();
    }
  }, 700);
}

function startSequenceCapture(): void {
  if (!latestVector) {
    errorText.value = "未检测到手";
    return;
  }
  captureFrames = [];
  captureStartAt = 0;
  captureLastAt = 0;
  progress.value = 0;
  recording.value = true;
}

function finishSequenceTake(): void {
  recording.value = false;
  progress.value = 0;
  const frames = captureFrames;
  captureFrames = [];
  if (frames.length < 4) {
    errorText.value = "动作太短，请重录";
    return;
  }
  takes.value.push(normalizeSequenceTake(frames));
  if (takes.value.length >= RECORD_TAKES) statusText.value = "三遍已录好，可以保存";
}

function resetTakes(): void {
  takes.value = [];
  errorText.value = "";
  recording.value = false;
  progress.value = 0;
  if (statusText.value.startsWith("三遍")) statusText.value = "";
}

function takeSummary(index: number): string {
  const take = takes.value[index];
  if (!take) return "未录";
  const frames = take.length;
  const vectors = take.filter((vector) => Array.isArray(vector) && vector.length > 0);
  if (kind.value === "pose") return vectors.length > 0 ? "已录 · 单帧" : "未录";
  return `已录 · ${frames} 帧`;
}

function thresholdHint(): string {
  if (threshold.value === 0) return "使用该类型的默认阈值";
  return `${threshold.value.toFixed(2)}（越小越严格）`;
}

async function save(): Promise<void> {
  if (!complete.value) {
    errorText.value = "需录满三遍";
    return;
  }
  if (recording.value) return;
  const title = name.value.trim() || `自定义手势 ${(store.settings?.customGestures.length ?? 0) + 1}`;
  const id = props.gesture?.id ?? `cg-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
  const samples = takes.value.slice(0, RECORD_TAKES).map((take) => take.map((vector) => vector.slice()));
  const payload: CustomGesture = {
    id,
    name: title,
    kind: kind.value,
    samples,
    action: JSON.parse(JSON.stringify(action.value)) as Action,
    enabled: props.gesture?.enabled ?? true,
    threshold: threshold.value > 0 ? Number(threshold.value.toFixed(2)) : undefined,
    createdAt: props.gesture?.createdAt ?? Date.now(),
  };
  emit("save", payload);
}

async function setup(): Promise<void> {
  const storeModels = store.models;
  const handModel = storeModels.find((item) => item.kind === "hand" && item.active && item.installed);
  if (!handModel) {
    loading.value = false;
    errorText.value = "还没有激活手部关键点模型，请先到「模型配置 → 手势识别模型」下载并启用";
    return;
  }
  try {
    tracker = await HandTracker.create({
      handModelUrl: handModel.fileUrl,
      numHands: 1,
    });
    const hardware = store.settings?.hardware;
    stream = await openCamera({
      deviceId: hardware?.cameraId || undefined,
      width: 640,
      height: 480,
      fps: 24,
    });
    video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = stream;
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("等待摄像头画面超时")), 6000);
      const done = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video!.onloadeddata = done;
      if (video!.readyState >= 2) done();
    });
    await video.play();
    if (disposed) return;
    loading.value = false;
    statusText.value = "把手伸到镜头前，摆好动作后点「录第 1 遍」";
    rafId = requestAnimationFrame(loop);
  } catch (error) {
    loading.value = false;
    errorText.value = humanizeError(error);
  }
}

onMounted(() => {
  void setup();
});

onBeforeUnmount(() => {
  disposed = true;
  if (countdownTimer !== null) window.clearInterval(countdownTimer);
  if (rafId) cancelAnimationFrame(rafId);
  stopStream(stream);
  stream = null;
  if (video) {
    video.srcObject = null;
    video = null;
  }
  try {
    tracker?.close();
  } catch {
    /* 已关闭 */
  }
  tracker = null;
});
</script>

<template>
  <div class="hm-modal-mask" @mousedown.self="emit('close')">
    <div class="hm-modal gesture-dialog">
      <div class="hm-modal__head">
        <span>{{ props.gesture ? "重录 / 编辑自定义手势" : "录制自定义手势" }}</span>
        <span class="hm-grow" />
        <span class="hm-badge hm-badge--accent">{{ KIND_TAG[kind] }}</span>
      </div>

      <div class="hm-modal__body gesture-dialog__body">
        <!-- 左：摄像头预览 -->
        <div class="gesture-dialog__preview">
          <div class="preview-frame">
            <canvas ref="previewCanvas" class="preview-frame__canvas" />
            <div v-if="loading" class="preview-frame__mask">正在打开摄像头…</div>
            <div v-else-if="errorText && !recording" class="preview-frame__mask preview-frame__mask--error">
              {{ errorText }}
            </div>
            <div v-else-if="!hasHand" class="preview-frame__mask preview-frame__mask--soft">未检测到手</div>
            <div v-if="hasHand" class="preview-frame__tag">{{ handText }}</div>
            <div v-if="countdown > 0" class="preview-frame__count">{{ countdown }}</div>
            <div v-if="recording" class="preview-frame__rec">
              <span class="rec-dot" />
              录制中 {{ Math.round(progress * 100) }}%
            </div>
          </div>
          <div class="preview-progress" :class="{ 'is-on': recording }">
            <span :style="{ width: `${progress * 100}%` }" />
          </div>
          <p class="preview-hint">
            {{ loading ? "正在准备…" : errorText || statusText || "把手伸到镜头前" }}
          </p>
        </div>

        <!-- 右：表单 -->
        <div class="gesture-dialog__form">
          <label class="form-item">
            <span class="form-item__label">手势名称</span>
            <input v-model="name" class="hm-input" type="text" maxlength="20" placeholder="例如：打响指、比心" />
          </label>

          <div class="form-item">
            <span class="form-item__label">手势类型</span>
            <div class="seg seg--block">
              <button
                v-for="item in angleOptions()"
                :key="item.value"
                type="button"
                :class="{ 'is-active': kind === item.value }"
                :title="item.hint"
                @click="setKind(item.value)"
              >
                {{ item.label }}
              </button>
            </div>
            <span class="form-item__hint">{{ angleOptions().find((item) => item.value === kind)?.hint }}</span>
          </div>

          <div class="form-item">
            <span class="form-item__label">录制</span>
            <div class="take-list">
              <div
                v-for="index in RECORD_TAKES"
                :key="index"
                class="take-item"
                :class="{ 'is-done': takes[index - 1] }"
              >
                <span class="take-item__no">{{ index }}</span>
                <span class="take-item__text">第 {{ index }} 遍</span>
                <span class="take-item__state">{{ takeSummary(index - 1) }}</span>
              </div>
            </div>
            <div class="take-actions">
              <button
                class="hm-btn hm-btn--primary hm-btn--sm"
                type="button"
                :disabled="!ready || complete || recording || countdown > 0"
                @click="beginTake"
              >
                {{ complete ? "三遍已录满" : `录第 ${takeCount + 1} 遍` }}
              </button>
              <button
                class="hm-btn hm-btn--sm"
                type="button"
                :disabled="takeCount === 0 || recording || countdown > 0"
                @click="resetTakes"
              >
                重录全部
              </button>
            </div>
          </div>

          <div class="form-item">
            <span class="form-item__label">命中后执行</span>
            <ActionEditor v-model="action" :macros="store.settings?.macros ?? []" compact />
          </div>

          <label class="form-item">
            <span class="form-item__label">
              匹配阈值
              <span class="form-item__value">{{ thresholdHint() }}</span>
            </span>
            <input v-model.number="threshold" type="range" min="0.1" max="0.55" step="0.01" />
            <span class="form-item__hint">与模板的平均距离低于它即命中；误触调小，不灵敏调大。</span>
          </label>
        </div>
      </div>

      <div class="hm-modal__foot">
        <span v-if="errorText && !loading" class="gesture-dialog__err">{{ errorText }}</span>
        <span class="hm-grow" />
        <button class="hm-btn" type="button" @click="emit('close')">取消</button>
        <button class="hm-btn hm-btn--primary" type="button" :disabled="!complete || recording" @click="save">
          {{ props.gesture ? "保存修改" : "保存手势" }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gesture-dialog {
  width: min(920px, calc(100vw - 48px));
}
.gesture-dialog__body {
  display: grid;
  grid-template-columns: 360px minmax(0, 1fr);
  gap: 22px;
  padding: 18px 20px;
}
.gesture-dialog__preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.preview-frame {
  position: relative;
  aspect-ratio: 4 / 3;
  border-radius: 12px;
  background: #0f1218;
  overflow: hidden;
  border: 1px solid var(--hm-border);
}
.preview-frame__canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.preview-frame__mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgb(10 12 18 / 0.7);
  color: #e6ecf5;
  font-size: 12.5px;
  text-align: center;
  line-height: 1.6;
}
.preview-frame__mask--error {
  background: rgb(44 16 14 / 0.86);
  color: #ffd9d4;
}
.preview-frame__mask--soft {
  background: rgb(10 12 18 / 0.45);
  color: #cfd6e2;
  font-size: 12px;
}
.preview-frame__tag {
  position: absolute;
  left: 10px;
  bottom: 10px;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgb(16 24 40 / 0.72);
  color: #fff;
  font-size: 11.5px;
}
.preview-frame__count {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(10 12 18 / 0.4);
  color: #fff;
  font-size: 58px;
  font-weight: 700;
  text-shadow: 0 4px 18px rgb(0 0 0 / 0.5);
}
.preview-frame__rec {
  position: absolute;
  right: 10px;
  top: 10px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgb(217 45 32 / 0.92);
  color: #fff;
  font-size: 11.5px;
}
.rec-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #fff;
  animation: rec-blink 0.9s ease-in-out infinite;
}
@keyframes rec-blink {
  50% {
    opacity: 0.25;
  }
}
.preview-progress {
  height: 5px;
  border-radius: 999px;
  background: var(--hm-panel-soft);
  overflow: hidden;
  opacity: 0.4;
}
.preview-progress.is-on {
  opacity: 1;
}
.preview-progress span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--hm-danger);
  transition: width 0.08s linear;
}
.preview-hint {
  margin: 0;
  min-height: 34px;
  color: var(--hm-text-soft);
  font-size: 12px;
  line-height: 1.5;
}

.gesture-dialog__form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.form-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.form-item__label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 600;
}
.form-item__value {
  color: var(--hm-accent);
  font-weight: 500;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.form-item__hint {
  color: var(--hm-text-dim);
  font-size: 11.5px;
  line-height: 1.5;
}
.form-item input[type="range"] {
  width: 100%;
  accent-color: var(--hm-accent);
  cursor: pointer;
}
.take-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.take-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--hm-border);
  border-radius: 8px;
  background: var(--hm-panel-soft);
  font-size: 12.5px;
}
.take-item.is-done {
  border-color: var(--hm-accent-border);
  background: var(--hm-accent-soft);
}
.take-item__no {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--hm-panel);
  border: 1px solid var(--hm-border);
  color: var(--hm-text-soft);
  font-size: 11.5px;
  font-weight: 600;
}
.take-item.is-done .take-item__no {
  background: var(--hm-accent);
  border-color: var(--hm-accent);
  color: #fff;
}
.take-item__text {
  flex: 1;
  font-weight: 600;
}
.take-item__state {
  color: var(--hm-text-soft);
  font-size: 11.5px;
}
.take-actions {
  display: flex;
  gap: 8px;
  margin-top: 2px;
}
.gesture-dialog__err {
  flex: 1;
  min-width: 0;
  color: var(--hm-danger);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (max-width: 820px) {
  .gesture-dialog__body {
    grid-template-columns: 1fr;
  }
}
</style>
