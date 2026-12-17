/**
 * 人脸关键点 + **开放的人脸互动接口**。
 *
 * ## 为什么单独封装
 * MediaPipe 不提供「嘴在哪」这种语义，只给 478 个点。这里把「嘴」相关的点
 * 收成一个稳定的 `FaceAnchor`（嘴唇中心、嘴角、嘴宽、鼻尖、双眼……），
 * 上层（语音激活、静音「嘘」手势、以后的表情 / 眨眼 / 嘟嘴互动）只认这个结构，
 * 不再自己数关键点下标。
 *
 * ## 新增一个「人脸 + 手势」互动只要注册一个 evaluator
 * ```ts
 * faceInteractions.register({
 *   id: "wink-mute",
 *   name: "眨眼静音",
 *   evaluate: (ctx) => { ... return true/false; },
 * });
 * ```
 * 引擎每帧拿 `{ anchor, hands, aspect }` 调 `evaluate`，`true` 的上升沿触发一次
 * `onTrigger`；阈值 / 冷却由注册项自己声明。内置注册了两个：
 * - `shh`：食指伸直、其余蜷起，指尖靠近嘴唇 → 持续降低音量（可关）；
 * - `near-mouth`：只算距离，不触发动作 —— 语音激活（打电话手势 + 小指靠嘴）用它。
 */

import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import type { HandFeatures, Landmark } from "@/engine/geometry";
import { dist2d } from "@/engine/geometry";

/** 人脸锚点（坐标是镜像后的归一化画面坐标） */
export interface FaceAnchor {
  /** 上唇 / 下唇内缘中点与两嘴角的平均（嘴巴中心） */
  mouthCenter: { x: number; y: number };
  /** 两嘴角（61 / 291） */
  mouthLeft: Landmark;
  mouthRight: Landmark;
  upperLip: Landmark;
  lowerLip: Landmark;
  /** 嘴宽（归一化，x 乘了宽高比 → 用 `mouthWidth` 直接比较） */
  mouthWidth: number;
  noseTip: Landmark;
  /** 左眼外角（33）/ 右眼外角（263） */
  leftEye: Landmark;
  rightEye: Landmark;
  landmarks: Landmark[];
  timestamp: number;
}

/** 人脸互动判定上下文 */
export interface FaceInteractionContext {
  anchor: FaceAnchor;
  hands: HandFeatures[];
  aspect: number;
  now: number;
}

export interface FaceInteraction {
  id: string;
  name: string;
  /** 每帧调用；返回 true 表示此刻「命中」 */
  evaluate: (ctx: FaceInteractionContext) => boolean;
  /** 连续命中多久才触发（毫秒，默认 0 = 立刻） */
  holdMs?: number;
  /** 两次触发之间最小间隔（毫秒，默认 1200） */
  cooldownMs?: number;
}

/* ───────────── 关键点下标（MediaPipe Face Mesh 官方拓扑） ───────────── */
const IDX = {
  upperLipInner: 13,
  lowerLipInner: 14,
  mouthLeft: 61,
  mouthRight: 291,
  noseTip: 1,
  leftEyeOuter: 33,
  rightEyeOuter: 263,
} as const;

/** 从 478 点里取嘴唇中心 */
export function buildFaceAnchor(
  landmarks: Landmark[],
  aspect: number,
  timestamp: number,
): FaceAnchor | null {
  if (landmarks.length < 300) return null;
  const upperLip = landmarks[IDX.upperLipInner];
  const lowerLip = landmarks[IDX.lowerLipInner];
  const mouthLeft = landmarks[IDX.mouthLeft];
  const mouthRight = landmarks[IDX.mouthRight];
  if (!upperLip || !lowerLip || !mouthLeft || !mouthRight) return null;
  const mouthCenter = {
    x: (upperLip.x + lowerLip.x + mouthLeft.x + mouthRight.x) / 4,
    y: (upperLip.y + lowerLip.y + mouthLeft.y + mouthRight.y) / 4,
  };
  const mouthWidth = dist2d(mouthLeft, mouthRight, aspect);
  return {
    mouthCenter,
    mouthLeft,
    mouthRight,
    upperLip,
    lowerLip,
    mouthWidth,
    noseTip: landmarks[IDX.noseTip],
    leftEye: landmarks[IDX.leftEyeOuter],
    rightEye: landmarks[IDX.rightEyeOuter],
    landmarks,
    timestamp,
  };
}

