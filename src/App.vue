<script setup lang="ts">
/**
 * 根组件：路由出口 + 全局自定义右键菜单，并把「当前是哪个窗体」写到 `<html data-window>` 上。
 *
 * 截图浮层 / 钉图 / 取景框是独立窗口，不适合套任何全局外框，
 * 其中 **钉图与取景框窗体本身是透明的**：`global.css` 按 `data-window`
 * 把 `html` / `body` 的底色去掉，否则透明窗里会露出一整块灰底。
 */
import { watch } from "vue";
import { RouterView, useRoute } from "vue-router";
import AppContextMenu from "@/components/common/AppContextMenu.vue";

const route = useRoute();

watch(
  () => String(route.name ?? ""),
  (name) => {
    document.documentElement.dataset.window = name;
  },
  { immediate: true },
);
</script>

<template>
  <RouterView />
  <AppContextMenu />
</template>
