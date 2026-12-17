/**
 * 默认手势演示动画：每个手势一段 120×72 的 Canvas 循环动画（点击行末的演示缩略图播放）。
 *
 * 全部是程序化绘制：一只线条手掌（5 根手指按「蜷曲度 0~1」在伸展与收拢之间插值）
 * 加上各自的动作提示（光标、点击波纹、拖动轨迹、滚轮 / 缩放百分比、声波、红色取景框…）。
 * 不引入任何图片资源，颜色从主题 CSS 变量读，深色 / 浅色主题都跟着走。
 */
import type { GestureEnabled } from "@/api/types";

export type DemoKey = keyof GestureEnabled;

export interface DemoPalette {
  panel: string;
  panelSoft: string;
  border: string;
  text: string;
  textSoft: string;
  textDim: string;
  accent: string;
  accentSoft: string;
  success: string;
  warn: string;
  danger: string;
}

/** 一段演示循环时长（ms） */
export const DEMO_DURATION = 1800;

/** 未播放时展示的静帧时间点（0~1），选每个手势最有代表性的动作瞬间 */
export const DEMO_PREVIEW_T: Record<DemoKey, number> = {
  cursor: 0.25,
  leftClick: 0.5,
  rightClick: 0.5,
  rightDrag: 0.5,
  drag: 0.5,
  scroll: 0.25,
  zoom: 0.4,
  voice: 0.4,
  shot: 0.64,
  highlight: 0.64,
  shh: 0.6,
};

export function readDemoPalette(): DemoPalette {
  const style = getComputedStyle(document.documentElement);
  const value = (name: string, fallback: string): string =>
    style.getPropertyValue(name).trim() || fallback;
  return {
    panel: value("--hm-panel", "#ffffff"),
    panelSoft: value("--hm-panel-soft", "#f7f8fa"),
    border: value("--hm-border", "#e5e8ee"),
    text: value("--hm-text", "#101828"),
    textSoft: value("--hm-text-soft", "#475467"),
    textDim: value("--hm-text-dim", "#98a2b3"),
    accent: value("--hm-accent", "#2f6bff"),
    accentSoft: value("--hm-accent-soft", "#edf3ff"),
    success: value("--hm-success", "#12b76a"),
    warn: value("--hm-warn", "#f79009"),
    danger: value("--hm-danger", "#d92d20"),
  };
}

interface Point {
  x: number;
  y: number;
}

type FingerKey = "thumb" | "index" | "middle" | "ring" | "pinky";

type Curls = Record<FingerKey, number>;
type Angles = Partial<Record<FingerKey, number>>;

interface HandPose {
  x: number;
  y: number;
  scale?: number;
  rotate?: number;
  curls: Curls;
  angles?: Angles;
  /** 五指张开系数：默认 1，>1 更张开、<1 更并拢（只影响没被 angles 覆盖的手指） */
  spread?: number;
  /** 手背朝镜头（反手）：用虚线轮廓区分 */
  back?: boolean;
}

interface FingerDef {
  key: FingerKey;
  /** 指根坐标（局部坐标，落在掌心内，被手掌盖住） */
  bx: number;
  by: number;
  /** 伸直时的方向角（以竖直向上为 0，向右为正） */
  angle: number;
  /** 三节骨节长度 */
  lengths: [number, number, number];
  /** 手指粗细（外轮廓线宽） */
  width: number;
}

const FINGER_DEFS: FingerDef[] = [
  { key: "pinky", bx: -11.5, by: -8, angle: -0.2, lengths: [8.4, 7.35, 5.25], width: 6.2 },
  { key: "ring", bx: -4.2, by: -8.5, angle: -0.07, lengths: [9.8, 8.6, 6.1], width: 6.4 },
  { key: "middle", bx: 3.2, by: -8.8, angle: 0, lengths: [11, 9.6, 6.9], width: 6.6 },
  { key: "index", bx: 10.6, by: -8, angle: 0.13, lengths: [10, 8.75, 6.25], width: 6.4 },
  { key: "thumb", bx: 14.6, by: 0.5, angle: 0.85, lengths: [9.2, 7.2, 4.9], width: 7.4 },
];

/** 蜷曲时三节的长度保留比例（正面投影逐节变短） */
const FOLD_SHRINK = [0.7, 0.34, 0.12];

function clamp(value: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, value));
}

function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

