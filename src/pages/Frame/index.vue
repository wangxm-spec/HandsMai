<script setup lang="ts">
/**
 * **取景框层**（路由 `#/frame`，窗体 label `shot-frame`）。
 *
 * 双手取景共用这一层透明全屏（鼠标穿透）窗体，`mode` 区分取景目标：
 * - `camera`：手背朝镜头双手各伸食指，两食指尖当对角，框内铺**实时摄像头预览**（引擎推整幅画面 +
 *   归一化矩形 `camRect`，页面用 overflow:hidden 裁剪显示；框移动只是移动裁剪窗口，不重裁不清空），
 *   稳定后锁定，任一拇指按下 = 快门 → 裁剪像头画面存入暂存区；
 * - `highlight`：一正一反两只 L 形手，四指尖外接矩形 = **红色提示框**，只锁定、**不截图**；
 *   松手后红框再保留片刻，让旁边的人看清指的位置（不阻塞其他手势）。
 *
 * 坐标：Rust 给的是相对虚拟屏原点的物理像素 + `originX/originY`，页面是 CSS 像素，
 * 用 `scale` 换算；页面只负责画，不接收鼠标事件。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import * as shotApi from "@/api/shot";
import type { FramePayload } from "@/api/types";

/** 框在摄像头画面（镜像后）里的归一化矩形（0~1） */
interface CamRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const frame = ref<FramePayload | null>(null);
const previewUrl = ref("");
const camRect = ref<CamRect | null>(null);
let unlisten: (() => void) | null = null;
let unlistenCam: (() => void) | null = null;

const visible = computed(() =>
  Boolean(frame.value && frame.value.visible && frame.value.w > 8 && frame.value.h > 8),
);
const mode = computed<"camera" | "highlight">(() =>
  frame.value?.mode === "highlight" ? "highlight" : "camera",
);
const locked = computed(() => Boolean(frame.value?.locked));

const boxStyle = computed(() => {
  const info = frame.value;
  if (!info) return { display: "none" };
  const scale = info.scale > 0 ? info.scale : 1;
  return {
    left: `${info.x / scale}px`,
    top: `${info.y / scale}px`,
    width: `${info.w / scale}px`,
    height: `${info.h / scale}px`,
  };
});

/** 把整幅摄像头画面按 camRect 裁进框里：图片放大到 camRect 那块正好铺满框，再靠 overflow:hidden 裁掉其余 */
const previewStyle = computed(() => {
  const info = frame.value;
  const rect = camRect.value;
  if (!info || !rect) return { display: "none" };
  const scale = info.scale > 0 ? info.scale : 1;
  const boxW = info.w / scale;
  const boxH = info.h / scale;
  const cw = Math.max(0.02, rect.x1 - rect.x0);
  const ch = Math.max(0.02, rect.y1 - rect.y0);
  const imgW = boxW / cw;
  const imgH = boxH / ch;
  return {
    width: `${imgW}px`,
    height: `${imgH}px`,
    left: `${-rect.x0 * imgW}px`,
    top: `${-rect.y0 * imgH}px`,
  };
});

const sizeText = computed(() => {
  const info = frame.value;
  if (!info) return "";
  return `${Math.round(info.w)} × ${Math.round(info.h)}`;
});

const tipText = computed(() => {
  if (mode.value === "highlight") {
    return locked.value ? "已锁定 · 红框保留片刻（不截图）" : "双手稳住，锁定红框…（松手取消）";
  }
  return locked.value ? "已锁定 · 拇指按下快门（拍摄像头）" : "双手保持稳定，锁框中…（松手取消）";
});

function apply(payload: FramePayload | null | undefined): void {
  if (!payload) return;
  frame.value = payload;
}

