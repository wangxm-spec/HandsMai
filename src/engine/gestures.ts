/**
 * **默认手势状态机（档位体系）**：每帧吃进手部特征 + 人脸锚点，吐出一串语义回调。
 *
 * 核心分工：**食指只管指、拇指只管按、手指数只管换挡**。
 *
 * | 档位 / 场景 | 手型 | 拇指 | 动作 |
 * | --- | --- | --- | --- |
 * | 光标档 | 1 指（掌心朝镜头） | 按 / 松开 | 食指映射光标；按下 = 左键 down（冻结光标），松开 = 左键 up（快按单击 / 连按双击），按住移动超过阈值 = 拖拽 |
 * | 双指档 | 2 指（掌心朝镜头，食指+中指） | 按 / 滑动 | 两指整体移动 = 滚轮；拇指按 = 右键（按住移动 = 右键拖拽） |
 * | 手掌缩放 | 握拳 ↔ 张掌（掌心朝镜头） | — | 攥拳 → 张掌 = 放大 10%；张掌 → 攥拳 = 缩小 10%（Ctrl + 滚轮一格）；每次触发后进入 2 秒等待区，期间手型变化只更新基线不触发 |
 * | 取景 · 拍摄像头 | 反手双手食指（手背朝镜头，拇指没伸出成 L） | 按 | 两食指尖为对角，框内实时预览摄像头画面；稳住 `frameHoldMs` 锁框，拇指按下 = 快门保存画面 |
 * | 红框提示（指给别人看） | 一正一反两只 L 形手（拇指 + 食指 90°，其余三指蜷起） | — | 四指尖外接矩形 = 红色提示框；稳住 `frameHoldMs` 锁框，**不截图**；松手 / 换手型后红框再保留 `HIGHLIGHT_LINGER_MS` 才收起 |
 * | 语音 | 反手 + 小指靠嘴 | 朝上 / 朝下 | 保持 `voiceHoldMs` 开始聆听；手放下 = 结束并识别（不是取消）；👍 发送、👎 取消（录音 / 识别 / 待确认全程可用） |
 * | 安全区 | 四指 / 三指 / 其他过渡手型 | — | 什么都不触发 |
 *
 * ## 防误触规则
 * - **先到档再动手**：光标档需保持 `POINTER_ENTER_MS`、双指档需保持 `TRACKPAD_ARM_MS` 才生效；
 *   取景框要稳定 `frameHoldMs` 才锁定；语音要小指靠嘴保持 `voiceHoldMs` 才开始。没到时间就换手型 = 作废。
 * - **识别丢失冷却**：正在用的手势（光标 / 双指滚轮 / 取景框）突然识别不到时，进入 `lostCooldownMs`（默认 300ms）
 *   的冷却保持：**动作立即停住**（光标不动、不滚动且清空滚轮余量、取景框定格不重绘、按住的键不弹起），
 *   冷却内重新识别到直接接着用（不闪、不重新起框 / 不重新进档）；超过冷却才退出档位 / 收起框 / 松开按键。
 * - **拇指按键必须先抬起过**：每只手第一次出现时如果拇指已经内扣，不算按下；必须先在「松开」态出现过一次
 *   才允许触发按下（防天生缩拇指的人一进光标档就点击）。
 * - **拇指按压口径**：`thumbPalm < thumbPress` + 拇指尖跨过食指根进入掌心（`thumbAcross > -0.2`）+
 *   `thumbInPalm > -0.1` + 指节弯折（`thumbIpAngle < 150°`）或压得很深（`thumbInPalm > 0.12`）。
 *   实测「食指指向」时拇指自然就扣在掌边（`thumbInPalm≈0.01`），不能再用 `thumbInPalm > 0.2` 当门槛；
 *   双指放松时拇指平搭在蜷起手指上（指节≈160°）也不算按下。
 * - **按下时食指不动**：左键 / 右键 / 快门都只量拇指（拇指尖到掌心距离 + 入掌深度 + 横跨位置 + 指节弯曲角），
 *   食指 / 双手食指尖的几何完全不受影响；按下瞬间冻结光标 / 锁死取景框。
 * - **换挡并行起档**：光标档 ↔ 双指档切换时新档位立刻开始计时，到时间直接换挡，不再先等完 `lostCooldownMs`；
 *   冻结期间仍处理拇指松开（不卡键），但不接受新的按下（手型已走样，防握拳误点）。
 * - **多手同框**：光标 / 双指档绑定进入档位的那只手（稳定 key），语音 / 👍👎 / 取景对任意一只手生效。
 * - **语音确认窗口**：聆听中、手放下到识别结果回来之间（`voiceAwaiting`）、待确认都响应 👍 / 👎；
 *   保持允许 `DECISION_GRACE_MS` 的短暂漏检；一段语音结束后小指必须先离开嘴边才能开始下一段。
 * - **手掌缩放先稳手型再触发**：握拳 / 张掌要连续稳定 `PALM_SETTLE_MS` 才算换手型（中途漏检 ≤ 90ms 不重置计时）；
 *   第一只手型只作基线不触发；每次触发后进入 `zoomCooldownMs` 等待区（默认 / 最少 `ZOOM_PREPARE_MS` = 2 秒），
 *   期间手型怎么变都只更新基线不触发，给用户留时间准备下一个动作，等待区结束后下一次换手型才生效；
 *   手型变成别的样子超过 `PALM_FORGET_MS` 重新取基线；竖大拇指 👍/👎 不算握拳。
 * - **取景锁定后不再要求手型一直成立**：按快门要把拇指收进掌心（会把 L 拆掉），所以锁定后只看两件事：
 *   拇指按下（快门，仅反手拍摄像头；红框提示不响应快门）或手移开 / 换手型超时（取消）；
 *   手挪动超过阈值则解锁重新调整。
 * - **换挡自动松键**：离开档位、切到双手取景 / 语音 / 彩蛋时，按住的左右键自动弹起。
 * - **过渡手型全部落进安全区**：四指 / 三指 / 其他过渡手型都不触发任何动作。
 */

import type { FaceAnchor } from "@/engine/face";
import { handNearMouth, tipMouthRatio } from "@/engine/face";
import type { HandFeatures } from "@/engine/geometry";
import { angleAt, describeHand } from "@/engine/geometry";
import type {
  GestureSettings,
  GestureThresholds,
  ScreenInfo,
  ScreenRect,
  VoiceSettings,
} from "@/api/types";

export type GestureMode =
  | "idle"
  | "cursor"
  | "left-down"
  | "right-down"
  | "scroll"
  | "zoom"
  | "frame-arming"
  | "frame-locked"
  | "voice"
  | "voice-pending";

export interface GestureStatus {
  mode: GestureMode;
  /** 当前主手势的一句中文（界面显示用） */
  label: string;
  voiceActive: boolean;
  pausedByGesture: boolean;
  frameRect: ScreenRect | null;
}

/** 摄像头画面（镜像后）里的归一化矩形：x0/y0/x1/y1 均 0~1，两食指尖的对角框 */
export interface CamRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 取景目标：反手拍摄像头画面 / 红框提示（只锁定红框、不截图） */
export type FrameMode = "camera" | "highlight";

export interface FrameContext {
  now: number;
  hands: HandFeatures[];
  face: FaceAnchor | null;
  aspect: number;
  gestures: GestureSettings;
  voice: VoiceSettings;
  screen: ScreenInfo;
}

export interface GestureCallbacks {
  onCursor(x: number, y: number): void;
  /** 鼠标键：新状态机只用 down / up（down + up = 单击，按住移动 = 拖拽） */
  onButton(button: "left" | "right", action: "click" | "down" | "up"): void;
  onScroll(dx: number, dy: number): void;
  /** Ctrl + 滚轮缩放：dy 正 = 放大，负 = 缩小 */
  onZoom(dy: number): void;
  onVoiceStart(): void;
  /** 正常结束聆听（手放下）→ 去识别 */
  onVoiceStop(): void;
  /** 确认：聆听 / 识别中 = 结束并发送；待确认 = 发送 */
  onVoiceConfirm(): void;
  /** 取消：丢弃这一段语音（录音 / 识别 / 待确认都适用） */
  onVoiceCancel(): void;
  /** 取景框更新：`locked` = 已锁定可快门；`camera` 模式带画面归一化矩形 `camRect` 用于预览 */
  onFrameUpdate(rect: ScreenRect, mode: FrameMode, locked: boolean, camRect?: CamRect): void;
  onFrameHide(): void;
  /** 反手取景的实时预览帧（每帧都会回调，由运行时按 ~14fps 节流后推给取景框窗口） */
  onCameraPreview(camRect: CamRect): void;
  /** 取景快门（拍摄像头）：把摄像头画面里两食指之间的矩形裁出来存入暂存区 */
  onBackShot(camRect: CamRect, screenRect: ScreenRect): void;
  /** 竖中指彩蛋：level 1 = 单手，level 2 = 双手。触发 / 保持期间调用，停止时回调 null */
  onEasterEgg(level: 1 | 2 | null): void;
  onEvent(kind: string, text: string): void;
  onStatus(status: GestureStatus): void;
}

