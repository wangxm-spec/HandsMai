<script setup lang="ts">
/**
 * **手势配置 → 操作录制**：实录键鼠步骤存成「宏」，供自定义手势 / 语音指令回放。
 *
 * 录制由 Rust 的 Win32 全局键鼠钩子做，界面只是控制开关与编辑步骤列表：
 * 点「开始录制」后正常操作电脑，按 **F10** 或点「停止录制」结束；
 * 步骤列表里可以改每一步的等待时间、删步骤、插入「等待 / 输入文字」。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { listen } from "@tauri-apps/api/event";
import * as macroApi from "@/api/macro";
import type { MacroDef, MacroStep } from "@/api/types";
import { useAppStore } from "@/stores/app";
import { humanizeError } from "@/utils/tauri";

const store = useAppStore();
const toast = ref("");
const toastError = ref(false);
const recording = ref(false);
const busy = ref(false);
const draftId = ref("");
const draftName = ref("");
const steps = ref<MacroStep[]>([]);

let unlistenStopped: (() => void) | null = null;

const macros = computed<MacroDef[]>(() => store.settings?.macros ?? []);

const totalDelay = computed(() => steps.value.reduce((sum, step) => sum + (step.delayMs || 0), 0));

function flash(text: string, isError = false): void {
  toast.value = text;
  toastError.value = isError;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2400);
}

function modifierText(key: string): string {
  const map: Record<string, string> = {
    ControlLeft: "左 Ctrl",
    ControlRight: "右 Ctrl",
    ShiftLeft: "左 Shift",
    ShiftRight: "右 Shift",
    AltLeft: "左 Alt",
    AltRight: "右 Alt",
    MetaLeft: "左 Win",
    MetaRight: "右 Win",
  };
  if (map[key]) return map[key];
  if (/^Num\d$/.test(key)) return key.slice(3);
  const stripped = key
    .replace(/^Key/, "")
    .replace(/^Digit/, "")
    .replace(/^Numpad/, "小键盘 ")
    .replace(/^Kp(\d)$/, "小键盘 $1")
    .replace(/^Arrow/, "方向 ")
    .replace(/^F(\d+)$/, "F$1")
    .replace(/^vk:/, "键码 ");
  return stripped || key;
}

function describeStep(step: MacroStep): string {
  switch (step.kind) {
    case "key":
      return `${step.down ? "按下" : "松开"} 键盘 ${modifierText(step.key ?? "")}`;
    case "button": {
      const label = step.button === "right" ? "右键" : step.button === "middle" ? "中键" : "左键";
      return `鼠标${label}${step.down ? "按下" : "松开"}`;
    }
    case "move":
      return `鼠标移动到 (${step.x ?? 0}, ${step.y ?? 0})`;
    case "wheel": {
      const parts: string[] = [];
      if (step.dy) parts.push(`纵向 ${step.dy > 0 ? "上" : "下"} ${Math.abs(step.dy)}`);
      if (step.dx) parts.push(`横向 ${step.dx > 0 ? "右" : "左"} ${Math.abs(step.dx)}`);
      return `滚轮 ${parts.join(" / ") || "无位移"}`;
    }
    case "text":
      return `输入文字「${step.text ?? ""}」`;
    case "wait":
      return "等待";
    default:
      return step.kind;
  }
}

function stepBadge(step: MacroStep): string {
  switch (step.kind) {
    case "key":
      return "键";
    case "button":
      return "鼠";
    case "move":
      return "移";
    case "wheel":
      return "滚";
    case "text":
      return "字";
    default:
      return "等";
  }
}

async function startRecording(): Promise<void> {
  if (recording.value || busy.value) return;
  busy.value = true;
  try {
    await macroApi.macroRecordStart();
    steps.value = [];
    draftId.value = "";
    draftName.value = "";
    recording.value = true;
    flash("开始录制，按 F10 或点「停止录制」结束");
  } catch (error) {
    flash(humanizeError(error), true);
  } finally {
    busy.value = false;
  }
}

async function stopRecording(): Promise<void> {
  if (!recording.value || busy.value) return;
  busy.value = true;
  try {
    const recorded = await macroApi.macroRecordStop();
    steps.value = recorded;
    recording.value = false;
    flash(`已录下 ${recorded.length} 步`);
  } catch (error) {
    flash(humanizeError(error), true);
  } finally {
    busy.value = false;
  }
}

function addWait(): void {
  steps.value.push({ kind: "wait", delayMs: 500 });
}

function addText(): void {
  steps.value.push({ kind: "text", text: "", delayMs: 0 });
}

function removeStep(index: number): void {
  steps.value.splice(index, 1);
}

function moveStep(index: number, delta: -1 | 1): void {
  const target = index + delta;
  if (target < 0 || target >= steps.value.length) return;
  const next = steps.value.slice();
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  steps.value = next;
}

function clearDraft(): void {
  draftId.value = "";
  draftName.value = "";
  steps.value = [];
}

function formatMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  return `${ms} ms`;
}

async function saveDraft(): Promise<void> {
  if (recording.value) {
    flash("请先停止录制", true);
    return;
  }
  const cleanSteps = steps.value.filter((step) => step.kind !== "text" || (step.text ?? "").length > 0);
  if (cleanSteps.length === 0) {
    flash("没有可保存的步骤", true);
    return;
  }
  const title = draftName.value.trim() || `操作录制 ${macros.value.length + 1}`;
  const existed = Boolean(draftId.value);
  const macro: MacroDef = {
    id: draftId.value || `macro-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
    name: title,
    steps: JSON.parse(JSON.stringify(cleanSteps)) as MacroStep[],
    createdAt: Date.now(),
  };
  try {
    await store.mutate((draft) => {
      const index = draft.macros.findIndex((item) => item.id === macro.id);
      if (index >= 0) draft.macros.splice(index, 1, macro);
      else draft.macros.push(macro);
    });
    draftId.value = macro.id;
    draftName.value = macro.name;
    steps.value = cleanSteps;
    flash(existed ? `已更新「${macro.name}」` : `已保存「${macro.name}」`);
  } catch (error) {
    flash(humanizeError(error), true);
  }
}

function editMacro(macro: MacroDef): void {
  draftId.value = macro.id;
  draftName.value = macro.name;
  steps.value = JSON.parse(JSON.stringify(macro.steps)) as MacroStep[];
  flash(`已载入「${macro.name}」到编辑区`);
}

async function playMacro(macro: MacroDef): Promise<void> {
  if (busy.value || recording.value) return;
  busy.value = true;
  try {
    await macroApi.macroPlay(macro.steps);
    flash(`正在回放「${macro.name}」`);
  } catch (error) {
    flash(humanizeError(error), true);
  } finally {
    busy.value = false;
  }
}

async function removeMacro(macro: MacroDef): Promise<void> {
  try {
    await store.mutate((draft) => {
      draft.macros = draft.macros.filter((item) => item.id !== macro.id);
    });
    if (draftId.value === macro.id) clearDraft();
    flash(`已删除「${macro.name}」`);
  } catch (error) {
    flash(humanizeError(error), true);
  }
}

onMounted(async () => {
  await store.ensureBootstrapped();
  unlistenStopped = await listen<MacroStep[]>(macroApi.MACRO_STOPPED_EVENT, (event) => {
    steps.value = event.payload ?? [];
    recording.value = false;
    flash(`已录下 ${steps.value.length} 步`);
  }).catch(() => null);
  try {
    if (await macroApi.macroIsRecording()) {
      recording.value = true;
      steps.value = await macroApi.macroRecordSnapshot();
    }
  } catch {
    /* 查询失败不影响使用 */
  }
});

