<script setup lang="ts">
/**
 * 区域截图浮层 · 尺寸角标 + 主工具条 + 副工具条（样式与 Echo 内置截图工具一致）。
 *
 * 位置（left/top）由父页按选区与视口算好传进来；工具选择 / 撤销重做 /
 * 各动作都通过事件回传父页。
 */
import type { Selection, Shape, Tool } from "@/utils/shotPaint";

defineProps<{
  selection: Selection | null;
  selectionBox: { left: number; top: number; width: number; height: number } | null;
  interacting: boolean;
  dimensionPos: { left: string; top: string };
  barLeft: number;
  barTop: number;
  subLeft: number;
  subTop: number;
  tools: { key: Tool; title: string; icon: string }[];
  tool: Tool;
  palette: string[];
  color: string;
  widths: number[];
  thickness: number;
  shapes: Shape[];
  redoCount: number;
  submitting: boolean;
  iconUndo: string;
  iconRedo: string;
  iconSave: string;
}>();

const emit = defineEmits<{
  (event: "set-tool", tool: Tool): void;
  (event: "set-color", color: string): void;
  (event: "set-width", width: number): void;
  (event: "undo"): void;
  (event: "redo"): void;
  (event: "save"): void;
  (event: "cancel"): void;
  (event: "finish"): void;
  (event: "copy"): void;
  (event: "pin"): void;
  (event: "reselect"): void;
}>();
</script>

<template>
  <!-- 尺寸角标：贴在选区左上角外 -->
  <div v-if="selection && selectionBox && !interacting" class="shot__dim" :style="dimensionPos">
    {{ Math.round(selection.w) }} × {{ Math.round(selection.h) }}
  </div>

  <!-- 主工具条：工具 / 颜色 / 粗细 / 撤销重做 / 另存 取消 完成 -->
  <div
    v-if="selection && selectionBox && !interacting"
    class="shot__bar"
    :style="{ left: `${barLeft}px`, top: `${barTop}px` }"
    @mousedown.stop
  >
    <button
      v-for="item in tools"
      :key="item.key"
      class="shot__tool"
      type="button"
      :class="{ 'is-active': tool === item.key }"
      :title="item.title"
      @click="emit('set-tool', item.key)"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="item.icon" /></svg>
    </button>

    <span class="shot__divider" />

    <button
      v-for="item in palette"
      :key="item"
      class="shot__color"
      type="button"
      :class="{ 'is-active': color === item }"
      :style="{ background: item }"
      :title="item"
      @click="emit('set-color', item)"
    />

    <span class="shot__divider" />

    <button
      v-for="item in widths"
      :key="item"
      class="shot__width"
      type="button"
      :class="{ 'is-active': thickness === item }"
      :title="`粗细 ${item}`"
      @click="emit('set-width', item)"
    >
      <span :style="{ width: `${item * 2 + 4}px`, height: `${item * 2 + 4}px` }" />
    </button>

    <span class="shot__divider" />

    <button
      class="shot__tool"
      type="button"
      title="撤销 (Ctrl+Z)"
      :disabled="!shapes.length"
      @click="emit('undo')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="iconUndo" /></svg>
    </button>
    <button
      class="shot__tool"
      type="button"
      title="重做 (Ctrl+Y)"
      :disabled="!redoCount"
      @click="emit('redo')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="iconRedo" /></svg>
    </button>

    <span class="shot__divider" />

    <button class="shot__tool" type="button" title="另存为 (Ctrl+S)" @click="emit('save')">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="iconSave" /></svg>
    </button>
    <button class="shot__quiet" type="button" @click="emit('cancel')">取消</button>
    <button class="shot__primary" type="button" :disabled="submitting" @click="emit('finish')">
      完成
    </button>
  </div>

  <!-- 副工具条：复制 / 钉图 / 重选 -->
  <div
    v-if="selection && selectionBox && !interacting"
    class="shot__sub"
    :style="{ left: `${subLeft}px`, top: `${subTop}px` }"
    @mousedown.stop
  >
    <button class="shot__link" type="button" :disabled="submitting" @click="emit('copy')">
      复制
    </button>
    <button class="shot__link" type="button" :disabled="submitting" @click="emit('pin')">
      钉图
    </button>
    <span class="shot__divider shot__divider--sub" />
    <button class="shot__link" type="button" @click="emit('reselect')">重选</button>
    <span class="shot__keys">Enter 完成 · Ctrl+Z 撤销 · Esc 取消</span>
  </div>
