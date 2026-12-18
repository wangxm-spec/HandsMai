/**
 * **识别引擎运行时**（每个窗口一份单例）：摄像头 → MediaPipe → 手势 → 动作。
 *
 * ```text
 * 摄像头流 ──► 镜像画布 ──► HandLandmarker ──► HandFeatures ──┐
 *                       └──► FaceLandmarker ──► FaceAnchor ────┤
 *                                                              ▼
 *   DefaultGestureController（默认手势状态机）──► 光标 / 点击 / 拖拽 / 滚轮 / 语音 / 截图 / 取景框
 *   CustomGestureMatcher（自定义手势，三遍模板）──► 动作执行器
 *   FaceInteractionRunner（人脸互动，开放注册）──► 静音等
 * ```
 *
 * ## 为什么循环用 `setTimeout` 而不是 `requestAnimationFrame`
 * 主窗经常被最小化 / 藏到托盘，但识别必须继续。隐藏页面里 rAF 会完全停掉，
 * `setTimeout` 配合主窗的 `--disable-background-timer-throttling` 浏览器参数才能保持帧率
 * （见 `kernel/window.rs` 的 `open_main`）。
 *
 * ## 调试模式（Debug 窗口）
 * 运行时有一个 `controlEnabled` 开关：关掉时所有手势照常识别、日志照常打、预览照常画，
 * 但**不会真的移动鼠标 / 注入按键 / 开截图浮层** —— 调试窗默认就是关着的，避免误触。
 */

import { reactive } from "vue";
import { watch } from "vue";
import { emit, listen } from "@tauri-apps/api/event";
import * as inputApi from "@/api/input";
import * as shotApi from "@/api/shot";
import * as voiceApi from "@/api/voice";
import { remoteActive, runAction, saveDebugSnapshot } from "@/api/app";
import * as easterApi from "@/api/easter";
import type { CustomGesture, ModelView, ScreenRect, Settings } from "@/api/types";
import { useAppStore } from "@/stores/app";
import { humanizeError } from "@/utils/tauri";
import { openCamera, stopStream } from "@/engine/camera";
import { CustomGestureMatcher, SAMPLE_INTERVAL_MS } from "@/engine/custom";
import {
  FaceInteractionRunner,
  FaceTracker,
  registerBuiltinFaceInteractions,
  tipMouthRatio,
  type FaceAnchor,
} from "@/engine/face";
import { buildHandFeatures, type HandFeatures } from "@/engine/geometry";
import {
  DefaultGestureController,
  type CamRect,
  type GestureMode,
  type GestureStatus,
} from "@/engine/gestures";
import { HUD_EVENT, type HudPayload } from "@/engine/hud";
import { HandTracker } from "@/engine/hands";
import { routeVoiceText } from "@/engine/voiceRoute";

export type EnginePhase = "idle" | "loading" | "running" | "error" | "stopped";

export interface EngineEvent {
  id: number;
  at: number;
  kind: string;
  text: string;
}

/** 界面上要实时显示的状态 */
export const engineStatus = reactive({
  phase: "idle" as EnginePhase,
  error: "",
  fps: 0,
  handCount: 0,
  faceVisible: false,
  gestureMode: "idle" as GestureMode,
  gestureLabel: "",
  /** 主手的一句描述（食指指向 / 握拳…） */
  handText: "",
  gestureClassifier: "",
  voiceActive: false,
  pausedByGesture: false,
  controlEnabled: true,
});

/** 语音实时出字：逐句累积的识别文本（说话过程中实时更新） */
export const voiceTranscript = reactive({
  /** 当前这一段语音的累积文字（逐句拼接） */
  text: "",
  /** 是否在录音（识别）中 */
  listening: false,
  /** 是否在「待确认」状态（👍 发送 / 👎 丢弃） */
  pending: false,
});

/** 最近事件流（主窗 / 调试窗共用） */
export const engineEvents = reactive<EngineEvent[]>([]);

/** 手势测试：每帧主手的判定中间值（调试窗口「手势测试」卡片实时显示，用来定位识别不到 / 识别错） */
export interface HandDiagnostics {
  /** 画面里有几只手 */
  handCount: number;
  /** 主手真实左右手（无手为空串） */
  handedness: "Left" | "Right" | "";
  /** 主手掌心是否朝镜头（false = 手背朝镜头） */
  palmFacing: boolean;
  /** 主手五根手指伸直状态 */
  fingers: { thumb: boolean; index: boolean; middle: boolean; ring: boolean; pinky: boolean };
  /** 拇指-食指指尖距离 / 手掌尺寸（旧特征，保留诊断兼容） */
  pinchIndex: number;
  /** 拇指-中指指尖距离 / 手掌尺寸 */
  pinchMiddle: number;
  /** 五指开合度：拇指尖到其余四指指尖的平均距离 / 手掌尺寸（诊断用） */
  mouth: number;
  /** 严格「食指指向」判定（掌心朝镜头） */
  pointing: boolean;
  /** 食指单指姿势（不看掌心朝向） */
  indexPose: boolean;
  /** 拇指尖到掌心距离 / 手掌尺寸（< thumbPress 算内扣压掌） */
  thumbPalm: number;
  /** 拇指尖落进掌心的深度（0 = 指根连线，1 = 手腕） */
  thumbInPalm: number;
  /** 拇指尖沿指根连线的横向位置（0 = 食指根，1 = 小指根；负 = 还在食指一侧） */
  thumbAcross: number;
  /** 拇指指节弯曲角（2-3-4，度） */
  thumbIpAngle: number;
  /** 拇指 MCP → 指尖长度 / 手掌尺寸 */
  thumbLength: number;
  /** 拇指尖高出指根连线的距离 / 手掌尺寸（正 = 上方，负 = 下方） */
  thumbAbove: number;
  /** 其余四指蜷起的根数（0~4） */
  foldedCount: number;
  /** 竖大拇指 👍 / 朝下 👎 */
  thumbUp: boolean;
  thumbDown: boolean;
  /** 小指尖到嘴唇中心距离 / 手掌尺寸（无人脸时为 NaN） */
  tipMouthRatio: number;
  /** 当前命中的手势模式 */
  gestureMode: GestureMode;
  /** 当前手势中文标签 */
  gestureLabel: string;
}

export const engineHandDiagnostics = reactive<HandDiagnostics>({
  handCount: 0,
  handedness: "",
  palmFacing: false,
  fingers: { thumb: false, index: false, middle: false, ring: false, pinky: false },
  pinchIndex: 0,
  pinchMiddle: 0,
  mouth: 0,
  pointing: false,
  indexPose: false,
  thumbPalm: 0,
  thumbInPalm: 0,
  thumbAcross: 0,
  thumbIpAngle: 0,
  thumbLength: 0,
  thumbAbove: 0,
  foldedCount: 0,
  thumbUp: false,
  thumbDown: false,
  tipMouthRatio: Number.NaN,
  gestureMode: "idle",
  gestureLabel: "",
});

/** 调试动作快照：识别到动作时抓的一帧画面（存盘 + 内存缩略图） */
export interface ActionSnapshot {
  id: number;
  at: number;
  kind: string;
  label: string;
  /** 抓帧的 PNG data URL（调试窗口直接显示缩略图） */
  dataUrl: string;
  /** 落盘文件名（失败为空） */
  fileName: string;
}
export const engineSnapshots = reactive<ActionSnapshot[]>([]);

