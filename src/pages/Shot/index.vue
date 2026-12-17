<script setup lang="ts">
/**
 * **区域截图浮层**（路由 `#/shot`，窗体 label `shot`）。
 *
 * 这个页面只出现在"抓完屏、等用户拉框"的那个全屏窗体里（与 Echo 内置截图工具同一套体验）：
 *
 * ```text
 * Rust：抓整块虚拟屏幕 → 存图 → 建这个铺满屏幕的窗（显示器上就是"冻结"的桌面）
 * 页面：拉框选区（手势带预裁时自动预选）→ 标注 → 选一个动作
 *        ├ 完成       → 存结果 + 写进暂存区 + 复制 → 关浮层
 *        ├ 复制       → 存结果 + 写进暂存区 + 写剪贴板（浮层留着继续改）
 *        ├ 保存文件   → 存结果 + 写进暂存区 + 保存对话框 → 写文件 → 关浮层
 *        ├ 钉在顶层   → 存结果 + 写进暂存区 + 在选区原位置开一个小窗 → 关浮层
 *        └ 取消       → 不写暂存，关浮层
 * ```
 *
 * 「暂存区」就是 `runtime/shots`（主窗「最近截图」栏能看到，最多留 60 张）。
 *
 * ## 坐标怎么对得上（这一段是整页的地基）
 * - 窗体是**物理像素**摆的：抓到的图有多少像素，窗口就有多大（Rust 侧 `set_size(PhysicalSize)`）；
 * - `<canvas>` 的**位图**就是图的原始像素（`canvas.width = meta.width`），
 *   而 CSS 把它拉满整个窗口（`width: 100%`）——
 *   于是"图内像素"与"页面坐标"之间只差一个缩放比：
 *   `scaleX = canvas.width / canvas.clientWidth`。
 *
 * 所以鼠标坐标一律走 [`toImage`] 换算，**不碰 devicePixelRatio**
 * （多显示器混合 DPI 时它并不可靠，而这个换算是几何事实）。
 *
 * ## 为什么标注要裁在选区里
 * 选区之外的东西不该被画到结果里 —— 所以画布上有一道 `clip()`，结果图渲染时也再裁一次。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { useRoute } from "vue-router";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import ShotToolbar from "@/components/shot/ShotToolbar.vue";
import * as shotApi from "@/api/shot";
import type { ShotMeta } from "@/api/types";
import {
  ICON_REDO,
  ICON_SAVE,
  ICON_UNDO,
  PALETTE,
  TOOLS,
  WIDTHS,
  paintShape,
  resetMosaicCanvas,
  type ResizeHandle,
  type Selection,
  type Shape,
  type Tool,
} from "@/utils/shotPaint";
import { humanizeError, inTauri } from "@/utils/tauri";

const route = useRoute();

/** 当前这张图（Rust 给的元信息） */
const meta = ref<ShotMeta | null>(null);
/** 正在处理的选区的图 id（裁剪 / 标注之后存回去拿到的新 id） */
const resultId = ref("");
/** 选区：`null` = 还没选 */
const selection = ref<Selection | null>(null);
/** 已经画好的标注 */
const shapes = ref<Shape[]>([]);
/** 当前工具 */
const tool = ref<Tool>("none");
/** 画笔颜色 / 粗细（粗细是**逻辑像素**，落到画布上会乘缩放） */
const color = ref("#E84545");
const thickness = ref(3);
/** 撤销 / 重做（重做只装"刚被撤销的那些"，新画一笔就清空） */
const redoStack = ref<Shape[]>([]);
/** 正在拖的那一条（松手才进 `shapes`） */
const drawing = ref<Shape | null>(null);
/** 正在拖选区 / 拖整体 / 拖手柄 / 画标注 / 输入文字 */
const mode = ref<"idle" | "selecting" | "moving" | "drawing" | "text" | "resizing">("idle");
const dragOrigin = reactive({ x: 0, y: 0, selX: 0, selY: 0, selW: 0, selH: 0 });
const resizeHandle = ref<ResizeHandle | null>(null);

/** 文字工具正在输入的内容与位置（图内像素） */
const textInput = reactive({ open: false, x: 0, y: 0, value: "" });

/** 提示条 / 报错 */
const toast = ref("");
const errorText = ref("");
/** 结果图正在生成 / 提交（防连点） */
const submitting = ref(false);

