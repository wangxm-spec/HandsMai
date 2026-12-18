<script setup lang="ts">
/**
 * **手势配置 → 默认手势**：系统内置手势的开关与阈值。
 *
 * 每一行对应引擎 `engine/gestures.ts` 里一个检测器：关掉之后该手势完全不参与判定；
 * 阈值改了立即生效（识别引擎每帧读最新配置，不需要重启）。
 * 滑块拖动用 350ms 防抖写盘，避免一边拖一边写文件。
 */
import { ref } from "vue";
import type { GestureEnabled, GestureThresholds } from "@/api/types";
import GestureDemo from "@/components/config/GestureDemo.vue";
import type { DemoKey } from "@/components/config/gestureDemo";
import { useAppStore } from "@/stores/app";
import { humanizeError } from "@/utils/tauri";

const store = useAppStore();
const toast = ref("");
/** 当前正在播放演示动画的手势（同一时间只播一个） */
const playingDemo = ref<DemoKey | null>(null);

function toggleDemo(key: DemoKey): void {
  playingDemo.value = playingDemo.value === key ? null : key;
}

interface GestureRow {
  key: keyof GestureEnabled;
  name: string;
  desc: string;
  badge: string;
}

const ROWS: GestureRow[] = [
  {
    key: "cursor",
    name: "食指指向 · 移动光标",
    desc: "掌心朝镜头只伸食指，指尖映射到屏幕光标；其余手型不乱触发。",
    badge: "鼠标",
  },
  {
    key: "leftClick",
    name: "拇指内扣压掌 · 左键单击",
    desc: "食指指向时拇指内扣压向掌心按一下：按下瞬间冻结光标，松开落点；连按两下 = 双击。",
    badge: "鼠标",
  },
  {
    key: "drag",
    name: "拇指按住 + 移动 · 左键拖拽",
    desc: "食指指向时拇指按住不放，移动超过一小段后光标跟随食指尖拖动，松开结束。",
    badge: "鼠标",
  },
  {
    key: "scroll",
    name: "双指滑动 · 滚轮",
    desc: "食指与中指伸直（掌心朝镜头），两指整体上下 / 左右移动手掌。",
    badge: "鼠标",
  },
  {
    key: "zoom",
    name: "攥拳 ↔ 张掌 · 缩放（Ctrl + 滚轮）",
    desc: "掌心朝镜头：攥拳后张开手掌 = 放大 10%；张开手掌后攥拳 = 缩小 10%。每次缩放后进入 2 秒等待区，期间手型变化不触发，准备好后再做下一个动作。",
    badge: "鼠标",
  },
  {
    key: "rightClick",
    name: "双指 + 拇指按 · 右键单击",
    desc: "食指与中指伸直，拇指内扣压掌按一下 = 右键（不按拇指时滑动才是滚轮）。",
    badge: "鼠标",
  },
  {
    key: "rightDrag",
    name: "双指 + 拇指按住移动 · 右键拖动",
    desc: "双指档拇指按住不放，移动超过一小段后按住右键拖动，松开结束。",
    badge: "鼠标",
  },
  {
    key: "voice",
    name: "小指靠嘴 · 语音输入（👍 发送 / 👎 丢弃）",
    desc: "手背朝镜头伸小指靠嘴开始聆听；手放下 = 结束识别；竖大拇指朝上发送、朝下取消。",
    badge: "语音",
  },
  {
    key: "shot",
    name: "反手双手食指取景 · 拇指快门（拍摄像头）",
    desc: "手背朝镜头双手各伸食指（拇指别伸出成 L），红框内实时预览摄像头画面；锁定后拇指按下 = 保存画面。",
    badge: "截图",
  },
  {
    key: "highlight",
    name: "一正一反 L 形 · 红框提示（不截图）",
    desc: "一正一反各比一个 L（拇指+食指 90°），四指尖框出红色矩形指出位置；稳住锁定、不截图，松手后红框保留约 2.5 秒让旁边的人看清。",
    badge: "提示",
  },
  {
    key: "shh",
    name: "食指放嘴边「嘘」 · 持续降低音量",
    desc: "食指伸直靠近嘴唇并保持，持续快速降低音量（需人脸模型）。",
    badge: "人脸互动",
  },
];

