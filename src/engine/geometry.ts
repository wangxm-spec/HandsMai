/**
 * 手部几何：把 MediaPipe 的 21 个关键点变成手势判定要用的特征。
 *
 * ## 坐标口径
 * 关键点来自**镜像后**的画面（x 向右 = 屏幕上向右），所以坐标可以直接映射到屏幕。
 * 所有距离都乘画面宽高比 `aspect = 宽 / 高`，避免「横向距离被压扁」。
 *
 * ## 反手（手背朝镜头）怎么判
 * `HandTracker` 已把 tasks-vision 在镜像画面下对调的左右手标签换回用户真实左右手，
 * 所以这里 `hand.handedness` 的 `Right` 就是右手。用掌根 → 食指根 / 小指根 的二维叉积
 * 符号判断掌心朝向：右手掌心朝镜头时食指根在左、小指根在右，叉积为正；左手相反。
 * 符号与 handedness 对得上 = 掌心朝镜头；对不上 = 手背朝镜头（反手）。
 *
 * ⚠️ 之前这里沿用了旧版 tasks-vision 的标签约定（以为镜像画面里 Right 就是右手），
 * 导致 `palmFacing` 实际是反的（手背被当成掌心）—— 已由 `HandTracker` 换标签修正。
 */

export interface Landmark {
  x: number;
  y: number;
  z: number;
}

/** 只要平面坐标的点（掌心中心、嘴心这类派生点没有 z） */
export type Point2D = { x: number; y: number };

export interface HandFrame {
  landmarks: Landmark[];
  world?: Landmark[];
  handedness: "Left" | "Right";
  score: number;
}

export type FingerName = "thumb" | "index" | "middle" | "ring" | "pinky";

export interface HandFeatures {
  handedness: "Left" | "Right";
  score: number;
  /** 画面宽高比（宽 / 高） */
  aspect: number;
  landmarks: Landmark[];
  /** 手掌尺寸（手腕 → 中指根，归一化单位乘了宽高比） */
  palm: number;
  /** 掌心中心（归一化画面坐标） */
  center: { x: number; y: number };
  fingers: Record<FingerName, boolean>;
  extendedCount: number;
  thumbTip: Landmark;
  indexTip: Landmark;
  middleTip: Landmark;
  pinkyTip: Landmark;
  wrist: Landmark;
  /** 拇指-食指指尖距离 / 手掌尺寸 */
  pinchIndex: number;
  /** 拇指-中指指尖距离 / 手掌尺寸 */
  pinchMiddle: number;
  /** 拇指-小指指尖距离 / 手掌尺寸 */
  pinchPinky: number;
  /**
   * 五指开合度：拇指尖到其余四指指尖的平均距离 ÷ 手掌尺寸（诊断特征，不绑定手势）。
   */
  mouth: number;
  /** 掌心是否朝向镜头；false = 手背朝镜头（反手） */
  palmFacing: boolean;
  /**
   * 严格的「食指指向」：掌心朝镜头 + 食指足够直 + 其余三指明显蜷曲 + 食指尖在手腕上方。
   * 光标控制只认这个判定；宽松的「只有食指伸」会把自然放松 / 下垂的手也当成指向。
   */
  pointing: boolean;
  /**
   * 食指单指姿势（不看掌心朝向）：食指够直 + 其余三指明显蜷曲 + 指尖在手腕上方。
   * 光标档（正手）= `palmFacing && indexPose`；双手取景正反手共用这个判定。
   */
  indexPose: boolean;
  /** 拇指尖到掌心中心的距离 / 手掌尺寸（拇指内扣压掌时变小，光标档的左键 / 取景的快门） */
  thumbPalm: number;
  /** 拇指尖落在掌心的深度：0 = 食指根-小指根连线（MCP 线），1 = 手腕；负 = 还停在手指一侧 */
  thumbInPalm: number;
  /**
   * 拇指尖沿指根连线（食指根 5 → 小指根 17）的横向位置：
   * 0 = 食指根，1 = 小指根；负 = 还停在食指一侧（拇指没内扣，只是搭在掌边）。
   * 内扣压掌时拇指尖跨过食指根线进入掌心 → 接近 0~0.6。
   */
  thumbAcross: number;
  /** 拇指指节弯曲角（2-3-4，度）：内扣按压时明显变小，伸直时接近 180 */
  thumbIpAngle: number;
  /** 拇指 MCP → 指尖长度 / 手掌尺寸（伸直时大，蜷起时小） */
  thumbLength: number;
  /** 拇指尖高出指根连线（5-17 中点）的距离 / 手掌尺寸：正 = 在指根线以上，负 = 以下 */
  thumbAbove: number;
  /** 食指 / 中指 / 无名指 / 小指里蜷起的根数（0~4，竖大拇指 / 握拳判定用） */
  foldedCount: number;
  /** 竖大拇指 👍：四指至少三指蜷起 + 拇指伸直伸出明显高于指根连线、且远离其余指尖 */
  thumbUp: boolean;
  /** 竖大拇指朝下 👎：四指至少三指蜷起 + 拇指伸直伸出明显低于指根连线、且远离其余指尖 */
  thumbDown: boolean;
  /** 63 维姿态向量（平移到手腕 + 按手掌尺寸归一化），自定义手势匹配用 */
  vector: number[];
}

