/**
 * 前后端共享的数据形状（与 Rust 侧 `Serialize` 字段一一对应）。
 *
 * ⚠️ 命令参数：Tauri 会把前端的 **camelCase 自动转成后端的 snake_case**
 * （`dataUrl` → `data_url`）；但放进 `serde_json::Value` 的**对象内部字段不会转**，
 * 比如动作 `{ type: "macro", macroId }`、配置里的 `customGestures` —— 那些按这里的写法来。
 */

/* ═══════════════════════ 配置 ═══════════════════════ */

export interface SystemSettings {
  autostart: boolean;
  debugOnStart: boolean;
  /** 主界面（识别界面）是否置顶 */
  alwaysOnTop: boolean;
  launchMain: boolean;
  /** 语音 HUD 悬浮窗（桌面右下角透明置顶：语音识别圆环 + 波形 / 文字 / 👍👎 面板，只在语音输入时出现） */
  hud: boolean;
  /** 离开自动黑屏：人脸和手都不存在满 3 秒显示纯黑隐私遮罩（鼠标穿透、抓屏隐藏），检测到即恢复 */
  privacyBlank: boolean;
  theme: "light" | "dark";
}

export interface ModelSelection {
  /** 手部关键点（必选，单选） */
  hand: string;
  /** 手势分类（可选） */
  gesture: string;
  /** 人脸关键点（可选，语音激活 / 嘘手势用） */
  face: string;
  /** 语音识别（可选，语音输入用） */
  asr: string;
  /** VAD 断句（可选，语音实时出字用；silero） */
  vad: string;
}

export interface HardwareSettings {
  cameraId: string;
  cameraLabel: string;
  mirror: boolean;
  micName: string;
  micGain: number;
  fps: number;
  width: number;
  height: number;
}

export interface GestureEnabled {
  cursor: boolean;
  leftClick: boolean;
  rightClick: boolean;
  rightDrag: boolean;
  drag: boolean;
  scroll: boolean;
  zoom: boolean;
  voice: boolean;
  shot: boolean;
  /** 一正一反 L 形手：红框提示（只锁定红框指出位置，不截图） */
  highlight: boolean;
  shh: boolean;
}

export interface GestureThresholds {
  /** 拇指内扣压掌：拇指尖到掌心距离 / 手掌尺寸 小于它算按下（光标档左键 / 双指档右键 / 取景快门） */
  thumbPress: number;
  scrollGain: number;
  cursorSmooth: number;
  /** 手势突然识别不到时冷却保持多久（ms）：期间动作立即冻结不继续，重新识别到接着用，超时才退出 */
  lostCooldownMs: number;
  /** 手掌开合缩放：每次缩放后的等待区（ms，至少 2 秒），期间手型变化只更新基线不触发 */
  zoomCooldownMs: number;
  /** 小指靠嘴保持多久开始聆听（ms） */
  voiceHoldMs: number;
  /** 双手食指取景保持稳定多久锁框（ms） */
  frameHoldMs: number;
  shhRatio: number;
}

export interface GestureSettings {
  enabled: GestureEnabled;
  thresholds: GestureThresholds;
  /** 摄像头画面边缘留白（0~0.3）：指尖要伸到多靠边才碰到屏幕边缘 */
  cursorMargin: number;
  cursorSpeed: number;
  swipeScroll: boolean;
  /** 单手指向截图必须手背朝镜头（反手） */
  /** （旧版单手截图遗留字段，保留兼容旧配置） */
  shotUseBackOfHand: boolean;
  shotCropMode: "fingertips" | "box" | "full";
  shotMinCrop: number;
}

/** 可执行动作（自定义手势 / 语音指令共用；Rust `features/action.rs` 解释） */
export type Action =
  | { type: "none" }
  | { type: "launch"; target: string }
  | { type: "keys"; keys: string[] }
  | { type: "media"; key: string }
  | { type: "macro"; macroId: string }
  | { type: "window"; window: "main" | "settings" | "debug" }
  | { type: "shot" }
  | { type: "text"; text: string }
  | { type: "wait"; ms: number };

export interface VoiceCommand {
  id: string;
  /** 展示用的说法 */
  phrase: string;
  /** 命中关键词（识别文本包含任意一个就算命中） */
  keywords: string[];
  action: Action;
  enabled: boolean;
}

