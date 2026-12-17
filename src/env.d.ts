/// <reference types="vite/client" />

declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}

/** 任务管理脚本里用到的 Node 全局（vite.config.ts 等） */
declare const process: { env: Record<string, string | undefined> };
