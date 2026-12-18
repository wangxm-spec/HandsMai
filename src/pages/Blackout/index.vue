<script setup lang="ts">
/**
 * **黑屏遮罩层**（路由 `#/blackout`，窗体 label `blackout`）。
 *
 * 铺满虚拟屏幕的纯黑不透明窗，两个用途共用：
 * - 竖中指彩蛋：中间居中显示一句话（文字由 Rust 经 `hm://blackout-text` 推送）；
 * - 离开自动黑屏：`easter_egg_show("")` 传空文字 = 纯黑遮罩，检测到人脸或手 / 远程控制时 Rust `hide`。
 */
import { onBeforeUnmount, onMounted, ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import * as easterApi from "@/api/easter";

const text = ref("");

let unlisten: (() => void) | null = null;

onMounted(async () => {
  unlisten = await listen<string>("hm://blackout-text", (event) => {
    // 空字符串 = 离开自动黑屏的纯黑遮罩，要把上一次彩蛋文字清掉
    text.value = event.payload ?? "";
  }).catch(() => null);
  // 兜底：建窗时事件可能早于页面 load 到达，主动拉一次当前文字
  try {
    const current = await easterApi.easterEggState();
    if (current !== null) text.value = current;
  } catch {
    /* 拿不到就走事件刷新 */
  }
});

onBeforeUnmount(() => {
  unlisten?.();
});
</script>

<template>
  <div class="blackout-layer">
    <div v-if="text" class="blackout-text">{{ text }}</div>
  </div>
</template>

<style scoped>
.blackout-layer {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #000000;
  overflow: hidden;
  user-select: none;
}

.blackout-text {
  color: #ffffff;
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 88px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-align: center;
  text-shadow: 0 0 40px rgb(255 255 255 / 0.35);
  animation: blackout-pop 0.18s ease-out;
}

@keyframes blackout-pop {
  from {
    transform: scale(0.9);
    opacity: 0;
  }
  to {
    transform: scale(1);
    opacity: 1;
  }
}
</style>