export const MODE_TEXT: Record<GestureMode, string> = {
  idle: "未识别到手势",
  cursor: "移动光标",
  "left-down": "左键按住",
  "right-down": "右键按住",
  scroll: "双指档（滚轮 / 右键）",
  zoom: "缩放（手掌开合）",
  "frame-arming": "取景准备（保持稳定）",
  "frame-locked": "取景已锁定（拇指按 = 快门）",
  voice: "语音输入中",
  "voice-pending": "语音待确认（👍 发送 / 👎 丢弃）",
};

/** 单指指向：连续保持这么久（ms）才进入光标档，防止放下手 / 放松手型瞬间误触 */
const POINTER_ENTER_MS = 140;
/** 双指档：保持这么久（ms）才生效，避免伸出中指的过程带出滚动 / 右键 */
const TRACKPAD_ARM_MS = 150;
/** 手掌缩放：握拳 / 张掌要连续保持这么久（ms）才算换手型，防手指扫过 / 检测抖动 */
const PALM_SETTLE_MS = 110;
/** 手掌缩放：手型变成别的样子（或手离开画面）超过这么久（ms）就忘掉基线，下次手型只当新基线 */
const PALM_FORGET_MS = 650;
/** 手掌缩放：候选手型中途漏检不超过这么久（ms）不重置稳定计时，容忍单帧抖动 */
const PALM_BRIEF_MISS_MS = 90;
/** 手掌缩放：每次触发后的等待区（ms）——期间手型变化只更新基线不触发，给用户准备下一个动作 */
const ZOOM_PREPARE_MS = 2000;
/** 手掌缩放：每次缩放后状态里短暂高亮「缩放」多久（ms） */
const ZOOM_FLASH_MS = 450;
/** 手掌缩放：一次「一格 Ctrl + 滚轮」（多数应用约 10% 缩放） */
const ZOOM_WHEEL_STEP = 1;
/** 滚轮手感系数：24 帧/秒下，手掌每秒移动 0.5 画面高度 ≈ 每秒 12 行 */
const SCROLL_FPS = 24;
/** 按住后光标移动超过它（物理像素）才算拖拽；没超过就冻结（纯点击不漂移） */
const DRAG_START_PX = 12;
/** 取景框最小边长（物理像素）：两食指尖太近不算有效取景 */
const FRAME_MIN = 56;
/** 取景锁定后，手相对锁定位置移动超过它（物理像素）→ 解锁重新调整 */
const FRAME_UNLOCK_PX = 56;
/** 取景框跟随手指的平滑系数 */
const FRAME_SMOOTH = 0.35;
/** 取景框锁定前：两指尖每帧移动超过它（物理像素）算「还在调整」，重新计时 */
const FRAME_STILL_PX = 6;
/** 红框提示锁定后松手：红框再保留多久（ms）才收起，方便别人看清指的位置 */
const HIGHLIGHT_LINGER_MS = 2500;
/** 👍 / 👎 保持这么久（ms）才算数，防手型扫过 */
const THUMB_DECISION_MS = 180;
/** 👍 / 👎 保持过程中允许短暂漏检多久（ms）：漏检不打断计时，避免手抖一帧就作废 */
const DECISION_GRACE_MS = 160;
/** 拇指按键状态保留多久（ms）：手短暂丢帧 / 左右手标签抖动时不清空「按下 / 已抬起」状态 */
const THUMB_STATE_TTL_MS = 1200;
/** 竖中指彩蛋：手背朝镜头 + 竖中指保持这么久（ms）才触发黑屏 */
const EASTER_HOLD_MS = 500;

type Handedness = "Left" | "Right";
type ThumbInfo = { pressed: boolean; down: boolean; up: boolean };
type Layer = "none" | "cursor" | "trackpad";

/** 一只手的按键状态（按稳定 key 存，跨帧保留） */
interface ThumbState {
  pressed: boolean;
  armed: boolean;
  lastSeen: number;
}

/** 当前帧的一只手 + 它的稳定 key + 这一帧的拇指按键事件 */
export interface HandThumb {
  hand: HandFeatures;
  key: string;
  thumb: ThumbInfo;
}

/** HUD 预激活进度（0~1）与阶段：光标 / 双指 / 语音 / 取景 / 👍👎 保持 */
export interface HudProgress {
  kind: "cursor" | "trackpad" | "voice" | "frame" | "decision" | "";
  progress: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 双指档手型：掌心朝镜头 + 食指中指伸直 + 无名指小指蜷起（拇指随意） */
function isTwoFingerPose(hand: HandFeatures): boolean {
  const f = hand.fingers;
  return hand.palmFacing && f.index && f.middle && !f.ring && !f.pinky;
}

/** 竖中指：手背朝镜头、中指伸直、其余四指蜷起（拇指/食指/无名指/小指都不伸） */
function isMiddleFinger(hand: HandFeatures): boolean {
  return (
    !hand.palmFacing &&
    hand.fingers.middle &&
    !hand.fingers.index &&
    !hand.fingers.ring &&
    !hand.fingers.pinky &&
    !hand.fingers.thumb
  );
}

/** L 形取景：拇指 + 食指成 90°、其余三指蜷起；一正一反（掌心 / 手背朝镜头）都认 */
function isLShape(hand: HandFeatures): boolean {
  if (!hand.fingers.index || !hand.fingers.thumb) return false;
  if (hand.fingers.middle || hand.fingers.ring || hand.fingers.pinky) return false;
  const spread = angleAt(hand.thumbTip, hand.center, hand.indexTip, hand.aspect);
  return spread >= 42 && spread <= 122;
}

/** 反手食指取景：手背朝镜头、食指伸直、其余三指蜷起，且拇指没有伸出成 L（那是 L 形红框提示） */
function isIndexFramePose(hand: HandFeatures): boolean {
  return hand.indexPose && !isLShape(hand);
}

/**
 * 手掌缩放手型：四指全张开 = `open`；四指全蜷起且拇指没竖起来 = `fist`（都要求掌心朝镜头）。
 * 竖大拇指 👍 / 👎 不算握拳（否则语音确认手势会被当成缩放基线，随后张手误触发缩放）。
 */
function palmZoomShape(hand: HandFeatures): "open" | "fist" | null {
  if (!hand.palmFacing) return null;
  const f = hand.fingers;
  if (f.index && f.middle && f.ring && f.pinky) return "open";
  if (!f.index && !f.middle && !f.ring && !f.pinky && !f.thumb && !hand.thumbUp && !hand.thumbDown) {
    return "fist";
  }
  return null;
}

/** 当前帧识别出的取景对（反手拍摄像头，或 L 形红框提示） */
interface FramePairInfo {
  mode: FrameMode;
  /** 取景框的原始外接矩形（左上 / 右下，屏幕物理像素） */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** 两只手的食指尖屏幕位置（锁定时记下，用来判断漂移解锁） */
  indexA: { x: number; y: number };
  indexB: { x: number; y: number };
  /** 反手取景时两食指尖在摄像头画面里的归一化矩形 */
  camRect?: CamRect;
}

export class DefaultGestureController {
  private cursor = { x: 0, y: 0 };
  private hasCursor = false;
  private lastStatusKey = "";

  /** 单手指档位：none / cursor（1 指）/ trackpad（2 指） */
  private layer: Layer = "none";
  /** 当前档位归属的手（稳定 key，如 "Right"）：多手同框时只认这只手，不随置信度漂移 */
  private layerKey = "";
  private cursorSince = 0;
  /** 当前档位识别丢失的起始时间：冷却保持期间冻结动作，超时才退出 */
  private layerLostSince = 0;
  private trackpadSince = 0;

  /**
   * 拇指按键状态（按稳定 key 存，跨帧保留）：必须先在「松开」态出现过才允许按下。
   * 手短暂丢帧 / MediaPipe 左右手标签抖动时不清空，避免「按下 / 松开」边沿被吞。
   */
  private thumbState = new Map<string, ThumbState>();

  /* 左键按住（光标档） */
  private leftDown = false;
  private leftMoved = false;
  private leftPressCursor = { x: 0, y: 0 };

  /* 右键按住（双指档） */
  private rightDown = false;
  private rightMoved = false;
  private rightPressPalm = { x: 0, y: 0 };

  /* 双指档：滚轮 */
  private scrollPrev: { x: number; y: number } | null = null;
  private scrollAccumX = 0;
  private scrollAccumY = 0;
  private lastScrollAt = 0;

  /* 手掌开合缩放（攥拳 ↔ 张掌） */
  /** 最近一次稳定的手型（第一个稳定手型只当基线，不触发） */
  private palmShape: "none" | "open" | "fist" = "none";
  private palmCandidate: "open" | "fist" | "" = "";
  private palmCandidateSince = 0;
  /** 手型不是握拳 / 张掌（或手离开画面）的起始时间：超过 PALM_FORGET_MS 忘掉基线 */
  private palmOtherSince = 0;
  /** 候选手型中途漏检的起始时间（短暂漏检不重置稳定计时） */
  private palmMissSince = 0;
  /** 缩放等待区截止时间（performance.now 口径）：之前手型变化只更新基线不触发 */
  private zoomWaitUntil = 0;
  private zoomFlashUntil = 0;
  private zoomFlashDir: 1 | -1 = 1;