function easeInOut(k: number): number {
  const x = clamp(k);
  return x * x * (3 - 2 * x);
}

function applyPose(point: Point, pose: HandPose): Point {
  const scale = pose.scale ?? 1;
  const rotate = pose.rotate ?? 0;
  const cos = Math.cos(rotate);
  const sin = Math.sin(rotate);
  const x = point.x * scale;
  const y = point.y * scale;
  return {
    x: pose.x + x * cos - y * sin,
    y: pose.y + x * sin + y * cos,
  };
}

/** 单根手指在一帧里的关节链（从指根到指尖，局部坐标） */
function fingerChain(def: FingerDef, curl: number, pose: HandPose): Point[] {
  const k = clamp(curl);
  const spread = pose.spread ?? 1;
  const override = pose.angles?.[def.key];
  const base = override ?? def.angle * spread;
  // 有显式角度（捏合、指向）时按指定方向伸直；否则蜷曲时向掌心一侧收拢，
  // 每节逐级缩短并带一点弯折 —— 正面看就是攥拳时缩在掌顶的圆凸，不会缠成一团线
  // 掌心在手指中线 x=0 一侧：左半手指向右收、右半手指向左收
  const towardPalm = def.bx > 0 ? -1 : 1;
  let bend = 0;
  if (override === undefined) {
    bend = towardPalm * k * (def.key === "thumb" ? 1.05 : 1.05);
  }
  // 拇指自然伸直时也带一点向掌心的弧度，不是一根直棍（显式指定角度时按直线走）
  const rest =
    def.key === "thumb" && override === undefined
      ? [0, 0.16 * towardPalm, 0.3 * towardPalm]
      : [0, 0, 0];
  const stepAngles = [base + rest[0], base + bend * 0.5 + rest[1], base + bend + rest[2]];
  const points: Point[] = [{ x: def.bx, y: def.by }];
  let cursor = points[0];
  for (let index = 0; index < 3; index += 1) {
    const length = def.lengths[index] * lerp(1, FOLD_SHRINK[index], k);
    const angle = stepAngles[index];
    cursor = {
      x: cursor.x + Math.sin(angle) * length,
      y: cursor.y - Math.cos(angle) * length,
    };
    points.push(cursor);
  }
  return points;
}

/** 手掌轮廓路径（局部坐标）：上宽下窄的掌形，顶边略下凹，用来盖住指根 */
function palmPath(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(-16, -9);
  ctx.bezierCurveTo(-18.4, -4, -18.6, 5, -14.6, 12);
  ctx.quadraticCurveTo(-11, 18, -7, 21);
  ctx.quadraticCurveTo(0, 23.2, 7, 21);
  ctx.quadraticCurveTo(11, 18, 14.6, 12);
  ctx.bezierCurveTo(18.6, 5, 18.4, -4, 16, -9);
  ctx.quadraticCurveTo(0, -6, -16, -9);
  ctx.closePath();
}

/** 画一只手掌，返回 5 个指尖的 Canvas 坐标（叠加提示用） */
function drawHand(
  ctx: CanvasRenderingContext2D,
  palette: DemoPalette,
  pose: HandPose,
): Record<FingerKey, Point> {
  const scale = pose.scale ?? 1;
  const stroke = pose.back ? palette.textSoft : palette.accent;
  const fill = pose.back ? palette.panel : palette.accentSoft;

  ctx.save();
  ctx.translate(pose.x, pose.y);
  ctx.rotate(pose.rotate ?? 0);
  ctx.scale(scale, scale);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const trace = (points: Point[], endInset = 0): void => {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length; index += 1) {
      ctx.lineTo(points[index].x, points[index].y);
    }
    if (endInset > 0) {
      const a = points[points.length - 2];
      const b = points[points.length - 1];
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const k = Math.max(0, (length - endInset) / length);
      ctx.lineTo(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k);
    }
    ctx.stroke();
  };

  const tips: Partial<Record<FingerKey, Point>> = {};
  const drawFinger = (def: FingerDef): void => {
    const points = fingerChain(def, pose.curls[def.key], pose);
    // 先画手指外轮廓，再画浅色内芯，指尖留 1 像素多一点的描边
    ctx.strokeStyle = stroke;
    ctx.lineWidth = def.width;
    trace(points);
    ctx.strokeStyle = fill;
    ctx.lineWidth = def.width - 3;
    trace(points, def.width > 7 ? 1.1 : 1.4);
    tips[def.key] = applyPose(points[points.length - 1], pose);
  };
  const drawPalm = (): void => {
    ctx.fillStyle = fill;
    palmPath(ctx);
    ctx.fill();
    ctx.setLineDash(pose.back ? [3, 2.4] : []);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.setLineDash([]);
  };

  const thumb = FINGER_DEFS[FINGER_DEFS.length - 1];
  const thumbOpen = pose.curls.thumb < 0.5;
  // 拇指张开时先画（根部被掌侧遮住，像从掌侧长出）；蜷起时后画（扣在掌面上）
  if (thumbOpen) drawFinger(thumb);
  drawPalm();
  for (const def of FINGER_DEFS) {
    if (def.key !== "thumb") drawFinger(def);
  }
  if (!thumbOpen) drawFinger(thumb);

  ctx.restore();
  return tips as Record<FingerKey, Point>;
}

