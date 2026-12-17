<script setup lang="ts">
/**
 * 自定义无边框标题栏（主窗 / 配置窗 / 调试窗共用）。
 *
 * 拖动走 `data-tauri-drag-region`；最小化走 Tauri 窗口 API；
 * 关闭调 `app_close_self`（主窗 / 配置 / 调试只隐藏到托盘，退出在托盘菜单）。
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import * as appApi from "@/api/app";

withDefaults(
  defineProps<{
    title?: string;
    subtitle?: string;
  }>(),
  { title: "HandsMai", subtitle: "" },
);

function minimize(): void {
  void getCurrentWindow().minimize();
}

function close(): void {
  void appApi.closeSelf();
}
</script>

<template>
  <header class="hm-titlebar" data-tauri-drag-region>
    <div class="hm-titlebar__brand">
      <span class="hm-titlebar__logo">H</span>
      <span>{{ title }}</span>
      <span v-if="subtitle" class="hm-titlebar__sub">{{ subtitle }}</span>
    </div>
    <div class="hm-titlebar__spacer" data-tauri-drag-region />
    <div class="hm-titlebar__actions">
      <slot name="actions" />
      <button class="hm-icon-btn" type="button" title="最小化" @click="minimize">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M5 12h14" />
        </svg>
      </button>
      <button class="hm-icon-btn" type="button" title="关闭（驻留托盘）" @click="close">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  </header>
</template>