const canvasRef = ref<HTMLCanvasElement | null>(null);
const wrapRef = ref<HTMLDivElement | null>(null);
/** 基础图（1:1 画一次，标注与马赛克都从它取像素） */
let base: HTMLCanvasElement | null = null;

/** 页面坐标 → 图内像素（几何换算，不用 dpr） */
function toImage(event: MouseEvent): { x: number; y: number } {
  const canvas = canvasRef.value;
  if (!canvas) return { x: 0, y: 0 };
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / Math.max(1, rect.width);
  const scaleY = canvas.height / Math.max(1, rect.height);
  return {
    x: (event.clientX - rect.left) * scaleX,
    y: (event.clientY - rect.top) * scaleY,
  };
}

/** 界面上的一个 CSS 像素 = 图内多少像素（线宽 / 字号要用它换算） */
const unit = computed(() => {
  const canvas = canvasRef.value;
  if (!canvas || !meta.value) return 1;
  const rect = canvas.getBoundingClientRect();
  return meta.value.width / Math.max(1, rect.width);
});

/** 选区在页面上的 CSS 位置（工具条贴它摆） */
const selectionBox = computed(() => {
  const sel = selection.value;
  const canvas = canvasRef.value;
  if (!sel || !canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const ratio = rect.width / Math.max(1, canvas.width);
  return {
    left: rect.left + sel.x * ratio,
    top: rect.top + sel.y * ratio,
    width: sel.w * ratio,
    height: sel.h * ratio,
  };
});

/** 正在拖选区 / 拖整体 / 拉手柄：先把工具条收起来，别在拖动时反复排版 */
const interacting = computed(() => mode.value !== "idle" && mode.value !== "text");

/** 视口尺寸（工具条夹边界用；模板里不能直接写 `window`） */
const view = reactive({ w: window.innerWidth, h: window.innerHeight });

/** 工具条宽度（主条 / 副条两档）与高度，用来夹边界和上下翻转 */
const BAR_WIDTH = 820;
const SUB_WIDTH = 560;
const BAR_HEIGHT = 44;

/** 主条左边别超出窗口 */
const barLeft = computed(() => {
  const box = selectionBox.value;
  if (!box) return 8;
  return Math.max(8, Math.min(box.left, view.w - BAR_WIDTH));
});

/**
 * 主条 + 副条一起摆：默认贴选区**下沿**；下面放不下就整体翻到上沿。
 * 两条是一起算的，不然翻上去时副条会压到选区。
 */
const barTop = computed(() => {
  const box = selectionBox.value;
  if (!box) return 8;
  const below = box.top + box.height + 10;
  const total = BAR_HEIGHT + 6 + 34;
  if (below + total <= view.h) return below;
  return Math.max(8, box.top - total - 10);
});

const subTop = computed(() => barTop.value + BAR_HEIGHT + 6);
const subLeft = computed(() => Math.max(8, Math.min(barLeft.value, view.w - SUB_WIDTH)));

/** 尺寸角标：贴在选区左上角外 */
const dimensionPos = computed(() => {
  const box = selectionBox.value;
  if (!box) return { left: "0px", top: "0px" };
  return {
    left: `${Math.max(4, box.left)}px`,
    top: `${box.top > 30 ? box.top - 28 : box.top + 6}px`,
  };
});

/** 文字输入框的位置：按**图内百分比**摆 —— 画布铺满窗口，百分比必然对得上 */
const textBox = computed(() => {
  const info = meta.value;
  if (!info) return { left: "0%", top: "0%" };
  return {
    left: `${(textInput.x / info.width) * 100}%`,
    top: `${(textInput.y / info.height) * 100}%`,
  };
});

function setTool(next: Tool): void {
  tool.value = next;
}

function setColor(next: string): void {
  color.value = next;
}

function setWidth(next: number): void {
  thickness.value = next;
}

// ————————————————— 画 —————————————————

/** 重绘合到一帧里：指针移动时 `draw()` 会被调很多次，4K 图每帧只该画一次 */
let rafId = 0;
function draw(): void {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    paint();
  });
}