/** 圆角矩形路径（不用 `ctx.roundRect`，兼容较老的 WKWebView） */
function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function drawPointer(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  palette: DemoPalette,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(0.9, 0.9);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 12);
  ctx.lineTo(3, 8.9);
  ctx.lineTo(5.4, 13.6);
  ctx.lineTo(7.7, 12.6);
  ctx.lineTo(5.2, 8);
  ctx.lineTo(8.8, 7.8);
  ctx.closePath();
  ctx.fillStyle = palette.text;
  ctx.fill();
  ctx.strokeStyle = palette.panel;
  ctx.lineWidth = 1;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.restore();
}

function drawRipple(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  alpha: number,
  color: string,
): void {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = clamp(alpha);
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

function drawGripDot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  palette: DemoPalette,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = palette.accentSoft;
  ctx.fill();
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 2.1, 0, Math.PI * 2);
  ctx.fillStyle = palette.accent;
  ctx.fill();
  ctx.restore();
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  color: string,
  alpha = 1,
): void {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const angle = Math.atan2(dy, dx);
  ctx.save();
  ctx.globalAlpha = clamp(alpha);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - Math.cos(angle - 0.45) * 5.5, to.y - Math.sin(angle - 0.45) * 5.5);
  ctx.lineTo(to.x - Math.cos(angle + 0.45) * 5.5, to.y - Math.sin(angle + 0.45) * 5.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawChevron(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  direction: "up" | "down" | "left" | "right",
  size: number,
  color: string,
  alpha = 1,
): void {
  const angle =
    direction === "up"
      ? -Math.PI / 2
      : direction === "down"
        ? Math.PI / 2
        : direction === "left"
          ? Math.PI
          : 0;
  ctx.save();
  ctx.globalAlpha = clamp(alpha);
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(-size, -size * 0.55);
  ctx.lineTo(0, size * 0.5);
  ctx.lineTo(size, -size * 0.55);
  ctx.stroke();
  ctx.restore();
}

function drawLips(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  palette: DemoPalette,
  k = 1,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = palette.accent;
  ctx.fillStyle = palette.accentSoft;
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.ellipse(0, 0, 5.5, 3.2 * (0.8 + 0.2 * k), 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-4.8, 0);
  ctx.quadraticCurveTo(0, 1.4, 4.8, 0);
  ctx.stroke();
  ctx.restore();
}

function drawMouthWaves(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  t: number,
  palette: DemoPalette,
): void {
  for (let index = 0; index < 3; index += 1) {
    const phase = (t + index * 0.22) % 1;
    const alpha = (1 - phase) * 0.55;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = palette.success;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(x, y, 5 + phase * 11, -0.8, 0.8);
    ctx.stroke();
    ctx.restore();
  }
}

/* ═══════════════════════ 各手势的动画 ═══════════════════════ */

function demoCursor(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  const drift = Math.sin(t * Math.PI * 2);
  const handX = 36 + drift * 4;
  const handY = 44 + Math.sin(t * Math.PI * 4) * 1.2;
  drawHand(ctx, palette, {
    x: handX,
    y: handY,
    scale: 0.78,
    curls: { thumb: 0.85, index: 0, middle: 1, ring: 1, pinky: 1 },
    angles: { index: 0.06 },
  });
  const px = 75 + drift * 18;
  const py = 25 + Math.sin(t * Math.PI * 2 + 0.7) * 7;
  // 轨迹小圆点
  for (let index = 0; index < 4; index += 1) {
    const behind = t - (index + 1) * 0.06;
    const tx = 75 + Math.sin(behind * Math.PI * 2) * 18;
    const ty = 25 + Math.sin(behind * Math.PI * 2 + 0.7) * 7;
    ctx.save();
    ctx.globalAlpha = 0.35 - index * 0.07;
    ctx.beginPath();
    ctx.arc(tx, ty, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = palette.accent;
    ctx.fill();
    ctx.restore();
  }
  drawPointer(ctx, px, py, palette);
}

/** 拇指内扣压掌的姿势参数：`press` 0 = 张开在外，1 = 压进掌心（食指保持不动） */
function thumbPressPose(press: number): { curl: number; angle: number } {
  return { curl: 0.86 * press, angle: lerp(0.82, -0.34, press) };
}

function demoLeftClick(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  // 食指指向不动，只让拇指内扣压掌按一下：按下瞬间光标冻结，松开落点
  const press = easeInOut(Math.sin(Math.PI * t));
  const thumb = thumbPressPose(press);
  drawHand(ctx, palette, {
    x: 56,
    y: 44,
    scale: 0.82,
    curls: { thumb: thumb.curl, index: 0, middle: 1, ring: 1, pinky: 1 },
    angles: { thumb: thumb.angle, index: 0.06 },
  });
  if (press > 0.55) {
    const k = (press - 0.55) / 0.45;
    drawRipple(ctx, 92, 40, 3 + k * 11, (1 - k) * 0.8, palette.accent);
    drawRipple(ctx, 92, 40, 2 + k * 17, (1 - k) * 0.45, palette.accent);
  }
  drawPointer(ctx, 88, 46, palette);
}

function demoRightClick(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  // 双指（食指+中指）伸直，拇指内扣压掌 = 右键
  const press = easeInOut(Math.sin(Math.PI * t));
  const thumb = thumbPressPose(press);
  drawHand(ctx, palette, {
    x: 54,
    y: 44,
    scale: 0.82,
    curls: { thumb: thumb.curl, index: 0, middle: 0, ring: 1, pinky: 1 },
    angles: { thumb: thumb.angle, index: 0.14, middle: 0 },
  });
  if (press > 0.55) {
    const k = (press - 0.55) / 0.45;
    drawRipple(ctx, 90, 40, 3 + k * 11, (1 - k) * 0.8, palette.warn);
    drawRipple(ctx, 90, 40, 2 + k * 16, (1 - k) * 0.45, palette.warn);
  }
  drawPointer(ctx, 88, 46, palette);
}

function demoRightDrag(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  const p = 0.5 - 0.5 * Math.cos(t * Math.PI * 2);
  const handX = 38 + p * 30;
  const thumb = thumbPressPose(1);
  drawHand(ctx, palette, {
    x: handX,
    y: 44,
    scale: 0.8,
    curls: { thumb: thumb.curl, index: 0, middle: 0, ring: 1, pinky: 1 },
    angles: { thumb: thumb.angle, index: 0.14, middle: 0 },
  });
  drawGripDot(ctx, handX - 2, 54, palette);
  drawArrow(ctx, { x: 28, y: 64 }, { x: 96, y: 64 }, palette.warn, 0.75);
  const knobX = 28 + p * 68;
  ctx.beginPath();
  ctx.arc(knobX, 64, 3.2, 0, Math.PI * 2);
  ctx.fillStyle = palette.warn;
  ctx.fill();
}

function demoDrag(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  const p = 0.5 - 0.5 * Math.cos(t * Math.PI * 2);
  const handX = 38 + p * 30;
  // 食指指向，拇指按住压掌不放，手移动超过一小段后光标跟随拖拽
  const thumb = thumbPressPose(1);
  drawHand(ctx, palette, {
    x: handX,
    y: 42,
    scale: 0.82,
    curls: { thumb: thumb.curl, index: 0, middle: 1, ring: 1, pinky: 1 },
    angles: { thumb: thumb.angle, index: 0.06 },
  });
  drawGripDot(ctx, handX - 2, 52, palette);
  // 拖动中的小窗口（被拖着走）
  const boxX = handX + 12;
  ctx.save();
  ctx.globalAlpha = 0.9;
  roundRectPath(ctx, boxX, 22, 20, 15, 3);
  ctx.fillStyle = palette.panel;
  ctx.fill();
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(boxX + 4, 27);
  ctx.lineTo(boxX + 15, 27);
  ctx.moveTo(boxX + 4, 31);
  ctx.lineTo(boxX + 12, 31);
  ctx.strokeStyle = palette.textDim;
  ctx.lineWidth = 1.1;
  ctx.stroke();
  ctx.restore();
  drawArrow(ctx, { x: 28, y: 64 }, { x: 96, y: 64 }, palette.accent, 0.75);
  const knobX = 28 + p * 68;
  ctx.beginPath();
  ctx.arc(knobX, 64, 3.2, 0, Math.PI * 2);
  ctx.fillStyle = palette.accent;
  ctx.fill();
}

function demoScroll(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  const drift = Math.sin(t * Math.PI * 2);
  const handY = 42 + drift * 5;
  drawHand(ctx, palette, {
    x: 36,
    y: handY,
    scale: 0.78,
    curls: { thumb: 0.9, index: 0, middle: 0, ring: 1, pinky: 1 },
    angles: { index: 0.16, middle: -0.02 },
  });
  drawChevron(ctx, 54, 26 + drift * 4, "up", 4.5, palette.accent, 0.5 + drift * 0.3);
  drawChevron(ctx, 54, 48 + drift * 4, "down", 4.5, palette.accent, 0.5 - drift * 0.3);

  // 右侧滚动的页面
  const page = { x: 74, y: 14, w: 30, h: 44 };
  ctx.save();
  roundRectPath(ctx, page.x, page.y, page.w, page.h, 4);
  ctx.fillStyle = palette.panel;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.clip();
  const offset = drift * 10;
  for (let index = -1; index < 6; index += 1) {
    const lineY = page.y + 10 + index * 9 + offset;
    const lineW = index % 2 === 0 ? 18 : 13;
    ctx.beginPath();
    ctx.moveTo(page.x + 6, lineY);
    ctx.lineTo(page.x + 6 + lineW, lineY);
    ctx.strokeStyle = index % 3 === 0 ? palette.accent : palette.textDim;
    ctx.lineWidth = 1.6;
    ctx.lineCap = "round";
    ctx.stroke();
  }
  ctx.restore();
}

function demoZoom(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  // 手掌开合：前半段 攥拳 → 张掌 = 放大 10%；后半段 张掌 → 攥拳 = 缩小 10%
  const half = t < 0.5 ? 0 : 1;
  const u = (t % 0.5) / 0.5; // 每段进度 0~1
  const move = easeInOut(clamp((u - 0.12) / 0.36));
  const open = half === 0 ? move : 1 - move; // 0 = 攥拳，1 = 张开手掌
  const curl = 1 - open;
  drawHand(ctx, palette, {
    x: 34,
    y: 46,
    scale: 0.76,
    spread: 0.82 + 0.45 * open,
    curls: { thumb: curl, index: curl, middle: curl, ring: curl, pinky: curl },
  });

  // 右侧缩放目标：放大段 100% → 110%，缩小段 100% → 90%
  const amount = half === 0 ? move : -move;
  const percent = 100 + Math.round(10 * amount);
  const k = 1 + 0.24 * amount;
  const w = 26 * k;
  const h = 30 * k;
  const cx = 88;
  const cy = 31;
  const color = half === 0 ? palette.accent : palette.warn;
  // 两段交界处淡出淡入，遮住目标卡片重置
  const fade = clamp(Math.min(u, 1 - u) / 0.08);
  ctx.save();
  ctx.globalAlpha = fade;
  roundRectPath(ctx, cx - w / 2, cy - h / 2, w, h, 4);
  ctx.fillStyle = half === 0 ? palette.accentSoft : palette.panelSoft;
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - w * 0.28, cy - h * 0.18);
  ctx.lineTo(cx + w * 0.28, cy - h * 0.18);
  ctx.moveTo(cx - w * 0.28, cy + h * 0.04);
  ctx.lineTo(cx + w * 0.18, cy + h * 0.04);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = fade;
  ctx.font = "600 9px ui-sans-serif, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = palette.textSoft;
  ctx.fillText(`${percent}%`, cx, 62);
  ctx.restore();
  drawChevron(ctx, 58, 17, half === 0 ? "up" : "down", 3.2, color, (0.35 + 0.65 * move) * fade);
}

function demoVoice(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  const reach = 0.5 - 0.5 * Math.cos(t * Math.PI * 2);
  drawHand(ctx, palette, {
    x: 48 - reach * 2,
    y: 40,
    scale: 0.78,
    back: true,
    // 只伸小指（其余四指蜷起）
    curls: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 0 },
    angles: { pinky: -0.5 },
  });
  drawLips(ctx, 25, 14, palette, 0.6 + 0.4 * Math.sin(t * Math.PI * 2) ** 2);
  drawMouthWaves(ctx, 30, 14, t, palette);
}

