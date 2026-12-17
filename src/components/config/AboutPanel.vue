<script setup lang="ts">
/**
 * **关于作者**：作者、开源地址、版本与绿色版目录。
 */
import { computed, ref } from "vue";
import * as appApi from "@/api/app";
import { useAppStore } from "@/stores/app";
import { humanizeError } from "@/utils/tauri";

const store = useAppStore();
const toast = ref("");

const GITHUB = "https://github.com/wangxm-spec/HandsMai";

const info = computed(() => store.info);

function flash(text: string): void {
  toast.value = text;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2200);
}

async function openGithub(): Promise<void> {
  try {
    await appApi.runAction({ type: "launch", target: GITHUB });
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function openPath(path: string): Promise<void> {
  try {
    await appApi.reveal(path);
  } catch (error) {
    flash(humanizeError(error));
  }
}
</script>

<template>
  <div class="about-panel">
    <section class="about-hero">
      <div class="about-hero__logo">H</div>
      <div class="about-hero__text">
        <h2>HandsMai</h2>
        <p>手势与语音控制电脑</p>
        <div class="about-hero__tags">
          <span class="hm-badge hm-badge--accent">v{{ store.version }}</span>
          <span class="hm-badge">{{
            info?.platform === "macos" ? "macOS 应用包" : "Windows 绿色版"
          }}</span>
        </div>
      </div>
    </section>

    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">作者与开源</span>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">作者</div>
          <div class="set-row__desc">王小明</div>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">项目地址</div>
          <div class="set-row__desc mono">{{ GITHUB }}</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--soft" type="button" @click="openGithub">
            在浏览器打开
          </button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">版本</div>
          <div class="set-row__desc">
            {{ info?.name ?? "HandsMai" }} v{{ info?.version ?? store.version }}
          </div>
        </div>
      </div>
    </section>

    <section v-if="info" class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">程序目录</span>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">程序根目录</div>
          <div class="set-row__desc mono">{{ info.root }}</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--sm" type="button" @click="openPath(info.root)">打开</button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">模型目录</div>
          <div class="set-row__desc mono">{{ info.modelsDir }}</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--sm" type="button" @click="openPath(info.modelsDir)">
            打开
          </button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">截图暂存目录</div>
          <div class="set-row__desc mono">{{ info.shotsDir }}</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--sm" type="button" @click="openPath(info.shotsDir)">
            打开
          </button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">日志目录</div>
          <div class="set-row__desc mono">{{ info.logDir }}</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--sm" type="button" @click="openPath(info.logDir)">
            打开
          </button>
        </div>
      </div>
    </section>

    <transition name="fade">
      <div v-if="toast" class="panel-toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.about-hero {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 22px 20px;
  margin-bottom: 18px;
  border: 1px solid var(--hm-border);
  border-radius: var(--hm-radius);
  background: var(--hm-panel);
  box-shadow: var(--hm-shadow-sm);
}
.about-hero__logo {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  border-radius: 18px;
  background: linear-gradient(140deg, #4c86ff, #2f5bff);
  color: #fff;
  font-size: 30px;
  font-weight: 700;
  box-shadow: 0 12px 26px -12px rgb(47 91 255 / 0.7);
}
.about-hero__text h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 650;
}
.about-hero__text p {
  margin: 4px 0 10px;
  color: var(--hm-text-soft);
  font-size: 13px;
  line-height: 1.6;
}
.about-hero__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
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