onMounted(async () => {
  unlisten = await listen<FramePayload>(shotApi.FRAME_EVENT, (event) => {
    apply(event.payload);
  }).catch(() => null);
  // 摄像头预览：整幅画面 JPEG + 框在画面里的归一化矩形（框移动时不重裁、不清空旧帧）
  unlistenCam = await listen<{ dataUrl: string; camRect?: CamRect }>(
    "hm://shot-cam-preview",
    (event) => {
      const payload = event.payload;
      if (!payload?.dataUrl) return;
      if (payload.camRect) camRect.value = payload.camRect;
      previewUrl.value = payload.dataUrl;
    },
  ).catch(() => null);
  try {
    const state = await shotApi.shotFrameState();
    if (state) apply(state);
  } catch {
    /* 取景框窗刚建好时可能取不到，等下一次事件即可 */
  }
});

onBeforeUnmount(() => {
  unlisten?.();
  unlistenCam?.();
});
</script>

<template>
  <div class="frame-layer">
    <div
      v-if="visible"
      class="frame-box"
      :class="{
        'frame-box--camera': mode === 'camera',
        'frame-box--highlight': mode === 'highlight',
        'frame-box--locked': locked,
      }"
      :style="boxStyle"
    >
      <div v-if="mode === 'camera' && previewUrl" class="frame-preview-clip">
        <img
          class="frame-preview"
          :src="previewUrl"
          :style="previewStyle"
          alt=""
          draggable="false"
        />
      </div>
      <span class="frame-size">{{ sizeText }}</span>
      <span class="frame-tip">{{ tipText }}</span>
    </div>
  </div>
</template>

<style scoped>
.frame-layer {
  position: fixed;
  inset: 0;
  overflow: hidden;
  /* 取景框层只是提示：整层不接收任何鼠标事件 */
  pointer-events: none;
  background: transparent;
  user-select: none;
}

/* 红色矩形取景框：用来让人一眼注意到框住的范围 */
.frame-box {
  position: absolute;
  box-sizing: border-box;
  border: 2.5px solid rgb(255 59 48 / 0.82);
  border-radius: 2px;
  /* 外围轻微压暗，让红框在亮色 / 深色桌面上都更醒目 */
  box-shadow:
    0 0 0 9999px rgb(8 12 22 / 0.18),
    0 0 0 1px rgb(0 0 0 / 0.35),
    0 0 14px rgb(255 59 48 / 0.35);
  transition: border-color 0.12s ease;
}

/* 未锁定：红框略淡 + 虚线呼吸，提示还在锁框中 */
.frame-box:not(.frame-box--locked) {
  border-color: rgb(255 59 48 / 0.55);
  border-style: dashed;
  animation: frame-breathe 1s ease-in-out infinite;
}

/* 已锁定：实线亮红 */
.frame-box--locked {
  border-color: rgb(255 59 48 / 1);
}

/* L 形红框提示（只锁定、不截图）：框内一层很淡的红，强调「看这里」 */
.frame-box--highlight {
  background: rgb(255 59 48 / 0.05);
}
.frame-box--highlight.frame-box--locked {
  background: rgb(255 59 48 / 0.1);
}

@keyframes frame-breathe {
  0%,
  100% {
    opacity: 0.72;
  }
  50% {
    opacity: 1;
  }
}

/* 反手取景：框内铺实时预览（按 camRect 裁剪） */
.frame-preview-clip {
  position: absolute;
  inset: 0;
  overflow: hidden;
  border-radius: 1px;
  pointer-events: none;
}

.frame-preview {
  position: absolute;
  display: block;
  max-width: none;
  pointer-events: none;
  user-select: none;
}

.frame-size {
  position: absolute;
  left: 0;
  top: -24px;
  padding: 1px 8px;
  border-radius: 5px;
  background: rgb(255 59 48 / 0.94);
  color: #ffffff;
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 12px;
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.frame-tip {
  position: absolute;
  left: 0;
  bottom: -26px;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgb(32 36 44 / 0.9);
  color: #ffffff;
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 11.5px;
  line-height: 1.45;
  white-space: nowrap;
}
</style>
