/**
 * 全局状态（Pinia）：启动引导、配置、模型列表、下载进度、窗口角色。
 *
 * 配置的保存口径：**设置页改完立即 `save()`**（写盘 + 同步开机启动 + 广播事件），
 * 主窗 / 调试窗通过 `hm://config-changed` 事件拿到最新配置并刷新模型列表。
 */

import { computed, ref } from "vue";
import { defineStore } from "pinia";
import { listen } from "@tauri-apps/api/event";
import * as appApi from "@/api/app";
import * as modelApi from "@/api/model";
import type {
  AppInfo,
  Bootstrap,
  ModelProgress,
  ModelView,
  ScreenInfo,
  Settings,
} from "@/api/types";
import { humanizeError, inTauri } from "@/utils/tauri";

export const useAppStore = defineStore("app", () => {
  const bootstrapped = ref(false);
  const configured = ref(false);
  const settings = ref<Settings | null>(null);
  const info = ref<AppInfo | null>(null);
  const screen = ref<ScreenInfo>({ x: 0, y: 0, width: 1920, height: 1080, scale: 1 });
  const models = ref<ModelView[]>([]);
  const suspended = ref(false);
  const windowLabel = ref("main");
  const saving = ref(false);
  const errorText = ref("");
  /** 模型下载进度：id → 最近一次进度事件 */
  const progress = ref<Record<string, ModelProgress>>({});

  let booting: Promise<void> | null = null;
  let listenersReady = false;

  const version = computed(() => info.value?.version ?? "0.1.0");

  function applyTheme(): void {
    const theme = settings.value?.system.theme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
  }

  function applyBootstrap(data: Bootstrap): void {
    settings.value = data.settings;
    info.value = data.info;
    screen.value = data.screen;
    models.value = data.models;
    configured.value = data.configured;
    suspended.value = data.suspended;
    windowLabel.value = data.windowLabel;
    applyTheme();
    bootstrapped.value = true;
  }

  async function refreshBootstrap(): Promise<void> {
    try {
      const data = await appApi.bootstrap();
      applyBootstrap(data);
      errorText.value = "";
    } catch (error) {
      errorText.value = humanizeError(error);
    }
  }

  /** 页面挂载时调一次；重复调用复用同一个 Promise */
  async function ensureBootstrapped(): Promise<void> {
    if (bootstrapped.value) return;
    if (!booting) {
      booting = refreshBootstrap().finally(() => {
        booting = null;
      });
    }
    await booting;
  }

  /**
   * 保存整份配置（默认保存当前 settings）。
   *
   * 命令层是 async + 阻塞线程池，多个保存请求可能并发到达；这里按调用顺序排队，
   * 并先把当时的配置深拷贝一份 —— 避免连着改几处时后一次写盘先完成、被前一次覆盖。
   */
  let saveQueue: Promise<void> = Promise.resolve();

  function save(next?: Settings): Promise<void> {
    if (!settings.value) return Promise.resolve();
    const payload = JSON.parse(JSON.stringify(next ?? settings.value)) as Settings;
    const run = async (): Promise<void> => {
      saving.value = true;
      try {
        const saved = await appApi.configSave(payload);
        settings.value = saved;
        configured.value = Boolean(saved.models.hand);
        applyTheme();
        errorText.value = "";
      } catch (error) {
        errorText.value = humanizeError(error);
        throw error;
      } finally {
        saving.value = false;
      }
    };
    const task = saveQueue.then(run, run);
    saveQueue = task.catch(() => undefined);
    return task;
  }

  /** 改一处并保存（设置页最常用）：`mutate(s => { s.system.autostart = true })` */
  async function mutate(change: (draft: Settings) => void): Promise<void> {
    if (!settings.value) return;
    change(settings.value);
    await save();
  }

  async function reloadModels(): Promise<void> {
    try {
      models.value = await modelApi.modelList();
    } catch (error) {
      errorText.value = humanizeError(error);
    }
  }

  async function setSuspended(value: boolean): Promise<void> {
    suspended.value = await appApi.setSuspended(value);
  }

  /** 监听后端事件（只装一次） */
  async function initListeners(): Promise<void> {
    if (listenersReady || !inTauri()) return;
    listenersReady = true;
    await listen<ModelProgress>("hm://model-progress", (event) => {
      const payload = event.payload;
      progress.value = { ...progress.value, [payload.id]: payload };
      if (payload.phase === "done" || payload.phase === "error") {
        void reloadModels();
      }
    });
    await listen<Settings>("hm://config-changed", (event) => {
      // 设置窗自己是修改方：以本地输入为准，不覆盖用户的半成品编辑
      if (windowLabel.value === "settings") {
        void reloadModels();
        return;
      }
      settings.value = event.payload;
      configured.value = Boolean(event.payload.models.hand);
      applyTheme();
      void reloadModels();
    });
  }

  function clearProgress(id: string): void {
    const next = { ...progress.value };
    delete next[id];
    progress.value = next;
  }

  return {
    bootstrapped,
    configured,
    settings,
    info,
    screen,
    models,
    suspended,
    windowLabel,
    saving,
    errorText,
    progress,
    version,
    ensureBootstrapped,
    refreshBootstrap,
    save,
    mutate,
    reloadModels,
    setSuspended,
    initListeners,
    clearProgress,
  };
});