/** 某个指尖到嘴唇中心的距离 / 手掌尺寸（「靠近嘴巴」的统一口径） */
export function tipMouthRatio(
  hand: HandFeatures,
  tip: Landmark,
  anchor: FaceAnchor,
  aspect: number,
): number {
  return dist2d(tip, anchor.mouthCenter, aspect) / Math.max(0.02, hand.palm);
}

/**
 * 「手贴到嘴边」的几何校验（嘘 / 打电话语音共用）
 *
 * 人脸一直会出现在画面里，只算「指尖到嘴唇的距离」时，在脸前随手比划、
 * 或举手点屏幕上方都会被误判成靠嘴。这里再校验：
 * - 手在脸前的大小合理（手掌/嘴宽比值不会太小或大到遮住整张脸）；
 * - 手是从下方伸上来的（手腕在嘴下方），不是从上面盖下来；
 * - 手的中线和指尖横向都大致对准嘴唇；
 * - 指尖停在嘴的上下一个嘴宽范围内（不是只是路过）。
 */
export function handNearMouth(hand: HandFeatures, anchor: FaceAnchor, tip: Landmark): boolean {
  const mouth = anchor.mouthCenter;
  const mouthW = Math.max(0.02, anchor.mouthWidth);
  const aspect = hand.aspect;
  const sizeRatio = hand.palm / mouthW;
  if (sizeRatio < 0.9 || sizeRatio > 5.5) return false;
  if (hand.wrist.y < mouth.y + mouthW * 0.15) return false;
  if (Math.abs(hand.center.x - mouth.x) * aspect > mouthW * 1.5) return false;
  if (Math.abs(tip.x - mouth.x) * aspect > mouthW * 1.25) return false;
  if (Math.abs(tip.y - mouth.y) > mouthW * 1.1) return false;
  return true;
}

/* ═══════════════════════ 互动注册表 ═══════════════════════ */

class FaceInteractionRegistry {
  private readonly items = new Map<string, FaceInteraction>();

  register(interaction: FaceInteraction): void {
    this.items.set(interaction.id, interaction);
  }

  unregister(id: string): void {
    this.items.delete(id);
  }

  list(): FaceInteraction[] {
    return [...this.items.values()];
  }
}

/** 全局注册表：任何模块都可以 `faceInteractions.register(...)` 追加互动 */
export const faceInteractions = new FaceInteractionRegistry();

/** 内置互动：食指放在嘴边「嘘」= 持续降低音量（手掌朝向镜头 + 食指伸直其余蜷起 + 指尖靠近嘴唇） */
export function registerBuiltinFaceInteractions(): void {
  faceInteractions.register({
    id: "shh",
    name: "食指放嘴边嘘（降低音量）",
    holdMs: 220,
    cooldownMs: 0,
    evaluate: ({ anchor, hands }) =>
      hands.some((hand) => {
        // 严格指向姿势（掌心朝镜头 + 食指直 + 其余明显蜷起 + 指尖朝上）
        if (!hand.pointing) return false;
        if (tipMouthRatio(hand, hand.indexTip, anchor, hand.aspect) >= 0.62) return false;
        if (!handNearMouth(hand, anchor, hand.indexTip)) return false;
        // 食指要竖在嘴唇前：指根在鼻子下方、指节到指尖接近竖直
        const lm = hand.landmarks;
        const rise = lm[5].y - lm[8].y;
        const tilt = Math.abs(hand.indexTip.x - lm[5].x) * hand.aspect;
        if (rise <= 0 || rise < tilt * 1.4) return false;
        return lm[5].y > anchor.noseTip.y;
      }),
  });
}