type FrameDemoKind = "camera" | "highlight";

/**
 * 双手取景演示：
 * - `camera`：反手双手食指（虚线手），框内预览，锁定后拇指按 = 快门；
 * - `highlight`：一正一反两只 L 形手（左实右虚），四指尖围出红框，只锁定、不截图（红框内淡红提示）。
 */
function demoFrame(
  ctx: CanvasRenderingContext2D,
  palette: DemoPalette,
  t: number,
  kind: FrameDemoKind,
): void {
  const intro = easeInOut(clamp(t / 0.16));
  const highlight = kind === "highlight";
  const press = !highlight && t > 0.58 && t < 0.72 ? Math.sin(((t - 0.58) / 0.14) * Math.PI) : 0;
  const pressing = press > 0.35;
  const locked = t >= 0.48;
  const done = !highlight && t >= 0.74;
  const fade = t > 0.94 ? 1 - easeInOut((t - 0.94) / 0.06) : 1;

  const curls: Curls = highlight
    ? { thumb: 0, index: 0, middle: 1, ring: 1, pinky: 1 }
    : { thumb: pressing ? 0.86 : 1, index: 0, middle: 1, ring: 1, pinky: 1 };
  const lAngles: Angles | undefined = highlight ? { thumb: 1.42, index: 0.02 } : undefined;

  ctx.save();
  ctx.globalAlpha = fade;
  // 左手从左下、右手从右上伸进来；实线 = 掌心朝镜头，虚线 = 手背朝镜头
  const left = drawHand(ctx, palette, {
    x: 14 - (1 - intro) * 14,
    y: 58 + (1 - intro) * 8,
    scale: 0.55,
    rotate: 0.7,
    back: kind === "camera",
    curls,
    angles: highlight ? lAngles : pressing ? { thumb: -0.3 } : undefined,
  });
  const right = drawHand(ctx, palette, {
    x: 106 + (1 - intro) * 14,
    y: 10 - (1 - intro) * 8,
    scale: 0.55,
    rotate: 0.7 + Math.PI,
    back: true,
    curls: highlight ? curls : { ...curls, thumb: 1 },
    angles: lAngles,
  });

  // 红框：L 形提示 = 四指尖外接矩形；截屏 / 拍摄像头 = 两食指尖对角
  const tips: Point[] = highlight
    ? [left.thumb, left.index, right.thumb, right.index]
    : [left.index, right.index];
  const x = Math.min(...tips.map((p) => p.x));
  const y = Math.min(...tips.map((p) => p.y));
  const w = Math.max(...tips.map((p) => p.x)) - x;
  const h = Math.max(...tips.map((p) => p.y)) - y;

  if (intro >= 0.55) {
    if (kind === "camera") {
      // 框内实时预览示意（小卡片）
      ctx.save();
      roundRectPath(ctx, x, y, w, h, 2);
      ctx.fillStyle = palette.panelSoft;
      ctx.fill();
      ctx.clip();
      roundRectPath(ctx, x + 5, y + 5, w - 10, h - 10, 2);
      ctx.fillStyle = palette.accentSoft;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x + w * 0.68, y + h * 0.34, 2.4, 0, Math.PI * 2);
      ctx.fillStyle = palette.accent;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x + 6, y + h - 6);
      ctx.lineTo(x + w * 0.36, y + h * 0.5);
      ctx.lineTo(x + w * 0.58, y + h * 0.72);
      ctx.lineTo(x + w * 0.74, y + h * 0.6);
      ctx.lineTo(x + w - 6, y + h - 6);
      ctx.closePath();
      ctx.fillStyle = palette.accent;
      ctx.globalAlpha = 0.4;
      ctx.fill();
      ctx.restore();
    }
    // 红色矩形框：锁框中虚线呼吸，锁定后实线；L 形提示另铺一层很淡的红强调「看这里」
    ctx.save();
    if (highlight && locked) {
      ctx.globalAlpha = 0.1 * fade;
      ctx.fillStyle = palette.danger;
      ctx.fillRect(x, y, w, h);
    }
    ctx.strokeStyle = palette.danger;
    ctx.lineWidth = 1.8;
    ctx.globalAlpha = (locked ? 1 : 0.5 + 0.25 * Math.sin(t * Math.PI * 14)) * fade;
    if (!locked) ctx.setLineDash([3.2, 2.4]);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();

    // 快门按下：框内闪一下红
    if (press > 0.05) {
      ctx.save();
      ctx.globalAlpha = press * 0.3 * fade;
      ctx.fillStyle = palette.danger;
      ctx.fillRect(x, y, w, h);
      ctx.restore();
    }

    // 保存成功：对勾
    if (done) {
      const k = clamp((t - 0.74) / 0.1);
      const cx = x + w / 2;
      const cy = y + h / 2;
      ctx.save();
      ctx.globalAlpha = Math.min(1, k * 2.4) * fade;
      ctx.beginPath();
      ctx.arc(cx, cy, 7.5 + k * 2.5, 0, Math.PI * 2);
      ctx.fillStyle = palette.panel;
      ctx.fill();
      ctx.strokeStyle = palette.success;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 3.4, cy + 0.2);
      ctx.lineTo(cx - 0.9, cy + 2.8);
      ctx.lineTo(cx + 3.8, cy - 3);
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();
}