const SNAPSHOT_LIMIT = 60;
let snapshotSeq = 0;

const EVENT_LIMIT = 80;
let eventSeq = 0;

/** 语音待确认卡片停留多久没选就自动收起（不发送） */
const VOICE_PENDING_TIMEOUT_MS = 15000;
/** 离开自动黑屏：人脸和手都检测不到连续这么久（ms）后显示纯黑隐私遮罩 */
const PRIVACY_BLANK_DELAY_MS = 3000;

/** 手部骨架连线（MediaPipe 官方 21 点拓扑） */
const HAND_CONNECTIONS: [number, number][] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  [9, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  [13, 17],
  [17, 18],
  [18, 19],
  [19, 20],
  [0, 17],
];

interface PreviewBinding {
  canvas: HTMLCanvasElement;
  skeleton: boolean;
}

class EngineRuntime {
  private running = false;
  private starting = false;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private work: HTMLCanvasElement | null = null;
  private workCtx: CanvasRenderingContext2D | null = null;
  private hands: HandTracker | null = null;
  private face: FaceTracker | null = null;
  private controller: DefaultGestureController | null = null;
  private matcher = new CustomGestureMatcher();
  private faceRunner = new FaceInteractionRunner();
  private timer: number | null = null;
  private watchersAttached = false;
  private previews = new Set<PreviewBinding>();

  private lastFrameTs = 0;
  private frameTimes: number[] = [];
  private lastSampleAt = 0;
  private pauseActionsUntil = 0;
  /** 上一次真正发给系统的光标整数坐标（没变就不再调 IPC） */
  private sentCursor = { x: Number.NaN, y: Number.NaN };
  /** 人脸隔帧检测的计数与上一次结果 */
  private faceTick = 0;
  private lastAnchor: FaceAnchor | null = null;
  private voiceBusy = false;
  /** 聆听 / 识别中已经点过 👍：识别结果出来后直接发送，不再进待确认 */
  private voiceAutoConfirm = false;
  /** 已取消：忽略可能迟到的 final 尾巴句 */
  private voiceDiscard = false;
  /** 待确认卡片的超时收起定时器 */
  private voicePendingTimer: number | null = null;
  /** 语音部分结果事件的注销句柄 + 累积文本 */
  private unlistenVoicePartial: (() => void) | null = null;
  private voiceAccum = "";
  private aspect = 16 / 9;
  private loadedKey = "";
  /** 是否抓取动作快照（调试窗口开启；主窗正常使用不抓） */
  private snapshotEnabled = false;
  /** 同类动作快照节流：上次保存时间 */
  private lastSnapshotAt = new Map<string, number>();
  /** 反手取景摄像头预览节流：上次推送时间 */
  private lastCamPreviewAt = 0;
  /** 预览用的小画布（整幅画面压到 ≤480 宽再编码 JPEG，跨窗口推） */
  private previewCanvas: HTMLCanvasElement | null = null;
  /** 「嘘」持续降音量的定时器（手势保持期间周期性降音量） */
  private shhVolumeTimer: number | null = null;
  /** 语音已结束、识别结果还没回来（👍 / 👎 仍可确认 / 取消） */
  private voiceAwaiting = false;
  /** 语音 HUD 状态推送节流（~30fps） */
  private lastHudEmit = 0;
  private lastHudActive = false;
  private lastHudEnabled = true;
  /** 截图浮层是否开着（开着时语音 HUD 让位，别盖住浮层工具栏） */
  private overlayOpen = false;
  /** 离开自动黑屏：是否已显示黑屏遮罩 / 连续无人的起始时间 / 缺人脸模型的提示只打一次 */
  private privacyBlack = false;
  private privacyAbsentSince = 0;
  private privacyWarned = false;
  /** 远程控制检测（每秒查一次，异步结果）：远程在时不让黑屏盖住画面 */
  private remoteCheckedAt = 0;
  private remoteKnown = false;
  private remoteActive = false;
  private remoteCheckBusy = false;

  /* ───────────── 生命周期 ───────────── */

  private ensureController(): DefaultGestureController {
    if (!this.controller) {
      this.controller = new DefaultGestureController({
        onCursor: (x, y) => {
          if (!engineStatus.controlEnabled) return;
          const rx = Math.round(x);
          const ry = Math.round(y);
          if (rx === this.sentCursor.x && ry === this.sentCursor.y) return;
          this.sentCursor = { x: rx, y: ry };
          void inputApi
            .inputMove(rx, ry)
            .catch((err) => this.logThrottled("error", `移动鼠标失败：${humanizeError(err)}`));
        },
        onButton: (button, action) => {
          if (!engineStatus.controlEnabled) return;
          if (action === "down") {
            this.saveActionSnapshot("click", `${button === "left" ? "左键" : "右键"}按下`);
          }
          void inputApi
            .inputButton(button, action)
            .catch((err) => this.logThrottled("error", humanizeError(err)));
        },
        onScroll: (dx, dy) => {
          if (!engineStatus.controlEnabled) return;
          this.saveActionSnapshot("scroll", `滚轮 ${dy > 0 ? "上" : "下"} ${dx > 0 ? "右" : "左"}`);
          void inputApi
            .inputScroll(dx, dy)
            .catch((err) => this.logThrottled("error", humanizeError(err)));
        },
        onZoom: (dy) => {
          if (!engineStatus.controlEnabled) return;
          this.saveActionSnapshot("zoom", `缩放 ${dy > 0 ? "放大" : "缩小"}`);
          void inputApi
            .inputZoom(dy)
            .catch((err) => this.logThrottled("error", `缩放失败：${humanizeError(err)}`));
        },
        onVoiceStart: () => {
          this.onVoiceStart();
        },
        onVoiceStop: () => {
          this.onVoiceStop();
        },
        onVoiceConfirm: () => {
          this.handleVoiceConfirm();
        },
        onVoiceCancel: () => {
          this.handleVoiceCancel();
        },
        onFrameUpdate: (rect, mode, locked) => {
          if (!engineStatus.controlEnabled) return;
          void shotApi.shotFrameUpdate(rect, mode, locked).catch(() => undefined);
        },
        onFrameHide: () => {
          if (!engineStatus.controlEnabled) return;
          void shotApi.shotFrameHide().catch(() => undefined);
        },
        // 反手取景：把整幅摄像头画面推给取景框窗口，框内按 camRect 裁剪显示（框动不重裁、不清空）
        onCameraPreview: (camRect) => {
          if (!engineStatus.controlEnabled) return;
          this.emitCamPreview(camRect);
        },
        onBackShot: (camRect, screenRect) => {
          this.onBackShot(camRect, screenRect);
        },
        onEasterEgg: (level) => {
          this.onEasterEgg(level);
        },
        onEvent: (kind, text) => this.pushEvent(kind, text),
        onStatus: (status) => this.applyStatus(status),
      });
    }
    return this.controller;
  }

  private applyStatus(status: GestureStatus): void {
    engineStatus.gestureMode = status.mode;
    engineStatus.gestureLabel = status.label;
    engineStatus.voiceActive = status.voiceActive;
    engineStatus.pausedByGesture = status.pausedByGesture;
  }

  /* ───────────── 语音 HUD 悬浮层（桌面右下角） ───────────── */

  /** 只有主窗负责驱动 HUD：调试窗也跑一份识别引擎，不推 HUD 免得两边打架 */
  private isMainWindow(): boolean {
    return useAppStore().windowLabel === "main";
  }