  /* 语音 */
  private voiceActive = false;
  private voiceSince = 0;
  private voiceReleaseSince = 0;
  private voicePending = false;
  /** 语音已结束、识别结果还没回来（或刚确认完等待发送）：这期间 👍 / 👎 也要能确认 / 取消 */
  private voiceAwaiting = false;
  /** 本次语音结束（👍 / 👎 / 手放下）后，必须先把手移开嘴边才允许开始下一段，防止原地连续重启 */
  private voiceBlocked = false;
  private decisionDir: "up" | "down" | "" = "";
  private decisionSince = 0;
  private decisionLastSeen = 0;
  /** 最近一次 update 里语音激活需要的保持时长（HUD 进度环用） */
  private voiceHoldNeed = 240;

  /* 取景（反手食指拍摄像头 / L 形红框提示） */
  private frameActive = false;
  private frameLocked = false;
  private frameSince = 0;
  private frameMode: FrameMode = "camera";
  /** 当前平滑后的外接框左上 / 右下角（屏幕物理像素） */
  private frameCornerA = { x: 0, y: 0 };
  private frameCornerB = { x: 0, y: 0 };
  /** 上一帧外接框的原始左上 / 右下角（判断「还在移动」用，不受平滑拖尾影响） */
  private framePrevA = { x: 0, y: 0 };
  private framePrevB = { x: 0, y: 0 };
  /** 锁定时两只手的食指尖屏幕位置（手挪动超过阈值 → 解锁重新调整） */
  private lockedIndexA = { x: 0, y: 0 };
  private lockedIndexB = { x: 0, y: 0 };
  /** 锁定后手型不成立（没按快门）的起始时间 */
  private frameLostSince = 0;
  /** 最近一次 update 里取景锁定需要的稳定时长（HUD 进度环用） */
  private frameHoldNeed = 380;
  private frameRect: ScreenRect | null = null;
  private frameCamRect: CamRect | null = null;
  private frameLastKey = "";
  private frameLastEmit = 0;
  /** 刚拍完：双手还保持食指姿势时不再起框，等手移开 */
  private shotLocked = false;

  /* 竖中指彩蛋 */
  private easterSince = 0;
  private easterLevel: 1 | 2 | 0 = 0;
  private easterShown = false;

  constructor(private readonly cb: GestureCallbacks) {}

  /** 重置全部中间状态（停止引擎 / 用户暂停时调用） */
  reset(): void {
    this.resetSingleHand();
    if (this.voiceActive) {
      this.voiceActive = false;
      this.cb.onVoiceCancel();
    }
    this.voiceSince = 0;
    this.voiceReleaseSince = 0;
    this.voicePending = false;
    this.voiceAwaiting = false;
    this.voiceBlocked = false;
    this.decisionDir = "";
    this.decisionSince = 0;
    this.decisionLastSeen = 0;
    this.abortFrame();
    this.shotLocked = false;
    this.thumbState.clear();
    this.resetPalmZoom();
    if (this.easterLevel !== 0) {
      this.easterLevel = 0;
      this.easterSince = 0;
      this.easterShown = false;
      this.cb.onEasterEgg(null);
    }
    this.lastStatusKey = "";
    this.emitStatus(this.idleStatus(null, ""));
  }

  private emitStatus(status: GestureStatus): void {
    const key = `${status.mode}|${status.label}|${status.voiceActive}|${status.pausedByGesture}|${
      status.frameRect
        ? `${status.frameRect.x},${status.frameRect.y},${status.frameRect.w},${status.frameRect.h}`
        : ""
    }`;
    if (key === this.lastStatusKey) return;
    this.lastStatusKey = key;
    this.cb.onStatus(status);
  }

  private idleStatus(primary: HandFeatures | null, label?: string): GestureStatus {
    if (this.voicePending) {
      return {
        mode: "voice-pending",
        label: "语音待确认：👍 发送 / 👎 丢弃",
        voiceActive: false,
        pausedByGesture: false,
        frameRect: null,
      };
    }
    return {
      mode: "idle",
      label: label ?? (primary ? describeHand(primary) : ""),
      voiceActive: false,
      pausedByGesture: false,
      frameRect: null,
    };
  }

  /** 语音待确认：识别完的文字等 👍 发送 / 👎 丢弃（不阻塞其他手势） */
  setVoicePending(pending: boolean): void {
    this.voicePending = pending;
    this.decisionDir = "";
    this.decisionSince = 0;
    this.decisionLastSeen = 0;
    if (!pending) this.lastStatusKey = "";
  }

  /**
   * 语音「识别中」窗口：手已放下 / 已点 👍，识别结果还没回来。
   * 这期间也允许 👍（识别完自动发送）/ 👎（取消并丢弃），不用等待确认卡片出来再比一次。
   */
  setVoiceAwaiting(active: boolean): void {
    if (this.voiceAwaiting === active) return;
    this.voiceAwaiting = active;
    this.decisionDir = "";
    this.decisionSince = 0;
    this.decisionLastSeen = 0;
  }

  /** HUD 预激活进度（0~1）：光标 / 双指 / 语音 / 取景 / 👍👎 保持 */
  hudProgress(now: number): HudProgress {
    if (this.layer === "none" && this.cursorSince !== 0) {
      return {
        kind: "cursor",
        progress: clamp((now - this.cursorSince) / POINTER_ENTER_MS, 0, 1),
      };
    }
    if (this.layer === "none" && this.trackpadSince !== 0) {
      return {
        kind: "trackpad",
        progress: clamp((now - this.trackpadSince) / TRACKPAD_ARM_MS, 0, 1),
      };
    }
    if (this.layer === "cursor" && this.trackpadSince !== 0) {
      return {
        kind: "trackpad",
        progress: clamp((now - this.trackpadSince) / TRACKPAD_ARM_MS, 0, 1),
      };
    }
    if (this.layer === "trackpad" && this.cursorSince !== 0) {
      return {
        kind: "cursor",
        progress: clamp((now - this.cursorSince) / POINTER_ENTER_MS, 0, 1),
      };
    }
    if (this.voiceSince !== 0 && !this.voiceActive) {
      return {
        kind: "voice",
        progress: clamp((now - this.voiceSince) / Math.max(1, this.voiceHoldNeed), 0, 1),
      };
    }
    if (this.decisionDir !== "" && this.decisionSince !== 0) {
      return {
        kind: "decision",
        progress: clamp((now - this.decisionSince) / THUMB_DECISION_MS, 0, 1),
      };
    }
    if (this.frameActive && !this.frameLocked && this.frameSince !== 0) {
      return {
        kind: "frame",
        progress: clamp((now - this.frameSince) / Math.max(1, this.frameHoldNeed), 0, 1),
      };
    }
    return { kind: "", progress: 0 };
  }

  /** 画面归一化坐标 → 屏幕物理像素（留出 margin 让边缘可达） */
  private toScreen(
    point: { x: number; y: number },
    screen: ScreenInfo,
    margin: number,
  ): { x: number; y: number } {
    const m = clamp(margin, 0, 0.35);
    const span = 1 - m * 2;
    const nx = clamp((point.x - m) / span, 0, 1);
    const ny = clamp((point.y - m) / span, 0, 1);
    return {
      x: screen.x + nx * screen.width,
      y: screen.y + ny * screen.height,
    };
  }

  private moveCursorTo(target: { x: number; y: number }, smooth: number): void {
    if (!this.hasCursor) {
      this.cursor = { ...target };
      this.hasCursor = true;
    } else {
      const k = clamp(smooth, 0.08, 1);
      this.cursor = {
        x: this.cursor.x + (target.x - this.cursor.x) * k,
        y: this.cursor.y + (target.y - this.cursor.y) * k,
      };
    }
    this.cb.onCursor(this.cursor.x, this.cursor.y);
  }

  private ensureCursor(screen: ScreenInfo): void {
    if (this.hasCursor) return;
    this.cursor = { x: screen.x + screen.width / 2, y: screen.y + screen.height / 2 };
    this.hasCursor = true;
  }

  /* ───────────── 拇指按键 ───────────── */

