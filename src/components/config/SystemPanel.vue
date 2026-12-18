<script setup lang="ts">
/**
 * **系统配置**：开机启动、调试界面、主题、程序目录与退出。
 */
import { ref } from "vue";
import * as appApi from "@/api/app";
import { useAppStore } from "@/stores/app";
import { humanizeError } from "@/utils/tauri";

const store = useAppStore();
const toast = ref("");
const busy = ref(false);

function flash(text: string): void {
  toast.value = text;
  window.setTimeout(() => {
    if (toast.value === text) toast.value = "";
  }, 2200);
}

async function toggleAutostart(): Promise<void> {
  if (!store.settings || busy.value) return;
  busy.value = true;
  const want = !store.settings.system.autostart;
  try {
    await store.mutate((draft) => {
      draft.system.autostart = want;
    });
    flash(want ? "已开启开机启动" : "已关闭开机启动");
  } catch (error) {
    flash(humanizeError(error));
  } finally {
    busy.value = false;
  }
}

async function toggleDebugOnStart(): Promise<void> {
  if (!store.settings) return;
  try {
    await store.mutate((draft) => {
      draft.system.debugOnStart = !draft.system.debugOnStart;
    });
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function toggleHud(): Promise<void> {
  if (!store.settings) return;
  try {
    const next = !(store.settings.system.hud !== false);
    await store.mutate((draft) => {
      draft.system.hud = next;
    });
    flash(next ? "已开启语音 HUD 悬浮窗" : "已关闭语音 HUD 悬浮窗");
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function togglePrivacyBlank(): Promise<void> {
  if (!store.settings) return;
  try {
    const next = !(store.settings.system.privacyBlank !== false);
    await store.mutate((draft) => {
      draft.system.privacyBlank = next;
    });
    flash(next ? "已开启离开自动黑屏" : "已关闭离开自动黑屏");
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function setTheme(theme: "light" | "dark"): Promise<void> {
  if (!store.settings) return;
  try {
    await store.mutate((draft) => {
      draft.system.theme = theme;
    });
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function openDebug(): Promise<void> {
  try {
    await appApi.openWindow("debug");
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function reveal(path: string): Promise<void> {
  try {
    await appApi.reveal(path);
  } catch (error) {
    flash(humanizeError(error));
  }
}

async function quitApp(): Promise<void> {
  await appApi.quit();
}
</script>

<template>
  <div v-if="store.settings && store.info" class="system-panel">
    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">启动</span>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">开机启动</div>
          <div class="set-row__desc">
            {{
              store.info.platform === "macos" ? "登录 macOS 后自动启动" : "登录 Windows 后自动启动"
            }}
          </div>
        </div>
        <div class="set-row__control">
          <button
            class="hm-switch"
            type="button"
            role="switch"
            :aria-checked="store.settings.system.autostart"
            :class="{ 'is-on': store.settings.system.autostart }"
            :disabled="busy"
            @click="toggleAutostart"
          />
        </div>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">启动时打开调试界面</div>
          <div class="set-row__desc">启动后同时打开调试窗口</div>
        </div>
        <div class="set-row__control">
          <button
            class="hm-switch"
            type="button"
            role="switch"
            :aria-checked="store.settings.system.debugOnStart"
            :class="{ 'is-on': store.settings.system.debugOnStart }"
            @click="toggleDebugOnStart"
          />
        </div>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">语音 HUD 悬浮窗</div>
          <div class="set-row__desc">
            桌面右下角的语音输入悬浮层：语音识别圆环（蓄力 / 聆听 / 识别中 / 待确认）+ 波形 / 文字 / 👍👎 面板；只在语音输入时出现
          </div>
        </div>
        <div class="set-row__control">
          <button
            class="hm-switch"
            type="button"
            role="switch"
            :aria-checked="store.settings.system.hud !== false"
            :class="{ 'is-on': store.settings.system.hud !== false }"
            @click="toggleHud"
          />
        </div>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">离开自动黑屏</div>
          <div class="set-row__desc">
            人脸和手都检测不到满 3 秒 → 显示纯黑遮罩（需启用人脸关键点模型）；检测到人脸或手立即恢复。真正建立远程控制（RDP / ToDesk 会话进程 / 向日葵桌面会话）时自动关闭黑屏，常驻后台不算
          </div>
        </div>
        <div class="set-row__control">
          <button
            class="hm-switch"
            type="button"
            role="switch"
            :aria-checked="store.settings.system.privacyBlank !== false"
            :class="{ 'is-on': store.settings.system.privacyBlank !== false }"
            @click="togglePrivacyBlank"
          />
        </div>
      </div>

      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">界面主题</div>
          <div class="set-row__desc">所有窗口同步切换</div>
        </div>
        <div class="set-row__control">
          <div class="seg">
            <button
              type="button"
              :class="{ 'is-active': store.settings.system.theme !== 'dark' }"
              @click="setTheme('light')"
            >
              浅色
            </button>
            <button
              type="button"
              :class="{ 'is-active': store.settings.system.theme === 'dark' }"
              @click="setTheme('dark')"
            >
              深色
            </button>
          </div>
        </div>
      </div>
    </section>

    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">调试界面</span>
        <span class="set-group__note">实时画面与事件</span>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">打开 Debug 界面</div>
          <div class="set-row__desc">默认不接管真实鼠标键盘，可在调试窗内开启</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--soft" type="button" @click="openDebug">打开调试界面</button>
        </div>
      </div>
    </section>

    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">程序目录</span>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">程序根目录</div>
          <div class="set-row__desc mono">{{ store.info.root }}</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--sm" type="button" @click="reveal(store.info.root)">
            打开
          </button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">本地模型目录</div>
          <div class="set-row__desc mono">{{ store.info.modelsDir }}</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--sm" type="button" @click="reveal(store.info.modelsDir)">
            打开
          </button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">截图暂存目录</div>
          <div class="set-row__desc mono">{{ store.info.shotsDir }}</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--sm" type="button" @click="reveal(store.info.shotsDir)">
            打开
          </button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">日志目录</div>
          <div class="set-row__desc mono">{{ store.info.logDir }}</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--sm" type="button" @click="reveal(store.info.logDir)">
            打开
          </button>
        </div>
      </div>
    </section>

    <section class="set-group">
      <div class="set-group__head">
        <span class="set-group__title">程序</span>
        <span class="set-group__note">v{{ store.info.version }}</span>
      </div>
      <div class="set-row">
        <div class="set-row__label">
          <div class="set-row__name">退出 HandsMai</div>
          <div class="set-row__desc">关闭窗口仅最小化到托盘，在此或托盘菜单退出</div>
        </div>
        <div class="set-row__control">
          <button class="hm-btn hm-btn--danger" type="button" @click="quitApp">退出程序</button>
        </div>
      </div>
    </section>

    <transition name="fade">
      <div v-if="toast" class="panel-toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.panel-toast {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  z-index: 20;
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
