<script setup lang="ts">
/**
 * 全局右键菜单（挂在 `App.vue`，所有窗体共用）。
 *
 * 两件事：
 * 1. 拦住 WebView2 默认的浏览器菜单（刷新 / 另存为 / 检查…）；
 * 2. 按右键位置给出应用自己的菜单：输入框里是剪切 / 复制 / 粘贴 / 全选，
 *    页面上选中了文字时是「复制」，其余区域右键不弹东西。
 *
 * 截图浮层自己要用右键取消选区（`@contextmenu.prevent`），它的处理器先跑并把
 * `defaultPrevented` 置上，这里看到就不再弹菜单。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { clipboardRead, clipboardWrite } from "@/api/input";

type TextField = HTMLInputElement | HTMLTextAreaElement;
type MenuKey = "cut" | "copy" | "paste" | "selectAll";

interface MenuItem {
  key: MenuKey;
  label: string;
  disabled?: boolean;
}

const visible = ref(false);
const x = ref(0);
const y = ref(0);
const items = ref<MenuItem[]>([]);

let field: TextField | HTMLElement | null = null;
let pageText = "";

const menuStyle = computed(() => ({ left: `${x.value}px`, top: `${y.value}px` }));

const TEXT_INPUT_TYPES = new Set(["text", "search", "password", "email", "url", "tel", "number", ""]);

function isTextField(target: EventTarget | null): target is TextField {
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type);
  return target instanceof HTMLTextAreaElement;
}

function selectionOf(el: TextField): { start: number; end: number; text: string } {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? 0;
  return { start, end, text: el.value.slice(Math.min(start, end), Math.max(start, end)) };
}

function close(): void {
  visible.value = false;
  items.value = [];
  field = null;
  pageText = "";
}

function place(clientX: number, clientY: number, count: number): void {
  const width = 132;
  const height = count * 32 + 10;
  x.value = Math.max(6, Math.min(clientX, window.innerWidth - width - 6));
  y.value = Math.max(6, Math.min(clientY, window.innerHeight - height - 6));
}

function onContextMenu(event: MouseEvent): void {
  if (event.defaultPrevented) return;
  event.preventDefault();
  const target = event.target as HTMLElement | null;

  if (isTextField(target)) {
    field = target;
    pageText = "";
    const sel = selectionOf(target);
    const hasSelection = sel.end > sel.start;
    items.value = [
      { key: "cut", label: "剪切", disabled: !hasSelection },
      { key: "copy", label: "复制", disabled: !hasSelection },
      { key: "paste", label: "粘贴" },
      { key: "selectAll", label: "全选", disabled: target.value.length === 0 },
    ];
    place(event.clientX, event.clientY, items.value.length);
    visible.value = true;
    return;
  }

  if (target?.isContentEditable) {
    field = target;
    pageText = "";
    const hasSelection = (window.getSelection()?.toString() ?? "").length > 0;
    items.value = [
      { key: "cut", label: "剪切", disabled: !hasSelection },
      { key: "copy", label: "复制", disabled: !hasSelection },
      { key: "paste", label: "粘贴" },
      { key: "selectAll", label: "全选" },
    ];
    place(event.clientX, event.clientY, items.value.length);
    visible.value = true;
    return;
  }

  // 非文本类的输入控件（滑块、开关、下拉）右键不弹菜单
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    close();
    return;
  }

  const selected = window.getSelection()?.toString() ?? "";
  if (selected.trim().length > 0) {
    field = null;
    pageText = selected;
    items.value = [{ key: "copy", label: "复制" }];
    place(event.clientX, event.clientY, 1);
    visible.value = true;
    return;
  }
  close();
}

async function writeClipboard(text: string): Promise<void> {
  if (!text) return;
  try {
    await clipboardWrite(text);
    return;
  } catch {
    /* 回退到浏览器 API */
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* 剪贴板不可用 */
  }
}

function notifyInput(el: TextField): void {
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function run(key: MenuKey): Promise<void> {
  const target = field;
  const captured = pageText;
  close();
  if (key === "copy") {
    if (target && isTextField(target)) {
      await writeClipboard(selectionOf(target).text || captured);
    } else if (target && target.isContentEditable) {
      await writeClipboard(window.getSelection()?.toString() ?? "");
    } else {
      await writeClipboard(captured);
    }
    return;
  }
  if (!target) return;
  if (!isTextField(target) && !target.isContentEditable) return;

  if (key === "cut") {
    if (isTextField(target)) {
      const sel = selectionOf(target);
      if (sel.end <= sel.start) return;
      await writeClipboard(sel.text);
      target.setRangeText("", sel.start, sel.end, "end");
      notifyInput(target);
    } else {
      const text = window.getSelection()?.toString() ?? "";
      if (!text) return;
      await writeClipboard(text);
      document.execCommand("delete");
    }
    return;
  }

  if (key === "paste") {
    let text = "";
    try {
      text = await clipboardRead();
    } catch {
      return;
    }
    if (!text) return;
    if (isTextField(target)) {
      const sel = selectionOf(target);
      target.focus();
      target.setRangeText(text, sel.start, sel.end, "end");
      notifyInput(target);
    } else {
      target.focus();
      document.execCommand("insertText", false, text);
    }
    return;
  }

  if (key === "selectAll") {
    if (isTextField(target)) {
      target.focus();
      target.select();
    } else {
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }
}

function onGlobalMouseDown(event: MouseEvent): void {
  if (!visible.value) return;
  const path = event.composedPath();
  if (path.some((node) => node instanceof HTMLElement && node.classList.contains("ctx-menu"))) return;
  close();
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === "Escape") close();
}

function onWheel(): void {
  if (visible.value) close();
}

onMounted(() => {
  window.addEventListener("contextmenu", onContextMenu);
  window.addEventListener("mousedown", onGlobalMouseDown);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("blur", close);
  window.addEventListener("resize", close);
  window.addEventListener("wheel", onWheel, { passive: true });
});

onBeforeUnmount(() => {
  window.removeEventListener("contextmenu", onContextMenu);
  window.removeEventListener("mousedown", onGlobalMouseDown);
  window.removeEventListener("keydown", onKeyDown);
  window.removeEventListener("blur", close);
  window.removeEventListener("resize", close);
  window.removeEventListener("wheel", onWheel);
});
</script>

<template>
  <div
    v-if="visible"
    class="ctx-menu"
    :style="menuStyle"
    role="menu"
    @mousedown.stop
    @contextmenu.prevent
  >
    <button
      v-for="item in items"
      :key="item.key"
      class="ctx-menu__item"
      type="button"
      role="menuitem"
      :disabled="item.disabled"
      @click="run(item.key)"
    >
      {{ item.label }}
    </button>
  </div>
</template>

<style scoped>
.ctx-menu {
  position: fixed;
  z-index: 2000;
  min-width: 124px;
  padding: 4px;
  border: 1px solid var(--hm-border);
  border-radius: 9px;
  background: var(--hm-panel);
  box-shadow: 0 14px 34px -14px rgb(16 24 40 / 0.32), var(--hm-shadow-sm);
  user-select: none;
}
.ctx-menu__item {
  display: block;
  width: 100%;
  height: 30px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--hm-text);
  font-size: 12.5px;
  text-align: left;
  white-space: nowrap;
}
.ctx-menu__item:hover:not(:disabled) {
  background: var(--hm-accent-soft);
  color: var(--hm-accent);
}
.ctx-menu__item:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