function paint(): void {
  const canvas = canvasRef.value;
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx || !meta.value) return;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  // ① 冻结的桌面
  if (base) {
    ctx.drawImage(base, 0, 0);
  } else {
    ctx.fillStyle = "#101418";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  const sel = selection.value;
  // ② 没有选区：整屏压暗
  if (!sel) {
    ctx.fillStyle = "rgba(0, 0, 0, 0.49)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return;
  }

  // ③ 选区之外压暗（四块，免得用 evenodd 那种容易写错的路子）
  const dim = "rgba(0, 0, 0, 0.49)";
  ctx.fillStyle = dim;
  ctx.fillRect(0, 0, canvas.width, sel.y);
  ctx.fillRect(0, sel.y, sel.x, sel.h);
  ctx.fillRect(sel.x + sel.w, sel.y, canvas.width - sel.x - sel.w, sel.h);
  ctx.fillRect(0, sel.y + sel.h, canvas.width, canvas.height - sel.y - sel.h);

  // ④ 标注（裁在选区里）+ 正在拖的那一条
  ctx.save();
  ctx.beginPath();
  ctx.rect(sel.x, sel.y, sel.w, sel.h);
  ctx.clip();
  for (const shape of shapes.value) paintShape(ctx, shape, base);
  if (drawing.value) paintShape(ctx, drawing.value, base);
  ctx.restore();

  // ⑤ 选区边框 + 八个调整手柄（蓝边 + 白底蓝边小方块）
  ctx.save();
  ctx.strokeStyle = "#4799FF";
  ctx.lineWidth = Math.max(1, unit.value);
  ctx.strokeRect(sel.x + 0.5, sel.y + 0.5, sel.w - 1, sel.h - 1);

  const size = 6 * unit.value;
  const half = size / 2;
  const handles: [number, number][] = [
    [sel.x, sel.y],
    [sel.x + sel.w / 2, sel.y],
    [sel.x + sel.w, sel.y],
    [sel.x + sel.w, sel.y + sel.h / 2],
    [sel.x + sel.w, sel.y + sel.h],
    [sel.x + sel.w / 2, sel.y + sel.h],
    [sel.x, sel.y + sel.h],
    [sel.x, sel.y + sel.h / 2],
  ];
  ctx.lineWidth = Math.max(1, 1.5 * unit.value);
  for (const [x, y] of handles) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x - half, y - half, size, size);
    ctx.strokeRect(x - half, y - half, size, size);
  }
  ctx.restore();
}

// ————————————————— 鼠标 —————————————————

/** 点在选区里吗（含边框 4px 容差） */
function insideSelection(point: { x: number; y: number }): boolean {
  const sel = selection.value;
  if (!sel) return false;
  const pad = 4 * unit.value;
  return (
    point.x >= sel.x - pad &&
    point.x <= sel.x + sel.w + pad &&
    point.y >= sel.y - pad &&
    point.y <= sel.y + sel.h + pad
  );
}

/**
 * 点在哪个调整手柄上（8px 容差）。
 *
 * 先判四个角再判四条边 —— 角同时落在两条边上，顺序反过来就永远拖不到角。
 */
function handleAt(point: { x: number; y: number }): ResizeHandle | null {
  const sel = selection.value;
  if (!sel) return null;
  const pad = 8 * unit.value;
  const inX = point.x >= sel.x - pad && point.x <= sel.x + sel.w + pad;
  const inY = point.y >= sel.y - pad && point.y <= sel.y + sel.h + pad;
  if (!inX || !inY) return null;
  const nearLeft = Math.abs(point.x - sel.x) <= pad;
  const nearRight = Math.abs(point.x - (sel.x + sel.w)) <= pad;
  const nearTop = Math.abs(point.y - sel.y) <= pad;
  const nearBottom = Math.abs(point.y - (sel.y + sel.h)) <= pad;
  if (nearLeft && nearTop) return "nw";
  if (nearRight && nearTop) return "ne";
  if (nearLeft && nearBottom) return "sw";
  if (nearRight && nearBottom) return "se";
  if (nearLeft) return "w";
  if (nearRight) return "e";
  if (nearTop) return "n";
  if (nearBottom) return "s";
  return null;
}

