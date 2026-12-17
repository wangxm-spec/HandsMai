<script setup lang="ts">
/**
 * **手势配置 → 自定义手势**：列表 + 录制动弹窗。
 *
 * 每条自定义手势存的是三遍录制样本（`customGestures[].samples`），
 * 识别由引擎 `CustomGestureMatcher` 实时做；这里只管增删改与开关。
 */
import { ref } from "vue";
import type { CustomGesture } from "@/api/types";
import { useAppStore } from "@/stores/app";
import { describeAction } from "@/utils/actionText";
import { humanizeError } from "@/utils/tauri";
import CustomGestureDialog from "@/components/config/CustomGestureDialog.vue";

const store = useAppStore();
const toast = ref("");
const dialogOpen = ref(false);
const editing = ref<CustomGesture | null>(null);

function flash(text: string): void {
  toast.value = text;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2400);
}

function openCreate(): void {
  editing.value = null;
  dialogOpen.value = true;
}

function openEdit(gesture: CustomGesture): void {
  editing.value = gesture;
  dialogOpen.value = true;
}

async function saveGesture(gesture: CustomGesture): Promise<void> {
  if (!store.settings) return;
  const list = store.settings.customGestures;
  const index = list.findIndex((item) => item.id === gesture.id);
  if (index >= 0) list.splice(index, 1, gesture);
  else list.push(gesture);
  try {
    await store.save();
    dialogOpen.value = false;
    flash(index >= 0 ? "已更新自定义手势" : "已添加自定义手势");
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function toggle(gesture: CustomGesture): Promise<void> {
  gesture.enabled = !gesture.enabled;
  try {
    await store.save();
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function remove(gesture: CustomGesture): Promise<void> {
  if (!store.settings) return;
  try {
    await store.mutate((draft) => {
      draft.customGestures = draft.customGestures.filter((item) => item.id !== gesture.id);
    });
    flash(`已删除「${gesture.name}」`);
  } catch (error) {
    flash(humanizeError(error));
  }
}

function takesText(gesture: CustomGesture): string {
  const takes = gesture.samples?.length ?? 0;
  const frames = gesture.kind === "sequence" ? (gesture.samples?.[0]?.length ?? 0) : 1;
  return `${takes} 遍 · ${gesture.kind === "sequence" ? `${frames} 帧` : "单帧"}`;
}
</script>

<template>
  <div v-if="store.settings" class="custom-gestures">
    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">我的自定义手势</span>
        <span class="set-group__note">{{ store.settings.customGestures.length }} 个</span>
      </div>

      <div v-if="store.settings.customGestures.length === 0" class="hm-empty">
        还没有自定义手势
      </div>

      <div v-for="gesture in store.settings.customGestures" :key="gesture.id" class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">
            {{ gesture.name }}
            <span class="row-badge">{{ gesture.kind === "pose" ? "单姿势" : "连续动作" }}</span>
            <span class="row-badge row-badge--dim">{{ takesText(gesture) }}</span>
          </div>
          <div class="set-row__desc">{{ describeAction(gesture.action, store.settings.macros) }}</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--sm" type="button" @click="openEdit(gesture)">重录 / 编辑</button>
          <button class="hm-btn hm-btn--sm hm-btn--danger" type="button" @click="remove(gesture)">删除</button>
          <button
            class="hm-switch"
            type="button"
            role="switch"
            :aria-checked="gesture.enabled"
            :class="{ 'is-on': gesture.enabled }"
            @click="toggle(gesture)"
          />
        </div>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">录制一个新手势</div>
          <div class="set-row__desc">选单姿势或连续动作，录三遍并绑定操作</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--primary" type="button" @click="openCreate">录制新手势</button>
        </div>
      </div>
    </section>

    <CustomGestureDialog
      v-if="dialogOpen"
      :gesture="editing"
      @close="dialogOpen = false"
      @save="saveGesture"
    />

    <transition name="fade">
      <div v-if="toast" class="panel-toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.row-badge {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--hm-panel-soft);
  border: 1px solid var(--hm-border);
  color: var(--hm-text-soft);
  font-size: 11px;
  font-weight: 500;
  vertical-align: 1px;
}
.row-badge--dim {
  color: var(--hm-text-dim);
}
.panel-toast {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  z-index: 80;
  padding: 8px 16px;
  border-radius: 9px;
  background: rgb(16 24 40 / 0.88);
  color: #fff;
  font-size: 12.5px;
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
