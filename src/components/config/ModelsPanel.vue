<script setup lang="ts">
/**
 * **模型配置**：两个选项卡分开管理。
 *
 * | 选项卡 | 类型（kind） | 规则 |
 * | --- | --- | --- |
 * | 手势识别模型 | 手部关键点 / 手势分类 / 人脸关键点 | 不同类型可同时激活；**同一类型单选**，点另一个即切换 |
 * | 语音识别模型 | 语音识别 | 单选 |
 *
 * 激活 = 写进配置 `models[kind]`，主窗运行时监听到变化自动重启识别。
 * 下载只对内置模型提供（进度走 `hm://model-progress` 事件）；自定义模型把目录拷到
 * `resource/models/<id>/` 即可被扫描到。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import * as modelApi from "@/api/model";
import type { ModelProgress, ModelView } from "@/api/types";
import { useAppStore } from "@/stores/app";
import { humanizeError } from "@/utils/tauri";

type TabKey = "gesture" | "voice";
type ModelKind = ModelView["kind"];

const store = useAppStore();
const tab = ref<TabKey>("gesture");
const toast = ref("");
const toastError = ref(false);

let unlistenDone: (() => void) | null = null;

const KIND_LABEL: Record<ModelKind, string> = {
  hand: "手部关键点",
  gesture: "手势分类",
  face: "人脸关键点",
  asr: "语音识别",
  vad: "VAD 断句",
};

const gestureModels = computed(() => store.models.filter((model) => model.tab === "gesture"));
const voiceModels = computed(() => store.models.filter((model) => model.tab === "voice"));
const currentModels = computed(() => (tab.value === "gesture" ? gestureModels.value : voiceModels.value));

function flash(text: string, isError = false): void {
  toast.value = text;
  toastError.value = isError;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2600);
}

function switchTab(next: TabKey): void {
  tab.value = next;
}

function downloadingOf(id: string): ModelProgress | null {
  const item = store.progress[id];
  if (!item) return null;
  if (item.phase === "download" || item.phase === "extract") return item;
  return null;
}

function errorOf(id: string): string {
  const item = store.progress[id];
  return item?.phase === "error" ? item.message : "";
}

function percentOf(id: string): number {
  return Math.max(0, Math.min(100, store.progress[id]?.percent ?? 0));
}

function sizeText(model: ModelView): string {
  if (model.totalSize >= 1024 * 1024) return `约 ${Math.round(model.totalSize / 1024 / 1024)} MB`;
  return model.builtin ? "" : "本地目录";
}

async function download(model: ModelView): Promise<void> {
  // 点击后立刻进入「下载中」：网络连上 / 第一个数据块到达可能要十几秒，
  // 等后端第一条进度事件才变状态的话按钮看起来像没反应
  if (downloadingOf(model.id)) return;
  store.progress = {
    ...store.progress,
    [model.id]: {
      id: model.id,
      phase: "download",
      received: 0,
      total: model.totalSize,
      percent: 0,
      message: "正在准备下载…",
    },
  };
  try {
    await modelApi.modelDownload(model.id);
  } catch (error) {
    store.clearProgress(model.id);
    flash(humanizeError(error), true);
  }
}

/** 结束错误提示（点击 ×） */
function dismissError(id: string): void {
  store.clearProgress(id);
}

async function activate(model: ModelView): Promise<void> {
  if (!store.settings) return;
  try {
    await store.mutate((draft) => {
      draft.models[model.kind] = model.id;
    });
    await store.reloadModels();
    flash(`已激活「${model.title}」`);
  } catch (error) {
    flash(humanizeError(error), true);
  }
}

async function deactivate(model: ModelView): Promise<void> {
  if (!store.settings) return;
  try {
    await store.mutate((draft) => {
      draft.models[model.kind] = "";
    });
    await store.reloadModels();
    flash(`已取消激活「${model.title}」`);
  } catch (error) {
    flash(humanizeError(error), true);
  }
}