  /**
   * 拇指按键判定（带迟滞 + 「先抬起过才能按」）：
   * 按下 = 拇指内扣压掌：拇指尖离掌心足够近（`thumbPalm < thumbPress`）、跨过食指根线进入掌心
   *        （`thumbAcross > -0.2`）、落在指根连线以下（`thumbInPalm > -0.1`），且
   *        **指节明显弯折（`thumbIpAngle < 150`）或指尖压得很深（`thumbInPalm > 0.12`）**。
   *        —— 实测 MediaPipe：自然「食指指人」拇指就扣在掌边（thumbPalm≈0.30、thumbInPalm≈0.01、
   *        指节≈134°），旧条件要求 thumbInPalm > 0.2 会把整个按压手势拒掉；而双指放松时拇指
   *        平搭在蜷起的手指上（thumbInPalm≈-0.05、指节≈160°），加上「弯折 / 深压」条件才不会误按。
   * 松开 = 拇指离开掌心：距离回到阈值 × 1.3 以上、横向退回食指一侧、或拇指抬回指根线以上。
   */
  private isThumbPressed(hand: HandFeatures, th: GestureThresholds, prev: boolean): boolean {
    const palm = hand.thumbPalm;
    const across = hand.thumbAcross;
    const inPalm = hand.thumbInPalm;
    const bent = hand.thumbIpAngle < 150;
    if (!prev) {
      return (
        palm < th.thumbPress && across > -0.2 && inPalm > -0.1 && (bent || inPalm > 0.12)
      );
    }
    return (
      palm < th.thumbPress * 1.25 &&
      across > -0.28 &&
      inPalm > -0.12 &&
      (hand.thumbIpAngle < 152 || inPalm > 0.08)
    );
  }

  /**
   * 每帧更新所有手的拇指按键状态，返回「手 + 稳定 key + 按键边沿」。
   *
   * - 稳定 key：默认用真实左右手；同帧两只手标签撞车时第二只加 `#2` 后缀，互不覆盖状态；
   * - 左右手抖动：画面里只有一只手、当前 key 没状态，而另一只手的旧状态刚刚还在（< 400ms）
   *   就迁移过来 —— 否则每抖一次都会把「已抬起 / 按下」状态清掉，点击就丢了；
   * - 手短暂离开画面：状态保留 `THUMB_STATE_TTL_MS`，回来时如果拇指已经松开仍能发出 up。
   */
  private updateHandThumbs(
    hands: HandFeatures[],
    now: number,
    th: GestureThresholds,
  ): HandThumb[] {
    const used = new Map<Handedness, number>();
    const keys = hands.map((hand) => {
      const count = used.get(hand.handedness) ?? 0;
      used.set(hand.handedness, count + 1);
      return count === 0 ? hand.handedness : `${hand.handedness}#${count + 1}`;
    });
    if (hands.length === 1) {
      const key = keys[0];
      if (!this.thumbState.has(key)) {
        const otherKey = key === "Left" ? "Right" : "Left";
        const other = this.thumbState.get(otherKey);
        if (other && now - other.lastSeen < 400) {
          this.thumbState.delete(otherKey);
          this.thumbState.set(key, other);
        }
      }
    }
    for (const [key, state] of [...this.thumbState]) {
      if (!keys.includes(key) && now - state.lastSeen > THUMB_STATE_TTL_MS) {
        this.thumbState.delete(key);
      }
    }
    const out: HandThumb[] = [];
    for (let i = 0; i < hands.length; i += 1) {
      const hand = hands[i];
      const key = keys[i];
      let state = this.thumbState.get(key);
      if (!state) {
        state = { pressed: false, armed: false, lastSeen: now };
        this.thumbState.set(key, state);
      }
      state.lastSeen = now;
      const prev = state.pressed;
      const pressed = this.isThumbPressed(hand, th, prev);
      let down = false;
      if (pressed && !prev) {
        if (state.armed) {
          down = true;
          state.armed = false;
        }
      } else if (!pressed) {
        state.armed = true;
      }
      state.pressed = pressed;
      out.push({ hand, key, thumb: { pressed, down, up: prev && !pressed } });
    }
    return out;
  }

  /* ───────────── 语音 ───────────── */

  /** 小指靠嘴：手背朝镜头 + 只伸小指（其余三指蜷起，拇指随意）+ 小指靠嘴 */
  private nearMouth(primary: HandFeatures, face: FaceAnchor | null, voice: VoiceSettings): boolean {
    const callPose =
      !primary.palmFacing &&
      primary.fingers.pinky &&
      !primary.fingers.index &&
      !primary.fingers.middle &&
      !primary.fingers.ring;
    if (!callPose) return false;
    if (face) {
      return (
        tipMouthRatio(primary, primary.pinkyTip, face, primary.aspect) < voice.nearMouthRatio &&
        handNearMouth(primary, face, primary.pinkyTip)
      );
    }
    // 没激活人脸模型时的近似：画面中下方靠中间的一小块近似嘴部区域，
    // 且手要从下方伸上来（手腕低于小指尖），别让垂在胸腹前的手也触发
    const tip = primary.pinkyTip;
    return tip.y > 0.48 && tip.y < 0.92 && Math.abs(tip.x - 0.5) < 0.22 && primary.wrist.y > tip.y;
  }

  /**
   * 👍 / 👎 保持 `THUMB_DECISION_MS` 才返回方向；触发后清零（防连发）。
   * 中途允许 `DECISION_GRACE_MS` 的短暂漏检（手抖 / 关键点抖动）不打断计时。
   */
  private updateDecision(hands: HandFeatures[], now: number): "up" | "down" | null {
    const up = hands.some((hand) => hand.thumbUp);
    const down = !up && hands.some((hand) => hand.thumbDown);
    const dir: "up" | "down" | "" = up ? "up" : down ? "down" : "";
    if (!dir) return null;
    if (this.decisionDir !== dir || now - this.decisionLastSeen > DECISION_GRACE_MS) {
      this.decisionDir = dir;
      this.decisionSince = now;
    }
    this.decisionLastSeen = now;
    if (now - this.decisionSince >= THUMB_DECISION_MS) {
      this.decisionDir = "";
      this.decisionSince = 0;
      this.decisionLastSeen = 0;
      return dir;
    }
    return null;
  }

  /* ───────────── 单手机械（光标档 / 双指档） ───────────── */

  private releaseLeft(): void {
    if (!this.leftDown) return;
    this.leftDown = false;
    this.leftMoved = false;
    this.cb.onButton("left", "up");
  }

  private releaseRight(): void {
    if (!this.rightDown) return;
    this.rightDown = false;
    this.rightMoved = false;
    this.cb.onButton("right", "up");
  }

  private exitCursor(): void {
    this.releaseLeft();
    if (this.layer === "cursor") this.layer = "none";
    this.layerKey = "";
    this.cursorSince = 0;
    this.layerLostSince = 0;
  }

  private exitTrackpad(): void {
    this.releaseRight();
    if (this.layer === "trackpad") this.layer = "none";
    this.layerKey = "";
    this.trackpadSince = 0;
    this.layerLostSince = 0;
    this.scrollPrev = null;
    this.scrollAccumX = 0;
    this.scrollAccumY = 0;
  }

  /** 退出单手指档位并松开按住的键（双手取景 / 语音 / 彩蛋 / 停手时调用） */
  private resetSingleHand(): void {
    this.releaseLeft();
    this.releaseRight();
    this.layer = "none";
    this.layerKey = "";
    this.cursorSince = 0;
    this.layerLostSince = 0;
    this.trackpadSince = 0;
    this.scrollPrev = null;
    this.scrollAccumX = 0;
    this.scrollAccumY = 0;
  }

  /** 冻结当前档位的运动：丢掉滚轮锚点与余量，恢复识别后重新锚定，不补走丢失期间的距离 */
  private freezeLayerMotion(): void {
    this.scrollPrev = null;
    this.scrollAccumX = 0;
    this.scrollAccumY = 0;
  }

  /**
   * 当前档位识别丢失的冷却保持：第一次丢失时冻结动作并开始计时；
   * 冷却内返回 true（保持原档位、光标 / 滚轮都不动，按住的键不弹起），超过冷却返回 false（调用方退出档位）。
   */
  private holdLayer(now: number, th: GestureThresholds): boolean {
    if (this.layer === "none") return false;
    if (this.layerLostSince === 0) {
      this.layerLostSince = now;
      this.freezeLayerMotion();
    }
    if (now - this.layerLostSince < th.lostCooldownMs) {
      // 保持期间不改状态、不移动：界面维持上一帧的档位显示，避免文字 / 光标闪动
      return true;
    }
    return false;
  }

  /* ───────────── 手掌开合缩放（攥拳 ↔ 张掌） ───────────── */

  /** 清空手掌缩放的跟踪状态（停止引擎 / 切到取景、语音、彩蛋、档位时调用） */
  private resetPalmZoom(): void {
    this.palmShape = "none";
    this.palmCandidate = "";
    this.palmCandidateSince = 0;
    this.palmOtherSince = 0;
    this.palmMissSince = 0;
    this.zoomWaitUntil = 0;
    this.zoomFlashUntil = 0;
  }

