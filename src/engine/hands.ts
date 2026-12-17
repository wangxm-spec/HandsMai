/**
 * MediaPipe 手部任务封装（`@mediapipe/tasks-vision`，WASM 运行时放 `public/mediapipe`）。
 *
 * 为什么直接用 tasks-vision 而不是 `tauri-plugin-mediapipe` 的 JS 引擎：
 * 插件的模型缓存固定在 `%APPDATA%`，而 HandsMai 要做**绿色版**（模型在
 * `resource/models/` 里、用户自己下载 / 拷目录），所以推理在 WebView 里跑，
 * 模型文件由 Rust 的 `hm-media://` 协议直接喂给这里的 `modelAssetPath`。
 * Rust 侧的 `tauri-plugin-mediapipe` 插件仍然注册着（见 `lib.rs`）。
 *
 * ## 输入必须是**镜像后**的画布
 * 摄像头原图是「别人看你」的方向，镜像后才是照镜子的方向：手往右移，画面里的手也往右移。
 * 镜像由调用方（runtime / 录制弹窗）负责。
 *
 * ⚠️ tasks-vision（0.10.5 起）的 handedness 以「被摄者真实的手」为准，**传入镜像画面时
 * 左右会对调**（官方文档明确说明）。所以这里在解析时换回用户实际的左右手，
 * 上层拿到的 `hand.handedness` 才是真正的左右手；`palmFacing`（掌心/手背判断）依赖它。
 *
 * ## 输出
 * - `hands`：最多两只手的 21 点 + 真实左右手 + 置信度；
 * - `gestureLabel`：可选的手势分类（只有激活了「手势分类」模型才跑）。
 */

import { FilesetResolver, GestureRecognizer, HandLandmarker } from "@mediapipe/tasks-vision";
import type { HandFrame } from "@/engine/geometry";

export interface HandDetectResult {
  hands: HandFrame[];
  gestureLabel: string;
  gestureScore: number;
}

export interface HandTrackerOptions {
  handModelUrl: string;
  /** 手势分类模型（可选；空串 = 不加载） */
  gestureModelUrl?: string;
  /** WASM 运行时目录（`public/mediapipe`） */
  wasmBase?: string;
  numHands?: number;
}

export class HandTracker {
  private readonly landmarker: HandLandmarker;
  private readonly recognizer: GestureRecognizer | null;
  private lastTimestamp = 0;
  /** 手势分类结果缓存：`GestureRecognizer` 内部是另一整套手部检测 + 分类，不能每帧跑 */
  private lastGestureTs = -1;
  private lastGestureLabel = "";
  private lastGestureScore = 0;

  private constructor(landmarker: HandLandmarker, recognizer: GestureRecognizer | null) {
    this.landmarker = landmarker;
    this.recognizer = recognizer;
  }

  static async create(options: HandTrackerOptions): Promise<HandTracker> {
    const wasmBase = options.wasmBase ?? "/mediapipe";
    const fileset = await FilesetResolver.forVisionTasks(wasmBase);
    const numHands = options.numHands ?? 2;

    const createLandmarker = async (delegate: "GPU" | "CPU"): Promise<HandLandmarker> =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: options.handModelUrl, delegate },
        runningMode: "VIDEO",
        numHands,
        // 检测置信度回到官方默认 0.5：手背 / 半侧 / 边缘角度进镜头时，检测阶段更容易锁住手；
        // 追踪置信度保持 0.65，锁住后跟手背翻转依然稳定（追踪阶段靠关键点，不靠掌心纹理）
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.65,
      });

    let landmarker: HandLandmarker;
    try {
      landmarker = await createLandmarker("GPU");
    } catch (gpuError) {
      console.warn("[hands] GPU delegate 失败，回退 CPU：", gpuError);
      landmarker = await createLandmarker("CPU");
    }

    let recognizer: GestureRecognizer | null = null;
    if (options.gestureModelUrl) {
      const createRecognizer = async (delegate: "GPU" | "CPU"): Promise<GestureRecognizer> =>
        GestureRecognizer.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: options.gestureModelUrl, delegate },
          runningMode: "VIDEO",
          numHands,
          minHandDetectionConfidence: 0.7,
          minHandPresenceConfidence: 0.7,
          minTrackingConfidence: 0.65,
        });
      try {
        recognizer = await createRecognizer("GPU");
      } catch {
        try {
          recognizer = await createRecognizer("CPU");
        } catch (error) {
          // 手势分类只是辅助特征，加载失败不影响主流程
          console.warn("[hands] 手势分类模型加载失败（忽略）：", error);
          recognizer = null;
        }
      }
    }

    return new HandTracker(landmarker, recognizer);
  }

  /**
   * 识别一帧。`timestamp` 必须**严格递增**（毫秒），否则 tasks-vision 会抛错。
   */
  detect(source: HTMLCanvasElement | HTMLVideoElement, timestamp: number): HandDetectResult {
    const ts = Math.max(this.lastTimestamp + 1, Math.floor(timestamp));
    this.lastTimestamp = ts;
    const result = this.landmarker.detectForVideo(source, ts);
    const hands: HandFrame[] = [];
    for (let i = 0; i < result.landmarks.length; i += 1) {
      const categories = result.handedness?.[i] ?? result.handednesses?.[i] ?? [];
      const top = categories[0];
      // tasks-vision 的左右手以被摄者真实的手为准，喂镜像画面时官方标签会左右对调；
      // 这里换回来（原本 "Left" = 用户右手，"Right" = 用户左手）
      const label = top?.categoryName === "Left" ? "Right" : "Left";
      hands.push({
        landmarks: result.landmarks[i].map((point) => ({
          x: point.x,
          y: point.y,
          z: point.z ?? 0,
        })),
        world: result.worldLandmarks?.[i]?.map((point) => ({
          x: point.x,
          y: point.y,
          z: point.z ?? 0,
        })),
        handedness: label,
        score: top?.score ?? 0,
      });
    }

    // 手势分类模型只给界面上的参考标签用：它自带手部检测 + 特征 + 分类，每帧跑等于
    // 把整套手部推理做两遍（识别帧率掉一半、CPU / GPU 都翻倍）。最多每 500ms 更新一次。
    if (this.recognizer && ts - this.lastGestureTs >= 500) {
      this.lastGestureTs = ts;
      try {
        const recognized = this.recognizer.recognizeForVideo(source, ts);
        const top = recognized.gestures?.[0]?.[0];
        if (top && top.categoryName && top.categoryName !== "None") {
          this.lastGestureLabel = top.categoryName;
          this.lastGestureScore = top.score ?? 0;
        } else {
          this.lastGestureLabel = "";
          this.lastGestureScore = 0;
        }
      } catch {
        // 单帧分类失败不打断主流程，保留上一份标签
      }
    }
    return { hands, gestureLabel: this.lastGestureLabel, gestureScore: this.lastGestureScore };
  }

  close(): void {
    this.landmarker.close();
    this.recognizer?.close();
  }
}