async function removeModel(model: ModelView): Promise<void> {
  const question = model.builtin
    ? `删除本地文件「${model.title}」？\n目录：${model.dir}\n（以后还可以重新下载）`
    : `从列表移除「${model.title}」？\n只取消登记，不会删除你的目录：${model.dir}`;
  if (!window.confirm(question)) return;
  try {
    await modelApi.modelRemove(model.id);
    await store.reloadModels();
    flash(model.builtin ? "已删除模型文件" : "已移除登记");
  } catch (error) {
    flash(humanizeError(error), true);
  }
}

async function openDir(model: ModelView): Promise<void> {
  try {
    await modelApi.modelOpenDir(model.id);
  } catch (error) {
    flash(humanizeError(error), true);
  }
}

/** 选一个本地目录，按当前类型登记 */
onMounted(async () => {
  await store.ensureBootstrapped();
  await store.reloadModels();
  // 下载完成事件到达后 progress 变 done，这里顺手清掉（列表已由 store 刷新）
  unlistenDone = await listen<ModelProgress>("hm://model-progress", (event) => {
    if (event.payload.phase === "done") {
      window.setTimeout(() => store.clearProgress(event.payload.id), 600);
    }
  }).catch(() => null);
  if (
    !store.configured ||
    (store.settings && store.settings.models.hand && !store.settings.models.asr)
  ) {
    tab.value = "gesture";
  }
});

onBeforeUnmount(() => unlistenDone?.());
</script>

<template>
  <div class="models-panel">

    <div class="models-toolbar">
      <div class="seg">
        <button type="button" :class="{ 'is-active': tab === 'gesture' }" @click="switchTab('gesture')">
          手势识别模型
          <span class="seg__count">{{ gestureModels.filter((m) => m.active).length }}/{{ gestureModels.length }}</span>
        </button>
        <button type="button" :class="{ 'is-active': tab === 'voice' }" @click="switchTab('voice')">
          语音识别模型
          <span class="seg__count">{{ voiceModels.filter((m) => m.active).length }}/{{ voiceModels.length }}</span>
        </button>
      </div>
    </div>


    <div v-if="currentModels.length === 0" class="hm-empty">暂无模型</div>

    <div v-else class="model-list">
      <article
        v-for="model in currentModels"
        :key="model.id"
        class="model-card"
        :class="{ 'is-active': model.active }"
      >
        <div class="model-card__head">
          <div class="model-card__title-wrap">
            <span class="model-card__title">{{ model.title }}</span>
            <span class="hm-badge">{{ KIND_LABEL[model.kind] }}</span>
            <span v-if="model.active" class="hm-badge hm-badge--accent">已激活</span>
            <span v-else-if="model.installed" class="hm-badge hm-badge--success">已安装</span>
            <span v-else class="hm-badge">未安装</span>
            <span v-if="!model.builtin" class="hm-badge">本地目录</span>
          </div>
          <div class="model-card__meta">
            <span v-if="model.license">{{ model.license }}</span>
            <span v-if="sizeText(model)">· {{ sizeText(model) }}</span>
            <span v-if="model.family">· {{ model.family }}</span>
          </div>
        </div>

        <p class="model-card__desc">{{ model.summary }}</p>
        <div class="model-card__dir mono" :title="model.dir">{{ model.dir }}</div>

        <!-- 下载 / 解压进度 -->
        <div v-if="downloadingOf(model.id)" class="model-progress">
          <div class="model-progress__top">
            <span>{{ downloadingOf(model.id)?.message }}</span>
            <span>{{ percentOf(model.id).toFixed(0) }}%</span>
          </div>
          <div class="model-progress__bar">
            <span :style="{ width: `${percentOf(model.id)}%` }" />
          </div>
        </div>

        <!-- 下载失败 -->
        <div v-if="errorOf(model.id)" class="model-error">
          <span class="hm-grow">{{ errorOf(model.id) }}</span>
          <button class="hm-btn hm-btn--ghost hm-btn--sm" type="button" @click="dismissError(model.id)">关闭</button>
        </div>

        <div class="model-card__actions">
          <template v-if="model.active">
            <button class="hm-btn hm-btn--soft hm-btn--sm" type="button" @click="deactivate(model)">取消激活</button>
          </template>
          <template v-else-if="model.installed">
            <button class="hm-btn hm-btn--primary hm-btn--sm" type="button" @click="activate(model)">启用</button>
          </template>
          <template v-else>
            <button
              v-if="model.builtin"
              class="hm-btn hm-btn--primary hm-btn--sm"
              type="button"
              :disabled="Boolean(downloadingOf(model.id))"
              @click="download(model)"
            >
              {{ downloadingOf(model.id) ? "下载中…" : "下载" }}
            </button>
            <span v-else class="hm-dim model-card__missing">未找到模型文件</span>
          </template>
          <span class="hm-grow" />
          <button class="hm-btn hm-btn--ghost hm-btn--sm" type="button" @click="openDir(model)">打开目录</button>
          <button
            class="hm-btn hm-btn--ghost hm-btn--sm model-card__remove"
            type="button"
            :disabled="model.active || Boolean(downloadingOf(model.id))"
            :title="model.active ? '先取消激活再删除' : ''"
            @click="removeModel(model)"
          >
            {{ model.builtin ? "删除" : "移除登记" }}
          </button>
        </div>
      </article>
    </div>

    <transition name="fade">
      <div v-if="toast" class="panel-toast" :class="{ 'is-error': toastError }">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.models-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}