onBeforeUnmount(() => {
  unlistenStopped?.();
});
</script>

<template>
  <div class="macro-panel">
    <div class="set-note">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="flex: none; margin-top: 2px">
        <path d="M4 4h16v16H4zM8 9h8M8 13h8M8 17h5" />
      </svg>
      <span>录制键鼠操作，按 <b>F10</b> 结束；保存后可在手势或语音指令中调用。</span>
    </div>

    <!-- 录制 / 编辑区 -->
    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">录制与编辑</span>
        <span v-if="recording" class="hm-badge hm-badge--danger">
          <span class="rec-dot" />
          录制中
        </span>
        <span v-else class="set-group__note">按 F10 停止录制</span>
      </div>

      <div class="record-bar">
        <button
          v-if="!recording"
          class="hm-btn hm-btn--primary"
          type="button"
          :disabled="busy"
          @click="startRecording"
        >
          开始录制
        </button>
        <button v-else class="hm-btn hm-btn--danger" type="button" :disabled="busy" @click="stopRecording">
          停止录制
        </button>
        <input
          v-model="draftName"
          class="hm-input record-bar__name"
          type="text"
          maxlength="24"
          placeholder="宏名称"
        />
        <button class="hm-btn" type="button" :disabled="recording" @click="addWait">插入等待</button>
        <button class="hm-btn" type="button" :disabled="recording" @click="addText">插入文字</button>
        <button class="hm-btn hm-btn--soft" type="button" :disabled="recording || steps.length === 0" @click="saveDraft">
          保存为宏
        </button>
        <button class="hm-btn hm-btn--ghost" type="button" :disabled="recording || steps.length === 0" @click="clearDraft">
          清空
        </button>
      </div>

      <div v-if="steps.length === 0" class="hm-empty">
        {{ recording ? "正在录制" : "还没有步骤" }}
      </div>

      <div v-else class="step-list hm-scroll">
        <div v-for="(step, index) in steps" :key="index" class="step-item">
          <span class="step-item__index">{{ index + 1 }}</span>
          <span class="step-item__badge" :class="`is-${step.kind}`">{{ stepBadge(step) }}</span>
          <span class="step-item__text">{{ describeStep(step) }}</span>
          <template v-if="step.kind === 'text'">
            <input
              v-model="step.text"
              class="hm-input step-item__input"
              type="text"
              placeholder="要输入的文字"
              :disabled="recording"
            />
          </template>
          <span class="step-item__delay">
            <input
              v-model.number="step.delayMs"
              class="hm-input step-item__delay-input"
              type="number"
              min="0"
              max="60000"
              step="50"
              :disabled="recording"
            />
            <span class="hm-dim">ms</span>
          </span>
          <button class="hm-icon-btn step-item__btn" type="button" title="上移" :disabled="recording || index === 0" @click="moveStep(index, -1)">
            ↑
          </button>
          <button
            class="hm-icon-btn step-item__btn"
            type="button"
            title="下移"
            :disabled="recording || index === steps.length - 1"
            @click="moveStep(index, 1)"
          >
            ↓
          </button>
          <button class="hm-icon-btn step-item__btn step-item__btn--del" type="button" title="删除这一步" :disabled="recording" @click="removeStep(index)">
            ×
          </button>
        </div>
      </div>

      <div v-if="steps.length > 0" class="step-foot">
        <span class="hm-dim">共 {{ steps.length }} 步 · 总耗时约 {{ formatMs(totalDelay) }}</span>
      </div>
    </section>

    <!-- 已保存的宏 -->
    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">已保存的宏</span>
        <span class="set-group__note">{{ macros.length }} 个</span>
      </div>

      <div v-if="macros.length === 0" class="hm-empty">还没有保存过宏</div>

      <div v-for="macro in macros" :key="macro.id" class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">{{ macro.name }}</div>
          <div class="set-row__desc">
            {{ macro.steps.length }} 步 · 约 {{ formatMs(macro.steps.reduce((sum, step) => sum + (step.delayMs || 0), 0)) }} ·
            {{ new Date(macro.createdAt).toLocaleString("zh-CN", { hour12: false }) }}
          </div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--sm hm-btn--primary" type="button" :disabled="busy || recording" @click="playMacro(macro)">
            回放
          </button>
          <button class="hm-btn hm-btn--sm" type="button" :disabled="recording" @click="editMacro(macro)">编辑</button>
          <button class="hm-btn hm-btn--sm hm-btn--danger" type="button" :disabled="recording" @click="removeMacro(macro)">删除</button>
        </div>
      </div>
    </section>

    <transition name="fade">
      <div v-if="toast" class="panel-toast" :class="{ 'is-error': toastError }">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.rec-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  animation: rec-blink 0.9s ease-in-out infinite;
}
@keyframes rec-blink {
  50% {
    opacity: 0.25;
  }
}
.record-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--hm-border);
}
.record-bar__name {
  flex: 1;
  min-width: 200px;
  max-width: 340px;
  margin-left: 4px;
}
.step-list {
  max-height: 330px;
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.step-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 8px;
  font-size: 12.5px;
}
.step-item:hover {
  background: var(--hm-panel-soft);
}
.step-item__index {
  flex: none;
  width: 24px;
  color: var(--hm-text-dim);
  font-size: 11px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.step-item__badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: var(--hm-panel-soft);
  border: 1px solid var(--hm-border);
  color: var(--hm-text-soft);
  font-size: 11px;
}
.step-item__badge.is-key,
.step-item__badge.is-button {
  background: var(--hm-accent-soft);
  border-color: var(--hm-accent-border);
  color: var(--hm-accent);
}
.step-item__badge.is-wait {
  background: var(--hm-warn-soft);
  border-color: transparent;
  color: var(--hm-warn);
}
.step-item__text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.step-item__input {
  flex: none;
  width: 180px;
  height: 28px;
  font-size: 12px;
}
.step-item__delay {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
}
.step-item__delay-input {
  width: 74px;
  height: 28px;
  padding: 0 6px;
  font-size: 12px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.step-item__btn {
  flex: none;
  width: 26px;
  height: 26px;
  font-size: 13px;
  border-radius: 6px;
}
.step-item__btn--del:hover:not(:disabled) {
  background: var(--hm-danger-soft);
  color: var(--hm-danger);
}
.step-foot {
  padding: 8px 18px 12px;
  border-top: 1px solid var(--hm-border);
  font-size: 11.5px;
}
.panel-toast {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  z-index: 80;
  max-width: min(560px, 80vw);
  padding: 8px 16px;
  border-radius: 9px;
  background: rgb(16 24 40 / 0.88);
  color: #fff;
  font-size: 12.5px;
  text-align: center;
}
.panel-toast.is-error {
  background: rgb(217 45 32 / 0.92);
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
