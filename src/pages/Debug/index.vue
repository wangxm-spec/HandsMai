<script setup lang="ts">
/**
 * **调试窗**（`#/debug`）：实时画面 + 骨架 / 嘴位 + 状态与事件流。
 *
 * 独立窗口有自己的一份引擎运行时（每个 WebView 上下文一份），
 * 打开时默认 **不接管真实输入**（`controlEnabled = false`）：手势照常识别、日志照常打、
 * 预览照常画，但不会真的移动鼠标 / 注入按键 / 开截图浮层 —— 避免对着摄像头调阈值时误触。
 * 需要验证真实动作时可以打开「接管真实输入」。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import TitleBar from "@/components/common/TitleBar.vue";
import * as appApi from "@/api/app";
import { useAppStore } from "@/stores/app";
import {
  engineEvents,
  engineHandDiagnostics,
  engineSnapshots,
  engineStatus,
  runtime,
  voiceTranscript,
} from "@/engine/runtime";
import { MODE_TEXT } from "@/engine/gestures";
import { humanizeError } from "@/utils/tauri";

const store = useAppStore();
const previewCanvas = ref<HTMLCanvasElement | null>(null);
const toast = ref("");

let unbindPreview: (() => void) | null = null;
let unlistenHidden: (() => void) | null = null;

const running = computed(() => engineStatus.phase === "running");
const controlOn = computed(() => engineStatus.controlEnabled);
/** 是否抓取动作快照（独立于「接管真实输入」，调试窗识别到动作即可记录） */
const snapshotOn = ref(false);
/** 快照目录绝对路径（打开目录按钮 / 提示用） */
const snapshotDir = ref("");

const KIND_LABEL: Record<string, string> = {
  engine: "引擎",
  cursor: "光标",
  click: "点击",
  drag: "拖拽",
  rightdrag: "右键拖动",
  scroll: "滚动",
  zoom: "缩放",
  pause: "暂停",
  voice: "语音",
  shot: "截图",
  frame: "取景",
  custom: "自定义",
  face: "人脸",
  privacy: "隐私黑屏",
  manual: "手动抓帧",
  error: "错误",
  warn: "提示",
};

/** 手势测试：可测的手势清单（对应默认手势，测试时选中一个，照着比划看是否命中） */
interface GestureTest {
  key: string;
  name: string;
  /** 提示用户要做的动作 */
  prompt: string;
  /** 命中该手势时对应的 `engineStatus.gestureMode`（多值用数组） */
  modes: string[];
}

const GESTURE_TESTS: GestureTest[] = [
  { key: "cursor", name: "食指指向 · 移动光标", prompt: "掌心朝镜头，只伸食指（其余三指蜷起），指尖朝上", modes: ["cursor"] },
  { key: "leftClick", name: "拇指内扣压掌 · 左键", prompt: "食指指向不动，拇指内扣压向掌心（按下再松开）", modes: ["left-down"] },
  { key: "drag", name: "拇指按住 + 移动 · 拖拽", prompt: "食指指向，拇指压掌按住不放，移动手超过一小段", modes: ["left-down"] },
  { key: "rightClick", name: "双指 + 拇指按 · 右键", prompt: "食指+中指伸直，拇指内扣压掌按一下", modes: ["right-down"] },
  { key: "scroll", name: "双指滑动 · 滚轮", prompt: "掌心朝镜头，食指与中指伸直，整体移动手掌", modes: ["scroll"] },
  { key: "zoom", name: "攥拳 ↔ 张掌 · 缩放", prompt: "掌心朝镜头：攥拳再张掌 = 放大 10%，张掌再攥拳 = 缩小 10%；每次缩放后等待 2 秒再做下一个动作", modes: ["zoom"] },
  { key: "voice", name: "小指靠嘴 · 语音", prompt: "手背朝镜头，小指伸直靠嘴（保持一下开始聆听）", modes: ["voice"] },
  { key: "voiceOk", name: "👍 / 👎 · 语音确认 / 取消", prompt: "握拳竖大拇指：朝上发送、朝下丢弃（聆听 / 待确认都可用）", modes: ["voice-pending"] },
  { key: "shot", name: "反手双手食指 · 拍摄像头", prompt: "手背朝镜头双手各伸食指（拇指别伸出成 L），红框内预览；稳住锁定后拇指按下快门", modes: ["frame-arming", "frame-locked"] },
  { key: "highlight", name: "一正一反 L 形 · 红框提示", prompt: "一正一反各比一个 L（拇指+食指 90°），四指尖框出红框；稳住锁定（不截图，松手保留片刻）", modes: ["frame-arming", "frame-locked"] },
  { key: "shh", name: "食指放嘴边「嘘」 · 降音量", prompt: "掌心朝镜头，食指伸直靠近嘴唇并保持", modes: [] },
];