.seg__count {
  margin-left: 4px;
  font-size: 11px;
  opacity: 0.7;
  font-variant-numeric: tabular-nums;
}

.model-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.model-card {
  padding: 14px 16px;
  border: 1px solid var(--hm-border);
  border-radius: var(--hm-radius);
  background: var(--hm-panel);
  box-shadow: var(--hm-shadow-sm);
  transition: border-color 0.15s ease;
}
.model-card.is-active {
  border-color: var(--hm-accent-border);
  box-shadow: 0 0 0 3px rgb(47 107 255 / 0.08);
}
.model-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.model-card__title-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.model-card__title {
  font-size: 14px;
  font-weight: 600;
  margin-right: 2px;
}
.model-card__meta {
  flex: none;
  color: var(--hm-text-dim);
  font-size: 11.5px;
  white-space: nowrap;
  padding-top: 2px;
}
.model-card__desc {
  margin: 8px 0 6px;
  color: var(--hm-text-soft);
  font-size: 12.5px;
  line-height: 1.65;
}
.model-card__dir {
  color: var(--hm-text-dim);
  opacity: 0.85;
}
.model-progress {
  margin-top: 10px;
  padding: 9px 11px;
  border-radius: 9px;
  background: var(--hm-panel-soft);
  font-size: 12px;
}
.model-progress__top {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 6px;
  color: var(--hm-text-soft);
}
.model-progress__bar {
  height: 6px;
  border-radius: 999px;
  background: var(--hm-border);
  overflow: hidden;
}
.model-progress__bar span {
  display: block;
  height: 100%;
  background: var(--hm-accent);
  border-radius: 999px;
  transition: width 0.2s ease;
}
.model-error {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--hm-danger-soft);
  color: var(--hm-danger);
  font-size: 12px;
  line-height: 1.55;
  word-break: break-word;
}
.model-card__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--hm-border);
}
.model-card__remove:hover:not(:disabled) {
  color: var(--hm-danger);
}
.model-card__missing {
  font-size: 12px;
}

.panel-toast {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  z-index: 30;
  padding: 8px 16px;
  border-radius: 9px;
  background: rgb(16 24 40 / 0.88);
  color: #fff;
  font-size: 12.5px;
  max-width: 70vw;
}
.panel-toast.is-error {
  background: var(--hm-danger);
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.18s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
