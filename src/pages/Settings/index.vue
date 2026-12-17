<script setup lang="ts">
/**
 * **配置窗**（`#/settings`）：左侧五个菜单 + 右侧内容区。
 *
 * 菜单顺序按需求固定：系统配置 / 模型配置 / 手势配置 / 硬件配置 / 关于作者。
 * 第一次启动（还没激活手部模型）时默认落在「模型配置」，引导用户先下载模型。
 * 当前菜单写进 query（`?tab=models`），手势配置的子页签也一样（`&sub=custom`），
 * 这样主窗 / 计时器里跳到某个配置页只要给路由就行。
 */
import { computed, onMounted, type Component } from "vue";
import { useRoute, useRouter } from "vue-router";
import TitleBar from "@/components/common/TitleBar.vue";
import * as appApi from "@/api/app";
import SystemPanel from "@/components/config/SystemPanel.vue";
import ModelsPanel from "@/components/config/ModelsPanel.vue";
import GesturePanel from "@/components/config/GesturePanel.vue";
import HardwarePanel from "@/components/config/HardwarePanel.vue";
import AboutPanel from "@/components/config/AboutPanel.vue";
import { useAppStore } from "@/stores/app";

type MenuKey = "system" | "models" | "gestures" | "hardware" | "about";

interface MenuItem {
  key: MenuKey;
  label: string;
  desc: string;
  icon: string;
  component: Component;
}

const MENUS: MenuItem[] = [
  {
    key: "system",
    label: "系统配置",
    desc: "启动、主题与程序目录",
    icon: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
    component: SystemPanel,
  },
  {
    key: "models",
    label: "模型配置",
    desc: "手势与语音模型",
    icon: "M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM4 7.5l8 4.5 8-4.5M12 12v9",
    component: ModelsPanel,
  },
  {
    key: "gestures",
    label: "手势配置",
    desc: "默认/自定义手势、语音",
    icon: "M7 11V6.5a1.5 1.5 0 0 1 3 0V11M10 10V4.5a1.5 1.5 0 0 1 3 0V10M13 10V5a1.5 1.5 0 0 1 3 0v6M16 11V8a1.5 1.5 0 0 1 3 0v6a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7L3.6 14a1.5 1.5 0 0 1 2.5-1.7L7 13",
    component: GesturePanel,
  },
  {
    key: "hardware",
    label: "硬件配置",
    desc: "摄像头与麦克风",
    icon: "M4 7h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zM16 10l5-3v10l-5-3M9 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
    component: HardwarePanel,
  },
  {
    key: "about",
    label: "关于作者",
    desc: "作者与版本信息",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 8h.01M11 12h1v4h1",
    component: AboutPanel,
  },
];

const store = useAppStore();
const route = useRoute();
const router = useRouter();

const activeKey = computed<MenuKey>(() => {
  const tab = typeof route.query.tab === "string" ? route.query.tab : "";
  if (MENUS.some((menu) => menu.key === tab)) return tab as MenuKey;
  return store.configured ? "system" : "models";
});

const activeMenu = computed(() => MENUS.find((menu) => menu.key === activeKey.value) ?? MENUS[0]);

function select(key: MenuKey): void {
  void router.replace({ query: { ...route.query, tab: key } });
}

/**
 * 「主界面」不是本窗里换页：配置窗（label = settings）永远只是配置窗。
 * 先开真正的主窗，再把自己藏到托盘。
 */
async function openMain(): Promise<void> {
  await appApi.openWindow("main").catch(() => undefined);
  await appApi.closeSelf().catch(() => undefined);
}

onMounted(async () => {
  await store.ensureBootstrapped();
  await store.initListeners();
});
</script>

<template>
  <div class="settings-page">
    <TitleBar title="HandsMai 配置">
      <template #actions>
        <button class="hm-btn hm-btn--ghost hm-btn--sm" type="button" @click="openMain">主界面</button>
      </template>
    </TitleBar>

    <div class="settings-body">
      <aside class="settings-nav">
        <div class="settings-nav__hint">设置</div>
        <nav class="settings-nav__list">
          <button
            v-for="menu in MENUS"
            :key="menu.key"
            class="nav-item"
            type="button"
            :class="{ 'is-active': activeKey === menu.key }"
            @click="select(menu.key)"
          >
            <span class="nav-item__icon">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path :d="menu.icon" />
              </svg>
            </span>
            <span class="nav-item__text">
              <span class="nav-item__label">{{ menu.label }}</span>
              <span class="nav-item__desc">{{ menu.desc }}</span>
            </span>
          </button>
        </nav>
        <div class="settings-nav__foot">
          <div class="nav-foot__brand">HandsMai</div>
          <div class="nav-foot__ver">v{{ store.version }} · 王小明</div>
        </div>
      </aside>

      <main class="settings-content">
        <div v-if="!store.settings" class="hm-empty">正在读取配置…</div>
        <template v-else>
          <header class="settings-content__head">
            <h1>{{ activeMenu.label }}</h1>
            <p>{{ activeMenu.desc }}</p>
          </header>
          <div class="settings-content__scroll hm-scroll">
            <component :is="activeMenu.component" />
          </div>
        </template>
      </main>
    </div>
  </div>
</template>

<style scoped>
.settings-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--hm-bg);
}
.settings-body {
  display: flex;
  flex: 1;
  min-height: 0;
}
.settings-nav {
  display: flex;
  flex-direction: column;
  flex: none;
  width: 248px;
  padding: 16px 12px 12px;
  border-right: 1px solid var(--hm-border);
  background: var(--hm-panel);
}
.settings-nav__hint {
  padding: 2px 10px 8px;
  color: var(--hm-text-dim);
  font-size: 11.5px;
  letter-spacing: 0.6px;
}
.settings-nav__list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.nav-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  padding: 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  text-align: left;
  transition:
    background 0.15s ease,
    border-color 0.15s ease;
}
.nav-item:hover {
  background: var(--hm-panel-soft);
}
.nav-item.is-active {
  background: var(--hm-accent-soft);
  border-color: var(--hm-accent-border);
}
.nav-item__icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-top: 1px;
  border-radius: 8px;
  background: var(--hm-panel-soft);
  color: var(--hm-text-soft);
}
.nav-item.is-active .nav-item__icon {
  background: var(--hm-panel);
  color: var(--hm-accent);
}
.nav-item__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.nav-item__label {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.45;
}
.nav-item.is-active .nav-item__label {
  color: var(--hm-accent);
}
.nav-item__desc {
  margin-top: 1px;
  color: var(--hm-text-dim);
  font-size: 11.5px;
  line-height: 1.45;
}
.settings-nav__foot {
  margin-top: auto;
  padding: 12px 10px 2px;
  border-top: 1px solid var(--hm-border);
}
.nav-foot__brand {
  font-size: 12.5px;
  font-weight: 600;
}
.nav-foot__ver {
  margin-top: 2px;
  color: var(--hm-text-dim);
  font-size: 11.5px;
}

.settings-content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background-image: var(--hm-bg-gradient);
}
.settings-content__head {
  flex: none;
  padding: 20px 28px 12px;
}
.settings-content__head h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 650;
  letter-spacing: 0.1px;
}
.settings-content__head p {
  margin: 4px 0 0;
  color: var(--hm-text-soft);
  font-size: 12.5px;
}
.settings-content__scroll {
  flex: 1;
  padding: 4px 28px 28px;
}
@media (max-width: 1040px) {
  .settings-nav {
    width: 210px;
  }
  .nav-item__desc {
    display: none;
  }
}
</style>
