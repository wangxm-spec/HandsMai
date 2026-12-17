<script setup lang="ts">
/**
 * 动作编辑器（自定义手势 / 语音指令共用）。
 *
 * 绑定 `action` 对象，内部按 `type` 切出参数输入；类型切换时用 `defaultAction` 给默认值。
 * 快捷键输入用逗号分隔多个组合键（如 `Ctrl+C, Alt+Tab`）。
 */
import { computed, ref, watch } from "vue";
import type { Action, MacroDef } from "@/api/types";
import {
  ACTION_TYPES,
  MEDIA_KEYS,
  WINDOW_OPTIONS,
  defaultAction,
} from "@/utils/actionText";

const props = withDefaults(
  defineProps<{
    modelValue: Action;
    macros?: MacroDef[];
    compact?: boolean;
  }>(),
  { macros: () => [], compact: false },
);

const emit = defineEmits<{
  (event: "update:modelValue", value: Action): void;
}>();

const keysText = ref("");

watch(
  () => props.modelValue,
  (action) => {
    if (action.type === "keys") keysText.value = action.keys.join(", ");
  },
  { immediate: true, deep: true },
);

const current = computed(() => props.modelValue);

function onTypeChange(event: Event): void {
  const type = (event.target as HTMLSelectElement).value as Action["type"];
  emit("update:modelValue", defaultAction(type, props.modelValue));
}

function onKeysInput(): void {
  const keys = keysText.value
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  emit("update:modelValue", { type: "keys", keys });
}

function patchField(field: string, value: string | number): void {
  emit("update:modelValue", { ...(props.modelValue as object), [field]: value } as Action);
}
</script>

<template>
  <div class="action-editor" :class="{ 'is-compact': compact }">
    <select class="hm-select action-editor__type" :value="current.type" @change="onTypeChange">
      <option v-for="item in ACTION_TYPES" :key="item.value" :value="item.value">{{ item.label }}</option>
    </select>

    <template v-if="current.type === 'launch'">
      <input
        class="hm-input"
        :value="current.target"
        placeholder="例如 calc.exe、notepad.exe、https://github.com 或文件路径"
        @input="patchField('target', ($event.target as HTMLInputElement).value)"
      />
    </template>

    <template v-else-if="current.type === 'keys'">
      <input
        v-model="keysText"
        class="hm-input"
        placeholder="组合键用逗号分隔，例如 Ctrl+C, Alt+Tab, F5"
        @input="onKeysInput"
      />
    </template>

    <template v-else-if="current.type === 'media'">
      <select class="hm-select" :value="current.key" @change="patchField('key', ($event.target as HTMLSelectElement).value)">
        <option v-for="item in MEDIA_KEYS" :key="item.value" :value="item.value">{{ item.label }}</option>
      </select>
    </template>

    <template v-else-if="current.type === 'macro'">
      <select
        class="hm-select"
        :value="current.macroId"
        @change="patchField('macroId', ($event.target as HTMLSelectElement).value)"
      >
        <option value="">选择要回放的宏…</option>
        <option v-for="macro in macros" :key="macro.id" :value="macro.id">{{ macro.name }}</option>
      </select>
    </template>

    <template v-else-if="current.type === 'window'">
      <select
        class="hm-select"
        :value="current.window"
        @change="patchField('window', ($event.target as HTMLSelectElement).value)"
      >
        <option v-for="item in WINDOW_OPTIONS" :key="item.value" :value="item.value">{{ item.label }}</option>
      </select>
    </template>

    <template v-else-if="current.type === 'text'">
      <input
        class="hm-input"
        :value="current.text"
        placeholder="要逐字输入的文字"
        @input="patchField('text', ($event.target as HTMLInputElement).value)"
      />
    </template>

    <template v-else-if="current.type === 'wait'">
      <input
        class="hm-input action-editor__ms"
        type="number"
        min="50"
        max="10000"
        step="50"
        :value="current.ms"
        @input="patchField('ms', Number(($event.target as HTMLInputElement).value) || 0)"
      />
      <span class="hm-dim">毫秒</span>
    </template>

    <span v-else-if="current.type === 'shot'" class="hm-dim action-editor__note">
      立刻打开截图浮层（相当于按了一次截图）
    </span>
    <span v-else class="hm-dim action-editor__note">命中手势 / 指令时什么都不做，只记一条事件</span>
  </div>
</template>

<style scoped>
.action-editor {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.action-editor__type {
  flex: none;
  width: 178px;
}
.action-editor > .hm-input,
.action-editor > .hm-select:not(.action-editor__type) {
  flex: 1;
  min-width: 180px;
}
.action-editor__ms {
  flex: none !important;
  width: 96px;
  min-width: 0 !important;
}
.action-editor__note {
  font-size: 12px;
}
.action-editor.is-compact .action-editor__type {
  width: 150px;
}
</style>