  /**
   * 手掌开合缩放：攥拳 → 张掌 = 放大 10%，张掌 → 攥拳 = 缩小 10%（Ctrl + 滚轮一格）。
   *
   * - 握拳 / 张掌要连续稳定 `PALM_SETTLE_MS` 才算换手型；起步第一个稳定手型只当基线，不触发。
   * - 每次触发后进入等待区 `max(ZOOM_PREPARE_MS, zoomCooldownMs)`（默认 2 秒）：
   *   期间手型变化只更新基线不触发，给用户留时间准备下一个动作；等待区结束后再换手型才触发。
   * - 手型变成别的样子 / 手离开画面超过 `PALM_FORGET_MS` 忘掉基线，下次重新取基线不触发。
   */
  private updatePalmZoom(
    shape: "open" | "fist" | null,
    now: number,
    th: GestureThresholds,
    enabled: boolean,
  ): void {
    if (!enabled) {
      this.resetPalmZoom();
      return;
    }
    if (!shape) {
      // 候选手型短暂漏检（手型过渡帧 / 单帧抖动）不立刻清零稳定计时，超过 PALM_BRIEF_MISS_MS 才清
      if (this.palmCandidate !== "") {
        if (this.palmMissSince === 0) this.palmMissSince = now;
        else if (now - this.palmMissSince >= PALM_BRIEF_MISS_MS) {
          this.palmCandidate = "";
          this.palmCandidateSince = 0;
          this.palmMissSince = 0;
        }
      }
      if (this.palmShape !== "none") {
        if (this.palmOtherSince === 0) this.palmOtherSince = now;
        else if (now - this.palmOtherSince >= PALM_FORGET_MS) {
          this.palmShape = "none";
          this.palmOtherSince = 0;
        }
      }
      return;
    }
    this.palmMissSince = 0;
    this.palmOtherSince = 0;
    if (this.palmCandidate !== shape) {
      this.palmCandidate = shape;
      this.palmCandidateSince = now;
      return;
    }
    if (now - this.palmCandidateSince < PALM_SETTLE_MS) return;
    if (this.palmShape === shape) return;
    const prev = this.palmShape;
    this.palmShape = shape;
    if (prev === "none") return;
    // 等待区：手型照样记成新基线，但这一下不触发缩放
    if (now < this.zoomWaitUntil) return;
    const dir: 1 | -1 = shape === "open" ? 1 : -1;
    this.zoomWaitUntil = now + Math.max(ZOOM_PREPARE_MS, th.zoomCooldownMs);
    this.zoomFlashUntil = now + ZOOM_FLASH_MS;
    this.zoomFlashDir = dir;
    this.cb.onZoom(dir * ZOOM_WHEEL_STEP);
    this.cb.onEvent("zoom", dir > 0 ? "张掌 → 放大 10%" : "攥拳 → 缩小 10%");
  }

  private updateCursor(
    primary: HandFeatures,
    thumb: ThumbInfo,
    screen: ScreenInfo,
    gestures: GestureSettings,
    enabled: GestureSettings["enabled"],
    frozen: boolean,
  ): void {
    const th = gestures.thresholds;
    const canClick = enabled.leftClick || enabled.drag;
    if (!canClick) this.releaseLeft();
    const target = this.toScreen(primary.indexTip, screen, gestures.cursorMargin);
    // 冻结保持期间不接受新的按下（手型已经走样，避免握拳 / 换手型时误点），但仍处理松开防按键卡住
    if (canClick && thumb.down && !this.leftDown && !frozen) {
      // 按下瞬间：光标先落到当前食指尖，再冻结 —— 之后食指不动，落点就是按下的位置
      this.moveCursorTo(target, 1);
      this.leftDown = true;
      this.leftMoved = false;
      this.leftPressCursor = { ...this.cursor };
      this.cb.onButton("left", "down");
    }
    if (this.leftDown) {
      if (!frozen && !this.leftMoved) {
        const dx = target.x - this.leftPressCursor.x;
        const dy = target.y - this.leftPressCursor.y;
        if (Math.hypot(dx, dy) > DRAG_START_PX) this.leftMoved = true;
      }
      if (this.leftMoved && !frozen) this.moveCursorTo(target, th.cursorSmooth);
      this.emitStatus({
        mode: "left-down",
        label: frozen
          ? "左键按住（识别保持中）"
          : this.leftMoved
            ? "左键拖拽中（松开结束）"
            : "左键按下…",
        voiceActive: false,
        pausedByGesture: false,
        frameRect: null,
      });
      if (canClick && thumb.up) {
        this.leftDown = false;
        this.cb.onButton("left", "up");
        this.cb.onEvent("click", this.leftMoved ? "松开左键，结束拖拽" : "左键单击");
        this.leftMoved = false;
      }
      return;
    }
    // 识别保持期间（pointing 短暂不成立）：冻结光标，但上面的拇指按下 / 松开照常处理
    if (frozen) return;
    this.moveCursorTo(target, th.cursorSmooth);
    this.emitStatus({
      mode: "cursor",
      label: describeHand(primary),
      voiceActive: false,
      pausedByGesture: false,
      frameRect: null,
    });
  }

  private enterTrackpad(primary: HandFeatures, screen: ScreenInfo): void {
    this.layer = "trackpad";
    this.ensureCursor(screen);
    this.scrollPrev = { x: primary.center.x, y: primary.center.y };
    this.scrollAccumX = 0;
    this.scrollAccumY = 0;
    this.rightDown = false;
    this.rightMoved = false;
    this.resetPalmZoom();
  }

  private updateTrackpad(
    primary: HandFeatures,
    thumb: ThumbInfo,
    now: number,
    screen: ScreenInfo,
    gestures: GestureSettings,
    enabled: GestureSettings["enabled"],
    frozen: boolean,
  ): void {
    const th = gestures.thresholds;
    const canRight = enabled.rightClick || enabled.rightDrag;
    if (!canRight) this.releaseRight();
    if (canRight) {
      // 冻结保持期间不接受新的按下（手型已经走样，避免握拳 / 换手型时误触发右键），但仍处理松开
      if (thumb.down && !this.rightDown && !frozen) {
        this.rightDown = true;
        this.rightMoved = false;
        this.rightPressPalm = this.toScreen(primary.center, screen, gestures.cursorMargin);
        this.cb.onButton("right", "down");
      }
      if (this.rightDown && thumb.up) {
        this.rightDown = false;
        this.cb.onButton("right", "up");
        this.cb.onEvent("click", this.rightMoved ? "松开右键，结束拖拽" : "右键单击");
        this.rightMoved = false;
      }
    }
    const cx = primary.center.x;
    const cy = primary.center.y;

    // 右键按住：先冻结光标，移动超过阈值后跟随掌心拖动
    if (this.rightDown) {
      const target = this.toScreen(primary.center, screen, gestures.cursorMargin);
      if (!frozen && !this.rightMoved) {
        const dx = target.x - this.rightPressPalm.x;
        const dy = target.y - this.rightPressPalm.y;
        if (Math.hypot(dx, dy) > DRAG_START_PX) this.rightMoved = true;
      }
      if (this.rightMoved && !frozen) this.moveCursorTo(target, th.cursorSmooth);
      if (!frozen) this.scrollPrev = { x: cx, y: cy };
      this.emitStatus({
        mode: "right-down",
        label: frozen
          ? "右键按住（识别保持中）"
          : this.rightMoved
            ? "右键拖拽中（松开结束）"
            : "右键按下…",
        voiceActive: false,
        pausedByGesture: false,
        frameRect: null,
      });
      return;
    }

    // 识别保持期间：冻结滚轮，但上面的右键按下 / 松开照常处理
    if (frozen) return;

    // 两指整体移动 = 滚轮
    if (this.scrollPrev && enabled.scroll) {
      const dx = cx - this.scrollPrev.x;
      const dy = cy - this.scrollPrev.y;
      const gain = SCROLL_FPS * th.scrollGain;
      this.scrollAccumX += dx * gain;
      this.scrollAccumY -= dy * gain;
    }
    this.scrollPrev = { x: cx, y: cy };
    if (enabled.scroll && now - this.lastScrollAt >= 28) {
      const wheelY = Math.trunc(this.scrollAccumY);
      const wheelX = Math.trunc(this.scrollAccumX);
      if (wheelY !== 0 || wheelX !== 0) {
        this.lastScrollAt = now;
        this.scrollAccumY -= wheelY;
        this.scrollAccumX -= wheelX;
        this.cb.onScroll(wheelX, wheelY);
      }
    }
    this.emitStatus({
      mode: "scroll",
      label: "双指档：滑动 = 滚轮 · 拇指按 = 右键",
      voiceActive: false,
      pausedByGesture: false,
      frameRect: null,
    });
  }

  /* ───────────── 双手取景（反手食指拍摄像头 / L 形红框提示） ───────────── */

  private clearFrameState(): void {
    this.frameActive = false;
    this.frameLocked = false;
    this.frameRect = null;
    this.frameCamRect = null;
    this.frameLastKey = "";
    this.frameLastEmit = 0;
    this.frameLostSince = 0;
  }

  private abortFrame(): void {
    if (!this.frameActive) return;
    this.clearFrameState();
    this.cb.onFrameHide();
  }

  private emitFrameUpdate(now: number, locked: boolean, force: boolean): void {
    const rect = this.frameRect;
    if (!rect) return;
    const key = `${rect.x},${rect.y},${rect.w},${rect.h}|${this.frameMode}|${locked ? 1 : 0}`;
    if (key === this.frameLastKey) return;
    if (!force && this.frameLastEmit !== 0 && now - this.frameLastEmit < 45) return;
    this.frameLastKey = key;
    this.frameLastEmit = now;
    this.cb.onFrameUpdate(rect, this.frameMode, locked, this.frameCamRect ?? undefined);
  }