const DEFAULT_THRESHOLDS: GestureThresholds = {
  thumbPress: 0.62,
  scrollGain: 1,
  cursorSmooth: 0.45,
  lostCooldownMs: 300,
  zoomCooldownMs: 2000,
  voiceHoldMs: 220,
  frameHoldMs: 380,
  shhRatio: 0.62,
};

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
  }, 350);
}

function toggle(key: keyof GestureEnabled): void {
  if (!store.settings) return;
  store.settings.gestures.enabled[key] = !store.settings.gestures.enabled[key];
  saveNow();
}

function resetThresholds(): void {
  if (!store.settings) return;
  store.settings.gestures.thresholds = { ...DEFAULT_THRESHOLDS };
  store.settings.gestures.cursorMargin = 0.16;
  saveNow();
  flash("已恢复默认阈值");
}
</script>

<template>
  <div v-if="store.settings" class="default-gestures">
    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">手势开关</span>
      </div>
      <div v-for="row in ROWS" :key="row.key" class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">
            {{ row.name }}
            <span class="row-badge">{{ row.badge }}</span>
          </div>
          <div class="set-row__desc">{{ row.desc }}</div>
        </div>
        <div class="set-row__control">
          <button
            class="demo-btn"
            :class="{ 'is-playing': playingDemo === row.key }"
            type="button"
            :title="playingDemo === row.key ? '暂停演示' : '播放演示'"
            :aria-label="`${playingDemo === row.key ? '暂停' : '播放'}演示：${row.name}`"
            @click="toggleDemo(row.key)"
          >
            <GestureDemo :gesture="row.key" :playing="playingDemo === row.key" />
            <span class="demo-btn__icon">
              <svg
                v-if="playingDemo === row.key"
                width="10"
                height="10"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <rect x="5" y="4" width="5" height="16" rx="1.5" />
                <rect x="14" y="4" width="5" height="16" rx="1.5" />
              </svg>
              <svg
                v-else
                width="10"
                height="10"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path
                  d="M8 5.5v13a1 1 0 0 0 1.53.85l10-6.5a1 1 0 0 0 0-1.7l-10-6.5A1 1 0 0 0 8 5.5z"
                />
              </svg>
            </span>
          </button>
          <button
            class="hm-switch"
            type="button"
            role="switch"
            :aria-checked="store.settings.gestures.enabled[row.key]"
            :class="{ 'is-on': store.settings.gestures.enabled[row.key] }"
            @click="toggle(row.key)"
          />
        </div>
      </div>
    </section>

    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">灵敏度</span>
        <span class="set-group__note">改动即时生效</span>
      </div>

      <div class="set-sliders">
        <label class="slider-item">
          <div class="slider-item__top">
            <b>拇指按压阈值</b>
            <span class="slider-item__value">{{
              store.settings.gestures.thresholds.thumbPress.toFixed(2)
            }}</span>
          </div>
          <input
            v-model.number="store.settings.gestures.thresholds.thumbPress"
            type="range"
            min="0.4"
            max="0.9"
            step="0.01"
            @input="scheduleSave"
          />
          <span class="slider-item__hint"
            >拇指尖到掌心距离 / 手掌小于它算按下；越小越难按，越大越容易误按。</span
          >
        </label>

        <label class="slider-item">
          <div class="slider-item__top">
            <b>光标平滑</b>
            <span class="slider-item__value">{{
              store.settings.gestures.thresholds.cursorSmooth.toFixed(2)
            }}</span>
          </div>
          <input
            v-model.number="store.settings.gestures.thresholds.cursorSmooth"
            type="range"
            min="0.15"
            max="0.95"
            step="0.01"
            @input="scheduleSave"
          />
          <span class="slider-item__hint">越小越稳，越大越跟手。</span>
        </label>

        <label class="slider-item">
          <div class="slider-item__top">
            <b>边缘留白</b>
            <span class="slider-item__value">{{
              store.settings.gestures.cursorMargin.toFixed(2)
            }}</span>
          </div>
          <input
            v-model.number="store.settings.gestures.cursorMargin"
            type="range"
            min="0"
            max="0.3"
            step="0.01"
            @input="scheduleSave"
          />
          <span class="slider-item__hint">手够不到屏幕边缘时调大。</span>
        </label>

        <label class="slider-item">
          <div class="slider-item__top">
            <b>识别丢失冷却</b>
            <span class="slider-item__value"
              >{{ store.settings.gestures.thresholds.lostCooldownMs }} ms</span
            >
          </div>
          <input
            v-model.number="store.settings.gestures.thresholds.lostCooldownMs"
            type="range"
            min="80"
            max="1200"
            step="20"
            @input="scheduleSave"
          />
          <span class="slider-item__hint"
            >手势突然识别不到时冻结保持多久：期间光标 / 滚动 /
            取景框立即停住，重新识别到接着用，超时才退出。</span
          >
        </label>

        <label class="slider-item">
          <div class="slider-item__top">
            <b>滚动速度</b>
            <span class="slider-item__value"
              >{{ store.settings.gestures.thresholds.scrollGain.toFixed(1) }}×</span
            >
          </div>
          <input
            v-model.number="store.settings.gestures.thresholds.scrollGain"
            type="range"
            min="0.3"
            max="3"
            step="0.1"
            @input="scheduleSave"
          />
          <span class="slider-item__hint">滚轮倍率。</span>
        </label>

        <label class="slider-item">
          <div class="slider-item__top">
            <b>缩放等待区</b>
            <span class="slider-item__value"
              >{{ store.settings.gestures.thresholds.zoomCooldownMs }} ms</span
            >
          </div>
          <input
            v-model.number="store.settings.gestures.thresholds.zoomCooldownMs"
            type="range"
            min="2000"
            max="5000"
            step="100"
            @input="scheduleSave"
          />
          <span class="slider-item__hint"
            >每次缩放执行后等待多久再做下一个（默认 / 最少 2 秒）；等待期间手型变化只更新基线，不触发缩放。</span
          >
        </label>

        <label class="slider-item">
          <div class="slider-item__top">
            <b>语音激活延迟</b>
            <span class="slider-item__value"
              >{{ store.settings.gestures.thresholds.voiceHoldMs }} ms</span
            >
          </div>
          <input
            v-model.number="store.settings.gestures.thresholds.voiceHoldMs"
            type="range"
            min="80"
            max="900"
            step="20"
            @input="scheduleSave"
          />
          <span class="slider-item__hint">小指靠嘴多久开始录音。</span>
        </label>

        <label class="slider-item">
          <div class="slider-item__top">
            <b>取景锁定时间</b>
            <span class="slider-item__value"
              >{{ store.settings.gestures.thresholds.frameHoldMs }} ms</span
            >
          </div>
          <input
            v-model.number="store.settings.gestures.thresholds.frameHoldMs"
            type="range"
            min="150"
            max="1200"
            step="20"
            @input="scheduleSave"
          />
          <span class="slider-item__hint">双手食指稳定多久后锁定红框（锁定后拇指按 = 快门）。</span>
        </label>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">恢复默认阈值</div>
          <div class="set-row__desc">重置全部滑块</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn" type="button" @click="resetThresholds">恢复默认</button>
        </div>
      </div>
    </section>

    <transition name="fade">
      <div v-if="toast" class="panel-toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.demo-btn {
  position: relative;
  flex: none;
  width: 106px;
  height: 62px;
  padding: 0;
  border: 1px solid var(--hm-border);
  border-radius: 10px;
  background: var(--hm-panel-soft);
  overflow: hidden;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}
.demo-btn:hover {
  border-color: var(--hm-accent-border);
}
.demo-btn.is-playing {
  border-color: var(--hm-accent);
  box-shadow: 0 0 0 2px var(--hm-accent-soft);
}
.demo-btn__icon {
  position: absolute;
  right: 5px;
  bottom: 5px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--hm-panel);
  border: 1px solid var(--hm-border);
  color: var(--hm-accent);
  box-shadow: var(--hm-shadow-sm);
  pointer-events: none;
  transition: opacity 0.15s ease;
}
.demo-btn.is-playing .demo-btn__icon {
  opacity: 0.78;
}
.demo-btn:hover .demo-btn__icon {
  opacity: 1;
}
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
