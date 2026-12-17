<script setup lang="ts">
/**
 * **硬件配置**：摄像头（多摄像头切换、分辨率 / 帧率、镜像）与麦克风（设备、增益、试录）。
 *
 * 摄像头列表来自 WebView 的 `enumerateDevices`（`engine/camera.ts`），
 * 麦克风列表来自 Rust `cpal`（`voice_devices`）—— 两边不是同一套枚举，
 * 所以麦克风是字符串名字，摄像头是 deviceId。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as appApi from "@/api/app";
import * as voiceApi from "@/api/voice";
import { useAppStore } from "@/stores/app";
import { listCameras, openCamera, stopStream, type CameraDevice } from "@/engine/camera";
import { humanizeError } from "@/utils/tauri";

const store = useAppStore();
const toast = ref("");
const toastError = ref(false);

const cameras = ref<CameraDevice[]>([]);
const mics = ref<string[]>([]);
const loadingCameras = ref(false);
const loadingMics = ref(false);
const cameraError = ref("");

const previewCanvas = ref<HTMLCanvasElement | null>(null);
let stream: MediaStream | null = null;
let video: HTMLVideoElement | null = null;
let rafId = 0;
let disposed = false;

const micTesting = ref(false);
const micBusy = ref(false);
const micResult = ref("");
const detecting = ref(false);

const RESOLUTIONS = [
  { value: "640x480", label: "640 × 480（推荐）" },
  { value: "800x600", label: "800 × 600" },
  { value: "960x540", label: "960 × 540" },
  { value: "1280x720", label: "1280 × 720（720P）" },
  { value: "1280x960", label: "1280 × 960" },
  { value: "1600x900", label: "1600 × 900" },
  { value: "1920x1080", label: "1920 × 1080（1080P）" },
  { value: "2560x1440", label: "2560 × 1440（2K）" },
  { value: "3840x2160", label: "3840 × 2160（4K）" },
];
const FPS_OPTIONS = [10, 12, 15, 20, 24, 25, 30, 48, 60, 80, 120, 240];

const resolution = computed({
  get: () => {
    const hw = store.settings?.hardware;
    return hw ? `${hw.width}x${hw.height}` : "640x480";
  },
  set: (value: string) => {
    if (!store.settings) return;
    const [width, height] = value.split("x").map(Number);
    store.settings.hardware.width = width;
    store.settings.hardware.height = height;
    void persist(true);
  },
});

/** 取显卡渲染器名称（只用来区分独显 / 软渲染，不用于展示） */
function gpuRenderer(): string {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    if (!gl) return "";
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  } catch {
    return "";
  }
}

/** 按 CPU 核数 / 内存 / 是否有独显挑一档采集设置 */
function pickRecommended(
  cores: number,
  memoryMb: number,
): { width: number; height: number; fps: number } {
  const gpu = gpuRenderer();
  const software = /swiftshader|basic render|llvmpipe|software/i.test(gpu);
  const discrete = /nvidia|geforce|rtx|gtx|radeon|rx\s|arc\s/i.test(gpu);
  const memKnown = memoryMb > 0;
  // 识别只在 640 宽的工作画布上跑：采集超过 1280×720 不会更准，只会白白增加采集与缩放的开销
  if (software) return { width: 640, height: 480, fps: 24 };
  if (cores >= 16 && (!memKnown || memoryMb >= 30000) && discrete) {
    return { width: 1280, height: 720, fps: 60 };
  }
  if (cores >= 8 && (!memKnown || memoryMb >= 15000)) {
    return { width: 1280, height: 720, fps: 30 };
  }
  if (cores >= 4 && (!memKnown || memoryMb >= 7000)) {
    return { width: 1280, height: 720, fps: 24 };
  }
  return { width: 640, height: 480, fps: 24 };
}

