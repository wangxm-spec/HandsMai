/**
 * 区域截图浮层（`pages/Shot/index.vue`）的标注绘制工具与常量（同 Echo 内置截图工具一套）。
 *
 * 画布坐标一律是**图内像素**；调用方负责选区裁剪（clip）。
 * 马赛克采样源必须是原图 `base`（不是当前画布），否则会"在马赛克上再马赛克"。
 */

/** 标注工具 */
export type Tool = "none" | "rect" | "ellipse" | "line" | "arrow" | "pen" | "mosaic" | "text";

/** 选区八个方向的手柄（拖边 / 拖角调整选区大小） */
export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

/** 一条标注（可重放 —— 撤销就是把最后一条摘掉再重画） */
export interface Shape {
  tool: Exclude<Tool, "none" | "text"> | "text";
  color: string;
  /** 线宽（图内像素） */
  width: number;
  /** 起点（图内像素） */
  x1: number;
  y1: number;
  /** 终点 / 当前点 */
  x2: number;
  y2: number;
  /** 画笔与马赛克的轨迹 */
  points: { x: number; y: number }[];
  /** 文字内容（只有 text 用） */
  text: string;
}

/** 选区（图内像素） */
export interface Selection {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 画笔调色板（与 Echo 的截图工具一致：红 / 蓝 / 绿 / 黄 / 白 / 黑） */
export const PALETTE = ["#E84545", "#1E90FF", "#228B22", "#FFD700", "#FFFFFF", "#1F2328"];
/** 三档粗细（与 Echo 的截图工具一致） */
export const WIDTHS = [2, 3, 5];

/** 可选的标注工具（图标是 24×24 的 stroke path） */
export const TOOLS: { key: Tool; title: string; icon: string }[] = [
  { key: "none", title: "选择 / 拖动选区（拖边角可调整大小）", icon: "M6 3l13 7-5.5 1.5L11 18z" },
  { key: "rect", title: "矩形", icon: "M4 6h16v12H4z" },
  {
    key: "ellipse",
    title: "圆形",
    icon: "M12 5c4.4 0 8 3.1 8 7s-3.6 7-8 7-8-3.1-8-7 3.6-7 8-7z",
  },
  { key: "arrow", title: "箭头", icon: "M4 20L20 4M20 4h-6M20 4v6" },
  {
    key: "pen",
    title: "画笔",
    icon: "M4 20l3.2-1 10-10-2.2-2.2-10 10zM14 5l2.2-2.2L19 5.6 16.8 7.8",
  },
  { key: "text", title: "文字（点一下再输入）", icon: "M5 5h14M12 5v14M8 19h8" },
  {
    key: "mosaic",
    title: "马赛克",
    icon: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  },
];

export const ICON_UNDO = "M9 7L4 12l5 5M4 12h9a6 6 0 0 1 6 6v1";
export const ICON_REDO = "M15 7l5 5-5 5M20 12h-9a6 6 0 0 0-6 6v1";
export const ICON_SAVE = "M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6";

/** 马赛克用的小画布（降采样再放大 = 像素块）；换图时由调用方重置 */
let mosaicCanvas: HTMLCanvasElement | null = null;

/** 丢弃马赛克缓存画布（换图后尺寸会变） */
export function resetMosaicCanvas(): void {
  mosaicCanvas = null;
}

/** 画一条标注（画布坐标 = 图内像素；调用方负责 clip） */
export function paintShape(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  base: HTMLCanvasElement | null,
): void {
  ctx.save();
  ctx.strokeStyle = shape.color;
  ctx.fillStyle = shape.color;
  ctx.lineWidth = shape.width;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  switch (shape.tool) {
    case "rect":
      ctx.strokeRect(shape.x1, shape.y1, shape.x2 - shape.x1, shape.y2 - shape.y1);
      break;
    case "ellipse": {
      const cx = (shape.x1 + shape.x2) / 2;
      const cy = (shape.y1 + shape.y2) / 2;
      ctx.beginPath();
      ctx.ellipse(
        cx,
        cy,
        Math.abs(shape.x2 - shape.x1) / 2,
        Math.abs(shape.y2 - shape.y1) / 2,
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
      break;
    }
    case "line":
      ctx.beginPath();
      ctx.moveTo(shape.x1, shape.y1);
      ctx.lineTo(shape.x2, shape.y2);
      ctx.stroke();
      break;
    case "arrow":
      paintArrow(ctx, shape);
      break;
    case "pen":
      paintPath(ctx, shape);
      break;
    case "mosaic":
      paintMosaic(ctx, shape, base);
      break;
    case "text":
      ctx.font = `${shape.width * 5}px "Microsoft YaHei", sans-serif`;
      ctx.textBaseline = "top";
      // 描一圈底色，压在花哨的截图上也能看清
      ctx.lineWidth = Math.max(2, shape.width);
      ctx.strokeStyle = "rgba(0,0,0,0.65)";
      ctx.strokeText(shape.text, shape.x1, shape.y1);
      ctx.fillStyle = shape.color;
      ctx.fillText(shape.text, shape.x1, shape.y1);
      break;
  }
  ctx.restore();
}

function paintPath(ctx: CanvasRenderingContext2D, shape: Shape): void {
  if (shape.points.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(shape.points[0].x, shape.points[0].y);
  for (const point of shape.points.slice(1)) {
    ctx.lineTo(point.x, point.y);
  }
  ctx.stroke();
}

/** 箭头：一条线 + 两条翼（按线宽放大，短箭头也看得见） */
function paintArrow(ctx: CanvasRenderingContext2D, shape: Shape): void {
  const head = Math.max(shape.width * 4, 8);
  const angle = Math.atan2(shape.y2 - shape.y1, shape.x2 - shape.x1);
  ctx.beginPath();
  ctx.moveTo(shape.x1, shape.y1);
  ctx.lineTo(shape.x2, shape.y2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(shape.x2, shape.y2);
  ctx.lineTo(
    shape.x2 - head * Math.cos(angle - Math.PI / 7),
    shape.y2 - head * Math.sin(angle - Math.PI / 7),
  );
  ctx.moveTo(shape.x2, shape.y2);
  ctx.lineTo(
    shape.x2 - head * Math.cos(angle + Math.PI / 7),
    shape.y2 - head * Math.sin(angle + Math.PI / 7),
  );
  ctx.stroke();
}

/**
 * 马赛克：把轨迹经过的地方**从原图上取一小块、降采样再放大**，
 * 画出来就是像素块（这是最稳的做法：不读像素、不受跨源画布限制）。
 *
 * ⚠️ 采样源必须是 `base`（原图）而不是当前画布 ——
 * 否则会"在马赛克上再马赛克"，越擦越糊。
 */
function paintMosaic(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  base: HTMLCanvasElement | null,
): void {
  if (!base) return;
  const block = Math.max(6, shape.width * 3);
  if (!mosaicCanvas) mosaicCanvas = document.createElement("canvas");
  const small = mosaicCanvas.getContext("2d");
  if (!small) return;

  for (const point of shape.points) {
    const size = block * 2;
    const sx = Math.round((point.x - size / 2) / block) * block;
    const sy = Math.round((point.y - size / 2) / block) * block;
    const sw = size;
    const sh = size;
    if (sw < 1 || sh < 1) continue;
    mosaicCanvas.width = Math.max(1, Math.round(sw / block));
    mosaicCanvas.height = Math.max(1, Math.round(sh / block));
    small.imageSmoothingEnabled = true;
    small.drawImage(base, sx, sy, sw, sh, 0, 0, mosaicCanvas.width, mosaicCanvas.height);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mosaicCanvas, 0, 0, mosaicCanvas.width, mosaicCanvas.height, sx, sy, sw, sh);
    ctx.restore();
  }
}
