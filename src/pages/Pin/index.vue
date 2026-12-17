<script setup lang="ts">
/**
 * **钉图窗**（路由 `#/pin`，窗体 label `pin-<图id>`）。
 *
 * 截图浮层里点「钉图」之后出来的那块小图：贴在屏幕上原来的位置，置顶、可拖动、
 * 不进任务栏（窗体属性全在 Rust 侧 `kernel/window.rs::open_pin`）。
 *
 * ## 尺寸口径
 * Rust 按图内**物理像素**摆窗口（`PhysicalSize`），页面按 **CSS 像素**排版，
 * 所以图在页面上用 100% 铺满窗口即可，不写死像素宽高（混合 DPI 下才对得上）。
 *
 * ## 拖动
 * 按在图上拖 = 拖整个窗口（走系统级 `startDragging()`，跟手且不受 WebView 影响）。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import { getCurrentWindow } from "@tauri-apps/api/window";
import * as appApi from "@/api/app";
import * as shotApi from "@/api/shot";
import type { ShotMeta } from "@/api/types";
import { humanizeError } from "@/utils/tauri";

const route = useRoute();

const meta = ref<ShotMeta | null>(null);
const errorText = ref("");
const toast = ref("");
const busy = ref(false);
/** 鼠标是不是在图 / 工具条上（决定工具条显不显示） */
const hover = ref(false);

const id = computed(() => (typeof route.query.id === "string" ? route.query.id : ""));

async function load(): Promise<void> {
  meta.value = await shotApi.shotCurrent(id.value);
}

function flash(text: string): void {
  errorText.value = "";
  toast.value = text;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2000);
}

/** 按在图上拖 = 拖窗口（系统级拖动，抬手才返回，所以这里不需要再做别的） */
async function onDragStart(event: MouseEvent): Promise<void> {
  if (event.button !== 0) return;
  await getCurrentWindow().startDragging();
}

async function copy(): Promise<void> {
  if (!meta.value) return;
  busy.value = true;
  try {
    flash(await shotApi.shotCopy(meta.value.id));
  } catch (err) {
    errorText.value = humanizeError(err);
  } finally {
    busy.value = false;
  }
}

async function save(): Promise<void> {
  if (!meta.value) return;
  busy.value = true;
  try {
    const { save: saveDialog } = await import("@tauri-apps/plugin-dialog");
    const path = await saveDialog({
      title: "保存这张图",
      defaultPath: `钉图-${meta.value.id}.png`,
      filters: [{ name: "PNG 图片", extensions: ["png"] }],
    });
    if (!path) return;
    flash(`已保存到 ${await shotApi.shotSave(meta.value.id, path)}`);
  } catch (err) {
    errorText.value = humanizeError(err);
  } finally {
    busy.value = false;
  }
}

async function close(): Promise<void> {
  await appApi.closeSelf().catch(() => undefined);
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === "Escape") void close();
}

onMounted(async () => {
  window.addEventListener("keydown", onKeyDown);
  try {
    await load();
  } catch (err) {
    errorText.value = humanizeError(err);
  }
});

onBeforeUnmount(() => window.removeEventListener("keydown", onKeyDown));
</script>

<template>
  <div
    class="pin"
    :class="{ 'is-hover': hover }"
    @mouseenter="hover = true"
    @mouseleave="hover = false"
  >
    <div v-if="meta" class="pin__figure" @mousedown="onDragStart">
      <img class="pin__image" :src="meta.url" alt="钉住的图" draggable="false" />
    </div>

    <div v-if="hover && meta" class="pin__bar" @mousedown.stop>
      <button class="pin__btn" type="button" title="复制到剪贴板" :disabled="busy" @click="copy">
        复制
      </button>
      <button class="pin__btn" type="button" title="保存为文件" :disabled="busy" @click="save">
        保存
      </button>
      <button class="pin__btn pin__btn--close" type="button" title="关闭 (Esc)" @click="close">
        ✕
      </button>
    </div>

    <p v-if="errorText || toast" class="pin__toast" :class="{ 'is-error': errorText }">
      {{ errorText || toast }}
    </p>
  </div>
</template>

<style scoped>
.pin {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  /* 窗体是透明的：根元素绝不能画底色，否则小图外面会多出一块黑框 */
  background: transparent;
  overflow: hidden;
}

.pin__figure {
  position: relative;
  width: 100%;
  height: 100%;
  cursor: move;
  overflow: hidden;
  border: 1px solid var(--lg-hairline);
  box-shadow:
    0 18px 40px -18px var(--lg-shadow),
    inset 0 1px 0 var(--lg-inset-top);
}

.pin__image {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: fill;
  user-select: none;
  -webkit-user-drag: none;
  pointer-events: none;
}

/* 悬浮工具条：一小块悬浮玻璃（窗体外是桌面，不叠 backdrop-filter） */
.pin__bar {
  position: absolute;
  top: 4px;
  right: 4px;
  display: flex;
  gap: 3px;
  padding: 4px;
  border-radius: 999px;
  background:
    radial-gradient(120% 140% at 40% -40%, rgb(255 255 255 / 0.26), transparent 62%),
    var(--lg-panel-bg);
  border: 1px solid var(--lg-hairline);
  box-shadow:
    0 14px 30px -16px var(--lg-shadow),
    inset 0 1px 0 var(--lg-inset-top);
  cursor: default;
}

.pin__btn {
  height: 24px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--echo-text-soft);
  font-size: 12px;
  cursor: pointer;
  transition:
    background 0.16s ease,
    color 0.16s ease;
}

.pin__btn:hover:not(:disabled) {
  background: var(--echo-interactive);
  color: var(--echo-text);
}

.pin__btn--close {
  color: rgb(var(--echo-danger-solid-rgb));
}

.pin__toast {
  position: absolute;
  bottom: 6px;
  left: 50%;
  transform: translateX(-50%);
  margin: 0;
  padding: 5px 12px;
  border-radius: 999px;
  background:
    radial-gradient(120% 140% at 40% -40%, rgb(255 255 255 / 0.24), transparent 62%),
    var(--lg-panel-bg);
  border: 1px solid var(--lg-hairline);
  color: var(--echo-text);
  font-size: 12px;
  white-space: nowrap;
  box-shadow: inset 0 1px 0 var(--lg-inset-top);
}

.pin__toast.is-error {
  background: rgb(var(--echo-danger-solid-rgb) / 0.92);
  color: #fff;
}
</style>
