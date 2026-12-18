<script setup lang="ts">
/**
 * **主窗**（`#/main`）：进入即启动的标志性窗口。
 *
 * - 顶部：识别状态（运行 / 暂停 / 出错 + 当前手势）
 * - 中部：实时预览（骨架 + 嘴位）、暂停 / 继续、打开配置、重新加载
 * - 下部：最近截图（`runtime/shots` 的暂时存放，点缩略图重新进浮层）、最近事件
 *
 * 进程启动时后端已经决定开哪个窗：已配置 → 本窗并在这里自动 `runtime.start()`；
 * 没配置 → 直接开配置窗，本页会显示一个「去配置」的空状态。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import TitleBar from "@/components/common/TitleBar.vue";
import * as appApi from "@/api/app";
import * as shotApi from "@/api/shot";
import type { HistoryView, ModelProgress } from "@/api/types";
import { useAppStore } from "@/stores/app";
import { engineEvents, engineStatus, runtime, voiceTranscript } from "@/engine/runtime";
import { MODE_TEXT } from "@/engine/gestures";
import { humanizeError } from "@/utils/tauri";

const store = useAppStore();
const previewCanvas = ref<HTMLCanvasElement | null>(null);
const history = ref<HistoryView[]>([]);
const toast = ref("");

let unbindPreview: (() => void) | null = null;
let unlistenShots: (() => void) | null = null;
let unlistenConfig: (() => void) | null = null;

const running = computed(() => engineStatus.phase === "running");
const suspending = ref(false);
/** 主界面是否置顶（持久化在 settings.system.alwaysOnTop） */
const alwaysOnTop = ref(false);
const pinBusy = ref(false);

const phaseText = computed(() => {
  if (!store.configured) return "尚未配置";
  if (store.suspended) return "识别已暂停";
  switch (engineStatus.phase) {
    case "loading":
      return "正在启动识别…";
    case "running":
      return "识别中";
    case "error":
      return "启动失败";
    default:
      return "未启动";
  }
});

const headline = computed(() => {
  if (!store.configured) return "还没有可用的手部模型";
  if (engineStatus.phase === "error") return "识别启动失败";
  if (engineStatus.phase === "loading") return "加载模型与摄像头…";
  if (store.suspended) return "识别已暂停";
  if (engineStatus.phase !== "running") return "识别未运行";
  if (engineStatus.voiceActive) return "正在聆听";
  if (engineStatus.gestureMode === "idle") return "等待手势";
  return MODE_TEXT[engineStatus.gestureMode];
});

const subline = computed(() => {
  if (!store.configured) return "在「模型配置」中下载并启用手部关键点模型";
  if (engineStatus.phase === "error") return engineStatus.error;
  if (engineStatus.phase === "loading") return "正在加载模型与摄像头";
  if (store.suspended) return "点击「继续识别」恢复";
  if (engineStatus.phase !== "running") return "";
  if (engineStatus.voiceActive) return "👍 发送 / 👎 取消 / 放下手结束";
  return engineStatus.gestureLabel || "比出食指移动光标";
});

const modelsSummary = computed(() => {
  const active = store.models.filter((model) => model.active);
  return active.map((model) => model.title.replace(/（.*?）/, "")).join(" · ") || "未激活模型";
});

/** 正在下载的模型（没有则 null） */
const downloading = computed<ModelProgress | null>(() => {
  const list = Object.values(store.progress);
  return list.find((item) => item.phase === "download" || item.phase === "extract") ?? null;
});

async function loadHistory(): Promise<void> {
  try {
    history.value = await shotApi.shotHistory(24);
  } catch {
    /* 浮层 / 主窗切换瞬间忽略 */
  }
}

function flash(text: string): void {
  toast.value = text;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2200);
}

async function openSettings(): Promise<void> {
  await appApi.openWindow("settings");
}

async function applyAlwaysOnTop(): Promise<void> {
  const next = !alwaysOnTop.value;
  if (pinBusy.value) return;
  pinBusy.value = true;
  try {
    await getCurrentWindow().setAlwaysOnTop(next);
    alwaysOnTop.value = next;
    await store.mutate((draft) => {
      draft.system.alwaysOnTop = next;
    });
    flash(next ? "已置顶" : "已取消置顶");
  } catch (error) {
    flash(humanizeError(error));
  } finally {
    pinBusy.value = false;
  }
}