</template>

<style scoped>
.shot__dim {
  position: absolute;
  z-index: 6;
  padding: 3px 8px;
  border-radius: 6px;
  background: rgb(32 36 44 / 0.88);
  color: #ffffff;
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 12px;
  line-height: 1.2;
  pointer-events: none;
  white-space: nowrap;
}

/* ————— 主工具条 ————— */
.shot__bar,
.shot__sub {
  position: absolute;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 2px;
  box-sizing: border-box;
  background:
    radial-gradient(120% 160% at var(--lg-mx, 30%) -30%, rgb(255 255 255 / 0.22), transparent 62%),
    var(--lg-panel-bg);
  border: 1px solid var(--lg-hairline);
  box-shadow:
    0 20px 44px -20px var(--lg-shadow),
    inset 0 1px 0 var(--lg-inset-top);
  color: var(--echo-text);
  backdrop-filter: blur(var(--lg-blur)) saturate(var(--lg-saturate));
  -webkit-backdrop-filter: blur(var(--lg-blur)) saturate(var(--lg-saturate));
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  cursor: default;
}

.shot__bar {
  height: 44px;
  padding: 5px 6px;
  border-radius: 9px;
}

.shot__sub {
  height: 34px;
  padding: 3px 6px;
  border-radius: 8px;
  box-shadow: 0 8px 20px rgb(38 57 76 / 0.16);
}

.shot__tool {
  width: 32px;
  height: 32px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--echo-text-soft);
  cursor: pointer;
  flex: none;
}

.shot__tool svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.shot__tool:hover:not(:disabled) {
  background: var(--echo-interactive);
}

.shot__tool.is-active,
.shot__tool.is-active:hover {
  background: var(--echo-accent-solid);
  border-color: rgb(var(--echo-accent-rgb) / 0.6);
  color: var(--echo-on-accent);
}

.shot__tool:disabled {
  opacity: 0.35;
  cursor: default;
}

.shot__divider {
  width: 1px;
  height: 20px;
  margin: 0 5px;
  background: rgb(var(--echo-border-rgb) / 0.2);
  flex: none;
}

.shot__divider--sub {
  height: 16px;
  margin: 0 4px;
}

.shot__color {
  width: 18px;
  height: 18px;
  margin: 0 3px;
  padding: 0;
  border: 1px solid rgb(0 0 0 / 0.14);
  border-radius: 50%;
  cursor: pointer;
  flex: none;
}

.shot__color.is-active {
  box-shadow:
    0 0 0 2px #ffffff,
    0 0 0 3.5px var(--echo-accent-solid);
}

.shot__width {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
  flex: none;
}

.shot__width span {
  display: block;
  border-radius: 50%;
  background: var(--echo-text);
}

.shot__width.is-active {
  border-color: rgb(var(--echo-accent-rgb) / 0.7);
  background: rgb(var(--echo-accent-rgb) / 0.12);
}

.shot__quiet {
  height: 32px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--echo-text-soft);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
  flex: none;
}

.shot__quiet:hover {
  background: var(--echo-interactive);
}

.shot__primary {
  height: 32px;
  min-width: 76px;
  padding: 0 14px;
  margin-left: 4px;
  border: 1px solid rgb(var(--echo-accent-rgb) / 0.55);
  border-radius: 7px;
  background: var(--echo-accent-solid);
  color: var(--echo-on-accent);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  flex: none;
}

.shot__primary:hover:not(:disabled) {
  background: var(--echo-accent-solid);
}

.shot__primary:disabled {
  opacity: 0.45;
  cursor: default;
}

.shot__link {
  height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--echo-text-soft);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  flex: none;
}

.shot__link:hover:not(:disabled) {
  background: var(--echo-interactive);
}

.shot__link:disabled {
  opacity: 0.45;
  cursor: default;
}

.shot__keys {
  margin-left: 4px;
  color: var(--echo-text-dim);
  font-family: inherit;
  font-size: 11.5px;
  white-space: nowrap;
}
</style>