  /**
   * 识别当前这一帧的取景对（优先级：L 形红框提示 > 反手食指拍摄像头）：
   * - 两只 L 形手（一正一反，拇指 + 食指 90°）→ 红框提示（`highlight`），四指尖外接矩形为框；
   * - 两只手背朝镜头的食指手（拇指没伸出成 L）→ 拍摄像头画面（`camera`），两食指尖为对角，带 `camRect` 预览。
   */
  private detectFramePair(
    hands: HandFeatures[],
    gestures: GestureSettings,
    screen: ScreenInfo,
  ): FramePairInfo | null {
    const enabled = gestures.enabled;
    const margin = gestures.cursorMargin;
    const lHands = hands.filter(isLShape);
    if (enabled.highlight && lHands.length >= 2) {
      const pair = [...lHands].sort((a, b) => b.score - a.score).slice(0, 2);
      const tips = [pair[0].thumbTip, pair[0].indexTip, pair[1].thumbTip, pair[1].indexTip].map(
        (point) => this.toScreen(point, screen, margin),
      );
      return {
        mode: "highlight",
        minX: Math.min(...tips.map((p) => p.x)),
        maxX: Math.max(...tips.map((p) => p.x)),
        minY: Math.min(...tips.map((p) => p.y)),
        maxY: Math.max(...tips.map((p) => p.y)),
        indexA: this.toScreen(pair[0].indexTip, screen, margin),
        indexB: this.toScreen(pair[1].indexTip, screen, margin),
      };
    }
    if (enabled.shot) {
      const backIndex = hands.filter((hand) => !hand.palmFacing && isIndexFramePose(hand));
      if (backIndex.length >= 2) {
        const pair = [...backIndex].sort((a, b) => b.score - a.score).slice(0, 2);
        const indexA = this.toScreen(pair[0].indexTip, screen, margin);
        const indexB = this.toScreen(pair[1].indexTip, screen, margin);
        return {
          mode: "camera",
          minX: Math.min(indexA.x, indexB.x),
          maxX: Math.max(indexA.x, indexB.x),
          minY: Math.min(indexA.y, indexB.y),
          maxY: Math.max(indexA.y, indexB.y),
          indexA,
          indexB,
          camRect: {
            x0: Math.min(pair[0].indexTip.x, pair[1].indexTip.x),
            y0: Math.min(pair[0].indexTip.y, pair[1].indexTip.y),
            x1: Math.max(pair[0].indexTip.x, pair[1].indexTip.x),
            y1: Math.max(pair[0].indexTip.y, pair[1].indexTip.y),
          },
        };
      }
    }
    return null;
  }

  /**
   * 双手取景：返回 true 表示这一帧已被取景接管（调用方直接 return）。
   * 反手拍摄像头：取景对 → 平滑跟随（还在动就重新计时）→ 稳住 `frameHoldMs` 锁框 → 拇指按下 = 快门。
   * 红框提示（L 形）：同样锁框，但**不截图**；松手后红框再保留 `HIGHLIGHT_LINGER_MS` 才收起（期间不阻塞其他手势）。
   */
  private updateFrame(
    now: number,
    hands: HandFeatures[],
    handThumbs: HandThumb[],
    gestures: GestureSettings,
    screen: ScreenInfo,
  ): boolean {
    const th = gestures.thresholds;
    this.frameHoldNeed = th.frameHoldMs;

    /* ① 已锁定：框冻结；拍摄像头先判快门（红框提示不响应快门） */
    if (this.frameActive && this.frameLocked && this.frameRect) {
      const shutter =
        this.frameMode === "camera" && handThumbs.some((item) => item.thumb.down);
      if (shutter && this.frameCamRect) {
        const rectNow = this.frameRect;
        const camNow = this.frameCamRect;
        this.clearFrameState();
        this.shotLocked = true;
        this.cb.onFrameHide();
        this.cb.onBackShot(camNow, rectNow);
        this.cb.onEvent("shot", `摄像头画面已保存 ${rectNow.w}×${rectNow.h}`);
        this.emitStatus({
          mode: "idle",
          label: "已拍摄",
          voiceActive: false,
          pausedByGesture: false,
          frameRect: null,
        });
        return true;
      }
      const pair = this.detectFramePair(hands, gestures, screen);
      let lostHold = false;
      if (pair && pair.mode !== this.frameMode) {
        // 换了另一种取景（比如红框提示还在保留期又比出反手取景）：收起旧框，按新取景重新开始
        this.clearFrameState();
        this.cb.onFrameHide();
      } else if (pair) {
        this.frameLostSince = 0;
        const drift = Math.max(
          Math.hypot(pair.indexA.x - this.lockedIndexA.x, pair.indexA.y - this.lockedIndexA.y),
          Math.hypot(pair.indexB.x - this.lockedIndexB.x, pair.indexB.y - this.lockedIndexB.y),
        );
        if (drift > FRAME_UNLOCK_PX) {
          // 手挪动了：解锁重新调整（框回到跟随状态）
          this.frameLocked = false;
          this.frameMode = pair.mode;
          this.frameSince = now;
          this.frameCornerA = { x: pair.minX, y: pair.minY };
          this.frameCornerB = { x: pair.maxX, y: pair.maxY };
          this.framePrevA = { x: pair.minX, y: pair.minY };
          this.framePrevB = { x: pair.maxX, y: pair.maxY };
          this.frameRect = {
            x: Math.round(pair.minX),
            y: Math.round(pair.minY),
            w: Math.round(pair.maxX - pair.minX),
            h: Math.round(pair.maxY - pair.minY),
          };
          this.frameCamRect = pair.camRect ?? null;
          this.frameLastKey = "";
          this.frameLastEmit = 0;
          this.cb.onEvent("frame", "取景已解锁，重新调整");
        }
      } else {
        // 手型短暂不成立：先进入识别丢失冷却（框定格、不跟手、不重推预览）；超时才进入保留期 / 取消
        if (this.frameLostSince === 0) this.frameLostSince = now;
        const lost = now - this.frameLostSince;
        if (lost < th.lostCooldownMs) {
          lostHold = true;
        } else {
          const linger = this.frameMode === "highlight";
          if (linger && lost < HIGHLIGHT_LINGER_MS) {
            // 红框提示松手后的保留期：红框继续留在桌面，但不阻塞其他手势
            return false;
          }
          this.clearFrameState();
          this.cb.onFrameHide();
          this.cb.onEvent("frame", linger ? "红框已收起" : "取景取消（未按快门）");
          return false;
        }
      }
      if (this.frameLocked && this.frameRect) {
        if (!lostHold) {
          this.emitFrameUpdate(now, true, true);
          if (this.frameMode === "camera" && this.frameCamRect) {
            this.cb.onCameraPreview(this.frameCamRect);
          }
        }
        this.emitStatus({
          mode: "frame-locked",
          label:
            this.frameMode === "highlight"
              ? `${this.frameRect.w} × ${this.frameRect.h} · 红框已锁定（不截图）`
              : `${this.frameRect.w} × ${this.frameRect.h} · 已锁定，拇指按下快门`,
          voiceActive: false,
          pausedByGesture: false,
          frameRect: this.frameRect,
        });
        return true;
      }
    }

    /* ② 未锁定：识别取景对 */
    const pair = this.detectFramePair(hands, gestures, screen);
    if (!pair) {
      if (this.shotLocked) this.shotLocked = false;
      if (this.frameActive) {
        if (this.frameLostSince === 0) this.frameLostSince = now;
        if (now - this.frameLostSince < th.lostCooldownMs) {
          // 识别丢失冷却：框定格在最后一帧（不跟手、不重绘、不隐藏），占住手势防单只手串成光标
          if (this.frameRect) {
            this.emitStatus({
              mode: "frame-arming",
              label:
                this.frameMode === "highlight"
                  ? `${this.frameRect.w} × ${this.frameRect.h} · 保持稳定锁定红框…`
                  : `${this.frameRect.w} × ${this.frameRect.h} · 保持稳定锁框中…`,
              voiceActive: false,
              pausedByGesture: false,
              frameRect: this.frameRect,
            });
          }
          return true;
        }
        this.clearFrameState();
        this.cb.onFrameHide();
        this.cb.onEvent("frame", "取景取消");
      }
      return false;
    }
    if (this.frameLostSince !== 0) {
      // 识别恢复：稳住锁框的计时暂停（扣掉丢失期间），并以当前指尖重新作为移动基准
      this.frameSince += now - this.frameLostSince;
      this.frameLostSince = 0;
      this.framePrevA = { x: pair.minX, y: pair.minY };
      this.framePrevB = { x: pair.maxX, y: pair.maxY };
    }
    if (this.shotLocked) {
      // 刚拍完：双手还保持取景姿势时先不重新起框，等手移开 / 换手型
      this.resetSingleHand();
      this.emitStatus({
        mode: "idle",
        label: "已拍摄，松手后可再次取景",
        voiceActive: false,
        pausedByGesture: false,
        frameRect: null,
      });
      return true;
    }

    // 双手取景接管：单手指档位全部退出（按住的键松开）
    this.resetSingleHand();

    // 起框 / 换取景（红框提示 ↔ 反手拍摄像头）
    if (!this.frameActive || this.frameMode !== pair.mode) {
      this.frameActive = true;
      this.frameLocked = false;
      this.frameMode = pair.mode;
      this.frameSince = now;
      this.frameLostSince = 0;
      this.frameCornerA = { x: pair.minX, y: pair.minY };
      this.frameCornerB = { x: pair.maxX, y: pair.maxY };
      this.framePrevA = { x: pair.minX, y: pair.minY };
      this.framePrevB = { x: pair.maxX, y: pair.maxY };
      this.frameRect = null;
      this.frameCamRect = pair.camRect ?? null;
      this.frameLastKey = "";
      this.frameLastEmit = 0;
    }

    // 两指尖还在动的帧重新计时，稳住 frameHoldMs 才锁
    const step = Math.max(
      Math.abs(pair.minX - this.framePrevA.x),
      Math.abs(pair.minY - this.framePrevA.y),
      Math.abs(pair.maxX - this.framePrevB.x),
      Math.abs(pair.maxY - this.framePrevB.y),
    );
    this.framePrevA = { x: pair.minX, y: pair.minY };
    this.framePrevB = { x: pair.maxX, y: pair.maxY };
    if (step > FRAME_STILL_PX) this.frameSince = now;

    // 外接框平滑跟随
    this.frameCornerA.x += (pair.minX - this.frameCornerA.x) * FRAME_SMOOTH;
    this.frameCornerA.y += (pair.minY - this.frameCornerA.y) * FRAME_SMOOTH;
    this.frameCornerB.x += (pair.maxX - this.frameCornerB.x) * FRAME_SMOOTH;
    this.frameCornerB.y += (pair.maxY - this.frameCornerB.y) * FRAME_SMOOTH;
    const w = this.frameCornerB.x - this.frameCornerA.x;
    const h = this.frameCornerB.y - this.frameCornerA.y;
    if (w < FRAME_MIN || h < FRAME_MIN) {
      // 框太小（手刚伸进来 / 正在靠近）：先不显示，重新计时
      this.frameSince = now;
      if (this.frameRect) {
        this.frameRect = null;
        this.frameCamRect = null;
        this.frameLastKey = "";
        this.cb.onFrameHide();
      }
      this.emitStatus({
        mode: "idle",
        label:
          pair.mode === "highlight"
            ? "双手 L 形红框提示（把框拉开）"
            : "反手双手食指取景（把两指尖拉开）",
        voiceActive: false,
        pausedByGesture: false,
        frameRect: null,
      });
      return true;
    }
    this.frameRect = {
      x: Math.round(this.frameCornerA.x),
      y: Math.round(this.frameCornerA.y),
      w: Math.round(w),
      h: Math.round(h),
    };
    this.frameCamRect = pair.camRect ?? null;
    if (this.frameMode === "camera" && pair.camRect) this.cb.onCameraPreview(pair.camRect);

    if (now - this.frameSince >= th.frameHoldMs) {
      this.frameLocked = true;
      this.lockedIndexA = { ...pair.indexA };
      this.lockedIndexB = { ...pair.indexB };
      this.frameLastKey = "";
      this.frameLastEmit = 0;
      this.cb.onEvent(
        "frame",
        this.frameMode === "camera"
          ? "取景已锁定：拇指按下快门拍摄像头（松手取消）"
          : "红框已锁定（只提示、不截图；松手后保留片刻）",
      );
      this.emitFrameUpdate(now, true, true);
      this.emitStatus({
        mode: "frame-locked",
        label:
          this.frameMode === "highlight"
            ? `${this.frameRect.w} × ${this.frameRect.h} · 红框已锁定（不截图）`
            : `${this.frameRect.w} × ${this.frameRect.h} · 已锁定，拇指按下快门`,
        voiceActive: false,
        pausedByGesture: false,
        frameRect: this.frameRect,
      });
      return true;
    }

    this.emitFrameUpdate(now, false, false);
    this.emitStatus({
      mode: "frame-arming",
      label:
        this.frameMode === "highlight"
          ? `${this.frameRect.w} × ${this.frameRect.h} · 保持稳定锁定红框…`
          : `${this.frameRect.w} × ${this.frameRect.h} · 保持稳定锁框中…`,
      voiceActive: false,
      pausedByGesture: false,
      frameRect: this.frameRect,
    });
    return true;
  }