  /** 是否开启语音 HUD（系统配置 → 语音 HUD 悬浮窗；旧配置没有该字段时默认开启） */
  private hudEnabled(): boolean {
    return useAppStore().settings?.system.hud !== false;
  }

  /**
   * 组装并推送语音 HUD 状态（~30fps 节流；进入非活动状态只推一次，让 HUD 窗淡出隐藏）。
   * 只在语音相关时显示：小指靠嘴蓄力 / 聆听 / 识别中 / 待确认 / 文字停留。
   */
  private emitHud(now: number, settings: Settings): void {
    if (!this.isMainWindow()) return;
    const controller = this.controller;
    const enabled = settings.system.hud !== false;
    if (!controller) return;
    const progress = controller.hudProgress(now);
    const voiceArmed = progress.kind === "voice" && progress.progress > 0;
    const voiceActive =
      voiceTranscript.listening ||
      voiceTranscript.pending ||
      this.voiceAwaiting ||
      Boolean(voiceTranscript.text);
    const active =
      enabled && !this.overlayOpen && !this.privacyBlack && (voiceActive || voiceArmed);
    if (!active) {
      this.emitHudInactive(false);
      return;
    }
    const changed = !this.lastHudActive || this.lastHudEnabled !== enabled;
    if (!changed && now - this.lastHudEmit < 33) return;
    this.lastHudEmit = now;
    this.lastHudActive = true;
    this.lastHudEnabled = enabled;
    const progressKind: HudPayload["progressKind"] =
      progress.kind === "voice" || progress.kind === "decision" ? progress.kind : "";
    const payload: HudPayload = {
      enabled,
      active: true,
      progress: progress.progress,
      progressKind,
      voice: {
        listening: voiceTranscript.listening,
        pending: voiceTranscript.pending,
        awaiting: this.voiceAwaiting,
        text: voiceTranscript.text,
      },
    };
    void emit(HUD_EVENT, payload).catch(() => undefined);
  }

  /** 推一帧「非活动」状态让 HUD 淡出隐藏（状态没变时不重复推） */
  private emitHudInactive(force: boolean): void {
    if (!this.isMainWindow()) return;
    const enabled = this.hudEnabled();
    if (!force && !this.lastHudActive && this.lastHudEnabled === enabled) return;
    this.lastHudActive = false;
    this.lastHudEnabled = enabled;
    this.lastHudEmit = 0;
    const payload: HudPayload = {
      enabled,
      active: false,
      progress: 0,
      progressKind: "",
      voice: { listening: false, pending: false, awaiting: false, text: "" },
    };
    void emit(HUD_EVENT, payload).catch(() => undefined);
  }

  /**
   * 离开自动黑屏：摄像头画面里既没人脸也没手连续 3 秒 → 显示纯黑遮罩（复用黑屏窗，空文字 = 纯黑），
   * 检测到人脸或手立即隐藏。需要人脸模型（否则判断不了「人脸不存在」）；只在主窗驱动。
   * 每秒查一次是否处于远程会话 / 远程工具在运行，远程在时关闭并暂停黑屏，不挡远程操作。
   */
  private updatePrivacyAway(now: number, present: boolean, settings: Settings): void {
    if (!this.isMainWindow()) return;
    // 远程检测：刚启动先查一次，之后每 1 秒查一次
    if (this.remoteCheckedAt === 0 || now - this.remoteCheckedAt >= 1000) {
      this.remoteCheckedAt = now;
      if (!this.remoteCheckBusy) {
        this.remoteCheckBusy = true;
        void remoteActive()
          .then((active) => {
            this.remoteKnown = true;
            this.remoteActive = Boolean(active);
            if (this.remoteActive) {
              this.privacyAbsentSince = 0;
              if (this.privacyBlack) this.setPrivacyBlack(false);
            }
          })
          .catch(() => undefined)
          .finally(() => {
            this.remoteCheckBusy = false;
          });
      }
    }
    const enabled = settings.system.privacyBlank !== false;
    if (!enabled || !this.face) {
      if (enabled && !this.face && !this.privacyWarned) {
        this.privacyWarned = true;
        this.pushEvent("warn", "离开自动黑屏需要启用「人脸关键点」模型，当前未生效");
      }
      this.resetPrivacyAway();
      return;
    }
    // 远程控制中（RDP / ToDesk / 向日葵等）：不黑屏，计时归零
    if (this.remoteKnown && this.remoteActive) {
      this.privacyAbsentSince = 0;
      if (this.privacyBlack) this.setPrivacyBlack(false);
      return;
    }
    if (present) {
      this.privacyAbsentSince = 0;
      if (this.privacyBlack) this.setPrivacyBlack(false);
      return;
    }
    if (this.privacyBlack) return;
    if (this.privacyAbsentSince === 0) {
      this.privacyAbsentSince = now;
      return;
    }
    if (now - this.privacyAbsentSince < PRIVACY_BLANK_DELAY_MS) return;
    this.setPrivacyBlack(true);
  }

  private resetPrivacyAway(): void {
    this.privacyAbsentSince = 0;
    if (this.privacyBlack) this.setPrivacyBlack(false);
  }

  private setPrivacyBlack(active: boolean): void {
    if (this.privacyBlack === active) return;
    this.privacyBlack = active;
    if (active) {
      this.emitHudInactive(true);
      this.pushEvent("privacy", "连续 3 秒没有检测到人脸或手，开启黑屏遮罩");
      // 复用黑屏窗（text 为空 = 纯黑）；远程在时不黑屏，所以远程画面不受影响
      void easterApi.easterEggShow("").catch((err) => {
        this.privacyBlack = false;
        this.privacyAbsentSince = 0;
        this.pushEvent("error", `开启黑屏遮罩失败：${humanizeError(err)}`);
      });
    } else {
      this.pushEvent("privacy", "检测到人脸 / 手或远程控制，关闭黑屏遮罩");
      void easterApi.easterEggHide().catch((err) => {
        this.pushEvent("error", `关闭黑屏遮罩失败：${humanizeError(err)}`);
      });
    }
  }

  private pushEvent(kind: string, text: string): void {
    if (!text) return;
    engineEvents.unshift({ id: ++eventSeq, at: Date.now(), kind, text });
    if (engineEvents.length > EVENT_LIMIT) engineEvents.splice(EVENT_LIMIT);
  }

  private lastThrottle = new Map<string, number>();
  /** 同类失败日志 350ms 内只打一条（光标移动每帧都调，避免刷屏） */
  private logThrottled(kind: string, text: string): void {
    const now = performance.now();
    const last = this.lastThrottle.get(kind) ?? 0;
    if (now - last < 350) return;
    this.lastThrottle.set(kind, now);
    this.pushEvent(kind, text);
  }

  setControlEnabled(enabled: boolean): void {
    engineStatus.controlEnabled = enabled;
    if (!enabled && this.controller) this.controller.reset();
  }

  /** 开启 / 关闭动作快照抓取（调试窗口用；关闭时清空内存里的缩略图） */
  setSnapshotEnabled(enabled: boolean): void {
    this.snapshotEnabled = enabled;
    if (!enabled) {
      this.lastSnapshotAt.clear();
      engineSnapshots.splice(0);
    }
  }