function onPointerDown(event: MouseEvent): void {
  if (event.button !== 0 || submitting.value) return;
  const point = toImage(event);

  // 画图工具：直接起一条标注（裁在选区里，见 `paint`）
  if (tool.value !== "none" && selection.value) {
    if (tool.value === "text") {
      textInput.open = true;
      textInput.x = point.x;
      textInput.y = point.y;
      textInput.value = "";
      mode.value = "text";
      return;
    }
    mode.value = "drawing";
    drawing.value = {
      tool: tool.value as Shape["tool"],
      color: color.value,
      width: thickness.value * unit.value,
      x1: point.x,
      y1: point.y,
      x2: point.x,
      y2: point.y,
      points: [{ ...point }],
      text: "",
    };
    draw();
    return;
  }

  // 已有选区 + 选择工具：先判八个手柄（拖边角 = 调整选区大小）
  if (selection.value) {
    const handle = handleAt(point);
    if (handle) {
      mode.value = "resizing";
      resizeHandle.value = handle;
      dragOrigin.x = point.x;
      dragOrigin.y = point.y;
      dragOrigin.selX = selection.value.x;
      dragOrigin.selY = selection.value.y;
      dragOrigin.selW = selection.value.w;
      dragOrigin.selH = selection.value.h;
      return;
    }
  }

  // 没有工具（或还没选区）：拖出选区；已有选区时**在里面拖 = 整体挪动**
  if (selection.value && insideSelection(point)) {
    mode.value = "moving";
    dragOrigin.x = point.x;
    dragOrigin.y = point.y;
    dragOrigin.selX = selection.value.x;
    dragOrigin.selY = selection.value.y;
    return;
  }

  mode.value = "selecting";
  dragOrigin.x = point.x;
  dragOrigin.y = point.y;
  selection.value = { x: point.x, y: point.y, w: 0, h: 0 };
  shapes.value = [];
  draw();
}

function onPointerMove(event: MouseEvent): void {
  const point = toImage(event);
  if (mode.value === "idle") return;

  switch (mode.value) {
    case "selecting": {
      const canvas = canvasRef.value;
      const maxX = canvas?.width ?? point.x;
      const maxY = canvas?.height ?? point.y;
      const x = Math.max(0, Math.min(dragOrigin.x, point.x));
      const y = Math.max(0, Math.min(dragOrigin.y, point.y));
      const x2 = Math.min(maxX, Math.max(dragOrigin.x, point.x));
      const y2 = Math.min(maxY, Math.max(dragOrigin.y, point.y));
      selection.value = { x, y, w: x2 - x, h: y2 - y };
      break;
    }
    case "moving": {
      const sel = selection.value;
      const canvas = canvasRef.value;
      if (!sel || !canvas) break;
      const dx = point.x - dragOrigin.x;
      const dy = point.y - dragOrigin.y;
      sel.x = Math.max(0, Math.min(canvas.width - sel.w, dragOrigin.selX + dx));
      sel.y = Math.max(0, Math.min(canvas.height - sel.h, dragOrigin.selY + dy));
      break;
    }
    case "resizing": {
      const sel = selection.value;
      const handle = resizeHandle.value;
      const canvas = canvasRef.value;
      if (!sel || !handle || !canvas) break;
      const clampX = (value: number) => Math.max(0, Math.min(canvas.width, value));
      const clampY = (value: number) => Math.max(0, Math.min(canvas.height, value));
      let x1 = dragOrigin.selX;
      let y1 = dragOrigin.selY;
      let x2 = dragOrigin.selX + dragOrigin.selW;
      let y2 = dragOrigin.selY + dragOrigin.selH;
      if (handle.includes("w")) x1 = clampX(point.x);
      if (handle.includes("e")) x2 = clampX(point.x);
      if (handle.includes("n")) y1 = clampY(point.y);
      if (handle.includes("s")) y2 = clampY(point.y);
      sel.x = Math.min(x1, x2);
      sel.y = Math.min(y1, y2);
      sel.w = Math.max(8, Math.abs(x2 - x1));
      sel.h = Math.max(8, Math.abs(y2 - y1));
      break;
    }
    case "drawing": {
      const shape = drawing.value;
      if (!shape) break;
      shape.x2 = point.x;
      shape.y2 = point.y;
      if (shape.tool === "pen" || shape.tool === "mosaic") {
        shape.points.push({ ...point });
      }
      break;
    }
    default:
      return;
  }
  draw();
}