export interface VoiceSettings {
  /** 小指尖到嘴唇中心距离 / 手掌尺寸 小于它才算「靠近嘴巴」 */
  nearMouthRatio: number;
  /** 手势 + 靠近保持多久开始录音 */
  holdMs: number;
  /** 松开后延迟多久停止（防止说话时手抖断句） */
  releaseDelayMs: number;
  /** 没命中语音指令时，焦点在输入框里是否自动把识别文字打进去 */
  autoType: boolean;
  /** 自动输入完成后是否补一个回车 */
  enterAfterType: boolean;
  /** 没命中指令且焦点不在输入框时，把文字写进剪贴板 */
  copyWhenNoFocus: boolean;
  commands: VoiceCommand[];
}

export interface CustomGesture {
  id: string;
  name: string;
  /** pose = 单姿势；sequence = 连续动作 */
  kind: "pose" | "sequence";
  /**
   * 三遍录制样本：`samples[第几遍][帧][63 维特征]`
   * - 单姿势：每遍 1 帧
   * - 连续动作：每遍重采样成 12 帧
   */
  samples: number[][][];
  action: Action;
  enabled: boolean;
  threshold?: number;
  createdAt: number;
}

export interface MacroStep {
  kind: "key" | "button" | "move" | "wheel" | "text" | "wait";
  delayMs: number;
  key?: string;
  down?: boolean;
  button?: string;
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  text?: string;
}

export interface MacroDef {
  id: string;
  name: string;
  steps: MacroStep[];
  createdAt: number;
}

export interface ShotSettings {
  frameBorder: number;
  autoCrop: boolean;
}

export interface Settings {
  system: SystemSettings;
  models: ModelSelection;
  hardware: HardwareSettings;
  gestures: GestureSettings;
  voice: VoiceSettings;
  customGestures: CustomGesture[];
  macros: MacroDef[];
  shot: ShotSettings;
}

/* ═══════════════════════ 启动引导 / 模型 ═══════════════════════ */

export interface AppInfo {
  name: string;
  version: string;
  author: string;
  github: string;
  identifier: string;
  root: string;
  modelsDir: string;
  shotsDir: string;
  logDir: string;
  /** 运行平台：`windows` / `macos` */
  platform: string;
}

export interface ScreenInfo {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

export interface HardwareInfo {
  cpuCores: number;
  memoryMb: number;
}

export interface ModelView {
  id: string;
  tab: "gesture" | "voice";
  kind: "hand" | "gesture" | "face" | "asr" | "vad";
  title: string;
  summary: string;
  license: string;
  installed: boolean;
  active: boolean;
  builtin: boolean;
  dir: string;
  fileUrl: string;
  primaryFile: string;
  family: string;
  archive: boolean;
  totalSize: number;
}

export interface Bootstrap {
  configured: boolean;
  settings: Settings;
  info: AppInfo;
  screen: ScreenInfo;
  models: ModelView[];
  suspended: boolean;
  windowLabel: string;
}

export interface ModelProgress {
  id: string;
  phase: "download" | "extract" | "done" | "error";
  received: number;
  total: number;
  percent: number;
  message: string;
}

/* ═══════════════════════ 截图 ═══════════════════════ */

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ScreenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ShotMeta {
  id: string;
  url: string;
  width: number;
  height: number;
  screenX: number;
  screenY: number;
  scale: number;
  at: number;
  precrop: CropRect | null;
}

export interface HistoryView {
  id: string;
  url: string;
  width: number;
  height: number;
  at: number;
}

export interface FramePayload {
  x: number;
  y: number;
  w: number;
  h: number;
  originX: number;
  originY: number;
  scale: number;
  visible: boolean;
  /** 取景目标：`camera` = 反手双手食指拍摄像头（框内实时预览）；`highlight` = 一正一反 L 形红框提示（不截图） */
  mode: "camera" | "highlight";
  /** 取景框是否已锁定（稳定后锁定；拍摄像头锁定后拇指按 = 快门，红框提示只锁定不截图） */
  locked: boolean;
}

/* ═══════════════════════ 输入 / 语音 ═══════════════════════ */

export interface TextFocus {
  focused: boolean;
  caret: boolean;
  title: string;
  class: string;
  ownWindow: boolean;
}
