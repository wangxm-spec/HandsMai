<script setup lang="ts">
/**
 * 手势演示小动画：点击行末的演示按钮后循环播放，再点暂停回到静帧。
 * 绘制逻辑在 `gestureDemo.ts`，这里只管 Canvas 尺寸、帧循环与主题色刷新。
 */
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  DEMO_DURATION,
  DEMO_PREVIEW_T,
  drawGestureDemo,
  readDemoPalette,
  type DemoKey,
  type DemoPalette,
} from "@/components/config/gestureDemo";

const props = defineProps<{
  gesture: DemoKey;
  playing: boolean;
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
let raf = 0;
let startAt = 0;
let activeT = 0;
let palette: DemoPalette = readDemoPalette();
let observer: MutationObserver | null = null;

function draw(t: number): void {
  const el = canvas.value;
  if (!el) return;
  const ctx = el.getContext("2d");
  if (!ctx) return;
  // 位图 240×144（2 倍），按 120×72 的逻辑坐标绘制，缩略图 / 高分屏都清晰
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  drawGestureDemo(ctx, props.gesture, t, palette);
  activeT = t;
}

function renderPreview(): void {
  draw(DEMO_PREVIEW_T[props.gesture]);
}

function tick(now: number): void {
  if (!props.playing) return;
  const t = (Math.max(0, now - startAt) % DEMO_DURATION) / DEMO_DURATION;
  draw(t);
  raf = requestAnimationFrame(tick);
}

function start(): void {
  cancelAnimationFrame(raf);
  startAt = performance.now();
  raf = requestAnimationFrame(tick);
}

function stop(): void {
  cancelAnimationFrame(raf);
  raf = 0;
  renderPreview();
}

watch(
  () => props.playing,
  (playing) => {
    if (playing) start();
    else stop();
  },
);

watch(
  () => props.gesture,
  () => {
    if (!props.playing) renderPreview();
  },
);

onMounted(() => {
  palette = readDemoPalette();
  observer = new MutationObserver(() => {
    palette = readDemoPalette();
    if (props.playing) draw(activeT);
    else renderPreview();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  if (props.playing) start();
  else renderPreview();
});

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  observer?.disconnect();
  observer = null;
});
</script>

<template>
  <canvas ref="canvas" class="gesture-demo" width="240" height="144" aria-hidden="true" />
</template>

<style scoped>
.gesture-demo {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