function onPointerUp(): void {
  if (mode.value === "selecting") {
    const sel = selection.value;
    if (!sel || sel.w < 3 || sel.h < 3) {
      // 手滑点一下：不算选区，回到"等你拉框"
      selection.value = null;
      toast.value = "按住左键拖一块区域";
    }
    mode.value = "idle";
  } else if (mode.value === "drawing") {
    if (drawing.value) {
      // 只点了一下（直线 / 箭头那种）就不留痕迹
      const shape = drawing.value;
      const moved =
        Math.abs(shape.x2 - shape.x1) > 2 ||
        Math.abs(shape.y2 - shape.y1) > 2 ||
        shape.points.length > 1;
      if (moved) {
        shapes.value.push(shape);
        // 新画一笔 = 之前撤销掉的那些不能再"重做"回来
        redoStack.value = [];
      }
    }
    drawing.value = null;
    mode.value = "idle";
  } else if (mode.value === "moving") {
    mode.value = "idle";
  } else if (mode.value === "resizing") {
    mode.value = "idle";
    resizeHandle.value = null;
  }
  draw();
}

/** 文字输入确认 */
function commitText(): void {
  if (textInput.value.trim() && selection.value) {
    shapes.value.push({
      tool: "text",
      color: color.value,
      width: thickness.value * unit.value,
      x1: textInput.x,
      y1: textInput.y,
      x2: textInput.x,
      y2: textInput.y,
      points: [],
      text: textInput.value,
    });
    redoStack.value = [];
  }
  textInput.open = false;
  textInput.value = "";
  mode.value = "idle";
  draw();
}

// ————————————————— 结果图与各动作 —————————————————

/** 把"选区内 + 标注"渲染成一张独立的画布（复制 / 保存 / 钉图都用它） */
function renderResult(): HTMLCanvasElement | null {
  const sel = selection.value;
  if (!sel || sel.w < 2 || sel.h < 2 || !base) return null;
  const out = document.createElement("canvas");
  out.width = Math.round(sel.w);
  out.height = Math.round(sel.h);
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(base, sel.x, sel.y, sel.w, sel.h, 0, 0, out.width, out.height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, out.width, out.height);
  ctx.clip();
  ctx.translate(-sel.x, -sel.y);
  for (const shape of shapes.value) paintShape(ctx, shape, base);
  ctx.restore();
  return out;
}

/** 结果入库，返回图 id（后续动作都按 id 走，正文不再过 IPC） */
async function storeResult(): Promise<string> {
  const canvas = renderResult();
  if (!canvas) throw new Error("先在屏幕上拖一块区域");
  // 原图 id（或上一次处理结果的 id）
  const origin = resultId.value || meta.value?.id;
  const saved = await shotApi.shotStoreResult(canvas.toDataURL("image/png"), origin);
  resultId.value = saved.id;
  return saved.id;
}

/** 存结果 + 写进暂存区（runtime/shots） */
async function storeAndCommit(): Promise<string> {
  const id = await storeResult();
  await shotApi.shotCommit(id);
  return id;
}

async function finish(): Promise<void> {
  submitting.value = true;
  try {
    const id = await storeAndCommit();
    await shotApi.shotCopy(id);
    await shotApi.shotCloseOverlay();
  } catch (err) {
    errorText.value = humanizeError(err);
    submitting.value = false;
  }
}

async function copyOnly(): Promise<void> {
  submitting.value = true;
  try {
    const id = await storeAndCommit();
    const message = await shotApi.shotCopy(id);
    flash(message || "已复制到剪贴板，并存入暂存区");
  } catch (err) {
    errorText.value = humanizeError(err);
  } finally {
    submitting.value = false;
  }
}

async function saveFile(): Promise<void> {
  submitting.value = true;
  try {
    const id = await storeAndCommit();
    const suggested = `截图-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.png`;
    const path = inTauri()
      ? await saveDialog({
          title: "保存截图",
          defaultPath: suggested,
          filters: [{ name: "PNG 图片", extensions: ["png"] }],
        })
      : null;
    if (!path) {
      submitting.value = false;
      return;
    }
    const written = await shotApi.shotSave(id, path);
    flash(`已保存到 ${written}`);
    window.setTimeout(() => void shotApi.shotCloseOverlay(), 600);
  } catch (err) {
    errorText.value = humanizeError(err);
    submitting.value = false;
  }
}

async function pin(): Promise<void> {
  submitting.value = true;
  try {
    const info = meta.value;
    const sel = selection.value;
    if (!info) throw new Error("截图还没加载好");
    if (!sel) throw new Error("先在屏幕上拖一块区域");
    const id = await storeAndCommit();
    // 钉图坐标 = 虚拟屏幕物理像素：抓屏原点 + 选区在图内的偏移
    await shotApi.shotPin(id, Math.round(info.screenX + sel.x), Math.round(info.screenY + sel.y));
    await shotApi.shotCloseOverlay();
  } catch (err) {
    errorText.value = humanizeError(err);
    submitting.value = false;
  }
}