export const FINGER_TIPS: Record<FingerName, number> = {
  thumb: 4,
  index: 8,
  middle: 12,
  ring: 16,
  pinky: 20,
};

export function dist2d(a: Point2D, b: Point2D, aspect: number): number {
  const dx = (a.x - b.x) * aspect;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

export function dist3d(a: Landmark, b: Landmark, aspect: number): number {
  const dx = (a.x - b.x) * aspect;
  const dy = a.y - b.y;
  const dz = (a.z - b.z) * aspect;
  return Math.hypot(dx, dy, dz);
}

/** 以 b 为顶点的夹角（度） */
export function angleAt(a: Point2D, b: Point2D, c: Point2D, aspect: number): number {
  const v1x = (a.x - b.x) * aspect;
  const v1y = a.y - b.y;
  const v2x = (c.x - b.x) * aspect;
  const v2y = c.y - b.y;
  const len = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
  if (len < 1e-8) return 0;
  const cos = Math.min(1, Math.max(-1, (v1x * v2x + v1y * v2y) / len));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** 姿态向量：21 点相对手腕平移、按手掌尺寸缩放（x 乘宽高比） */
export function buildPoseVector(
  landmarks: Landmark[],
  aspect: number,
  palm: number,
  wrist: Landmark,
): number[] {
  const scale = palm > 1e-5 ? palm : 1;
  const out: number[] = [];
  for (const point of landmarks) {
    out.push(((point.x - wrist.x) * aspect) / scale);
    out.push((point.y - wrist.y) / scale);
    out.push((point.z * aspect * 0.5) / scale);
  }
  return out;
}

/** 从一帧手部关键点算特征 */
export function buildHandFeatures(hand: HandFrame, aspect: number): HandFeatures {
  const lm = hand.landmarks;
  const wrist = lm[0];
  const palm = Math.max(0.02, dist2d(lm[0], lm[9], aspect));
  const center = {
    x: (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5,
    y: (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5,
  };

  const isExtended = (tip: number, pip: number, mcp: number): boolean => {
    const tipFar = dist2d(lm[tip], wrist, aspect) > dist2d(lm[pip], wrist, aspect) * 1.08;
    const straight = angleAt(lm[mcp], lm[pip], lm[tip], aspect) > 140;
    return tipFar && straight;
  };
  const index = isExtended(8, 6, 5);
  const middle = isExtended(12, 10, 9);
  const ring = isExtended(16, 14, 13);
  const pinky = isExtended(20, 18, 17);
  // 拇指：指节伸直 + 指尖离食指根足够远（蜷在掌心时距离近、指节弯）
  const thumbStraight = angleAt(lm[2], lm[3], lm[4], aspect) > 148;
  const thumbFar = dist2d(lm[4], lm[9], aspect) > palm * 0.92;
  const thumb = thumbStraight && thumbFar;

  const fingers = { thumb, index, middle, ring, pinky };
  const extendedCount = [thumb, index, middle, ring, pinky].filter(Boolean).length;

  const pinchIndex = dist2d(lm[4], lm[8], aspect) / palm;
  const pinchMiddle = dist2d(lm[4], lm[12], aspect) / palm;
  const pinchPinky = dist2d(lm[4], lm[20], aspect) / palm;
  const mouth =
    (dist2d(lm[4], lm[8], aspect) +
      dist2d(lm[4], lm[12], aspect) +
      dist2d(lm[4], lm[16], aspect) +
      dist2d(lm[4], lm[20], aspect)) /
    (4 * palm);

  // 掌心朝向：掌根 → 食指根 / 小指根 的叉积
  const ax = (lm[5].x - lm[0].x) * aspect;
  const ay = lm[5].y - lm[0].y;
  const bx = (lm[17].x - lm[0].x) * aspect;
  const by = lm[17].y - lm[0].y;
  const cross = ax * by - ay * bx;
  const expectedSign = hand.handedness === "Right" ? 1 : -1;
  const palmFacing = cross * expectedSign > 0;

  // 严格指向：蜷起的手指要明显弯曲（或指尖已缩回指节以内），食指要够直、够长
  const isCurled = (tip: number, pip: number, mcp: number): boolean => {
    if (isExtended(tip, pip, mcp)) return false;
    const bent = angleAt(lm[mcp], lm[pip], lm[tip], aspect) < 128;
    const tucked = dist2d(lm[tip], wrist, aspect) < dist2d(lm[pip], wrist, aspect) * 1.04;
    return bent || tucked;
  };
  const straightIndex =
    index &&
    angleAt(lm[5], lm[6], lm[8], aspect) > 150 &&
    dist2d(lm[8], wrist, aspect) > dist2d(lm[6], wrist, aspect) * 1.1;
  const othersCurled = isCurled(12, 10, 9) && isCurled(16, 14, 13) && isCurled(20, 18, 17);
  // 指尖在手腕上方（手垂下去时食指朝下，不算指向）
  const indexPose = straightIndex && othersCurled && lm[8].y < lm[0].y - 0.02;
  const pointing = palmFacing && indexPose;

  // 拇指内扣压掌：拇指尖到掌心中心的距离（越小越接近按下），
  // 以及拇指尖落进掌心的深度（MCP 线 5-17 为 0，手腕为 1；停在蜷起的手指上为负）。
  // 两个量一起用：自然蜷在掌侧 / 搭在手指上的拇指离掌心远或在 MCP 线之上，不会误判成按下。
  const mcpMid = { x: (lm[5].x + lm[17].x) / 2, y: (lm[5].y + lm[17].y) / 2 };
  const palmDx = (lm[0].x - mcpMid.x) * aspect;
  const palmDy = lm[0].y - mcpMid.y;
  const palmLen2 = Math.max(1e-8, palmDx * palmDx + palmDy * palmDy);
  const thumbDx = (lm[4].x - mcpMid.x) * aspect;
  const thumbDy = lm[4].y - mcpMid.y;
  const thumbInPalm = (thumbDx * palmDx + thumbDy * palmDy) / palmLen2;
  const thumbPalm = dist2d(lm[4], center, aspect) / palm;

  // 拇指横向位置：沿食指根 → 小指根连线投影（0 = 食指根，1 = 小指根）。
  // 「自然指人」时拇指常搭在食指外侧 / 掌边（负值），内扣压掌时指尖跨过食指根进入掌心（正值）。
  const spanX = (lm[17].x - lm[5].x) * aspect;
  const spanY = lm[17].y - lm[5].y;
  const spanLen2 = Math.max(1e-8, spanX * spanX + spanY * spanY);
  const thumbAcross =
    (((lm[4].x - lm[5].x) * aspect) * spanX + (lm[4].y - lm[5].y) * spanY) / spanLen2;
  const thumbIpAngle = angleAt(lm[2], lm[3], lm[4], aspect);
  const thumbLength = dist2d(lm[2], lm[4], aspect) / palm;

  // 竖大拇指 👍 / 👎：
  // - 四指至少三指蜷起（允许小指 / 无名指有一根没被识别成蜷起，实际做 👍 时很常见）；
  // - 拇指从 MCP 到指尖足够长、指节基本伸直（伸直时才够长）；
  // - 拇指尖离蜷起的手指 / 掌心足够远（排除握拳时拇指压在指节上的情况）；
  // - 拇指尖相对指根连线明显朝上 / 朝下，且拇指本身大致竖直（朝侧面伸不算）。
  // 注：官方样本实测「拇指长度≈0.60、高出指根线≈0.89、到掌心≈1.07」，旧阈值 0.55/0.35/0.8
  // 全都贴着样本值，真实手掌稍松 / 稍斜 / 稍远就掉到线下 → 已放宽并改用更有区分度的
  // 「拇指尖到掌心距离 thumbPalm」「到蜷起指尖距离」（握拳时分别只有 0.65 / 0.26）。
  const foldedCount = [index, middle, ring, pinky].filter((value) => !value).length;
  const thumbFingerGap = Math.min(
    dist2d(lm[4], lm[8], aspect),
    dist2d(lm[4], lm[12], aspect),
    dist2d(lm[4], lm[16], aspect),
    dist2d(lm[4], lm[20], aspect),
  );
  const thumbOut =
    foldedCount >= 3 &&
    thumbLength > 0.42 &&
    thumbIpAngle > 115 &&
    thumbFingerGap > palm * 0.38 &&
    thumbPalm > 0.72;
  const thumbVertical =
    Math.abs(lm[4].y - lm[2].y) >= Math.abs((lm[4].x - lm[2].x) * aspect) * 0.35;
  const thumbAbove = (mcpMid.y - lm[4].y) / palm;
  const imageUp = thumbOut && thumbVertical && thumbAbove > 0.25;
  const imageDown = thumbOut && thumbVertical && thumbAbove < -0.25;

  // 第二套判定：用 MediaPipe 的世界坐标（米制 3D，与画幅宽高比 / 手离镜头远近无关）再算一遍。
  // 真实摄像头里归一化像素坐标会受手倾斜、透视影响，两套取「或」——任一套认出来都算，
  // 世界坐标缺失（如离线测试帧）时自动只用图像坐标。
  let worldUp = false;
  let worldDown = false;
  const world = hand.world && hand.world.length === 21 ? hand.world : null;
  if (world) {
    const wpalm = Math.max(0.02, dist3d(world[0], world[9], 1));
    const wAngle = (a: number, b: number, c: number): number => {
      const v1x = world[a].x - world[b].x;
      const v1y = world[a].y - world[b].y;
      const v1z = world[a].z - world[b].z;
      const v2x = world[c].x - world[b].x;
      const v2y = world[c].y - world[b].y;
      const v2z = world[c].z - world[b].z;
      const len = Math.hypot(v1x, v1y, v1z) * Math.hypot(v2x, v2y, v2z);
      if (len < 1e-8) return 0;
      const cos = Math.min(1, Math.max(-1, (v1x * v2x + v1y * v2y + v1z * v2z) / len));
      return (Math.acos(cos) * 180) / Math.PI;
    };
    const wCenter = {
      x: (world[0].x + world[5].x + world[9].x + world[13].x + world[17].x) / 5,
      y: (world[0].y + world[5].y + world[9].y + world[13].y + world[17].y) / 5,
      z: (world[0].z + world[5].z + world[9].z + world[13].z + world[17].z) / 5,
    };
    const wGap =
      Math.min(
        dist3d(world[4], world[8], 1),
        dist3d(world[4], world[12], 1),
        dist3d(world[4], world[16], 1),
        dist3d(world[4], world[20], 1),
      ) / wpalm;
    const wOut =
      foldedCount >= 3 &&
      dist3d(world[2], world[4], 1) / wpalm > 0.45 &&
      wAngle(2, 3, 4) > 115 &&
      wGap > 0.45 &&
      dist3d(world[4], wCenter, 1) / wpalm > 0.85;
    const wVertical =
      Math.abs(world[4].y - world[2].y) >= Math.abs(world[4].x - world[2].x) * 0.35;
    const wAbove = ((world[5].y + world[17].y) / 2 - world[4].y) / wpalm;
    worldUp = wOut && wVertical && wAbove > 0.3;
    worldDown = wOut && wVertical && wAbove < -0.3;
  }
  const thumbUp = imageUp || worldUp;
  const thumbDown = imageDown || worldDown;

  return {
    handedness: hand.handedness,
    score: hand.score,
    aspect,
    landmarks: lm,
    palm,
    center,
    fingers,
    extendedCount,
    thumbTip: lm[4],
    indexTip: lm[8],
    middleTip: lm[12],
    pinkyTip: lm[20],
    wrist,
    pinchIndex,
    pinchMiddle,
    pinchPinky,
    mouth,
    palmFacing,
    pointing,
    indexPose,
    thumbPalm,
    thumbInPalm,
    thumbAcross,
    thumbIpAngle,
    thumbLength,
    thumbAbove,
    foldedCount,
    thumbUp,
    thumbDown,
    vector: buildPoseVector(lm, aspect, palm, wrist),
  };
}

/** 两帧姿态向量的平均逐点距离（越小越像） */
export function vectorDistance(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  const points = a.length / 3;
  for (let i = 0; i < points; i += 1) {
    const dx = a[i * 3] - b[i * 3];
    const dy = a[i * 3 + 1] - b[i * 3 + 1];
    const dz = a[i * 3 + 2] - b[i * 3 + 2];
    sum += Math.hypot(dx, dy, dz);
  }
  return sum / points;
}

/** 把一串帧线性重采样成固定帧数（连续动作模板与实时窗口对比前统一长度） */
export function resampleFrames<T>(frames: T[], target: number): T[] {
  if (frames.length === 0 || target <= 0) return [];
  if (frames.length === target) return frames.slice();
  if (frames.length === 1) return Array.from({ length: target }, () => frames[0]);
  const out: T[] = [];
  for (let i = 0; i < target; i += 1) {
    const pos = (i * (frames.length - 1)) / (target - 1);
    out.push(frames[Math.round(pos)]);
  }
  return out;
}

/** 序列模板（固定长度帧）与实时窗口的平均逐帧距离 */
export function sequenceDistance(template: number[][], live: number[][]): number {
  if (template.length === 0 || template.length !== live.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < template.length; i += 1) {
    sum += vectorDistance(template[i], live[i]);
  }
  return sum / template.length;
}

/** 把特征翻译成一句中文（主窗 / 调试窗 / 手势配置显示当前手型） */
export function describeHand(f: HandFeatures): string {
  const { fingers } = f;
  if (fingers.index && fingers.middle && fingers.ring && fingers.pinky) {
    return fingers.thumb ? "五指张开" : "四指伸出";
  }
  if (f.thumbUp) return "竖大拇指";
  if (f.thumbDown) return "拇指向下";
  if (fingers.index && fingers.middle && fingers.ring) return "三指伸出";
  if (fingers.index && fingers.middle && !fingers.ring && !fingers.pinky) return "双指";
  if (fingers.index && !fingers.middle && !fingers.ring && !fingers.pinky) {
    if (f.pointing) return "食指指向";
    if (f.indexPose) return "食指（反手）";
    return "食指伸出";
  }
  if (!fingers.index && !fingers.middle && !fingers.ring && !fingers.pinky) {
    return fingers.thumb ? "拇指伸出" : "握拳";
  }
  return `${f.extendedCount} 指伸出`;
}