/** 推荐设置：检测本机硬件 → 写入分辨率 / 帧率 → 重启预览 */
async function applyRecommended(): Promise<void> {
  if (!store.settings || detecting.value) return;
  detecting.value = true;
  try {
    let cores = navigator.hardwareConcurrency || 4;
    let memoryMb = 0;
    try {
      const info = await appApi.hardwareInfo();
      cores = info.cpuCores || cores;
      memoryMb = info.memoryMb;
    } catch {
      /* 读不到就用 CPU 核数估算 */
    }
    const rec = pickRecommended(cores, memoryMb);
    store.settings.hardware.width = rec.width;
    store.settings.hardware.height = rec.height;
    store.settings.hardware.fps = rec.fps;
    await store.save();
    await startPreview();
    flash(`推荐设置：${rec.width} × ${rec.height} · ${rec.fps} FPS`);
  } catch (error) {
    flash(humanizeError(error), true);
  } finally {
    detecting.value = false;
  }
}

function flash(text: string, isError = false): void {
  toast.value = text;
  toastError.value = isError;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2400);
}

async function persist(restartPreview = false): Promise<void> {
  try {
    await store.save();
    if (restartPreview) await startPreview();
  } catch (error) {
    flash(humanizeError(error), true);
  }
}

async function refreshCameras(): Promise<void> {
  loadingCameras.value = true;
  cameraError.value = "";
  try {
    cameras.value = await listCameras();
  } catch (error) {
    cameraError.value = humanizeError(error);
  } finally {
    loadingCameras.value = false;
  }
}

async function refreshMics(): Promise<void> {
  loadingMics.value = true;
  try {
    mics.value = await voiceApi.voiceDevices();
  } catch {
    mics.value = [];
  } finally {
    loadingMics.value = false;
  }
}

async function selectCamera(event: Event): Promise<void> {
  if (!store.settings) return;
  const deviceId = (event.target as HTMLSelectElement).value;
  const device = cameras.value.find((item) => item.deviceId === deviceId);
  store.settings.hardware.cameraId = deviceId;
  store.settings.hardware.cameraLabel = device?.label ?? "";
  await persist(true);
}

function stopPreview(): void {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  stopStream(stream);
  stream = null;
  if (video) {
    video.srcObject = null;
    video = null;
  }
}

function drawLoop(): void {
  if (disposed) return;
  rafId = requestAnimationFrame(drawLoop);
  const v = video;
  const canvas = previewCanvas.value;
  if (!v || !canvas || v.readyState < 2 || v.videoWidth === 0) return;
  const w = 480;
  const h = Math.round((w * v.videoHeight) / Math.max(1, v.videoWidth));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const mirror = store.settings?.hardware.mirror ?? true;
  ctx.save();
  if (mirror) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(v, 0, 0, w, h);
  ctx.restore();
}