async function openDebug(): Promise<void> {
  await appApi.openWindow("debug");
}

async function toggleSuspend(): Promise<void> {
  if (suspending.value) return;
  suspending.value = true;
  try {
    await store.setSuspended(!store.suspended);
  } catch (error) {
    flash(humanizeError(error));
  } finally {
    suspending.value = false;
  }
}

async function restart(): Promise<void> {
  if (!store.configured) {
    await openSettings();
    return;
  }
  if (store.suspended) await store.setSuspended(false);
  await runtime.restart();
}

async function openShot(id: string): Promise<void> {
  try {
    await shotApi.shotOpen(id);
  } catch (error) {
    flash(humanizeError(error));
    void loadHistory();
  }
}

async function removeShot(id: string): Promise<void> {
  try {
    await shotApi.shotHistoryDelete(id);
    await loadHistory();
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function clearShots(): Promise<void> {
  if (history.value.length === 0) return;
  try {
    await shotApi.shotHistoryClear();
    await loadHistory();
    flash("已清空暂存截图");
  } catch (error) {
    flash(humanizeError(error));
  }
}

function formatTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}:${String(
    date.getSeconds(),
  ).padStart(2, "0")}`;
}

const KIND_LABEL: Record<string, string> = {
  engine: "引擎",
  cursor: "光标",
  click: "点击",
  drag: "拖拽",
  rightdrag: "右键拖动",
  scroll: "滚动",
  zoom: "缩放（手掌开合）",
  pause: "暂停",
  voice: "语音",
  shot: "截图",
  frame: "取景",
  custom: "自定义",
  face: "人脸",
  privacy: "隐私黑屏",
  error: "错误",
  warn: "提示",
};

onMounted(async () => {
  await store.ensureBootstrapped();
  await store.initListeners();
  alwaysOnTop.value = Boolean(store.settings?.system.alwaysOnTop);
  void getCurrentWindow()
    .setAlwaysOnTop(alwaysOnTop.value)
    .catch(() => undefined);
  await loadHistory();
  if (previewCanvas.value) {
    // 预览画布按推理尺寸绘制，样式拉满容器
    unbindPreview = runtime.bindPreview(previewCanvas.value, { skeleton: true });
  }
  unlistenShots = await listen<string>("hm://shots-changed", () => {
    void loadHistory();
  }).catch(() => null);
  unlistenConfig = await listen<unknown>("hm://config-changed", () => {
    // 设置窗激活了模型后，主窗需要（重新）启动
    window.setTimeout(() => {
      if (!store.configured) return;
      if (!runtime.isRunning() && engineStatus.phase !== "loading") void runtime.start();
    }, 150);
  });
  if (store.configured) {
    void runtime.start();
  }
});

onBeforeUnmount(() => {
  unbindPreview?.();
  unlistenShots?.();
  unlistenConfig?.();
});
</script>

<template>
  <div class="main-page">
    <TitleBar subtitle="手势 · 语音控制电脑">
      <template #actions>
        <button
          class="hm-icon-btn main-pin"
          :class="{ 'is-on': alwaysOnTop }"
          type="button"
          :title="alwaysOnTop ? '取消置顶' : '置顶'"
          :aria-pressed="alwaysOnTop"
          :disabled="pinBusy"
          @click="applyAlwaysOnTop"
        >
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M12 17v5" />
            <path
              d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"
            />
          </svg>
        </button>
        <button class="hm-icon-btn" type="button" title="调试界面" @click="openDebug">
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path
              d="M8 9h8M9 4l1.5 3M15 4l-1.5 3M5 13a7 7 0 0 1 14 0v3a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z"
            />
            <path d="M9 15h.01M15 15h.01" />
          </svg>
        </button>
        <button class="hm-icon-btn" type="button" title="配置" @click="openSettings">
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <circle cx="12" cy="12" r="3" />
            <path
              d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"
            />
          </svg>
        </button>
      </template>
    </TitleBar>

    <div class="main-scroll hm-scroll">
      <!-- 没配置 / 引导卡片 -->
      <section v-if="!store.configured" class="card welcome">
        <div class="welcome__icon">
          <svg
            width="30"
            height="30"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path
              d="M7 11V6.5a1.5 1.5 0 0 1 3 0V11M10 10V4.5a1.5 1.5 0 0 1 3 0V10M13 10V5a1.5 1.5 0 0 1 3 0v6M16 11V8a1.5 1.5 0 0 1 3 0v6a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7L3.6 14a1.5 1.5 0 0 1 2.5-1.7L7 13"
            />
          </svg>
        </div>
        <h2>尚未配置模型</h2>
        <p>在「模型配置」中下载并启用手部关键点模型。</p>
        <button class="hm-btn hm-btn--primary" type="button" @click="openSettings">打开配置</button>
      </section>

      <template v-else>
        <!-- 状态卡 -->
        <section class="hero" :class="`hero--${engineStatus.phase}`">
          <div class="hero__ring" :class="{ 'is-on': running && !store.suspended }">
            <svg
              width="26"
              height="26"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path
                d="M7 11V6.5a1.5 1.5 0 0 1 3 0V11M10 10V4.5a1.5 1.5 0 0 1 3 0V10M13 10V5a1.5 1.5 0 0 1 3 0v6M16 11V8a1.5 1.5 0 0 1 3 0v6a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7L3.6 14a1.5 1.5 0 0 1 2.5-1.7L7 13"
              />
            </svg>
          </div>
          <div class="hm-grow">
            <div class="hero__eyebrow">{{ phaseText }}</div>
            <div class="hero__title">{{ headline }}</div>
            <div class="hero__sub">{{ subline }}</div>
          </div>
        </section>

        <!-- 下载提示 -->
        <section v-if="downloading" class="card download-card">
          <div class="hm-row">
            <span class="hm-grow hm-muted">{{ downloading.message }}</span>
            <span class="hm-dim">{{ downloading.percent.toFixed(0) }}%</span>
          </div>
          <div class="progress"><span :style="{ width: `${downloading.percent}%` }" /></div>
        </section>

        <!-- 实时画面 -->
        <section class="card preview-card">
          <div class="card__head">
            <span class="card__title">实时画面</span>
            <span class="hm-badge" :class="{ 'hm-badge--accent': running }"
              >{{ engineStatus.fps }} FPS</span
            >
            <span class="hm-badge">{{ engineStatus.handCount }} 手</span>
            <span class="hm-badge" :class="{ 'hm-badge--success': engineStatus.faceVisible }">
              {{ engineStatus.faceVisible ? "已定位嘴部" : "未检测到人脸" }}
            </span>
          </div>
          <div class="preview-box">
            <canvas ref="previewCanvas" class="preview-canvas" />
            <div v-if="!running" class="preview-mask">
              <span>{{
                engineStatus.phase === "loading"
                  ? "正在打开摄像头…"
                  : engineStatus.error || "识别未运行"
              }}</span>
              <button
                v-if="engineStatus.phase !== 'loading'"
                class="hm-btn hm-btn--sm hm-btn--primary"
                type="button"
                @click="restart"
              >
                启动识别
              </button>
            </div>
            <div v-if="engineStatus.voiceActive" class="voice-pill">
              <span class="voice-pill__dot" />
              正在聆听
            </div>
            <!-- 语音实时出字 / 待确认 -->
            <div v-if="voiceTranscript.listening || voiceTranscript.pending" class="voice-transcript">
              <div class="voice-transcript__text">
                {{ voiceTranscript.text || (voiceTranscript.listening ? "…" : "") }}
              </div>
              <div v-if="voiceTranscript.pending" class="voice-transcript__hint">
                竖大拇指朝上发送 · 朝下丢弃
              </div>
            </div>
          </div>
          <div class="preview-foot">
            <span class="hm-dim hm-grow">{{ modelsSummary }}</span>
            <span v-if="engineStatus.gestureClassifier" class="hm-badge hm-badge--accent">{{
              engineStatus.gestureClassifier
            }}</span>
          </div>
        </section>

        <!-- 操作按钮 -->
        <section class="action-row">
          <button
            class="hm-btn hm-btn--primary action-row__main"
            type="button"
            :disabled="suspending"
            @click="toggleSuspend"
          >
            {{ store.suspended ? "继续识别" : "暂停识别" }}
          </button>
          <button class="hm-btn" type="button" @click="openSettings">配置</button>
          <button class="hm-btn" type="button" @click="restart">重新加载</button>
        </section>

        <!-- 最近截图（暂时存放） -->
        <section class="card">
          <div class="card__head">
            <span class="card__title">最近截图</span>
            <span class="hm-badge">{{ history.length }} 张暂存</span>
            <span class="hm-grow" />
            <button
              class="hm-btn hm-btn--ghost hm-btn--sm"
              type="button"
              :disabled="history.length === 0"
              @click="clearShots"
            >
              清空
            </button>
          </div>
          <div v-if="history.length === 0" class="shots-empty">暂无截图</div>
          <div v-else class="shots-strip">
            <div
              v-for="item in history"
              :key="item.id"
              class="shot-thumb"
              :title="`${item.width} × ${item.height}`"
            >
              <button class="shot-thumb__open" type="button" @click="openShot(item.id)">
                <img :src="item.url" :alt="`截图 ${item.id}`" loading="lazy" />
              </button>
              <button
                class="shot-thumb__del"
                type="button"
                title="删除这张"
                @click="removeShot(item.id)"
              >
                ×
              </button>
            </div>
          </div>
        </section>

        <!-- 最近事件 -->
        <section class="card">
          <div class="card__head">
            <span class="card__title">最近事件</span>
            <span class="hm-grow" />
          </div>
          <div v-if="engineEvents.length === 0" class="shots-empty">暂无事件</div>
          <ul v-else class="event-list">
            <li
              v-for="event in engineEvents.slice(0, 6)"
              :key="event.id"
              class="event-item"
              :class="`is-${event.kind}`"
            >
              <span class="event-item__time">{{ formatTime(event.at) }}</span>
              <span class="event-item__kind">{{ KIND_LABEL[event.kind] ?? event.kind }}</span>
              <span class="event-item__text">{{ event.text }}</span>
            </li>
          </ul>
        </section>
      </template>
    </div>

    <transition name="fade">
      <div v-if="toast" class="main-toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.main-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--hm-bg);
  background-image: var(--hm-bg-gradient);
}
.main-scroll {
  flex: 1;
  padding: 14px 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.card {
  padding: 14px;
  border: 1px solid var(--hm-border);
  border-radius: 14px;
  background: var(--hm-panel);
  box-shadow: var(--hm-shadow-sm);
}
.card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.card__title {
  font-size: 13.5px;
  font-weight: 600;
}
.event-hint {
  font-size: 11.5px;
}

/* ——— 欢迎卡 ——— */
.welcome {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 24px 20px;
}
.welcome__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 54px;
  height: 54px;
  border-radius: 16px;
  background: var(--hm-accent-soft);
  color: var(--hm-accent);
}
.welcome h2 {
  margin: 0;
  font-size: 17px;
}
.welcome p {
  margin: 0;
  color: var(--hm-text-soft);
  font-size: 13px;
  line-height: 1.65;
}

/* ——— 状态卡 ——— */
.hero {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px;
  border: 1px solid var(--hm-border);
  border-radius: 16px;
  background: var(--hm-panel);
  box-shadow: var(--hm-shadow-sm);
}
.hero__ring {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: var(--hm-panel-soft);
  color: var(--hm-text-soft);
  border: 1px solid var(--hm-border);
}
.hero__ring.is-on {
  background: var(--hm-accent-soft);
  color: var(--hm-accent);
  border-color: var(--hm-accent-border);
}
.hero__ring.is-on::after {
  content: "";
  position: absolute;
  inset: -5px;
  border-radius: 50%;
  border: 2px solid var(--hm-accent);
  opacity: 0.35;
  animation: ring 1.8s ease-out infinite;
}
@keyframes ring {
  0% {
    transform: scale(0.86);
    opacity: 0.5;
  }
  100% {
    transform: scale(1.18);
    opacity: 0;
  }
}
.hero--error .hero__ring {
  background: var(--hm-danger-soft);
  color: var(--hm-danger);
  border-color: transparent;
}
.hero__eyebrow {
  font-size: 11.5px;
  letter-spacing: 0.3px;
  color: var(--hm-accent);
  font-weight: 600;
}
.hero--error .hero__eyebrow {
  color: var(--hm-danger);
}
.hero__title {
  margin-top: 1px;
  font-size: 19px;
  font-weight: 650;
  line-height: 1.35;
}
.hero__sub {
  margin-top: 3px;
  color: var(--hm-text-soft);
  font-size: 12.5px;
  line-height: 1.55;
  word-break: break-word;
}

/* ——— 下载卡 ——— */
.download-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12.5px;
}
.progress {
  height: 6px;
  border-radius: 999px;
  background: var(--hm-panel-soft);
  overflow: hidden;
}
.progress span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--hm-accent);
  transition: width 0.2s ease;
}

/* ——— 预览 ——— */
.preview-box {
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: 10px;
  background: #0f1218;
  overflow: hidden;
}
.preview-canvas {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.preview-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 16px;
  background: rgb(10 12 18 / 0.72);
  color: #e6ecf5;
  font-size: 12.5px;
  text-align: center;
}
.voice-pill {
  position: absolute;
  left: 10px;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgb(217 45 32 / 0.92);
  color: #fff;
  font-size: 11.5px;
}
.voice-pill__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #fff;
  animation: blink 1s ease-in-out infinite;
}
@keyframes blink {
  50% {
    opacity: 0.25;
  }
}
.voice-transcript {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 40px;
  padding: 9px 12px;
  border-radius: 10px;
  background: rgb(16 24 40 / 0.82);
  color: #fff;
  backdrop-filter: blur(6px);
}
.voice-transcript__text {
  font-size: 13px;
  line-height: 1.5;
  word-break: break-word;
}
.voice-transcript__hint {
  margin-top: 5px;
  padding-top: 5px;
  border-top: 1px solid rgb(255 255 255 / 0.16);
  color: #ffd28a;
  font-size: 11.5px;
}
.preview-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 9px;
  font-size: 11.5px;
}

.main-pin.is-on {
  background: var(--hm-accent-soft);
  color: var(--hm-accent);
}

/* ——— 操作按钮 ——— */
.action-row {
  display: flex;
  gap: 8px;
}
.action-row__main {
  flex: 1;
}

/* ——— 截图条 ——— */
.shots-empty {
  padding: 8px 2px 2px;
  color: var(--hm-text-dim);
  font-size: 12.5px;
  line-height: 1.6;
}
.shots-strip {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 2px;
}
.shot-thumb {
  position: relative;
  flex: none;
  width: 92px;
  height: 60px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--hm-border);
  background: var(--hm-panel-soft);
}
.shot-thumb__open {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
}
.shot-thumb__open img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.shot-thumb__del {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: rgb(16 24 40 / 0.62);
  color: #fff;
  font-size: 12px;
  line-height: 1;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.shot-thumb:hover .shot-thumb__del {
  opacity: 1;
}
.shot-thumb__del:hover {
  background: var(--hm-danger);
}

/* ——— 事件列表 ——— */
.event-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.event-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
  line-height: 1.5;
}
.event-item__time {
  flex: none;
  color: var(--hm-text-dim);
  font-variant-numeric: tabular-nums;
}
.event-item__kind {
  flex: none;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--hm-panel-soft);
  color: var(--hm-text-soft);
  font-size: 11px;
}
.event-item.is-error .event-item__kind {
  background: var(--hm-danger-soft);
  color: var(--hm-danger);
}
.event-item.is-shot .event-item__kind,
.event-item.is-voice .event-item__kind {
  background: var(--hm-accent-soft);
  color: var(--hm-accent);
}
.event-item.is-custom .event-item__kind,
.event-item.is-face .event-item__kind {
  background: var(--hm-success-soft);
  color: var(--hm-success);
}
.event-item__text {
  color: var(--hm-text-soft);
  word-break: break-word;
}

.main-toast {
  position: absolute;
  left: 50%;
  bottom: 18px;
  transform: translateX(-50%);
  padding: 7px 14px;
  border-radius: 9px;
  background: rgb(16 24 40 / 0.86);
  color: #fff;
  font-size: 12.5px;
  white-space: nowrap;
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.18s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