function demoShot(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  demoFrame(ctx, palette, t, "camera");
}

function demoHighlight(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  demoFrame(ctx, palette, t, "highlight");
}

function demoShh(ctx: CanvasRenderingContext2D, palette: DemoPalette, t: number): void {
  const reach = 0.5 - 0.5 * Math.cos(t * Math.PI * 2);
  drawHand(ctx, palette, {
    x: 56 + reach * 6,
    y: 45,
    scale: 0.8,
    curls: { thumb: 1, index: 0, middle: 1, ring: 1, pinky: 1 },
    angles: { index: 0.45 },
  });
  drawLips(ctx, 80, 25, palette, 0.8);
  for (let index = 0; index < 2; index += 1) {
    const phase = (t + index * 0.35) % 1;
    drawRipple(ctx, 79, 25, 5 + phase * 8, (1 - phase) * 0.5, palette.warn);
  }
  // 音量条持续下降（嘘 = 降低音量）
  const vol = Math.max(0.06, 0.9 - (t % 1) * 0.9);
  ctx.save();
  ctx.globalAlpha = 0.75;
  ctx.fillStyle = palette.border;
  roundRectPath(ctx, 68, 18, 26, 4, 2);
  ctx.fill();
  ctx.fillStyle = palette.accent;
  roundRectPath(ctx, 68, 18, 26 * vol, 4, 2);
  ctx.fill();
  ctx.restore();
}

