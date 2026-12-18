<script setup lang="ts">
/**
 * **手势配置 → 语音指令**：说话内容命中关键词就执行对应动作。
 *
 * 路由规则（`engine/voiceRoute.ts`）：**指令优先**——识别文本先匹配这里启用的指令（关键词包含即命中，
 * 不论焦点在不在输入框都执行）；没命中再输入到当前焦点输入框；焦点不在输入框时兜底写剪贴板。
 * 语音激活本身（打电话手势 + 小指靠嘴）的灵敏度在「默认手势」里调。
 */
import { ref } from "vue";
import type { Action, VoiceCommand } from "@/api/types";
import { useAppStore } from "@/stores/app";
import { defaultAction, describeAction } from "@/utils/actionText";
import { humanizeError } from "@/utils/tauri";
import ActionEditor from "@/components/config/ActionEditor.vue";

const store = useAppStore();
const toast = ref("");
const keywordDraft = ref<Record<string, string>>({});

let saveTimer: number | null = null;

function flash(text: string): void {
  toast.value = text;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2400);
}

function saveNow(): void {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  void store.save().catch((error) => flash(humanizeError(error)));
}

function scheduleSave(): void {
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    void store.save().catch((error) => flash(humanizeError(error)));
  }, 400);
}

function addCommand(): void {
  if (!store.settings) return;
  const command: VoiceCommand = {
    id: `vc-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
    phrase: "新指令",
    keywords: [],
    action: defaultAction("launch"),
    enabled: true,
  };
  store.settings.voice.commands.push(command);
  keywordDraft.value[command.id] = "";
  saveNow();
}

function removeCommand(command: VoiceCommand): void {
  if (!store.settings) return;
  store.settings.voice.commands = store.settings.voice.commands.filter((item) => item.id !== command.id);
  saveNow();
}

function keywordsText(command: VoiceCommand): string {
  return keywordDraft.value[command.id] ?? command.keywords.join("，");
}

function onKeywordsInput(command: VoiceCommand, event: Event): void {
  const raw = (event.target as HTMLInputElement).value;
  keywordDraft.value[command.id] = raw;
  command.keywords = raw
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  scheduleSave();
}

function onActionUpdate(command: VoiceCommand, action: Action): void {
  command.action = action;
  saveNow();
}

function toggle(command: VoiceCommand): void {
  command.enabled = !command.enabled;
  saveNow();
}
</script>

<template>
  <div v-if="store.settings" class="voice-commands">
    <!-- 语音输入行为 -->
    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">语音输入行为</span>
        <span class="set-group__note">命中指令 → 执行指令；否则输入到焦点 / 剪贴板</span>
      </div>

      <div class="set-sliders">
        <label class="slider-item">
          <div class="slider-item__top">
            <b>靠嘴距离</b>
            <span class="slider-item__value">{{ store.settings.voice.nearMouthRatio.toFixed(2) }}</span>
          </div>
          <input
            v-model.number="store.settings.voice.nearMouthRatio"
            type="range"
            min="0.3"
            max="1.2"
            step="0.02"
            @input="scheduleSave"
          />
          <span class="slider-item__hint">小指尖与嘴唇的距离阈值，需人脸模型。</span>
        </label>

        <label class="slider-item">
          <div class="slider-item__top">
            <b>松开延迟</b>
            <span class="slider-item__value">{{ store.settings.voice.releaseDelayMs }} ms</span>
          </div>
          <input
            v-model.number="store.settings.voice.releaseDelayMs"
            type="range"
            min="0"
            max="1200"
            step="50"
            @input="scheduleSave"
          />
          <span class="slider-item__hint">小指离开后延迟多久停止录音。</span>
        </label>

        <label class="slider-item">
          <div class="slider-item__top">
            <b>激活保持</b>
            <span class="slider-item__value">{{ store.settings.voice.holdMs }} ms</span>
          </div>
          <input
            v-model.number="store.settings.voice.holdMs"
            type="range"
            min="80"
            max="900"
            step="20"
            @input="scheduleSave"
          />
          <span class="slider-item__hint">手势保持多久开始录音。</span>
        </label>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">非指令文字自动输入到焦点</div>
          <div class="set-row__desc">识别结果没命中下方任何指令、且焦点在输入框时，自动把文字打进去</div>
        </div>
        <div class="set-row__control">
          <button
            class="hm-switch"
            type="button"
            role="switch"
            :aria-checked="store.settings.voice.autoType"
            :class="{ 'is-on': store.settings.voice.autoType }"
            @click="store.settings.voice.autoType = !store.settings.voice.autoType; saveNow()"
          />
        </div>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">输入完成后按回车</div>
          <div class="set-row__desc">输入完成后发送回车</div>
        </div>
        <div class="set-row__control">
          <button
            class="hm-switch"
            type="button"
            role="switch"
            :aria-checked="store.settings.voice.enterAfterType"
            :class="{ 'is-on': store.settings.voice.enterAfterType }"
            @click="store.settings.voice.enterAfterType = !store.settings.voice.enterAfterType; saveNow()"
          />
        </div>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">没有输入焦点时写入剪贴板</div>
          <div class="set-row__desc">没命中指令、也没有输入焦点时，把文字复制到剪贴板</div>
        </div>
        <div class="set-row__control">
          <button
            class="hm-switch"
            type="button"
            role="switch"
            :aria-checked="store.settings.voice.copyWhenNoFocus"
            :class="{ 'is-on': store.settings.voice.copyWhenNoFocus }"
            @click="store.settings.voice.copyWhenNoFocus = !store.settings.voice.copyWhenNoFocus; saveNow()"
          />
        </div>
      </div>
    </section>

    <!-- 指令表 -->
    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">语音指令</span>
        <span class="set-group__note">{{ store.settings.voice.commands.length }} 条</span>
      </div>

      <div v-if="store.settings.voice.commands.length === 0" class="hm-empty">
        还没有语音指令
      </div>

      <div v-for="command in store.settings.voice.commands" :key="command.id" class="command-item">
        <div class="command-item__head">
          <button
            class="hm-switch"
            type="button"
            role="switch"
            :aria-checked="command.enabled"
            :class="{ 'is-on': command.enabled }"
            :title="command.enabled ? '已启用' : '已停用'"
            @click="toggle(command)"
          />
          <input v-model="command.phrase" class="hm-input command-item__phrase" type="text" maxlength="24" placeholder="展示名称" @input="scheduleSave" />
          <input
            class="hm-input command-item__keywords"
            type="text"
            placeholder="关键词，用逗号分隔"
            :value="keywordsText(command)"
            @input="onKeywordsInput(command, $event)"
          />
          <button class="hm-btn hm-btn--sm hm-btn--danger" type="button" @click="removeCommand(command)">删除</button>
        </div>
        <div class="command-item__body">
          <span class="command-item__hint">{{ describeAction(command.action, store.settings.macros) }}</span>
          <ActionEditor :model-value="command.action" :macros="store.settings.macros" compact @update:model-value="onActionUpdate(command, $event)" />
        </div>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">添加语音指令</div>
          <div class="set-row__desc">关键词包含即命中，多条命中时取更长的一条</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--primary" type="button" @click="addCommand">添加指令</button>
        </div>
      </div>
    </section>

    <transition name="fade">
      <div v-if="toast" class="panel-toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.command-item {
  padding: 12px 18px;
  border-bottom: 1px solid var(--hm-border);
}
.command-item__head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.command-item__phrase {
  flex: none;
  width: 190px;
}
.command-item__keywords {
  flex: 1;
  min-width: 0;
}
.command-item__body {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 9px;
  padding-left: 48px;
}
.command-item__hint {
  color: var(--hm-text-dim);
  font-size: 11.5px;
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
