<script setup lang="ts">
/**
 * **语音 HUD 悬浮层**（路由 `#/hud`，窗体 label `hud`）。
 *
 * 透明、置顶、鼠标穿透、不进任务栏的全屏透明叠层，只在桌面右下角画语音输入：
 * - 右下角：语音识别圆环（小指靠嘴蓄力进度 / 聆听 REC 脉冲 / 识别中 / 待确认）；
 * - 圆环上方：语音面板（聆听波形 + 提示 / 识别中与待确认的 👍 发送 · 👎 丢弃 + 保持进度条）
 *   以及实时识别文字胶囊（右对齐贴屏幕右边）。
 *
 * 只做语音输入展示，不再画手部骨架 / 光标准星 / 缩放特效。
 * 数据由主窗识别引擎通过 `hm://hud-state` 事件推过来（见 `engine/hud.ts`），
 * 本页只负责画，不跑识别、不持有引擎状态；没活动时淡出并隐藏窗体，有活动再由页面自己 show。
 * 浏览器里直接打开 `#/hud` 会进入演示模式（循环播放语音各状态），方便调视觉效果。
 */
import { onBeforeUnmount, onMounted, ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emptyHudPayload, HUD_EVENT, type HudPayload } from "@/engine/hud";
import { inTauri } from "@/utils/tauri";

/* ───────────── 调色板（rgb 分量，方便拼透明度） ───────────── */
const CYAN = "63, 230, 255";
const GOLD = "255, 186, 78";
const RED = "255, 86, 86";
const WHITE = "236, 248, 255";

const FONT = '"Bahnschrift", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif';

/* ───────────── 右下角布局尺寸（CSS 像素） ───────────── */
/** 圆环 / 面板距桌面右边与下边的留白 */
const EDGE = 34;
/** 圆环半径 */
const REACTOR_R = 44;
/** 圆环外圈刻度 / 旋转弧的最大半径（定位中心点用） */
const REACTOR_OUTER = REACTOR_R + 24;
const PANEL_H = 62;
/** 面板底边与圆环外圈之间的间距 */
const PANEL_GAP = 52;
/** 实时文字胶囊与面板之间的间距 */
const CAPSULE_GAP = 28;

const canvasRef = ref<HTMLCanvasElement | null>(null);

/* ───────────── 运行时状态（非响应式：rAF 里直接读） ───────────── */
let payload: HudPayload = emptyHudPayload();
let ctx: CanvasRenderingContext2D | null = null;
let width = 0;
let height = 0;
let dpr = 1;
let rafId = 0;
let visible = false;
let showAt = 0;
let lastActivityAt = 0;
let unlisten: (() => void) | null = null;
let demo = false;

const appWindow = inTauri() ? getCurrentWindow() : null;