/** 画一帧演示（`t` 为 0~1 的循环进度） */
export function drawGestureDemo(
  ctx: CanvasRenderingContext2D,
  gesture: DemoKey,
  t: number,
  palette: DemoPalette,
): void {
  ctx.clearRect(0, 0, 120, 72);
  // 淡淡的网格 / 视窗暗示（区分 Canvas 区域）
  ctx.save();
  ctx.strokeStyle = palette.border;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 0.6;
  ctx.setLineDash([2, 4]);
  ctx.beginPath();
  ctx.moveTo(0, 64.5);
  ctx.lineTo(120, 64.5);
  ctx.stroke();
  ctx.restore();

  switch (gesture) {
    case "cursor":
      demoCursor(ctx, palette, t);
      break;
    case "leftClick":
      demoLeftClick(ctx, palette, t);
      break;
    case "rightClick":
      demoRightClick(ctx, palette, t);
      break;
    case "rightDrag":
      demoRightDrag(ctx, palette, t);
      break;
    case "drag":
      demoDrag(ctx, palette, t);
      break;
    case "scroll":
      demoScroll(ctx, palette, t);
      break;
    case "zoom":
      demoZoom(ctx, palette, t);
      break;
    case "voice":
      demoVoice(ctx, palette, t);
      break;
    case "shot":
      demoShot(ctx, palette, t);
      break;
    case "highlight":
      demoHighlight(ctx, palette, t);
      break;
    case "shh":
      demoShh(ctx, palette, t);
      break;
  }
}
