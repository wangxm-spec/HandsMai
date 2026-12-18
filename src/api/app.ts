/**
 * 应用级接口 —— 对应 Rust `ipc/commands/app_cmd.rs`。
 */
import { call } from "@/utils/tauri";
import type {
  Action,
  AppInfo,
  Bootstrap,
  HardwareInfo,
  ScreenInfo,
  Settings,
  TextFocus,
} from "@/api/types";

/** 启动引导：配置 / 模型 / 屏幕 / 程序信息一次取全 */
export function bootstrap(): Promise<Bootstrap> {
  return call<Bootstrap>("app_bootstrap");
}

export function configGet(): Promise<Settings> {
  return call<Settings>("config_get");
}

/** 保存整份配置（返回后端合并默认值后的结果） */
export function configSave(config: Settings): Promise<Settings> {
  return call<Settings>("config_save", { config });
}

export function info(): Promise<AppInfo> {
  return call<AppInfo>("app_info");
}

export function screenInfo(): Promise<ScreenInfo> {
  return call<ScreenInfo>("screen_info");
}

/** 本机 CPU 核数与内存（硬件配置「推荐设置」用） */
export function hardwareInfo(): Promise<HardwareInfo> {
  return call<HardwareInfo>("system_hardware_info");
}

/** 打开 / 聚焦内置窗口：main / settings / debug */
export function openWindow(kind: "main" | "settings" | "debug"): Promise<void> {
  return call<void>("app_open", { kind });
}

/** 关闭自己（主窗 / 配置 / 调试 = 藏到托盘） */
export function closeSelf(): Promise<void> {
  return call<void>("app_close_self");
}

export function quit(): Promise<void> {
  return call<void>("app_quit");
}

export function setSuspended(suspended: boolean): Promise<boolean> {
  return call<boolean>("app_set_suspended", { suspended });
}

export function reveal(path: string): Promise<void> {
  return call<void>("app_reveal", { path });
}

export function openDevtools(): Promise<void> {
  return call<void>("app_open_devtools");
}

export function frontendLog(line: string): Promise<void> {
  return call<void>("app_frontend_log", { line });
}

export function textFocus(): Promise<TextFocus> {
  return call<TextFocus>("app_text_focus");
}

/** 是否处于远程控制 / 远程会话（RDP 或 ToDesk / 向日葵等远程工具在运行） */
export function remoteActive(): Promise<boolean> {
  return call<boolean>("app_remote_active");
}

/** 执行一个动作对象（自定义手势 / 语音指令共用） */
export function runAction(action: Action): Promise<string> {
  return call<string>("action_run", { action });
}

/** 保存一张调试动作快照（识别到手势动作时抓的一帧 PNG），返回落盘文件名 */
export function saveDebugSnapshot(dataUrl: string, label: string): Promise<string> {
  return call<string>("debug_save_snapshot", { dataUrl, label });
}

/** 快照目录绝对路径 */
export function debugSnapshotsDir(): Promise<string> {
  return call<string>("debug_snapshots_dir");
}

/** 在资源管理器里打开快照目录 */
export function openDebugSnapshots(): Promise<void> {
  return call<void>("debug_open_snapshots");
}