/** 当前选中的测试手势 */
const activeTest = ref<GestureTest | null>(null);

/** 手指名（用于诊断行显示「拇伸 / 食蜷」这类简写） */
const FINGER_NAMES: Record<"thumb" | "index" | "middle" | "ring" | "pinky", string> = {
  thumb: "拇",
  index: "食",
  middle: "中",
  ring: "无",
  pinky: "小",
};
/** 手指诊断项的有序键（保证显示顺序固定） */
const FINGER_KEYS: ("thumb" | "index" | "middle" | "ring" | "pinky")[] = [
  "thumb",
  "index",
  "middle",
  "ring",
  "pinky",
];

function selectTest(item: GestureTest): void {
  activeTest.value = activeTest.value === item ? null : item;
}

/** 当前测试手势是否命中 */
function testHit(): boolean {
  if (!activeTest.value) return false;
  if (activeTest.value.modes.length === 0) return false;
  return activeTest.value.modes.includes(engineStatus.gestureMode);
}

/** 手动抓一帧当前画面存图（比划时主动存图定位问题） */
function snapshotNow(): void {
  const label = activeTest.value ? `测试：${activeTest.value.name}` : "手动抓帧";
  runtime.snapshotNow(label);
  flash("已抓当前帧保存到快照列表");
}


function flash(text: string): void {
  toast.value = text;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2200);
}

function formatTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}:${String(
    date.getSeconds(),
  ).padStart(2, "0")}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

function toggleControl(): void {
  runtime.setControlEnabled(!engineStatus.controlEnabled);
  flash(engineStatus.controlEnabled ? "已接管真实输入" : "已停止接管");
}

function toggleSnapshot(): void {
  snapshotOn.value = !snapshotOn.value;
  runtime.setSnapshotEnabled(snapshotOn.value);
  flash(snapshotOn.value ? "已开启动作快照（识别到动作时抓帧保存）" : "已关闭动作快照");
}

