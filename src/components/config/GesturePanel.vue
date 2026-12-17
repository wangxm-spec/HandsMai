<script setup lang="ts">
/**
 * **手势配置**：四个子页签（默认手势 / 自定义手势 / 操作录制 / 语音指令）。
 *
 * 当前子页签写进 query（`?tab=gestures&sub=custom`），跟主菜单同一套口径：
 * 主窗 / 语音指令想跳到某个子页，只给路由就行。
 */
import { computed, type Component } from "vue";
import { useRoute, useRouter } from "vue-router";
import DefaultGestures from "@/components/config/DefaultGestures.vue";
import CustomGestures from "@/components/config/CustomGestures.vue";
import MacroPanel from "@/components/config/MacroPanel.vue";
import VoiceCommands from "@/components/config/VoiceCommands.vue";

type SubKey = "default" | "custom" | "macro" | "voice";

interface SubItem {
  key: SubKey;
  label: string;
  component: Component;
}

const SUBS: SubItem[] = [
  { key: "default", label: "默认手势", component: DefaultGestures },
  { key: "custom", label: "自定义手势", component: CustomGestures },
  { key: "macro", label: "操作录制", component: MacroPanel },
  { key: "voice", label: "语音指令", component: VoiceCommands },
];

const route = useRoute();
const router = useRouter();

const activeKey = computed<SubKey>(() => {
  const sub = typeof route.query.sub === "string" ? route.query.sub : "";
  return SUBS.some((item) => item.key === sub) ? (sub as SubKey) : "default";
});

const activeSub = computed(() => SUBS.find((item) => item.key === activeKey.value) ?? SUBS[0]);

function select(key: SubKey): void {
  void router.replace({ query: { ...route.query, tab: "gestures", sub: key } });
}
</script>

<template>
  <div class="gesture-panel">
    <div class="gesture-tabs">
      <div class="seg">
        <button
          v-for="item in SUBS"
          :key="item.key"
          type="button"
          :class="{ 'is-active': activeKey === item.key }"
          @click="select(item.key)"
        >
          {{ item.label }}
        </button>
      </div>
    </div>

    <component :is="activeSub.component" />
  </div>
</template>

<style scoped>
.gesture-tabs {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}
</style>