/* ───────────── 小工具 ───────────── */

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function rgba(rgb: string, alpha: number): string {
  return `rgba(${rgb}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
}

/** 居中绘制带字距的「科技感」大写标题（HUD 里所有英文标签都用它） */
function trackedText(
  c: CanvasRenderingContext2D,
  text: string,
  cx: number,
  y: number,
  tracking: number,
  color: string,
  alpha: number,
  size: number,
  weight = 700,
  glow = 0,
): void {
  if (alpha <= 0.01) return;
  c.save();
  c.font = `${weight} ${size}px ${FONT}`;
  c.textBaseline = "middle";
  c.textAlign = "left";
  const widths: number[] = [];
  let total = 0;
  for (const ch of text) {
    const w = c.measureText(ch).width;
    widths.push(w);
    total += w + tracking;
  }
  total -= tracking;
  let x = cx - total / 2;
  c.fillStyle = rgba(color, alpha);
  if (glow > 0) {
    c.shadowColor = rgba(color, 0.9 * alpha);
    c.shadowBlur = glow;
  }
  let i = 0;
  for (const ch of text) {
    c.fillText(ch, x, y);
    x += widths[i] + tracking;
    i += 1;
  }
  c.restore();
}

/** 右下角圆环中心（CSS 像素） */
function reactorCenter(): { x: number; y: number } {
  return { x: width - EDGE - REACTOR_OUTER, y: height - EDGE - REACTOR_OUTER };
}

/* ───────────── 绘制：语音识别圆环（桌面右下角） ───────────── */

interface VoiceMeta {
  code: string;
  tag: string;
  zh: string;
  color: string;
}

function voiceMeta(): VoiceMeta {
  const v = payload.voice;
  if (v.pending) return { code: "AWAIT", tag: "AWAIT CONFIRM", zh: "👍 发送 · 👎 丢弃", color: GOLD };
  if (v.awaiting) return { code: "REC", tag: "RECOGNIZING", zh: "识别中…", color: RED };
  if (v.listening) return { code: "REC", tag: "VOICE LINK", zh: "正在聆听…", color: RED };
  return { code: "VOICE", tag: "VOICE LINK", zh: "语音输入", color: CYAN };
}

function drawReactor(c: CanvasRenderingContext2D, now: number, alpha: number): void {
  const { x: rx, y: ry } = reactorCenter();
  const meta = voiceMeta();
  const R = REACTOR_R;
  const progress = payload.progressKind ? clamp(payload.progress, 0, 1) : 0;

  c.save();
  c.globalAlpha = alpha;

  // 聆听中：从圆环向外扩散的红色脉冲环
  if (payload.voice.listening) {
    for (let i = 0; i < 2; i += 1) {
      const phase = (now / 1100 + i * 0.5) % 1;
      c.beginPath();
      c.arc(rx, ry, R + 8 + easeOutCubic(phase) * 30, 0, Math.PI * 2);
      c.strokeStyle = rgba(RED, (1 - phase) * 0.42);
      c.lineWidth = 1.6;
      c.stroke();
    }
  }

  // 底盘
  c.beginPath();
  c.arc(rx, ry, R + 6, 0, Math.PI * 2);
  c.fillStyle = rgba("4, 12, 22", 0.64);
  c.fill();

  // 外圈细环
  c.beginPath();
  c.arc(rx, ry, R, 0, Math.PI * 2);
  c.strokeStyle = rgba(meta.color, 0.32);
  c.lineWidth = 1.2;
  c.stroke();

  // 外圈刻度（每 3 格加长）
  c.strokeStyle = rgba(meta.color, 0.42);
  c.lineWidth = 1;
  c.beginPath();
  for (let i = 0; i < 36; i += 1) {
    const ang = (i / 36) * Math.PI * 2 - Math.PI / 2;
    const long = i % 3 === 0;
    const r1 = R + 8;
    const r2 = R + (long ? 15 : 11);
    c.moveTo(rx + Math.cos(ang) * r1, ry + Math.sin(ang) * r1);
    c.lineTo(rx + Math.cos(ang) * r2, ry + Math.sin(ang) * r2);
  }
  c.stroke();

  // 旋转弧段
  const rot = now / 1500;
  for (const [lineWidth, alphaK] of [
    [5, 0.13],
    [1.8, 0.7],
  ] as const) {
    c.strokeStyle = rgba(meta.color, alphaK);
    c.lineWidth = lineWidth;
    c.lineCap = "round";
    for (let i = 0; i < 2; i += 1) {
      const start = rot + (i * Math.PI * 2) / 2;
      c.beginPath();
      c.arc(rx, ry, R + 21, start, start + Math.PI * 0.58);
      c.stroke();
    }
  }

  // 预激活进度弧（小指靠嘴蓄力 / 👍👎 保持）；否则聆听时显示扫描弧
  if (progress > 0.001) {
    c.save();
    c.strokeStyle = rgba(meta.color, 0.95);
    c.lineWidth = 4;
    c.lineCap = "round";
    c.shadowColor = rgba(meta.color, 0.9);
    c.shadowBlur = 12;
    c.beginPath();
    c.arc(rx, ry, R - 7, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
    c.stroke();
    c.restore();
    const ang = -Math.PI / 2 + Math.PI * 2 * progress;
    c.beginPath();
    c.arc(rx + Math.cos(ang) * (R - 7), ry + Math.sin(ang) * (R - 7), 3.4, 0, Math.PI * 2);
    c.fillStyle = rgba(WHITE, 0.95);
    c.fill();
  } else if (payload.voice.listening) {
    const scan = now / 700;
    c.strokeStyle = rgba(meta.color, 0.6);
    c.lineWidth = 2;
    c.lineCap = "round";
    c.beginPath();
    c.arc(rx, ry, R - 7, scan, scan + Math.PI * 0.5);
    c.stroke();
  }

  // 中心模式代号
  trackedText(c, meta.code, rx, ry - 1, 1.6, meta.color, 0.95, meta.code.length > 4 ? 12 : 14, 700, 8);

  // 圆环下方英文状态（贴近桌面右下角）
  trackedText(c, meta.tag, rx, ry + R + 22, 1.8, meta.color, 0.78, 9.5, 600);

  // 圆环左侧中文状态（右对齐）
  c.font = `600 12px ${FONT}`;
  c.textAlign = "right";
  c.textBaseline = "middle";
  c.fillStyle = rgba(WHITE, 0.84);
  c.fillText(meta.zh, rx - R - 18, ry + 1);
  c.restore();
}

/* ───────────── 绘制：语音面板（圆环上方，右对齐贴桌面右边） ───────────── */

/** 实时识别文字胶囊：右边缘对齐 right，垂直中心 centerY */
function drawCapsule(
  c: CanvasRenderingContext2D,
  raw: string,
  right: number,
  centerY: number,
): void {
  let text = raw;
  c.save();
  c.font = `500 13px ${FONT}`;
  const maxW = Math.min(560, Math.max(160, width - EDGE * 2 - 30));
  if (c.measureText(text).width > maxW) {
    while (text.length > 2 && c.measureText(`${text}…`).width > maxW) text = text.slice(0, -1);
    text = `${text}…`;
  }
  const tw = c.measureText(text).width + 30;
  const x = right - tw;
  c.beginPath();
  c.roundRect(x, centerY - 15, tw, 30, 15);
  c.fillStyle = rgba("4, 12, 22", 0.68);
  c.fill();
  c.strokeStyle = rgba(CYAN, 0.45);
  c.lineWidth = 1;
  c.stroke();
  c.fillStyle = rgba(WHITE, 0.95);
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(text, x + tw / 2, centerY + 0.5);
  c.restore();
}

function drawVoice(c: CanvasRenderingContext2D, now: number, alpha: number): void {
  const v = payload.voice;
  const flow = v.listening || v.pending || v.awaiting;
  if (!flow && !v.text) return;

  const { y: ry } = reactorCenter();
  const right = width - EDGE;
  const bottom = ry - REACTOR_R - PANEL_GAP;

  c.save();
  c.globalAlpha = alpha;

  // 发送后停留：只在圆环上方留一条识别文字胶囊
  if (!flow) {
    drawCapsule(c, v.text, right, bottom - 6);
    c.restore();
    return;
  }

  const panelW = Math.min(v.listening ? 500 : 400, Math.max(280, width - EDGE * 2));
  const px = right - panelW;
  const cx = px + panelW / 2;
  const py = bottom - PANEL_H / 2;
  const color = v.pending ? GOLD : RED;

  // 实时文字胶囊（有字时显示在面板上方）
  if (v.text) drawCapsule(c, v.text, right, bottom - PANEL_H - CAPSULE_GAP);

  // 面板底
  c.beginPath();
  c.roundRect(px, bottom - PANEL_H, panelW, PANEL_H, 12);
  c.fillStyle = rgba("4, 12, 22", 0.68);
  c.fill();
  c.strokeStyle = rgba(color, 0.5);
  c.lineWidth = 1.2;
  c.stroke();

  if (v.listening) {
    // 左侧：动态波形条
    const bars = 22;
    const barW = 3;
    const gap = 4;
    const waveW = bars * (barW + gap) - gap;
    const wx = px + 20;
    for (let i = 0; i < bars; i += 1) {
      const amp =
        0.35 +
        0.65 *
          Math.abs(
            Math.sin(now / 130 + i * 0.62) * (0.55 + 0.45 * Math.sin(now / 640 + i * 0.27)),
          );
      const h = 6 + amp * 26;
      const bx = wx + i * (barW + gap);
      c.fillStyle = rgba(i % 4 === 0 ? GOLD : RED, 0.9);
      c.beginPath();
      c.roundRect(bx, py - h / 2, barW, h, 1.5);
      c.fill();
    }
    // 右侧：英文状态 + 中文提示
    const infoX = wx + waveW + 16;
    c.font = `700 12px ${FONT}`;
    c.textAlign = "left";
    c.textBaseline = "middle";
    c.fillStyle = rgba(GOLD, 0.92);
    c.fillText("VOICE LINK", infoX, py - 10);
    c.font = `500 11.5px ${FONT}`;
    c.fillStyle = rgba(WHITE, 0.82);
    c.fillText("正在聆听 · 👍 发送 / 👎 取消 / 放下手结束", infoX, py + 10);
  } else {
    // 识别中 / 待确认：左右两个动作徽章 + 进度条
    const pad = 12;
    const half = (panelW - pad * 2 - 10) / 2;
    const by = bottom - PANEL_H + 9;
    const bh = 28;
    const badges: { x: number; label: string; color: string }[] = [
      { x: px + pad, label: "▲  SEND", color: GOLD },
      { x: px + pad + half + 10, label: "▼  DISCARD", color: RED },
    ];
    const decision = payload.progressKind === "decision" ? clamp(payload.progress, 0, 1) : 0;
    for (const badge of badges) {
      c.beginPath();
      c.roundRect(badge.x, by, half, bh, 8);
      c.fillStyle = rgba(badge.color, 0.12 + (decision > 0 ? 0.12 * decision : 0));
      c.fill();
      c.strokeStyle = rgba(badge.color, 0.72);
      c.lineWidth = 1.2;
      c.stroke();
      trackedText(c, badge.label, badge.x + half / 2, by + bh / 2 + 0.5, 1.6, badge.color, 0.95, 12, 700, 6);
    }
    const barX = px + pad + 6;
    const barW = panelW - (pad + 6) * 2;
    const barY = bottom - 11;
    c.beginPath();
    c.roundRect(barX, barY, barW, 3, 1.5);
    c.fillStyle = rgba(CYAN, 0.16);
    c.fill();
    if (decision > 0) {
      c.beginPath();
      c.roundRect(barX, barY, Math.max(3, barW * decision), 3, 1.5);
      c.fillStyle = rgba(GOLD, 0.95);
      c.fill();
    }
    // 面板下方提示
    c.font = `500 11px ${FONT}`;
    c.fillStyle = rgba(WHITE, 0.78);
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(
      v.pending ? "竖大拇指朝上发送 · 朝下丢弃" : "识别中… 竖大拇指朝上发送 · 朝下取消",
      cx,
      bottom + 14,
    );
  }
  c.restore();
}

/* ───────────── 主绘制 ───────────── */

function draw(now: number): void {
  const canvas = canvasRef.value;
  if (!canvas) return;
  if (!ctx) ctx = canvas.getContext("2d");
  if (!ctx) return;
  const c = ctx;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, width, height);

  const idle = now - lastActivityAt;
  const fadeIn = clamp((now - showAt) / 200, 0, 1);
  const fadeOut = idle < 900 ? 1 : clamp(1 - (idle - 900) / 450, 0, 1);
  const alpha = Math.min(fadeIn, fadeOut);
  if (alpha <= 0) return;

  c.save();
  drawReactor(c, now, alpha);
  drawVoice(c, now, alpha);
  c.restore();
}

/* ───────────── 窗口显示 / 隐藏与主循环 ───────────── */

async function showWindow(): Promise<void> {
  if (visible) return;
  visible = true;
  showAt = performance.now();
  lastActivityAt = performance.now();
  if (appWindow) {
    try {
      await appWindow.show();
    } catch {
      /* 窗口刚建好 / 已销毁时忽略 */
    }
  }
  startLoop();
}

async function hideWindow(): Promise<void> {
  if (!visible) return;
  visible = false;
  stopLoop();
  if (appWindow) {
    try {
      await appWindow.hide();
    } catch {
      /* 忽略 */
    }
  }
}

function loop(): void {
  rafId = 0;
  if (!visible) return;
  const now = performance.now();
  if (demo) {
    payload = demoPayload(now);
    lastActivityAt = now;
  }
  if (now - lastActivityAt > 1400 || payload.enabled === false) {
    void hideWindow();
    return;
  }
  draw(now);
  rafId = requestAnimationFrame(loop);
}

function startLoop(): void {
  if (rafId) return;
  rafId = requestAnimationFrame(loop);
}

function stopLoop(): void {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

/* ───────────── 接收主窗状态 ───────────── */

function handlePayload(next: HudPayload): void {
  const now = performance.now();
  payload = next;
  if (next.enabled === false) {
    lastActivityAt = now - 1400;
    return;
  }
  if (next.active) {
    lastActivityAt = now;
    if (!visible) void showWindow();
  }
}

function resize(): void {
  const canvas = canvasRef.value;
  if (!canvas) return;
  dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  width = window.innerWidth;
  height = window.innerHeight;
  canvas.width = Math.max(1, Math.round(width * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  ctx = canvas.getContext("2d");
}

/* ───────────── 浏览器演示模式（非 Tauri 环境，用于调视觉） ───────────── */

function demoPayload(now: number): HudPayload {
  const t = now / 1000;
  const cycle = t % 9;
  const sample = "打开记事本，帮我记一下今天的会议要点";
  let voice = { listening: false, pending: false, awaiting: false, text: "" };
  let progress = 0;
  let progressKind: HudPayload["progressKind"] = "";
  if (cycle < 0.8) {
    // 小指靠嘴蓄力
    progressKind = "voice";
    progress = cycle / 0.8;
  } else if (cycle < 3.4) {
    voice = { listening: true, pending: false, awaiting: false, text: sample };
  } else if (cycle < 4.4) {
    voice = { listening: false, pending: false, awaiting: true, text: sample };
    progressKind = "decision";
    progress = clamp((cycle - 3.4) / 0.7, 0, 1);
  } else if (cycle < 6.8) {
    voice = { listening: false, pending: true, awaiting: false, text: sample };
    progressKind = "decision";
    progress = clamp((cycle - 4.4) / 1.4, 0, 1);
  } else if (cycle < 8.2) {
    // 发送后文字停留
    voice = { listening: false, pending: false, awaiting: false, text: sample };
  } else {
    return emptyHudPayload();
  }
  return { enabled: true, active: true, progress, progressKind, voice };
}

function startDemo(): void {
  demo = true;
  document.documentElement.classList.add("hud-demo");
  resize();
  payload = demoPayload(performance.now());
  visible = true;
  showAt = performance.now();
  lastActivityAt = performance.now();
  startLoop();
}

onMounted(async () => {
  resize();
  window.addEventListener("resize", resize);
  if (!inTauri()) {
    startDemo();
    return;
  }
  unlisten = await listen<HudPayload>(HUD_EVENT, (event) => {
    if (event.payload) handlePayload(event.payload);
  }).catch(() => null);
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", resize);
  unlisten?.();
  stopLoop();
  if (visible && appWindow) void appWindow.hide().catch(() => undefined);
});
</script>

<template>
  <div class="hud-layer">
    <canvas ref="canvasRef" class="hud-canvas" />
  </div>
</template>

<style scoped>
.hud-layer {
  position: fixed;
  inset: 0;
  overflow: hidden;
  /* 整层鼠标穿透：语音悬浮层不能挡桌面操作 */
  pointer-events: none;
  background: transparent;
  user-select: none;
}

.hud-canvas {
  display: block;
  width: 100%;
  height: 100%;
}

/* 浏览器演示模式：给个深色底方便看发光效果（真实 HUD 窗是透明的） */
:global(:root.hud-demo) body {
  background:
    radial-gradient(80% 60% at 50% 38%, #16324a 0%, transparent 60%),
    radial-gradient(100% 80% at 50% 100%, #0a1a2c 0%, #05090f 70%) !important;
}
</style>