async function openSnapshotDir(): Promise<void> {
  try {
    await appApi.openDebugSnapshots();
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function restart(): Promise<void> {
  if (!store.configured) {
    flash("请先激活手部模型");
    return;
  }
  try {
    await runtime.restart();
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function stopEngine(): Promise<void> {
  await runtime.stop();
  flash("识别已停止");
}

onMounted(async () => {
  await store.ensureBootstrapped();
  await store.initListeners();
  if (previewCanvas.value) {
    unbindPreview = runtime.bindPreview(previewCanvas.value, { skeleton: true });
  }
  runtime.setControlEnabled(false);
  appApi.debugSnapshotsDir().then((dir) => {
    snapshotDir.value = dir;
  }).catch(() => undefined);
  // 调试窗不自动启动识别：主窗通常已经在跑引擎，再开一份会和它抢摄像头和算力；
  // 需要看画面时由用户点「启动调试识别」。
  unlistenHidden = await listen<string>("hm://window-hidden", (event) => {
    if (event.payload !== "debug") return;
    if (runtime.isRunning() || engineStatus.phase === "loading") {
      void runtime.stop();
      flash("调试窗已隐藏，识别已停止");
    }
  }).catch(() => null);
});

onBeforeUnmount(() => {
  unlistenHidden?.();
  unlistenHidden = null;
  unbindPreview?.();
  unbindPreview = null;
  runtime.setControlEnabled(true);
  runtime.setSnapshotEnabled(false);
  void runtime.stop();
});
</script>

<template>
  <div class="debug-page">
    <TitleBar title="HandsMai 调试" subtitle="调试模式" />

    <div class="debug-body hm-scroll">
      <!-- 顶部状态条 -->
      <section class="debug-status">
        <div class="status-pill" :class="{ 'is-on': running }">
          <span class="dot" />
          {{
            engineStatus.phase === "running"
              ? "识别中"
              : engineStatus.phase === "loading"
                ? "加载中…"
                : engineStatus.phase === "error"
                  ? "启动失败"
                  : "未启动"
          }}
        </div>
        <span class="hm-badge">{{ engineStatus.fps }} FPS</span>
        <span class="hm-badge">{{ engineStatus.handCount }} 手</span>
        <span class="hm-badge" :class="{ 'hm-badge--success': engineStatus.faceVisible }">
          {{ engineStatus.faceVisible ? "已定位嘴部" : "未检测到人脸" }}
        </span>
        <span class="hm-badge hm-badge--accent">{{ MODE_TEXT[engineStatus.gestureMode] }}</span>
        <span v-if="engineStatus.voiceActive" class="hm-badge hm-badge--danger">正在聆听</span>
        <span v-if="engineStatus.gestureClassifier" class="hm-badge">{{
          engineStatus.gestureClassifier
        }}</span>
        <span class="hm-grow" />
        <span class="hm-dim sig" :title="runtime.loadedSignature()">{{
          runtime.loadedSignature() || "未加载模型"
        }}</span>
      </section>

      <div v-if="engineStatus.phase === 'error'" class="set-note set-note--warn debug-error">
        {{ engineStatus.error }}
      </div>

      <div class="debug-grid">
        <!-- 左：画面 -->
        <section class="debug-card">
          <div class="debug-card__head">
            <span class="debug-card__title">实时画面</span>
            <span class="hm-grow" />
            <button class="hm-btn hm-btn--sm" type="button" @click="restart">
              {{ running ? "重新加载" : "启动识别" }}
            </button>
            <button
              class="hm-btn hm-btn--sm"
              type="button"
              :disabled="!running"
              @click="stopEngine"
            >
              停止
            </button>
          </div>
          <div class="debug-preview">
            <canvas ref="previewCanvas" class="debug-preview__canvas" />
            <div v-if="voiceTranscript.listening || voiceTranscript.pending" class="debug-voice">
              <div class="debug-voice__text">
                {{ voiceTranscript.text || (voiceTranscript.listening ? "…" : "") }}
              </div>
              <div v-if="voiceTranscript.pending" class="debug-voice__hint">
                👍 发送 · 👎 丢弃
              </div>
            </div>
            <div v-if="!running" class="debug-preview__mask">
              <span>{{
                engineStatus.phase === "loading"
                  ? "正在加载模型与摄像头…"
                  : engineStatus.error || "调试识别未启动"
              }}</span>
              <button
                v-if="engineStatus.phase !== 'loading'"
                class="hm-btn hm-btn--sm hm-btn--primary"
                type="button"
                @click="restart"
              >
                启动调试识别
              </button>
            </div>
          </div>
          <div class="debug-readout">
            <div class="readout-item">
              <span class="readout-item__label">当前手势</span>
              <span class="readout-item__value">{{ engineStatus.gestureLabel || "—" }}</span>
            </div>
            <div class="readout-item">
              <span class="readout-item__label">主手描述</span>
              <span class="readout-item__value">{{ engineStatus.handText || "—" }}</span>
            </div>
            <div class="readout-item">
              <span class="readout-item__label">手 / 人脸</span>
              <span class="readout-item__value"
                >{{ engineStatus.handCount }} 手 ·
                {{ engineStatus.faceVisible ? "有脸" : "无脸" }}</span
              >
            </div>
            <div class="readout-item">
              <span class="readout-item__label">输入接管</span>
              <span class="readout-item__value">{{
                engineStatus.controlEnabled ? "接管真实输入" : "调试模式（不接管）"
              }}</span>
            </div>
          </div>
        </section>

        <!-- 右：事件流 -->
        <section class="debug-card debug-events">
          <div class="debug-card__head">
            <span class="debug-card__title">事件流</span>
            <span class="hm-badge">{{ engineEvents.length }} 条</span>
            <span class="hm-grow" />
          </div>
          <div v-if="engineEvents.length === 0" class="hm-empty">暂无事件</div>
          <ul v-else class="event-list hm-scroll">
            <li
              v-for="event in engineEvents"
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
      </div>

      <!-- 手势测试：照着比划，实时看中间判定值定位识别问题 -->
      <section class="debug-card debug-tester">
        <div class="debug-card__head">
          <span class="debug-card__title">手势测试</span>
          <span class="hm-grow" />
          <button class="hm-btn hm-btn--sm" type="button" @click="snapshotNow">抓当前帧</button>
        </div>

        <div class="tester-prompt" :class="{ 'is-hit': testHit() }">
          <template v-if="activeTest">
            <span class="tester-prompt__tag">{{ testHit() ? "✓ 已识别" : "请做这个动作" }}</span>
            <span class="tester-prompt__text">{{ activeTest.prompt }}</span>
          </template>
          <template v-else>
            <span class="tester-prompt__text">从下方选一个手势，照着提示比划，看是否命中</span>
          </template>
        </div>

        <div class="tester-grid">
          <button
            v-for="item in GESTURE_TESTS"
            :key="item.key"
            class="tester-chip"
            :class="{ 'is-active': activeTest === item }"
            type="button"
            @click="selectTest(item)"
          >
            {{ item.name }}
          </button>
        </div>

        <div class="tester-diag">
          <div class="tester-diag__row">
            <span class="diag-label">手数 / 左右</span>
            <span class="diag-value">{{ engineHandDiagnostics.handCount }} 手 ·
              {{ engineHandDiagnostics.handedness === "Left" ? "左手" : engineHandDiagnostics.handedness === "Right" ? "右手" : "—" }}</span>
          </div>
          <div class="tester-diag__row">
            <span class="diag-label">掌心朝向</span>
            <span class="diag-value" :class="engineHandDiagnostics.palmFacing ? 'ok' : 'warn'">
              {{ engineHandDiagnostics.handCount === 0 ? "—" : engineHandDiagnostics.palmFacing ? "掌心朝镜头" : "手背朝镜头（反手）" }}
            </span>
          </div>
          <div class="tester-diag__row">
            <span class="diag-label">手指</span>
            <span class="diag-value diag-fingers">
              <span v-for="k in FINGER_KEYS" :key="k" class="finger" :class="{ on: engineHandDiagnostics.fingers[k] }">
                {{ FINGER_NAMES[k] }}{{ engineHandDiagnostics.fingers[k] ? "伸" : "蜷" }}
              </span>
            </span>
          </div>
          <div class="tester-diag__row">
            <span class="diag-label">拇指按压</span>
            <span class="diag-value">距掌心 {{ engineHandDiagnostics.thumbPalm.toFixed(2) }} ·
              入掌 {{ engineHandDiagnostics.thumbInPalm.toFixed(2) }} ·
              横跨 {{ engineHandDiagnostics.thumbAcross.toFixed(2) }} ·
              指节 {{ engineHandDiagnostics.thumbIpAngle.toFixed(0) }}°</span>
          </div>
          <div class="tester-diag__row">
            <span class="diag-label">指向 / 张合</span>
            <span class="diag-value">指向 {{ engineHandDiagnostics.pointing ? "✓" : "✗" }} ·
              张合 {{ engineHandDiagnostics.mouth.toFixed(2) }} ·
              蜷指 {{ engineHandDiagnostics.foldedCount }}/4 ·
              拇长 {{ engineHandDiagnostics.thumbLength.toFixed(2) }} ·
              高出指根 {{ engineHandDiagnostics.thumbAbove.toFixed(2) }}<template v-if="engineHandDiagnostics.thumbUp"> · 👍</template><template v-if="engineHandDiagnostics.thumbDown"> · 👎</template></span>
          </div>
          <div class="tester-diag__row">
            <span class="diag-label">小指到嘴</span>
            <span class="diag-value">{{ Number.isNaN(engineHandDiagnostics.tipMouthRatio) ? "无脸 / 无手" : engineHandDiagnostics.tipMouthRatio.toFixed(2) }}</span>
          </div>
          <div class="tester-diag__row">
            <span class="diag-label">当前命中</span>
            <span class="diag-value" :class="{ ok: engineHandDiagnostics.gestureMode !== 'idle' }">
              {{ MODE_TEXT[engineHandDiagnostics.gestureMode] }}<template v-if="engineHandDiagnostics.gestureLabel"> · {{ engineHandDiagnostics.gestureLabel }}</template>
            </span>
          </div>
        </div>
      </section>

      <!-- 动作快照：识别到动作时抓帧 -->
      <section class="debug-control">
        <div>
          <div class="debug-control__title">动作快照</div>
          <div class="debug-control__desc">
            开启后，每识别到一个手势动作（单击 / 拖拽 / 滚动 / 缩放 / 语音 / 截图等）就抓一帧画面存到
            runtime/snapshots/，下方实时列出缩略图，方便回看排查误触。
          </div>
        </div>
        <button
          class="hm-switch"
          type="button"
          role="switch"
          :aria-checked="snapshotOn"
          :class="{ 'is-on': snapshotOn }"
          @click="toggleSnapshot"
        />
      </section>

      <section class="debug-card debug-snapshots">
        <div class="debug-card__head">
          <span class="debug-card__title">快照列表</span>
          <span class="hm-badge">{{ engineSnapshots.length }} 张</span>
          <span class="hm-grow" />
          <span v-if="snapshotDir" class="snapshot-dir" :title="snapshotDir">{{
            snapshotDir
          }}</span>
          <button class="hm-btn hm-btn--sm" type="button" @click="openSnapshotDir">
            打开目录
          </button>
        </div>
        <div v-if="!snapshotOn && engineSnapshots.length === 0" class="hm-empty">
          开启「动作快照」后，识别到的动作会带着画面出现在这里
        </div>
        <div v-else-if="engineSnapshots.length === 0" class="hm-empty">
          等待识别到动作…
        </div>
        <ul v-else class="snapshot-list hm-scroll">
          <li v-for="snap in engineSnapshots" :key="snap.id" class="snapshot-item">
            <img class="snapshot-item__img" :src="snap.dataUrl" alt="动作画面" />
            <div class="snapshot-item__meta">
              <span class="snapshot-item__kind">{{ KIND_LABEL[snap.kind] ?? snap.kind }}</span>
              <span class="snapshot-item__label">{{ snap.label }}</span>
              <span class="snapshot-item__time">{{ formatTime(snap.at) }}</span>
            </div>
          </li>
        </ul>
      </section>

      <!-- 接管真实输入 -->
      <section class="debug-control">
        <div>
          <div class="debug-control__title">接管真实输入</div>
          <div class="debug-control__desc">开启后手势会真实控制鼠标键盘并打开截图浮层</div>
        </div>
        <button
          class="hm-switch"
          type="button"
          role="switch"
          :aria-checked="controlOn"
          :class="{ 'is-on': controlOn }"
          @click="toggleControl"
        />
      </section>
    </div>

    <transition name="fade">
      <div v-if="toast" class="debug-toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.debug-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--hm-bg);
  background-image: var(--hm-bg-gradient);
}
.debug-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 18px;
}
.debug-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 12px;
  flex: none;
  border: 1px solid var(--hm-border);
  border-radius: 12px;
  background: var(--hm-panel);
  box-shadow: var(--hm-shadow-sm);
}
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--hm-panel-soft);
  border: 1px solid var(--hm-border);
  color: var(--hm-text-soft);
  font-size: 12px;
  font-weight: 600;
}
.status-pill .dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--hm-text-dim);
}
.status-pill.is-on {
  background: var(--hm-success-soft);
  border-color: transparent;
  color: var(--hm-success);
}
.status-pill.is-on .dot {
  background: var(--hm-success);
  animation: pulse 1.4s ease-in-out infinite;
}
@keyframes pulse {
  50% {
    opacity: 0.3;
  }
}
.sig {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: "Cascadia Mono", "Consolas", monospace;
  font-size: 11px;
}
.debug-error {
  flex: none;
  margin-bottom: 0;
  user-select: text;
}