async function closeOverlay(): Promise<void> {
  await shotApi.shotCloseOverlay().catch(() => undefined);
}

/** 清空选区重新来 */
function reselect(): void {
  selection.value = null;
  shapes.value = [];
  redoStack.value = [];
  drawing.value = null;
  mode.value = "idle";
  resizeHandle.value = null;
  tool.value = "none";
  draw();
}

function undo(): void {
  const shape = shapes.value.pop();
  if (shape) redoStack.value.push(shape);
  draw();
}

function redo(): void {
  const shape = redoStack.value.pop();
  if (shape) shapes.value.push(shape);
  draw();
}

/** 右键：先撤掉正在画的，再撤掉选区；都没有就退出 */
function onContextMenu(): void {
  if (textInput.open) {
    textInput.open = false;
    return;
  }
  if (drawing.value) {
    drawing.value = null;
    mode.value = "idle";
    draw();
    return;
  }
  if (selection.value) {
    reselect();
    return;
  }
  void closeOverlay();
}

function flash(text: string): void {
  errorText.value = "";
  toast.value = text;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2200);
}

// ————————————————— 键盘 —————————————————

function onKeyDown(event: KeyboardEvent): void {
  // 文字输入时不抢键
  if (textInput.open && event.key !== "Escape") return;

  if (event.key === "Escape") {
    if (textInput.open) {
      textInput.open = false;
      return;
    }
    if (selection.value) {
      reselect();
      return;
    }
    void closeOverlay();
    return;
  }
  if (event.key === "Enter" && selection.value) {
    event.preventDefault();
    void finish();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "z") {
    event.preventDefault();
    redo();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
    event.preventDefault();
    redo();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    undo();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    void saveFile();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
    event.preventDefault();
    void copyOnly();
    return;
  }
}

// ————————————————— 装载 —————————————————

/** 预裁矩形 → 选区（夹回图内范围；太小就不预选） */
function presetSelection(info: ShotMeta): Selection | null {
  const crop = info.precrop;
  if (!crop) return null;
  const x = Math.max(0, Math.min(info.width, crop.x));
  const y = Math.max(0, Math.min(info.height, crop.y));
  const w = Math.max(0, Math.min(info.width - x, crop.w));
  const h = Math.max(0, Math.min(info.height - y, crop.h));
  if (w < 8 || h < 8) return null;
  return { x, y, w, h };
}

/** 拉一张图进来 */
async function loadShot(id?: string): Promise<void> {
  const info = await shotApi.shotCurrent(id);
  meta.value = info;
  shapes.value = [];
  redoStack.value = [];
  drawing.value = null;
  mode.value = "idle";
  resizeHandle.value = null;
  tool.value = "none";
  resultId.value = "";
  errorText.value = "";
  toast.value = "";
  submitting.value = false;
  textInput.open = false;
  selection.value = presetSelection(info);

  const image = new Image();
  // ⚠️ 跨源取图（页面在 `http://localhost:1430`，图在 `hm-shot.localhost`）：
  // 必须带这个属性，否则画布会被标记为"污染"，`toDataURL()` 直接抛安全错误
  image.crossOrigin = "anonymous";
  image.src = info.url;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("截图加载失败（自定义协议没取到图）"));
  });

  const canvas = canvasRef.value;
  if (canvas) {
    canvas.width = info.width;
    canvas.height = info.height;
  }
  if (!base) base = document.createElement("canvas");
  base.width = info.width;
  base.height = info.height;
  base.getContext("2d")?.drawImage(image, 0, 0);
  // 马赛克画布每次换图都重建（尺寸会变）
  resetMosaicCanvas();

  draw();
  wrapRef.value?.focus();
}

onMounted(async () => {
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", onResize);
  try {
    const rawId = typeof route.query.id === "string" ? route.query.id : "";
    await loadShot(rawId || undefined);
  } catch (err) {
    errorText.value = humanizeError(err);
  }
});

onBeforeUnmount(() => {
  if (rafId) cancelAnimationFrame(rafId);
  window.removeEventListener("keydown", onKeyDown);
  window.removeEventListener("resize", onResize);
});