/** 单个注册项的运行态（连续命中计时 / 冷却 / 本次命中是否已触发） */
export interface InteractionState {
  active: boolean;
  since: number;
  lastFired: number;
  /** 当前这一段连续命中是否已经触发过：必须移开再重新比才算下一次 */
  fired: boolean;
}

export class FaceInteractionRunner {
  private readonly states = new Map<string, InteractionState>();

  /** 注册项有变化（比如设置里关掉了）时调用，清掉不存在的 */
  sync(ids: string[]): void {
    for (const id of [...this.states.keys()]) {
      if (!ids.includes(id)) this.states.delete(id);
    }
  }

  /** 某个互动此刻是否正在连续命中（「嘘」这种需要持续按住重复触发时用） */
  isActive(id: string): boolean {
    return this.states.get(id)?.active === true;
  }

  /**
   * 每帧调用：返回这一刻**新触发**的互动。
   *
   * 同一次连续命中只触发一次（触发后置 `fired`，必须等姿势消失再重新保持才算下一次）。
   * 否则像「嘘」这种切换类动作，手在嘴边多停两秒就会被冷却反复触发，静音切来切去。
   */
  tick(ctx: FaceInteractionContext): FaceInteraction[] {
    const fired: FaceInteraction[] = [];
    for (const item of faceInteractions.list()) {
      if (!this.states.has(item.id)) {
        this.states.set(item.id, { active: false, since: 0, lastFired: 0, fired: false });
      }
      const state = this.states.get(item.id)!;
      const hit = item.evaluate(ctx);
      if (!hit) {
        state.active = false;
        state.since = 0;
        state.fired = false;
        continue;
      }
      if (!state.active) {
        state.active = true;
        state.since = ctx.now;
        state.fired = false;
      }
      if (state.fired) continue;
      const holdMs = item.holdMs ?? 0;
      const cooldownMs = item.cooldownMs ?? 1200;
      const cooled = state.lastFired === 0 || ctx.now - state.lastFired >= cooldownMs;
      if (ctx.now - state.since >= holdMs && cooled) {
        state.lastFired = ctx.now;
        state.fired = true;
        fired.push(item);
      }
    }
    return fired;
  }
}

/* ═══════════════════════ Face Landmarker 封装 ═══════════════════════ */

export class FaceTracker {
  private readonly landmarker: FaceLandmarker;
  private lastTimestamp = 0;

  private constructor(landmarker: FaceLandmarker) {
    this.landmarker = landmarker;
  }

  static async create(modelUrl: string, wasmBase = "/mediapipe"): Promise<FaceTracker> {
    const fileset = await FilesetResolver.forVisionTasks(wasmBase);
    const create = async (delegate: "GPU" | "CPU"): Promise<FaceLandmarker> =>
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: modelUrl, delegate },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false,
      });
    let landmarker: FaceLandmarker;
    try {
      landmarker = await create("GPU");
    } catch (gpuError) {
      console.warn("[face] GPU delegate 失败，回退 CPU：", gpuError);
      landmarker = await create("CPU");
    }
    return new FaceTracker(landmarker);
  }

  /** 识别一帧，返回嘴位锚点（没人脸 = null） */
  detect(
    source: HTMLCanvasElement | HTMLVideoElement,
    timestamp: number,
    aspect: number,
  ): FaceAnchor | null {
    const ts = Math.max(this.lastTimestamp + 1, Math.floor(timestamp));
    this.lastTimestamp = ts;
    const result = this.landmarker.detectForVideo(source, ts);
    const face = result.faceLandmarks?.[0];
    if (!face || face.length === 0) return null;
    const landmarks = face.map((point) => ({ x: point.x, y: point.y, z: point.z ?? 0 }));
    return buildFaceAnchor(landmarks, aspect, ts);
  }

  close(): void {
    this.landmarker.close();
  }
}
