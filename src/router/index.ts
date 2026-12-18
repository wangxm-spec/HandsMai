/**
 * 路由：一个 `index.html` 承载全部窗体，靠 hash 区分（Rust 建窗时给的是
 * `index.html#/main` 这种地址）。
 *
 * | 路由 | 窗口 | 页面 |
 * | --- | --- | --- |
 * | `/main` | 主窗 `main` | 识别状态、暂停开关、最近截图、事件流 |
 * | `/settings` | 配置窗 `settings` | 五个配置菜单 |
 * | `/debug` | 调试窗 `debug` | 实时画面 + 骨架 / 嘴位 + 事件流 |
 * | `/shot` | 截图浮层 `shot` | 冻结桌面、选区、标注、复制 / 保存 / 钉图 |
 * | `/pin` | 钉图窗 `pin-<id>` | 置顶小图 |
 * | `/frame` | 取景框 `shot-frame` | 透明全屏层，画取景框 |
 * | `/hud` | 语音 HUD `hud` | 透明全屏层（鼠标穿透），桌面右下角画语音识别圆环 + 语音面板 |
 */
import { createRouter, createWebHashHistory, type RouteRecordRaw } from "vue-router";

const routes: RouteRecordRaw[] = [
  { path: "/", redirect: "/main" },
  { path: "/main", name: "main", component: () => import("@/pages/Main/index.vue") },
  { path: "/settings", name: "settings", component: () => import("@/pages/Settings/index.vue") },
  { path: "/debug", name: "debug", component: () => import("@/pages/Debug/index.vue") },
  { path: "/shot", name: "shot", component: () => import("@/pages/Shot/index.vue") },
  { path: "/pin", name: "pin", component: () => import("@/pages/Pin/index.vue") },
  { path: "/frame", name: "frame", component: () => import("@/pages/Frame/index.vue") },
  { path: "/hud", name: "hud", component: () => import("@/pages/Hud/index.vue") },
  { path: "/blackout", name: "blackout", component: () => import("@/pages/Blackout/index.vue") },
  { path: "/:pathMatch(.*)*", redirect: "/main" },
];

export default createRouter({
  history: createWebHashHistory(),
  routes,
});