.debug-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 12px;
  flex: none;
}
.debug-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--hm-border);
  border-radius: 14px;
  background: var(--hm-panel);
  box-shadow: var(--hm-shadow-sm);
}
.debug-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.debug-card__title {
  font-size: 13px;
  font-weight: 600;
}
.debug-preview {
  position: relative;
  flex: none;
  aspect-ratio: 16 / 9;
  width: 100%;
  border-radius: 10px;
  background: #0f1218;
  overflow: hidden;
}
.debug-preview__canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.debug-voice {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 10px;
  z-index: 2;
  padding: 9px 12px;
  border-radius: 10px;
  background: rgb(16 24 40 / 0.82);
  color: #fff;
  backdrop-filter: blur(6px);
}
.debug-voice__text {
  font-size: 13px;
  line-height: 1.5;
  word-break: break-word;
}
.debug-voice__hint {
  margin-top: 5px;
  padding-top: 5px;
  border-top: 1px solid rgb(255 255 255 / 0.16);
  color: #ffd28a;
  font-size: 11.5px;
}
.debug-preview__mask {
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
  line-height: 1.6;
}
.debug-readout {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 14px;
  margin-top: 10px;
}
.readout-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.readout-item__label {
  color: var(--hm-text-dim);
  font-size: 11px;
}
.readout-item__value {
  font-size: 12.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.debug-events {
  min-width: 0;
}
.event-list {
  flex: 1;
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 420px;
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
  font-size: 11px;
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
.event-item.is-warn .event-item__kind {
  background: var(--hm-warn-soft);
  color: var(--hm-warn);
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

.debug-control {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 14px 16px;
  flex: none;
  border: 1px solid var(--hm-border);
  border-radius: 14px;
  background: var(--hm-panel);
  box-shadow: var(--hm-shadow-sm);
}
.debug-control__title {
  font-size: 13px;
  font-weight: 600;
}
.debug-control__desc {
  margin-top: 2px;
  color: var(--hm-text-soft);
  font-size: 12px;
  line-height: 1.55;
}
.debug-toast {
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
.debug-snapshots {
  flex: none;
  min-width: 0;
}
.snapshot-dir {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--hm-text-dim);
  font-size: 10.5px;
  font-family: "Cascadia Mono", "Consolas", monospace;
}
.snapshot-list {
  flex: 1;
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
  max-height: 240px;
  overflow-y: auto;
}
.snapshot-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border: 1px solid var(--hm-border);
  border-radius: 9px;
  background: var(--hm-panel-soft);
}
.snapshot-item__img {
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  border-radius: 6px;
  background: #0f1218;
}
.snapshot-item__meta {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.snapshot-item__kind {
  font-size: 11px;
  font-weight: 600;
  color: var(--hm-accent);
}
.snapshot-item__label {
  font-size: 11.5px;
  color: var(--hm-text-soft);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.snapshot-item__time {
  font-size: 10.5px;
  color: var(--hm-text-dim);
  font-variant-numeric: tabular-nums;
}

.debug-tester {
  flex: none;
  min-width: 0;
}
.tester-prompt {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--hm-panel-soft);
  border: 1px solid var(--hm-border);
  margin-bottom: 10px;
}
.tester-prompt__tag {
  flex: none;
  padding: 2px 9px;
  border-radius: 6px;
  background: var(--hm-accent-soft);
  color: var(--hm-accent);
  font-size: 11.5px;
  font-weight: 600;
}
.tester-prompt.is-hit {
  background: var(--hm-success-soft);
  border-color: transparent;
}
.tester-prompt.is-hit .tester-prompt__tag {
  background: var(--hm-success);
  color: #fff;
}
.tester-prompt__text {
  font-size: 12.5px;
  color: var(--hm-text-soft);
  line-height: 1.5;
}
.tester-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 6px;
  margin-bottom: 10px;
}
.tester-chip {
  text-align: left;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--hm-border);
  background: var(--hm-panel-soft);
  color: var(--hm-text-soft);
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.tester-chip:hover {
  border-color: var(--hm-accent);
}
.tester-chip.is-active {
  border-color: var(--hm-accent);
  background: var(--hm-accent-soft);
  color: var(--hm-accent);
  font-weight: 600;
}
.tester-diag {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--hm-panel-soft);
  font-variant-numeric: tabular-nums;
}
.tester-diag__row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 12px;
  line-height: 1.5;
}
.diag-label {
  flex: none;
  width: 78px;
  color: var(--hm-text-dim);
  font-size: 11.5px;
}
.diag-value {
  color: var(--hm-text-soft);
}
.diag-value.ok {
  color: var(--hm-success);
  font-weight: 600;
}
.diag-value.warn {
  color: var(--hm-warn);
  font-weight: 600;
}
.diag-fingers {
  display: inline-flex;
  gap: 4px;
  flex-wrap: wrap;
}
.finger {
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--hm-panel);
  border: 1px solid var(--hm-border);
  color: var(--hm-text-dim);
  font-size: 11px;
}
.finger.on {
  background: var(--hm-accent-soft);
  border-color: transparent;
  color: var(--hm-accent);
  font-weight: 600;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.18s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
@media (max-width: 860px) {
  .debug-grid {
    grid-template-columns: 1fr;
  }
}
</style>