/** 窗口尺寸变了：工具条要重新夹边界 */
function onResize(): void {
  view.w = window.innerWidth;
  view.h = window.innerHeight;
  draw();
}
</script>

<template>
  <div ref="wrapRef" class="shot" tabindex="-1">
    <canvas
      ref="canvasRef"
      class="shot__canvas"
      @mousedown="onPointerDown"
      @mousemove="onPointerMove"
      @mouseup="onPointerUp"
      @mouseleave="onPointerUp"
      @contextmenu.prevent="onContextMenu"
    />

    <!-- 还没拉框时的提示 -->
    <div v-if="meta && !selection" class="shot__hint">拖拽选区，Esc 取消</div>

    <ShotToolbar
      :selection="selection"
      :selection-box="selectionBox"
      :interacting="interacting"
      :dimension-pos="dimensionPos"
      :bar-left="barLeft"
      :bar-top="barTop"
      :sub-left="subLeft"
      :sub-top="subTop"
      :tools="TOOLS"
      :tool="tool"
      :palette="PALETTE"
      :color="color"
      :widths="WIDTHS"
      :thickness="thickness"
      :shapes="shapes"
      :redo-count="redoStack.length"
      :submitting="submitting"
      :icon-undo="ICON_UNDO"
      :icon-redo="ICON_REDO"
      :icon-save="ICON_SAVE"
      @set-tool="setTool"
      @set-color="setColor"
      @set-width="setWidth"
      @undo="undo"
      @redo="redo"
      @save="saveFile"
      @cancel="closeOverlay"
      @finish="finish"
      @copy="copyOnly"
      @pin="pin"
      @reselect="reselect"
    />

    <!-- 正在输入文字 -->
    <textarea
      v-if="textInput.open"
      v-model="textInput.value"
      class="shot__text-input"
      :style="textBox"
      placeholder="输入文字，Enter 确认"
      @keydown.enter.prevent="commitText"
      @keydown.esc.prevent="commitText"
      @blur="commitText"
    />

    <p v-if="errorText" class="shot__toast shot__toast--error">{{ errorText }}</p>
    <p v-else-if="toast" class="shot__toast">{{ toast }}</p>
  </div>
</template>

<style scoped>
.shot {
  position: fixed;
  inset: 0;
  overflow: hidden;
  outline: none;
  /* 截图期间鼠标就是准星 */
  cursor: crosshair;
  background: var(--lg-sky-1);
}

.shot__canvas {
  display: block;
  width: 100%;
  height: 100%;
  /* 位图是图的原始像素，这里把它拉满窗口 —— 坐标换算是几何关系（见脚本注释） */
  image-rendering: pixelated;
}

/* ————— 提示 ————— */
.shot__hint {
  position: absolute;
  top: 20px;
  left: 50%;
  transform: translateX(-50%);
  padding: 8px 18px;
  border-radius: 12px;
  background: var(--lg-panel-bg);
  border: 1px solid var(--lg-hairline);
  box-shadow:
    0 16px 34px -18px var(--lg-shadow),
    inset 0 1px 0 var(--lg-inset-top);
  color: var(--echo-text);
  backdrop-filter: blur(var(--lg-blur-sm)) saturate(var(--lg-saturate));
  -webkit-backdrop-filter: blur(var(--lg-blur-sm)) saturate(var(--lg-saturate));
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 13px;
  pointer-events: none;
}

/* ————— 文字输入 ————— */
.shot__text-input {
  position: absolute;
  z-index: 6;
  min-width: 160px;
  min-height: 34px;
  padding: 4px 6px;
  border: 1px solid rgb(var(--echo-accent-rgb) / 0.55);
  border-radius: 7px;
  background: var(--lg-surface-strong);
  color: var(--echo-text);
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 15px;
  resize: both;
  cursor: text;
  box-shadow:
    0 14px 30px -16px var(--lg-shadow),
    inset 0 1px 0 var(--lg-inset-top);
}

.shot__toast {
  position: absolute;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9;
  margin: 0;
  padding: 7px 16px;
  border-radius: 9px;
  background: rgb(4 8 16 / 0.82);
  color: #ffffff;
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 13px;
  pointer-events: none;
  max-width: 80vw;
  text-align: center;
  white-space: pre-wrap;
}

.shot__toast--error {
  background: rgb(var(--echo-danger-solid-rgb) / 0.92);
}
</style>