  /** 手动抓一帧当前画面存为快照（手势测试卡片里「抓当前帧」按钮用），忽略节流 */
  snapshotNow(label: string): void {
    if (!this.work) return;
    let dataUrl = "";
    try {
      dataUrl = this.work.toDataURL("image/png");
    } catch {
      return;
    }
    const item: ActionSnapshot = {
      id: ++snapshotSeq,
      at: Date.now(),
      kind: "manual",
      label,
      dataUrl,
      fileName: "",
    };
    engineSnapshots.unshift(item);
    if (engineSnapshots.length > SNAPSHOT_LIMIT) engineSnapshots.splice(SNAPSHOT_LIMIT);
    void saveDebugSnapshot(dataUrl, label)
      .then((fileName) => {
        item.fileName = fileName;
      })
      .catch((err) => {
        this.pushEvent("warn", `快照保存失败：${humanizeError(err)}`);
      });
  }

  /** 识别到动作时抓一帧画面存盘（同 kind 800ms 内只存一张，避免缩放/滚动这类连续动作刷屏） */
  private saveActionSnapshot(kind: string, label: string): void {
    if (!this.snapshotEnabled || !this.work) return;
    const now = performance.now();
    const last = this.lastSnapshotAt.get(kind) ?? 0;
    if (now - last < 800) return;
    this.lastSnapshotAt.set(kind, now);

    let dataUrl = "";
    try {
      dataUrl = this.work.toDataURL("image/png");
    } catch {
      return; // 画布被污染 / 尺寸异常时放弃
    }
    const item: ActionSnapshot = {
      id: ++snapshotSeq,
      at: Date.now(),
      kind,
      label,
      dataUrl,
      fileName: "",
    };
    engineSnapshots.unshift(item);
    if (engineSnapshots.length > SNAPSHOT_LIMIT) engineSnapshots.splice(SNAPSHOT_LIMIT);

    void saveDebugSnapshot(dataUrl, label)
      .then((fileName) => {
        item.fileName = fileName;
      })
      .catch((err) => {
        this.pushEvent("warn", `快照保存失败：${humanizeError(err)}`);
      });
  }

  /** 设置变更后：模型 / 相机相关需要重启；自定义手势只重载模板 */
  private attachWatchers(): void {
    if (this.watchersAttached) return;
    this.watchersAttached = true;
    const store = useAppStore();
    watch(
      () => [
        store.settings?.models.hand,
        store.settings?.models.gesture,
        store.settings?.models.face,
        store.settings?.hardware.cameraId,
        store.settings?.hardware.width,
        store.settings?.hardware.height,
        store.settings?.hardware.fps,
      ],
      () => {
        if (this.running) void this.restart();
      },
    );
    watch(
      () => store.settings?.customGestures,
      (list) => {
        if (list) this.matcher.setGestures(list as CustomGesture[]);
      },
      { deep: true },
    );
    watch(
      () => store.suspended,
      (suspended) => {
        if (suspended && this.controller) this.controller.reset();
      },
    );
    // 截图浮层开 / 关：开着时语音 HUD 先藏起来，别盖住浮层工具栏
    void listen<boolean>("hm://shot-overlay", (event) => {
      this.overlayOpen = Boolean(event.payload);
      if (this.overlayOpen) this.emitHudInactive(true);
    }).catch(() => undefined);
  }

  private activeModel(kind: ModelView["kind"]): ModelView | null {
    const store = useAppStore();
    return store.models.find((item) => item.kind === kind && item.active && item.installed) ?? null;
  }

  /** 订阅语音部分结果事件（只订一次），逐句累积到 `voiceTranscript` */
  private ensureVoicePartialListener(): void {
    if (this.unlistenVoicePartial) return;
    void listen<{ text: string; final: boolean }>("hm://voice-partial", (event) => {
      const { text, final } = event.payload ?? { text: "", final: false };
      // 空文本的非结束事件直接忽略；空的 final 是 Rust 补的「整段结束但没有文字」标记
      if (!text && !final) return;
      // 已经不在本次语音流程里（上一段迟到的 final）：忽略，别把新会话的状态清掉
      if (
        final &&
        !this.voiceBusy &&
        !this.voiceAwaiting &&
        !voiceTranscript.listening &&
        !voiceTranscript.pending
      ) {
        return;
      }
      if (text) {
        // 逐句累积：直接拼（识别器按句给，通常不带标点）
        if (this.voiceAccum) this.voiceAccum += text;
        else this.voiceAccum = text;
        voiceTranscript.text = this.voiceAccum;
        this.pushEvent("voice", final ? `识别：${text}` : `…${text}`);
      }
      if (!final) return;
      // 尾巴句到了 = 整段结束：已取消就丢弃；没识别到文字直接取消；已点过 👍 就直接发送；否则进待确认（等 👍 / 👎）
      this.voiceBusy = false;
      voiceTranscript.listening = false;
      this.voiceAwaiting = false;
      this.controller?.setVoiceAwaiting(false);
      if (this.voiceDiscard) {
        this.voiceDiscard = false;
        this.voiceAccum = "";
        voiceTranscript.text = "";
        return;
      }
      if (!this.voiceAccum) {
        // 没有语音文字 → 直接取消这一次语音，不弹待确认、不等 👍 / 👎
        this.voiceAutoConfirm = false;
        this.clearVoicePendingTimer();
        voiceTranscript.pending = false;
        voiceTranscript.text = "";
        this.controller?.setVoicePending(false);
        this.pushEvent("voice", "没有识别到文字，已取消本次语音");
        return;
      }
      if (this.voiceAutoConfirm) {
        this.voiceAutoConfirm = false;
        this.pushEvent("voice", "已确认，自动发送");
        this.sendVoiceText();
      } else {
        voiceTranscript.pending = true;
        this.controller?.setVoicePending(true);
        this.startVoicePendingTimer();
        this.pushEvent("voice", `识别：${this.voiceAccum}（👍 发送 / 👎 丢弃）`);
      }
    })
      .then((unlisten) => {
        this.unlistenVoicePartial = unlisten;
      })
      .catch(() => undefined);
  }

