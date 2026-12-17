#!/usr/bin/env node
/**
 * 组装 Windows 绿色版（免安装目录 + zip）。
 *
 * 先跑 `pnpm run pack`（或 `cargo build --release`）生成 `src-tauri/target/release/HandsMai.exe`，
 * 再跑本脚本：把 exe 与引擎 DLL 放进 `release/HandsMai_<version>_x64-portable/`，
 * 并压成同名 zip。
 *
 * 绿色版根目录 = exe 所在目录（见 `src-tauri/src/infra/paths.rs`）：
 * `config/`、`resource/`、`runtime/` 第一次启动时自动在 exe 目录创建，
 * 所以这里不拷用户已有的模型 / 配置，避免把本机数据带进发布包。
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") {
  console.error("[release] 绿色版目录打包只用于 Windows；macOS 直接使用 pnpm run pack 产出的 DMG");
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tauriConf = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const version = String(tauriConf.version ?? "0.0.0");

const releaseDir = join(root, "src-tauri", "target", "release");
const exePath = join(releaseDir, "HandsMai.exe");
const DLLS = [
  "sherpa-onnx-c-api.dll",
  "sherpa-onnx-cxx-api.dll",
  "onnxruntime.dll",
  "onnxruntime_providers_shared.dll",
];

if (!existsSync(exePath)) {
  console.error("[release] 找不到 src-tauri/target/release/HandsMai.exe，请先执行 pnpm run pack");
  process.exit(1);
}

const outRoot = join(root, "release");
const folderName = `HandsMai_${version}_x64-portable`;
const folder = join(outRoot, folderName);
const zipPath = join(outRoot, `${folderName}.zip`);

rmSync(folder, { recursive: true, force: true });
rmSync(zipPath, { force: true });
mkdirSync(folder, { recursive: true });

const exeSize = statSync(exePath).size;
copyFileSync(exePath, join(folder, "HandsMai.exe"));

let copiedDlls = 0;
for (const name of DLLS) {
  const from = join(releaseDir, name);
  if (!existsSync(from)) {
    console.error(`[release] 缺少 ${name}（应在 target/release 下，先确认 pnpm run pack 成功）`);
    process.exit(1);
  }
  copyFileSync(from, join(folder, name));
  copiedDlls += 1;
}

// 空目录一并建好，拷到 U 盘就能看出结构（程序启动时也会 ensure_dirs）
for (const dir of ["config", join("resource", "models"), "runtime"]) {
  mkdirSync(join(folder, dir), { recursive: true });
}

// 用 Windows 自带的 bsdtar（System32\tar.exe）压 zip：
// Compress-Archive 在新拷贝的 exe 被 Defender 扫描时会拒绝访问，且非终止错误退出码仍是 0。
const bsdtar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
if (!existsSync(bsdtar)) {
  console.error(`[release] 找不到 ${bsdtar}，无法压缩 zip；绿色版目录已就绪：${folder}`);
  process.exit(1);
}
const result = spawnSync(bsdtar, ["-a", "-c", "-f", `${folderName}.zip`, folderName], {
  cwd: outRoot,
  stdio: "inherit",
});
if (result.status !== 0 || !existsSync(zipPath)) {
  console.error(`[release] 压缩 zip 失败，但绿色版目录已就绪：${folder}`);
  process.exit(1);
}

const sizeMb = (path) => (statSync(path).size / (1024 * 1024)).toFixed(1);
console.log(
  `[release] 绿色版完成：\n` +
    `  目录：${folder}\n` +
    `  压缩包：${zipPath}（${sizeMb(zipPath)} MB，exe ${(exeSize / 1024 / 1024).toFixed(1)} MB，DLL × ${copiedDlls}）`,
);