async function startPreview(): Promise<void> {
  stopPreview();
  cameraError.value = "";
  const hardware = store.settings?.hardware;
  if (!hardware) return;
  try {
    stream = await openCamera({
      deviceId: hardware.cameraId || undefined,
      width: hardware.width,
      height: hardware.height,
      fps: hardware.fps,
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
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(drawLoop);
  } catch (error) {
    cameraError.value = humanizeError(error);
  }
}

async function toggleMirror(): Promise<void> {
  if (!store.settings) return;
  store.settings.hardware.mirror = !store.settings.hardware.mirror;
  await persist();
}

async function selectMic(event: Event): Promise<void> {
  if (!store.settings) return;
  store.settings.hardware.micName = (event.target as HTMLSelectElement).value;
  await persist();
}

let gainTimer: number | null = null;
function onGainInput(): void {
  if (gainTimer !== null) window.clearTimeout(gainTimer);
  gainTimer = window.setTimeout(() => {
    gainTimer = null;
    void persist();
  }, 350);
}

async function startMicTest(): Promise<void> {
  if (micBusy.value || micTesting.value) return;
  if (!store.settings) return;
  micBusy.value = true;
  micResult.value = "";
  try {
    await voiceApi.voiceRecordStart(
      store.settings.hardware.micName || undefined,
      store.settings.hardware.micGain,
    );
    micTesting.value = true;
    flash("开始试录");
  } catch (error) {
    flash(humanizeError(error), true);
  } finally {
    micBusy.value = false;
  }
}

async function stopMicTest(): Promise<void> {
  if (micBusy.value || !micTesting.value) return;
  micBusy.value = true;
  try {
    const text = await voiceApi.voiceRecordStop();
    micTesting.value = false;
    micResult.value = text || "（没有识别到内容：检查麦克风、增益或是否已激活语音模型）";
  } catch (error) {
    micTesting.value = false;
    flash(humanizeError(error), true);
  } finally {
    micBusy.value = false;
  }
}

async function cancelMicTest(): Promise<void> {
  if (!micTesting.value || micBusy.value) return;
  try {
    await voiceApi.voiceRecordCancel();
  } catch {
    /* 取消失败忽略 */
  }
  micTesting.value = false;
}

// 帧率改了立刻按新参数重开预览并写盘（watcher 在值变化后触发，不依赖 @change）
watch(
  () => store.settings?.hardware.fps,
  () => {
    void persist(true);
  },
);

onMounted(async () => {
  await store.ensureBootstrapped();
  await Promise.all([refreshCameras(), refreshMics()]);
  await startPreview();
});

onBeforeUnmount(() => {
  disposed = true;
  if (gainTimer !== null) window.clearTimeout(gainTimer);
  if (micTesting.value) void cancelMicTest();
  stopPreview();
});
</script>

<template>
  <div v-if="store.settings" class="hardware-panel">
    <!-- 摄像头 -->
    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">摄像头</span>
        <span class="hm-grow" />
        <button
          class="hm-btn hm-btn--sm hm-btn--soft"
          type="button"
          :disabled="detecting"
          title="按当前电脑配置推荐分辨率与识别帧率"
          @click="applyRecommended"
        >
          {{ detecting ? "检测中…" : "推荐设置" }}
        </button>
      </div>

      <div class="camera-body">
        <div class="camera-preview">
          <canvas ref="previewCanvas" class="camera-preview__canvas" />
          <div v-if="cameraError" class="camera-preview__mask">{{ cameraError }}</div>
          <div v-else-if="loadingCameras" class="camera-preview__mask">正在读取摄像头…</div>
        </div>

        <div class="camera-fields">
          <label class="field">
            <span class="field__label">摄像头设备</span>
            <div class="field__row">
              <select
                class="hm-select"
                :value="store.settings.hardware.cameraId"
                @change="selectCamera"
              >
                <option value="">系统默认</option>
                <option v-for="item in cameras" :key="item.deviceId" :value="item.deviceId">
                  {{ item.label }}
                </option>
              </select>
              <button
                class="hm-btn hm-btn--sm"
                type="button"
                :disabled="loadingCameras"
                @click="refreshCameras"
              >
                刷新
              </button>
            </div>
            <span class="field__hint">
              {{ cameras.length > 0 ? `${cameras.length} 个摄像头` : "未检测到摄像头" }}
            </span>
          </label>

          <label class="field">
            <span class="field__label">分辨率</span>
            <select v-model="resolution" class="hm-select">
              <option v-for="item in RESOLUTIONS" :key="item.value" :value="item.value">
                {{ item.label }}
              </option>
            </select>
            <span class="field__hint">仅影响采集清晰度与占用。</span>
          </label>

          <label class="field">
            <span class="field__label">识别帧率</span>
            <select v-model.number="store.settings.hardware.fps" class="hm-select">
              <option v-for="item in FPS_OPTIONS" :key="item" :value="item">{{ item }} FPS</option>
            </select>
            <span class="field__hint">越高越跟手，占用也越高（上限 60）。</span>
          </label>

          <div class="field field--row">
            <div>
              <div class="field__label">画面镜像</div>
              <div class="field__hint">左右翻转画面</div>
            </div>
            <button
              class="hm-switch"
              type="button"
              role="switch"
              :aria-checked="store.settings.hardware.mirror"
              :class="{ 'is-on': store.settings.hardware.mirror }"
              @click="toggleMirror"
            />
          </div>
        </div>
      </div>
    </section>

    <!-- 麦克风 -->
    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">麦克风</span>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">输入设备</div>
        </div>
        <div class="set-row__control">
          <select
            class="hm-select mic-select"
            :value="store.settings.hardware.micName"
            @change="selectMic"
          >
            <option value="">系统默认</option>
            <option v-for="name in mics" :key="name" :value="name">{{ name }}</option>
          </select>
          <button
            class="hm-btn hm-btn--sm"
            type="button"
            :disabled="loadingMics"
            @click="refreshMics"
          >
            刷新
          </button>
        </div>
      </div>

      <div class="set-sliders">
        <label class="slider-item">
          <div class="slider-item__top">
            <b>录音增益</b>
            <span class="slider-item__value"
              >{{ store.settings.hardware.micGain.toFixed(1) }}×</span
            >
          </div>
          <input
            v-model.number="store.settings.hardware.micGain"
            type="range"
            min="0.4"
            max="3"
            step="0.1"
            @input="onGainInput"
          />
          <span class="slider-item__hint">声音偏小时调大。</span>
        </label>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">试录与识别</div>
          <div class="set-row__desc">说一句话，点停止并识别</div>
        </div>
        <div class="set-row__control">
          <template v-if="!micTesting">
            <button
              class="hm-btn hm-btn--soft"
              type="button"
              :disabled="micBusy"
              @click="startMicTest"
            >
              开始试录
            </button>
          </template>
          <template v-else>
            <button
              class="hm-btn hm-btn--primary"
              type="button"
              :disabled="micBusy"
              @click="stopMicTest"
            >
              停止并识别
            </button>
            <button class="hm-btn" type="button" :disabled="micBusy" @click="cancelMicTest">
              取消
            </button>
          </template>
        </div>
      </div>

      <div v-if="micResult" class="mic-result">
        <span class="mic-result__label">识别结果</span>
        <span class="mic-result__text">{{ micResult }}</span>
      </div>
    </section>

    <transition name="fade">
      <div v-if="toast" class="panel-toast" :class="{ 'is-error': toastError }">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.camera-body {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  gap: 20px;
  padding: 16px 18px;
}
.camera-preview {
  position: relative;
  aspect-ratio: 4 / 3;
  border-radius: 12px;
  background: #0f1218;
  border: 1px solid var(--hm-border);
  overflow: hidden;
  align-self: start;
}
.camera-preview__canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.camera-preview__mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px;
  background: rgb(10 12 18 / 0.72);
  color: #e6ecf5;
  font-size: 12.5px;
  text-align: center;
  line-height: 1.55;
}
.camera-fields {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.field--row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.field__label {
  font-size: 12.5px;
  font-weight: 600;
}
.field__row {
  display: flex;
  gap: 8px;
}
.field__hint {
  color: var(--hm-text-dim);
  font-size: 11.5px;
  line-height: 1.5;
}
.mic-select {
  min-width: 220px;
  max-width: 300px;
}
.mic-result {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 12px 18px 14px;
  border-top: 1px solid var(--hm-border);
  font-size: 12.5px;
}
.mic-result__label {
  flex: none;
  color: var(--hm-text-dim);
  font-size: 11.5px;
}
.mic-result__text {
  color: var(--hm-text);
  user-select: text;
}
.panel-toast {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  z-index: 80;
  padding: 8px 16px;
  border-radius: 9px;
  background: rgb(16 24 40 / 0.88);
  color: #fff;
  font-size: 12.5px;
}
.panel-toast.is-error {
  background: rgb(217 45 32 / 0.92);
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.18s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
@media (max-width: 900px) {
  .camera-body {
    grid-template-columns: 1fr;
  }
}
</style>