  /* ───────────── 每帧入口 ───────────── */

  update(ctx: FrameContext): void {
    const { now, hands, face, gestures, voice, screen } = ctx;
    const enabled = gestures.enabled;
    const th = gestures.thresholds;

    /* ——— ⭐ 竖中指彩蛋（隐藏，最高优先级，不进动作列表/配置） ———
     * 手背朝镜头 + 竖中指，保持 EASTER_HOLD_MS 后触发全屏黑屏：
     * 单手 → 「不许骂人！」；双手 → 「你还骂人！」。持续到不再做这个动作为止。 */
    const middleHands = hands.filter(isMiddleFinger);
    if (middleHands.length >= 1) {
      this.resetPalmZoom();
      const level: 1 | 2 = middleHands.length >= 2 ? 2 : 1;
      if (this.easterLevel !== level) {
        this.easterLevel = level;
        this.easterSince = now;
        this.easterShown = false;
      }
      if (now - this.easterSince >= EASTER_HOLD_MS) {
        this.resetSingleHand();
        this.abortFrame();
        if (this.voiceActive) {
          this.voiceActive = false;
          this.cb.onVoiceCancel();
        }
        this.voiceSince = 0;
        this.voiceReleaseSince = 0;
        if (!this.easterShown) {
          this.easterShown = true;
          this.cb.onEasterEgg(level);
        }
        this.emitStatus({
          mode: "idle",
          label: level === 2 ? "你还骂人！" : "不许骂人！",
          voiceActive: false,
          pausedByGesture: false,
          frameRect: null,
        });
        return;
      }
      // 还没到触发时长：这一帧先占住，别让竖中指被当成别的动作
      this.resetSingleHand();
      this.abortFrame();
      this.emitStatus({
        mode: "idle",
        label: "…",
        voiceActive: false,
        pausedByGesture: false,
        frameRect: null,
      });
      return;
    }
    if (this.easterLevel !== 0) {
      this.easterLevel = 0;
      this.easterSince = 0;
      this.easterShown = false;
      this.cb.onEasterEgg(null);
    }

    /* ——— 拇指按键状态：每只手每帧只算一次（稳定 key / 左右手抖动迁移 / 跨帧保留） ——— */
    const handThumbs = this.updateHandThumbs(hands, now, th);
    const primary = handThumbs[0]?.hand ?? null;

    /* ——— ① 语音确认：👍 发送 / 👎 丢弃（待确认、识别中都可以；不阻塞其他手势） ——— */
    if (this.voicePending || this.voiceAwaiting) {
      const decision = this.updateDecision(hands, now);
      if (decision === "up") {
        const wasPending = this.voicePending;
        this.voicePending = false;
        this.voiceAwaiting = false;
        this.lastStatusKey = "";
        this.resetPalmZoom();
        this.cb.onVoiceConfirm();
        this.emitStatus({
          mode: "idle",
          label: wasPending ? "已确认语音" : "已确认：识别完成后发送",
          voiceActive: false,
          pausedByGesture: false,
          frameRect: null,
        });
        return;
      }
      if (decision === "down") {
        this.voicePending = false;
        this.voiceAwaiting = false;
        this.lastStatusKey = "";
        this.resetPalmZoom();
        this.cb.onVoiceCancel();
        this.emitStatus({
          mode: "idle",
          label: "已取消语音",
          voiceActive: false,
          pausedByGesture: false,
          frameRect: null,
        });
        return;
      }
    }

    /* ——— ② 小指靠嘴 → 语音（任意一只手靠嘴都算，多手同框时不被主手切换打断） ——— */
    const wantVoice = enabled.voice && hands.some((hand) => this.nearMouth(hand, face, voice));
    this.voiceHoldNeed = Math.max(th.voiceHoldMs, voice.holdMs);
    if (this.voiceActive) {
      this.resetPalmZoom();
      const decision = this.updateDecision(hands, now);
      if (decision === "up") {
        this.voiceActive = false;
        this.voiceSince = 0;
        this.voiceReleaseSince = 0;
        this.voiceBlocked = true;
        this.resetSingleHand();
        this.abortFrame();
        this.cb.onVoiceConfirm();
        this.emitStatus({
          mode: "idle",
          label: "已确认：识别完成后发送",
          voiceActive: false,
          pausedByGesture: false,
          frameRect: null,
        });
        return;
      }
      if (decision === "down") {
        this.voiceActive = false;
        this.voiceSince = 0;
        this.voiceReleaseSince = 0;
        this.voiceBlocked = true;
        this.resetSingleHand();
        this.abortFrame();
        this.cb.onVoiceCancel();
        this.emitStatus({
          mode: "idle",
          label: "已取消语音",
          voiceActive: false,
          pausedByGesture: false,
          frameRect: null,
        });
        return;
      }
      if (wantVoice) {
        this.voiceReleaseSince = 0;
      } else if (this.voiceReleaseSince === 0) {
        this.voiceReleaseSince = now;
      } else if (now - this.voiceReleaseSince >= voice.releaseDelayMs) {
        // 手放下 = 正常结束并去识别（不是取消）
        this.voiceActive = false;
        this.voiceReleaseSince = 0;
        this.voiceBlocked = true;
        this.cb.onVoiceStop();
        this.cb.onEvent("voice", "语音输入结束，正在识别…");
      }
      this.resetSingleHand();
      this.abortFrame();
      this.emitStatus({
        mode: this.voiceActive ? "voice" : "idle",
        label: this.voiceActive ? "正在聆听…（👍 发送 / 👎 取消 / 放下手结束）" : "语音识别中…",
        voiceActive: this.voiceActive,
        pausedByGesture: false,
        frameRect: null,
      });
      return;
    }
    if (wantVoice) {
      if (this.voiceBlocked) {
        // 上一段语音刚结束（👍 / 👎 / 手放下）：手还没离开嘴边，不能原地又开一段
        this.voiceSince = 0;
        this.resetSingleHand();
        this.abortFrame();
        this.emitStatus({
          mode: "idle",
          label: "语音已结束（手离开嘴边后再比一次可重新开始）",
          voiceActive: false,
          pausedByGesture: false,
          frameRect: null,
        });
        return;
      }
      this.resetPalmZoom();
      if (this.voiceSince === 0) this.voiceSince = now;
      if (now - this.voiceSince >= this.voiceHoldNeed) {
        this.voiceActive = true;
        this.voiceSince = 0;
        this.voiceReleaseSince = 0;
        this.cb.onVoiceStart();
        this.cb.onEvent(
          "voice",
          face ? "小指靠近嘴唇，开始聆听…" : "小指靠嘴，开始聆听…（未启用人脸模型，按画面近似）",
        );
      }
      this.resetSingleHand();
      this.abortFrame();
      this.emitStatus({
        mode: this.voiceActive ? "voice" : "idle",
        label: this.voiceActive ? "正在聆听…" : "小指靠嘴（保持一下开始聆听）",
        voiceActive: this.voiceActive,
        pausedByGesture: false,
        frameRect: null,
      });
      return;
    }
    this.voiceBlocked = false;
    this.voiceSince = 0;

    /* ——— ③ 双手取景（反手食指拍摄像头 / L 形红框提示） ——— */
    if (this.updateFrame(now, hands, handThumbs, gestures, screen)) {
      this.resetPalmZoom();
      return;
    }

    /* ——— ④ 单手指档位 ——— */
    if (handThumbs.length === 0) {
      // 手完全离开画面：正在用的档位先进入识别丢失冷却（冻结），超时才退出并松开按住的键
      if (this.layer !== "none" && this.holdLayer(now, th)) {
        this.updatePalmZoom(null, now, th, enabled.zoom);
        return;
      }
      this.resetSingleHand();
      this.updatePalmZoom(null, now, th, enabled.zoom);
      this.emitStatus(this.idleStatus(null));
      return;
    }

    const trackpadEnabled = enabled.scroll || enabled.rightClick || enabled.rightDrag;

    // 手掌开合缩放（攥拳 ↔ 张掌）：独立于档位，取画面里最像缩放的一只手
    const zoomInfo =
      handThumbs.find((item) => palmZoomShape(item.hand) !== null) ?? handThumbs[0];
    this.updatePalmZoom(palmZoomShape(zoomInfo.hand), now, th, enabled.zoom);

    const canCursor = (hand: HandFeatures): boolean => enabled.cursor && hand.pointing;
    const canTrackpad = (hand: HandFeatures): boolean => trackpadEnabled && isTwoFingerPose(hand);
    const findLayerOwner = (ok: (hand: HandFeatures) => boolean): HandThumb | null => {
      const exact = handThumbs.find((item) => item.key === this.layerKey);
      if (exact) return exact;
      // 左右手标签抖动：画面里只有一只手且手型符合当前档位，就继续认它
      if (handThumbs.length === 1 && ok(handThumbs[0].hand)) return handThumbs[0];
      return null;
    };

    // 已有档位：手型对得上就继续；手型走样先冻结保持（期间仍处理拇指按键），
    // 同时允许另一只手 / 同一只手的新手型并行起档，到时间直接换挡，不再被 lostCooldown 拖住。
    if (this.layer === "cursor") {
      const owner = findLayerOwner(canCursor);
      if (owner && enabled.cursor && owner.hand.pointing) {
        this.layerKey = owner.key;
        this.layerLostSince = 0;
        this.trackpadSince = 0;
        this.updateCursor(owner.hand, owner.thumb, screen, gestures, enabled, false);
        return;
      }
      const alt = handThumbs.find((item) => canTrackpad(item.hand));
      if (alt) {
        if (this.trackpadSince === 0) this.trackpadSince = now;
        if (now - this.trackpadSince >= TRACKPAD_ARM_MS) {
          this.exitCursor();
          this.trackpadSince = 0;
          this.layerKey = alt.key;
          this.enterTrackpad(alt.hand, screen);
          this.updateTrackpad(alt.hand, alt.thumb, now, screen, gestures, enabled, false);
          return;
        }
      } else {
        this.trackpadSince = 0;
      }
      if (owner) {
        if (this.holdLayer(now, th)) {
          this.updateCursor(owner.hand, owner.thumb, screen, gestures, enabled, true);
          return;
        }
      } else if (this.holdLayer(now, th)) {
        return;
      }
      this.exitCursor();
    } else if (this.layer === "trackpad") {
      const owner = findLayerOwner(canTrackpad);
      if (owner && trackpadEnabled && isTwoFingerPose(owner.hand)) {
        this.layerKey = owner.key;
        this.layerLostSince = 0;
        this.cursorSince = 0;
        this.updateTrackpad(owner.hand, owner.thumb, now, screen, gestures, enabled, false);
        return;
      }
      const alt = handThumbs.find((item) => canCursor(item.hand));
      if (alt) {
        if (this.cursorSince === 0) this.cursorSince = now;
        if (now - this.cursorSince >= POINTER_ENTER_MS) {
          this.exitTrackpad();
          this.cursorSince = 0;
          this.layer = "cursor";
          this.layerKey = alt.key;
          this.layerLostSince = 0;
          this.ensureCursor(screen);
          this.leftDown = false;
          this.leftMoved = false;
          this.resetPalmZoom();
          this.updateCursor(alt.hand, alt.thumb, screen, gestures, enabled, false);
          return;
        }
      } else {
        this.cursorSince = 0;
      }
      if (owner) {
        if (this.holdLayer(now, th)) {
          this.updateTrackpad(owner.hand, owner.thumb, now, screen, gestures, enabled, true);
          return;
        }
      } else if (this.holdLayer(now, th)) {
        return;
      }
      this.exitTrackpad();
    }

    // 双指档：两指整体滑动 = 滚轮；拇指按 = 右键
    const tpInfo = handThumbs.find((item) => canTrackpad(item.hand));
    if (tpInfo) {
      if (this.trackpadSince === 0) this.trackpadSince = now;
      if (now - this.trackpadSince < TRACKPAD_ARM_MS) {
        this.emitStatus(this.idleStatus(tpInfo.hand, "双指档准备…"));
        return;
      }
      this.trackpadSince = 0;
      this.cursorSince = 0;
      this.layerKey = tpInfo.key;
      this.enterTrackpad(tpInfo.hand, screen);
      this.updateTrackpad(tpInfo.hand, tpInfo.thumb, now, screen, gestures, enabled, false);
      return;
    }
    this.trackpadSince = 0;

    // 光标档：食指指向 + 拇指按键
    const ptInfo = handThumbs.find((item) => canCursor(item.hand));
    if (ptInfo) {
      if (this.cursorSince === 0) this.cursorSince = now;
      if (now - this.cursorSince < POINTER_ENTER_MS) {
        this.emitStatus(this.idleStatus(ptInfo.hand, "指向准备…"));
        return;
      }
      this.layer = "cursor";
      this.layerKey = ptInfo.key;
      this.cursorSince = 0;
      this.layerLostSince = 0;
      this.trackpadSince = 0;
      this.ensureCursor(screen);
      this.leftDown = false;
      this.leftMoved = false;
      this.resetPalmZoom();
      this.updateCursor(ptInfo.hand, ptInfo.thumb, screen, gestures, enabled, false);
      return;
    }
    this.cursorSince = 0;

    /* ——— ⑤ 其余手型（握拳 / 张掌 / 四指 / 三指 / 过渡帧） ——— */
    if (now < this.zoomFlashUntil) {
      this.emitStatus({
        mode: "zoom",
        label: this.zoomFlashDir > 0 ? "张掌：放大 10%" : "攥拳：缩小 10%",
        voiceActive: false,
        pausedByGesture: false,
        frameRect: null,
      });
      return;
    }
    this.emitStatus(this.idleStatus(primary));
  }
}
