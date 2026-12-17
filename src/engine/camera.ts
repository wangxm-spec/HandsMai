/**
 * 摄像头采集：设备枚举 + 打开流。硬件配置页、手势引擎、录制弹窗共用。
 */

export interface CameraDevice {
  deviceId: string;
  label: string;
}

export interface CameraOpenOptions {
  deviceId?: string;
  width?: number;
  height?: number;
  fps?: number;
}

/** 浏览器 / WebView 里能看到的摄像头（没授权前 label 可能为空） */
export async function listCameras(): Promise<CameraDevice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((device) => device.kind === "videoinput")
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label || `摄像头 ${index + 1}`,
    }));
}

/** 打开摄像头（指定设备失败时退回默认设备） */
export async function openCamera(options: CameraOpenOptions = {}): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("当前环境不支持摄像头采集（WebView2 版本过低？）");
  }
  const base: MediaTrackConstraints = {
    width: { ideal: options.width ?? 1280 },
    height: { ideal: options.height ?? 720 },
    frameRate: { ideal: options.fps ?? 24 },
  };
  if (options.deviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: { ...base, deviceId: { exact: options.deviceId } },
        audio: false,
      });
    } catch (error) {
      console.warn("[camera] 指定摄像头打开失败，尝试默认设备：", error);
    }
  }
  return navigator.mediaDevices.getUserMedia({ video: base, audio: false });
}

/** 停掉一条流的所有轨道 */
export function stopStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) track.stop();
}