  /** 启动识别（已启动时忽略；`restart` 先停再起） */
  async start(): Promise<void> {
    if (this.running || this.starting) return;
    this.starting = true;
    engineStatus.phase = "loading";
    engineStatus.error = "";
    try {
      const store = useAppStore();
      await store.ensureBootstrapped();
      this.attachWatchers();
      const settings = store.settings;
      if (!settings) throw new Error("配置还没加载出来");
      registerBuiltinFaceInteractions();

      const handModel = this.activeModel("hand");
      if (!handModel) {
        throw new Error("还没有激活手部关键点模型，请到「模型配置 → 手势识别模型」里下载并启用");
      }
      const gestureModel = this.activeModel("gesture");
      const faceModel = this.activeModel("face");

      const tracker = await HandTracker.create({
        handModelUrl: handModel.fileUrl,
        gestureModelUrl: gestureModel?.fileUrl || undefined,
        numHands: 2,
      });
      this.hands = tracker;

      if (faceModel) {
        try {
          this.face = await FaceTracker.create(faceModel.fileUrl);
        } catch (error) {
          console.warn("[engine] 人脸模型加载失败，语音激活改用画面近似：", error);
          this.face = null;
          this.pushEvent(
            "warn",
            `人脸模型加载失败（语音激活改用画面近似）：${humanizeError(error)}`,
          );
        }
      } else {
        this.face = null;
      }

      const hardware = settings.hardware;
      // 识别推理只用 640 宽的工作画布：摄像头采集超过 1280 宽 / 60 帧对精度没帮助，
      // 只会多出成倍的采集带宽与每帧缩放拷贝开销，所以在这里统一封顶。
      const camW = Math.min(Math.max(hardware.width || 1280, 320), 1280);
      const camH = Math.max(
        240,
        Math.round((camW * (hardware.height || 720)) / Math.max(1, hardware.width || 1280)),
      );
      const camFps = Math.min(Math.max(hardware.fps || 24, 5), 60);
      this.stream = await openCamera({
        deviceId: hardware.cameraId || undefined,
        width: camW,
        height: camH,
        fps: camFps,
      });
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = this.stream;
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error("等待摄像头画面超时")), 6000);
        const done = () => {
          window.clearTimeout(timer);
          resolve();
        };
        video.onloadeddata = done;
        if (video.readyState >= 2) done();
      });
      await video.play();
      this.video = video;

      // 推理画布：宽度压到 640，够准也够快
      const vw = video.videoWidth || camW || 1280;
      const vh = video.videoHeight || camH || 720;
      const w = Math.min(640, vw);
      const h = Math.round((w * vh) / Math.max(1, vw));
      const work = document.createElement("canvas");
      work.width = w;
      work.height = h;
      this.work = work;
      this.workCtx = work.getContext("2d", { willReadFrequently: false });
      this.aspect = w / h;

      this.matcher.setGestures(settings.customGestures);
      this.ensureController();
      this.loadedKey = `${handModel.id}|${gestureModel?.id ?? ""}|${faceModel?.id ?? ""}|${hardware.cameraId}`;
      this.frameTimes = [];
      this.lastSampleAt = 0;
      this.pauseActionsUntil = 0;
      this.sentCursor = { x: Number.NaN, y: Number.NaN };
      this.faceTick = 0;
      this.lastAnchor = null;
      this.privacyAbsentSince = 0;
      this.privacyWarned = false;
      this.remoteCheckedAt = 0;
      this.remoteKnown = false;
      this.remoteActive = false;
      this.running = true;
      engineStatus.phase = "running";
      this.pushEvent("engine", `识别已启动：${handModel.title}${faceModel ? " + 人脸关键点" : ""}`);
      this.schedule(0);
    } catch (error) {
      engineStatus.phase = "error";
      engineStatus.error = humanizeError(error);
      this.pushEvent("error", engineStatus.error);
      this.resetPrivacyAway();
      this.cleanupMedia();
    } finally {
      this.starting = false;
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.stopShhVolume();
    this.controller?.reset();
    this.cleanupMedia();
    this.matcher.clearWindow();
    if (engineStatus.phase !== "error") engineStatus.phase = "stopped";
    engineStatus.fps = 0;
    engineStatus.handCount = 0;
    engineStatus.faceVisible = false;
    engineHandDiagnostics.handCount = 0;
    engineHandDiagnostics.handedness = "";
    engineHandDiagnostics.palmFacing = false;
    engineHandDiagnostics.fingers = { thumb: false, index: false, middle: false, ring: false, pinky: false };
    engineHandDiagnostics.pinchIndex = 0;
    engineHandDiagnostics.pinchMiddle = 0;
    engineHandDiagnostics.mouth = 0;
    engineHandDiagnostics.pointing = false;
    engineHandDiagnostics.indexPose = false;
    engineHandDiagnostics.thumbPalm = 0;
    engineHandDiagnostics.thumbInPalm = 0;
    engineHandDiagnostics.thumbAcross = 0;
    engineHandDiagnostics.thumbIpAngle = 0;
    engineHandDiagnostics.thumbLength = 0;
    engineHandDiagnostics.thumbAbove = 0;
    engineHandDiagnostics.foldedCount = 0;
    engineHandDiagnostics.thumbUp = false;
    engineHandDiagnostics.thumbDown = false;
    engineHandDiagnostics.tipMouthRatio = Number.NaN;
    engineHandDiagnostics.gestureMode = "idle";
    engineHandDiagnostics.gestureLabel = "";
    this.sentCursor = { x: Number.NaN, y: Number.NaN };
    this.faceTick = 0;
    this.lastAnchor = null;
    this.resetPrivacyAway();
    this.privacyWarned = false;
    this.remoteCheckedAt = 0;
    this.remoteKnown = false;
    this.remoteActive = false;
    // 语音：取消可能还在跑的流式识别，清空展示
    this.clearVoicePendingTimer();
    if (this.voiceBusy) {
      void voiceApi.voiceStreamCancel().catch(() => undefined);
    }
    this.voiceBusy = false;
    this.voiceAwaiting = false;
    this.voiceAutoConfirm = false;
    this.voiceDiscard = false;
    this.voiceAccum = "";
    voiceTranscript.text = "";
    voiceTranscript.listening = false;
    voiceTranscript.pending = false;
    this.emitHudInactive(true);
  }

  async restart(): Promise<void> {
    this.pushEvent("engine", "配置已变化，正在重启识别…");
    await this.stop();
    await this.start();
  }

  private cleanupMedia(): void {
    stopStream(this.stream);
    this.stream = null;
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
    try {
      this.hands?.close();
    } catch {
      /* 已关闭 */
    }
    this.hands = null;
    try {
      this.face?.close();
    } catch {
      /* 已关闭 */
    }
    this.face = null;
    this.work = null;
    this.workCtx = null;
  }

  /* ───────────── 主循环 ───────────── */

  private schedule(delay: number): void {
    if (!this.running) return;
    const store = useAppStore();
    // 识别循环上限 60 帧：再往上摄像头和推理都跟不上，空转只会更卡
    const fps = Math.min(60, Math.max(5, store.settings?.hardware.fps ?? 24));
    const interval = 1000 / fps;
    this.timer = window.setTimeout(
      () => {
        if (!this.running) return;
        const now = performance.now();
        // 掉帧后不连发：按实际节奏算下一次等待
        const elapsed = now - this.lastFrameTs;
        if (elapsed >= interval * 0.7) {
          this.lastFrameTs = now;
          try {
            this.processFrame(now);
          } catch (error) {
            this.logThrottled("error", `识别帧处理失败：${humanizeError(error)}`);
          }
        }
        this.schedule(Math.max(4, interval - (performance.now() - this.lastFrameTs)));
      },
      Math.max(0, delay),
    );
  }

  private processFrame(now: number): void {
    const video = this.video;
    const work = this.work;
    const workCtx = this.workCtx;
    if (!video || !work || !workCtx || !this.hands) return;
    if (video.readyState < 2 || video.videoWidth === 0) return;

    // 镜像绘制（照镜子的方向）
    workCtx.save();
    workCtx.translate(work.width, 0);
    workCtx.scale(-1, 1);
    workCtx.drawImage(video, 0, 0, work.width, work.height);
    workCtx.restore();

    const timestamp = performance.now();
    const detected = this.hands.detect(work, timestamp);
    // 人脸关键点只用来找嘴唇位置：每 3 帧检测一次，中间帧沿用上次结果（够 8~10fps 的嘴位）
    let anchor: FaceAnchor | null = null;
    if (this.face) {
      if (this.faceTick % 3 === 0) {
        this.lastAnchor = this.face.detect(work, timestamp, this.aspect);
      }
      this.faceTick += 1;
      anchor = this.lastAnchor;
    }
    const features = detected.hands
      .map((hand) => buildHandFeatures(hand, this.aspect))
      .sort((a, b) => b.score - a.score);

    // FPS（最近 1 秒的帧数）
    this.frameTimes.push(now);
    while (this.frameTimes.length > 0 && now - this.frameTimes[0] > 1000) this.frameTimes.shift();
    engineStatus.fps = this.frameTimes.length;
    engineStatus.handCount = features.length;
    engineStatus.faceVisible = Boolean(anchor);
    engineStatus.gestureClassifier = detected.gestureLabel
      ? `${detected.gestureLabel} ${(detected.gestureScore * 100).toFixed(0)}%`
      : "";

    this.drawPreviews(features, anchor);

    const store = useAppStore();
    const settings = store.settings;
    if (!settings) return;

    if (store.suspended) {
      this.resetPrivacyAway();
      if (engineStatus.gestureMode !== "idle" || engineStatus.gestureLabel) {
        this.controller?.reset();
        engineStatus.gestureLabel = "已暂停识别（主界面开关）";
      }
      this.emitHudInactive(false);
      return;
    }
    if (now < this.pauseActionsUntil) {
      this.resetPrivacyAway();
      engineStatus.gestureLabel = "截图浮层处理中…";
      this.emitHudInactive(false);
      return;
    }

    // 离开自动黑屏：人脸或手只要有一个存在就算有人在；两者都没有满 3 秒才黑屏
    this.updatePrivacyAway(now, features.length > 0 || Boolean(anchor), settings);

    // 默认手势状态机
    this.controller?.update({
      now,
      hands: features,
      face: anchor,
      aspect: this.aspect,
      gestures: settings.gestures,
      voice: settings.voice,
      screen: store.screen,
    });
    engineStatus.handText = features.length > 0 ? engineStatus.gestureLabel : "";

    // 手势测试诊断：把主手的判定中间值暴露给调试窗口，定位「识别不到 / 识别错」
    this.updateDiagnostics(features, anchor);

    // 语音 HUD：把聆听 / 识别中 / 待确认 / 蓄力保持进度推给桌面右下角的悬浮窗
    this.emitHud(now, settings);

    const primary = features[0] ?? null;
    const mode = engineStatus.gestureMode;
    const suppressed =
      mode === "voice" ||
      mode === "voice-pending" ||
      mode === "frame-arming" ||
      mode === "frame-locked";

    // 自定义手势（按采样间隔推进滑窗，减少无谓计算）
    if (primary && now - this.lastSampleAt >= SAMPLE_INTERVAL_MS) {
      this.lastSampleAt = now;
      if (!suppressed && !store.suspended) {
        this.matcher.pushWindowSample(primary.vector);
        const poseHit = this.matcher.matchPose(primary.vector, now);
        const seqHit = this.matcher.matchSequence(now);
        let hit = poseHit;
        if (seqHit && (!hit || seqHit.distance < hit.distance)) hit = seqHit;
        if (hit) this.fireCustomGesture(hit.gesture);
      } else {
        this.matcher.clearWindow();
      }
    }

    // 人脸互动（开放注册表；默认有 shh → 持续降低音量）
    if (anchor && settings.gestures.enabled.shh) {
      const fired = this.faceRunner.tick({ anchor, hands: features, aspect: this.aspect, now });
      this.faceRunner.sync(["shh"]);
      // 「嘘」是持续动作：手势保持期间周期性地降音量，手势移开即停
      const shhHolding = this.faceRunner.isActive("shh");
      if (shhHolding && engineStatus.controlEnabled) {
        this.ensureShhVolume();
      } else if (!shhHolding) {
        this.stopShhVolume();
      }
      for (const item of fired) {
        if (item.id === "shh") {
          if (engineStatus.controlEnabled) {
            this.pushEvent("face", "食指放嘴边「嘘」：降低音量…");
          } else {
            this.pushEvent("face", "（调试模式）识别到「嘘」手势");
          }
        } else {
          this.pushEvent("face", `触发人脸互动：${item.name}`);
        }
      }
    } else {
      this.stopShhVolume();
    }
  }

  /** 「嘘」手势保持期间：启动周期性降音量（每 220ms 降一档，连续快速下调） */
  private ensureShhVolume(): void {
    if (this.shhVolumeTimer !== null) return;
    const step = () => {
      void inputApi
        .inputMedia("volumedown")
        .catch((err) => this.pushEvent("error", `降低音量失败：${humanizeError(err)}`));
    };
    step();
    this.shhVolumeTimer = window.setInterval(step, 220);
  }

  /** 「嘘」手势移开 / 语音开关关掉：停下降音量 */
  private stopShhVolume(): void {
    if (this.shhVolumeTimer !== null) {
      window.clearInterval(this.shhVolumeTimer);
      this.shhVolumeTimer = null;
    }
  }

  /* ───────────── 各类动作回调 ───────────── */

  /** 回调里不直接 reset（正处在 controller.update 中途），下一拍再清 */
  private deferReset(): void {
    window.setTimeout(() => this.controller?.reset(), 0);
  }

  private clearVoicePendingTimer(): void {
    if (this.voicePendingTimer !== null) {
      window.clearTimeout(this.voicePendingTimer);
      this.voicePendingTimer = null;
    }
  }

  /** 待确认卡片停留 15 秒没选：不发送、自动收起（文字留在事件记录里） */
  private startVoicePendingTimer(): void {
    this.clearVoicePendingTimer();
    this.voicePendingTimer = window.setTimeout(() => {
      this.voicePendingTimer = null;
      if (!voiceTranscript.pending) return;
      const text = voiceTranscript.text;
      voiceTranscript.pending = false;
      voiceTranscript.text = "";
      this.voiceAwaiting = false;
      this.controller?.setVoiceAwaiting(false);
      this.controller?.setVoicePending(false);
      this.pushEvent("voice", `语音待确认超时，未发送：${text}`);
    }, VOICE_PENDING_TIMEOUT_MS);
  }

  private onVoiceStart(): void {
    const store = useAppStore();
    const settings = store.settings;
    if (!settings) return;
    if (!engineStatus.controlEnabled) {
      this.pushEvent("voice", "（调试模式）识别到语音激活手势，未真正录音");
      return;
    }
    if (this.voiceBusy) {
      // 上一段还在识别尾巴句：丢弃它，重新开始
      this.voiceDiscard = true;
      this.voiceBusy = false;
      void voiceApi.voiceStreamCancel().catch(() => undefined);
    }
    this.ensureVoicePartialListener();
    this.saveActionSnapshot("voice", "开始聆听");
    this.clearVoicePendingTimer();
    voiceTranscript.pending = false;
    this.voiceAwaiting = false;
    this.controller?.setVoiceAwaiting(false);
    this.controller?.setVoicePending(false);
    this.voiceBusy = true;
    this.voiceAutoConfirm = false;
    this.voiceDiscard = false;
    this.voiceAccum = "";
    voiceTranscript.text = "";
    voiceTranscript.listening = true;
    void voiceApi
      .voiceStreamStart(settings.hardware.micName || undefined, settings.hardware.micGain)
      .then(() => this.pushEvent("voice", "开始聆听（👍 发送 / 👎 取消 / 放下手结束）…"))
      .catch((error) => {
        this.voiceBusy = false;
        this.voiceAwaiting = false;
        this.controller?.setVoiceAwaiting(false);
        this.controller?.setVoicePending(false);
        voiceTranscript.pending = false;
        voiceTranscript.listening = false;
        this.pushEvent("error", `无法开始录音：${humanizeError(error)}`);
      });
  }

  /** 手放下：正常结束聆听去识别（不是取消）；识别完进待确认等 👍 / 👎 */
  private onVoiceStop(): void {
    if (!engineStatus.controlEnabled) {
      this.pushEvent("voice", "（调试模式）语音激活结束");
      return;
    }
    if (!voiceTranscript.listening) return;
    voiceTranscript.listening = false;
    // 手放下到识别结果回来之间：👍 / 👎 仍然可以确认 / 取消
    this.voiceAwaiting = true;
    this.controller?.setVoiceAwaiting(true);
    // 停止流式识别：Rust 会 flush 尾巴句并补一个 final 结束事件（没识别到文字时直接取消）
    void voiceApi.voiceStreamStop().catch((error) => {
      this.voiceBusy = false;
      this.voiceAwaiting = false;
      this.controller?.setVoiceAwaiting(false);
      this.controller?.setVoicePending(false);
      voiceTranscript.pending = false;
      voiceTranscript.listening = false;
      this.pushEvent("error", `结束识别失败：${humanizeError(error)}`);
    });
  }

  /** 👍：待确认就直接发送；还在聆听 / 识别中就标记「识别完自动发送」 */
  private handleVoiceConfirm(): void {
    if (!engineStatus.controlEnabled) {
      this.pushEvent("voice", "（调试模式）确认语音");
      return;
    }
    if (voiceTranscript.pending) {
      this.sendVoiceText();
      return;
    }
    // 已经点过 👍（识别中 / 等待尾巴句）：不要因为一直举着大拇指而重复确认
    if (this.voiceAutoConfirm) return;
    this.voiceAutoConfirm = true;
    if (voiceTranscript.listening) {
      this.pushEvent("voice", "已确认：结束聆听，识别完成后自动发送");
      this.onVoiceStop();
    } else if (this.voiceBusy) {
      this.pushEvent("voice", "已确认：识别完成后自动发送");
    }
  }

  /** 👎：待确认就丢弃；还在聆听 / 识别中直接取消并丢弃 */
  private handleVoiceCancel(): void {
    if (!engineStatus.controlEnabled) {
      this.pushEvent("voice", "（调试模式）取消语音");
      return;
    }
    this.clearVoicePendingTimer();
    this.voiceAutoConfirm = false;
    this.voiceAwaiting = false;
    this.controller?.setVoiceAwaiting(false);
    const wasPending = voiceTranscript.pending;
    voiceTranscript.pending = false;
    this.controller?.setVoicePending(false);
    this.voiceAccum = "";
    if (wasPending) {
      voiceTranscript.text = "";
      this.pushEvent("voice", "已丢弃这段语音");
      return;
    }
    // 已经取消过（还在等尾巴句 / 刚丢弃）：不要因为一直举着朝下拇指而重复取消
    if (this.voiceDiscard) return;
    this.voiceDiscard = true;
    this.voiceBusy = false;
    voiceTranscript.text = "";
    voiceTranscript.listening = false;
    void voiceApi.voiceStreamCancel().catch(() => undefined);
    this.pushEvent("voice", "已取消语音");
  }

  /** 发送当前识别文本：走现有路由（指令 → 焦点输入 → 剪贴板兜底） */
  private sendVoiceText(): void {
    const text = voiceTranscript.text;
    this.clearVoicePendingTimer();
    voiceTranscript.pending = false;
    this.voiceAwaiting = false;
    this.controller?.setVoiceAwaiting(false);
    this.controller?.setVoicePending(false);
    if (!text) return;
    const store = useAppStore();
    const settings = store.settings;
    if (!settings) return;
    void (async () => {
      try {
        const result = await routeVoiceText(text, settings.voice);
        if (result.message) this.pushEvent("voice", result.message);
      } catch (error) {
        this.pushEvent("error", `语音发送失败：${humanizeError(error)}`);
      } finally {
        // 一段语音流程结束，清空展示
        window.setTimeout(() => {
          if (voiceTranscript.text === text) voiceTranscript.text = "";
        }, 1200);
      }
    })();
  }

  /** 从识别工作画布（摄像头镜像画面）按归一化矩形裁出一块 PNG data URL，失败返回空串 */
  private cropCamRect(camRect: CamRect): string {
    const work = this.work;
    if (!work) return "";
    const x0 = Math.round(camRect.x0 * work.width);
    const y0 = Math.round(camRect.y0 * work.height);
    const x1 = Math.round(camRect.x1 * work.width);
    const y1 = Math.round(camRect.y1 * work.height);
    const w = x1 - x0;
    const h = y1 - y0;
    if (w < 8 || h < 8) return "";
    const clip = document.createElement("canvas");
    clip.width = w;
    clip.height = h;
    const ctx = clip.getContext("2d");
    if (!ctx) return "";
    ctx.drawImage(work, x0, y0, w, h, 0, 0, w, h);
    try {
      return clip.toDataURL("image/png");
    } catch {
      return "";
    }
  }

  /**
   * 反手取景预览：把**整幅**摄像头画面压成 JPEG 推给取景框窗口（节流 ~14fps），同时带上框在画面里的
   * 归一化矩形 `camRect`；页面用 overflow:hidden + 图片偏移把 camRect 那块裁进框里。
   * 框移动时只是移动裁剪窗口，不重新裁图、不清空旧帧 —— 不会再闪。
   */
  private emitCamPreview(camRect: CamRect): void {
    const now = performance.now();
    if (now - this.lastCamPreviewAt < 70) return;
    this.lastCamPreviewAt = now;
    const work = this.work;
    if (!work) return;
    const w = Math.min(480, work.width);
    const h = Math.max(1, Math.round((w * work.height) / Math.max(1, work.width)));
    if (!this.previewCanvas) this.previewCanvas = document.createElement("canvas");
    const canvas = this.previewCanvas;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(work, 0, 0, w, h);
    let dataUrl = "";
    try {
      dataUrl = canvas.toDataURL("image/jpeg", 0.72);
    } catch {
      return;
    }
    void emit("hm://shot-cam-preview", { dataUrl, camRect }).catch(() => undefined);
  }

  private onBackShot(camRect: CamRect, screenRect: ScreenRect): void {
    if (!engineStatus.controlEnabled) {
      this.pushEvent(
        "shot",
        `（调试模式）反手取景拍摄像头 ${screenRect.w}×${screenRect.h}，未真正截图`,
      );
      return;
    }
    this.saveActionSnapshot("shot", `反手取景 ${screenRect.w}×${screenRect.h}`);
    // 不清 controller：它自带 shotLocked，双手还保持食指姿势时不会立刻重新起框
    this.pauseActionsUntil = performance.now() + 600;
    // 从摄像头画面裁出两食指之间的矩形保存（框已由手势层藏起）
    const dataUrl = this.cropCamRect(camRect);
    if (!dataUrl) {
      this.pushEvent("error", "保存截图失败：裁出的区域太小");
      return;
    }
    void shotApi
      .shotSaveCam(dataUrl)
      .then(() => this.pushEvent("shot", `截图已保存（摄像头画面 ${screenRect.w}×${screenRect.h}）`))
      .catch((error) => this.pushEvent("error", `保存截图失败：${humanizeError(error)}`));
  }

  private onEasterEgg(level: 1 | 2 | null): void {
    // 隐藏彩蛋：竖中指 → 全屏黑屏。不受「调试模式」开关影响（彩蛋本身要能看效果），
    // 但暂停识别 / 停止引擎时手势层会回调 null 结束，这里保证不会黑屏残留。
    if (level === null) {
      void easterApi.easterEggHide().catch(() => undefined);
      return;
    }
    const text = level === 2 ? "你还骂人！" : "不许骂人！";
    this.pushEvent("easter", text);
    void easterApi.easterEggShow(text).catch((error) =>
      this.pushEvent("error", `彩蛋失败：${humanizeError(error)}`),
    );
  }

  private fireCustomGesture(gesture: CustomGesture): void {
    this.pushEvent("custom", `自定义手势「${gesture.name}」命中`);
    this.saveActionSnapshot("custom", `自定义手势「${gesture.name}」`);
    if (!engineStatus.controlEnabled) {
      this.pushEvent("custom", "（调试模式）不执行动作");
      return;
    }
    void (async () => {
      try {
        const message = await runAction(gesture.action);
        if (message) this.pushEvent("custom", message);
        if (gesture.action.type === "shot") {
          this.pauseActionsUntil = performance.now() + 2600;
          this.deferReset();
        }
      } catch (error) {
        this.pushEvent("error", `自定义手势动作失败：${humanizeError(error)}`);
      }
    })();
  }

  /* ───────────── 预览绘制 ───────────── */

  /** 把主手这一帧的判定中间值写进 `engineHandDiagnostics`（调试窗口「手势测试」卡片实时读） */
  private updateDiagnostics(features: HandFeatures[], anchor: FaceAnchor | null): void {
    const primary = features[0] ?? null;
    engineHandDiagnostics.handCount = features.length;
    engineHandDiagnostics.handedness = primary?.handedness ?? "";
    engineHandDiagnostics.palmFacing = primary?.palmFacing ?? false;
    engineHandDiagnostics.fingers = primary
      ? { ...primary.fingers }
      : { thumb: false, index: false, middle: false, ring: false, pinky: false };
    engineHandDiagnostics.pinchIndex = primary?.pinchIndex ?? 0;
    engineHandDiagnostics.pinchMiddle = primary?.pinchMiddle ?? 0;
    engineHandDiagnostics.mouth = primary?.mouth ?? 0;
    engineHandDiagnostics.pointing = primary?.pointing ?? false;
    engineHandDiagnostics.indexPose = primary?.indexPose ?? false;
    engineHandDiagnostics.thumbPalm = primary?.thumbPalm ?? 0;
    engineHandDiagnostics.thumbInPalm = primary?.thumbInPalm ?? 0;
    engineHandDiagnostics.thumbAcross = primary?.thumbAcross ?? 0;
    engineHandDiagnostics.thumbIpAngle = primary?.thumbIpAngle ?? 0;
    engineHandDiagnostics.thumbLength = primary?.thumbLength ?? 0;
    engineHandDiagnostics.thumbAbove = primary?.thumbAbove ?? 0;
    engineHandDiagnostics.foldedCount = primary?.foldedCount ?? 0;
    engineHandDiagnostics.thumbUp = primary?.thumbUp ?? false;
    engineHandDiagnostics.thumbDown = primary?.thumbDown ?? false;
    engineHandDiagnostics.tipMouthRatio =
      primary && anchor ? tipMouthRatio(primary, primary.pinkyTip, anchor, primary.aspect) : Number.NaN;
    engineHandDiagnostics.gestureMode = engineStatus.gestureMode;
    engineHandDiagnostics.gestureLabel = engineStatus.gestureLabel;
  }

  /** 把一块 canvas 绑成实时预览（骨架 + 嘴位），返回解绑函数 */
  bindPreview(canvas: HTMLCanvasElement, options: { skeleton?: boolean } = {}): () => void {
    const binding: PreviewBinding = { canvas, skeleton: options.skeleton ?? true };
    this.previews.add(binding);
    return () => {
      this.previews.delete(binding);
    };
  }

  private drawPreviews(features: HandFeatures[], anchor: FaceAnchor | null): void {
    const work = this.work;
    if (!work || this.previews.size === 0) return;
    // 主窗藏在托盘 / 被最小化时不画预览（识别照常跑）
    if (document.visibilityState !== "visible") return;
    for (const binding of this.previews) {
      const canvas = binding.canvas;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      if (canvas.width !== work.width || canvas.height !== work.height) {
        canvas.width = work.width;
        canvas.height = work.height;
      }
      ctx.drawImage(work, 0, 0);
      const scaleX = canvas.width;
      const scaleY = canvas.height;
      for (const hand of features) {
        const color = hand.handedness === "Left" ? "#38bdf8" : "#a78bfa";
        if (binding.skeleton) {
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(2, canvas.width / 320);
          ctx.lineCap = "round";
          for (const [a, b] of HAND_CONNECTIONS) {
            const p1 = hand.landmarks[a];
            const p2 = hand.landmarks[b];
            ctx.beginPath();
            ctx.moveTo(p1.x * scaleX, p1.y * scaleY);
            ctx.lineTo(p2.x * scaleX, p2.y * scaleY);
            ctx.stroke();
          }
          for (let i = 0; i < hand.landmarks.length; i += 1) {
            const point = hand.landmarks[i];
            const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
            ctx.fillStyle = isTip ? "#f97316" : "#ffffff";
            ctx.beginPath();
            ctx.arc(point.x * scaleX, point.y * scaleY, isTip ? 5 : 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      if (anchor) {
        // 嘴巴：描出两嘴角到中心的连线 + 嘴心圆点
        ctx.strokeStyle = "#f43f5e";
        ctx.lineWidth = Math.max(2, canvas.width / 300);
        ctx.beginPath();
        ctx.moveTo(anchor.mouthLeft.x * scaleX, anchor.mouthLeft.y * scaleY);
        ctx.lineTo(anchor.mouthRight.x * scaleX, anchor.mouthRight.y * scaleY);
        ctx.stroke();
        ctx.fillStyle = "#f43f5e";
        ctx.beginPath();
        ctx.arc(anchor.mouthCenter.x * scaleX, anchor.mouthCenter.y * scaleY, 6, 0, Math.PI * 2);
        ctx.fill();
      }
      // 右下角小字：FPS / 手数
      ctx.font = `${Math.max(12, canvas.width / 44)}px "Microsoft YaHei UI", sans-serif`;
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      const label = `${engineStatus.fps} FPS · ${features.length} 手${anchor ? " · 有脸" : ""}`;
      const textWidth = ctx.measureText(label).width;
      ctx.fillRect(canvas.width - textWidth - 18, canvas.height - 30, textWidth + 14, 24);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(label, canvas.width - textWidth - 11, canvas.height - 12);
    }
  }

  /* ───────────── 其它 ───────────── */

  /** 已加载模型 / 相机签名（调试窗显示用） */
  loadedSignature(): string {
    return this.loadedKey;
  }

  isRunning(): boolean {
    return this.running;
  }

  /** 取当前运行中的设置（供页面显示） */
  settingsSnapshot(): Settings | null {
    return useAppStore().settings;
  }
}

/** 全局单例（每个窗口的 JS 上下文各一份） */
export const runtime = new EngineRuntime();
