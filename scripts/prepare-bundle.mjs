#!/usr/bin/env node
/**
 * 打包前把随程序分发的引擎动态库摆到稳定目录：
 * - Windows：`src-tauri/engine/`（4 个 DLL，由 `tauri.windows.conf.json` 的
 *   `bundle.resources` 映射到安装根 `./`）；
 * - macOS：`src-tauri/engine-macos/`（3 个 dylib，由 `tauri.macos.conf.json` 的
 *   `bundle.macOS.frameworks` 拷到 `HandsMai.app/Contents/Frameworks` 并随包签名）。
 *
 * `sherpa-onnx` 的 `shared` 版是普通导入表依赖，运行库必须跟 exe 同级或能被 rpath 找到。
 * `bundle.resources` 在编译前就会校验路径存在，而 DLL / dylib 是 cargo 构建时才生成到
 * `target/` 的，所以这里先把它们拷到稳定目录。
 *
 * 源按顺序找：
 *   1. `target/release`（发布包用 release 的库）
 *   2. `target/debug`（同 crate 版本，内容一致）
 *   3. `target/sherpa-onnx-prebuilt/*` 与 `SHERPA_ONNX_ARCHIVE_DIR`
 *   4. 都没有（干净 CI 机器）：按 `sherpa-onnx-sys` 的发布地址下载对应预编译包并解压
 *
 * 缺一个都直接报错退出 —— 只打一个没有语音引擎的包比构建失败更难查。
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = join(root, "src-tauri");

/** 支持 `HANDSMAI_BUNDLE_TARGET=darwin` 在别的系统上帮 macOS 准备（排查用） */
const platform = process.env.HANDSMAI_BUNDLE_TARGET || process.platform;
if (platform !== "win32" && platform !== "darwin") {
  console.error(`[bundle] 当前系统（${platform}）不在发布范围内（支持 Windows / macOS）`);
  process.exit(1);
}
const isMac = platform === "darwin";
const arch = process.env.HANDSMAI_BUNDLE_ARCH || process.arch;

/** 与 `src-tauri/Cargo.toml` 的 sherpa-onnx 版本保持一致 */
function sherpaVersion() {
  try {
    const cargo = readFileSync(join(tauriDir, "Cargo.toml"), "utf8");
    const matched = cargo.match(/sherpa-onnx\s*=\s*\{[^}]*version\s*=\s*"([^"]+)"/);
    if (matched) return matched[1];
  } catch {
    /* 读不到用兜底版本 */
  }
  return "2.0.1";
}

const libs = isMac
  ? ["libsherpa-onnx-c-api.dylib", "libsherpa-onnx-cxx-api.dylib", "libonnxruntime.dylib"]
  : [
      "sherpa-onnx-c-api.dll",
      "sherpa-onnx-cxx-api.dll",
      "onnxruntime.dll",
      "onnxruntime_providers_shared.dll",
    ];
const destDir = join(tauriDir, isMac ? "engine-macos" : "engine");

function archiveName() {
  const version = sherpaVersion();
  if (isMac) {
    if (arch !== "arm64" && arch !== "x64") {
      throw new Error(`macOS 只提供 arm64 / x64 两个架构的预编译库，收到 ${arch}`);
    }
    return `sherpa-onnx-v${version}-osx-${arch}-shared-lib.tar.bz2`;
  }
  if (arch !== "x64" && arch !== "arm64") {
    throw new Error(`Windows 只提供 x64 / arm64 两个架构的预编译库，收到 ${arch}`);
  }
  return `sherpa-onnx-v${version}-win-${arch}-shared-MT-Release-lib.tar.bz2`;
}

function hasAll(dir) {
  return libs.every((name) => existsSync(join(dir, name)));
}

function childDirs(parent) {
  if (!existsSync(parent)) return [];
  return readdirSync(parent)
    .map((entry) => join(parent, entry))
    .filter((path) => {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    });
}

function candidateDirs() {
  const targetRoot = join(tauriDir, "target");
  const dirs = [];
  const triples = [
    "aarch64-apple-darwin",
    "x86_64-apple-darwin",
    "x86_64-pc-windows-msvc",
    "aarch64-pc-windows-msvc",
  ];
  for (const profile of ["release", "debug"]) {
    dirs.push(join(targetRoot, profile));
    for (const triple of triples) dirs.push(join(targetRoot, triple, profile));
  }

  const prebuilt = join(targetRoot, "sherpa-onnx-prebuilt");
  for (const entry of childDirs(prebuilt)) {
    dirs.push(join(entry, "lib"), entry);
  }

  const archiveDir = process.env.SHERPA_ONNX_ARCHIVE_DIR;
  if (archiveDir) {
    dirs.push(join(archiveDir, "lib"), archiveDir);
    for (const entry of childDirs(archiveDir)) {
      dirs.push(join(entry, "lib"), join(archiveDir, entry));
    }
  }
  return dirs;
}

function findLibDir(start) {
  const queue = [start];
  const seen = new Set();
  while (queue.length > 0) {
    const current = queue.shift();
    if (seen.has(current) || !existsSync(current)) continue;
    seen.add(current);
    if (hasAll(current)) return current;
    for (const child of childDirs(current)) queue.push(child);
  }
  return null;
}

/** 下载并解压预编译包，返回包含所有运行库的目录 */
async function downloadPrebuilt() {
  const name = archiveName();
  const version = sherpaVersion();
  const url = `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${version}/${name}`;
  const cacheRoot = join(tauriDir, "target", "sherpa-onnx-prebuilt");
  const archivePath = join(cacheRoot, name);
  const stem = name.replace(/\.tar\.bz2$/, "");

  console.log(`[bundle] 本机没有现成的引擎库，下载 ${name} …`);
  mkdirSync(cacheRoot, { recursive: true });
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`下载失败（HTTP ${response.status}）：${url}`);
  }
  writeFileSync(archivePath, Buffer.from(await response.arrayBuffer()));

  // 与 sherpa-onnx-sys 的缓存布局一致：直接解到 target/sherpa-onnx-prebuilt/，
  // 包里自带顶层目录 `<stem>/lib`，这样后面 cargo 编译时直接复用，不会重复下载
  rmSync(join(cacheRoot, stem), { recursive: true, force: true });
  // 用宿主系统的 tar（Windows 自带 bsdtar 支持 bz2；macOS 用系统 tar）
  const tar =
    process.platform === "win32"
      ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
      : "/usr/bin/tar";
  const result = spawnSync(tar, ["-xjf", archivePath, "-C", cacheRoot], {
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error(`解压 ${name} 失败`);
  }
  const found = findLibDir(join(cacheRoot, stem));
  if (!found) {
    throw new Error(`解压后的包里没有找到 ${libs.join(" / ")}`);
  }
  return found;
}

let source = candidateDirs().find(hasAll) ?? null;
const cached = Boolean(source);
if (!source) {
  try {
    source = await downloadPrebuilt();
  } catch (error) {
    console.error(`[bundle] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

mkdirSync(destDir, { recursive: true });
let copied = 0;
for (const name of libs) {
  const from = join(source, name);
  const to = join(destDir, name);
  // 大小一样就不重写（每次都拷 20 多 MB 没必要）
  if (existsSync(to) && statSync(to).size === statSync(from).size) continue;
  copyFileSync(from, to);
  copied += 1;
}

const totalMb =
  libs.reduce((sum, name) => sum + statSync(join(destDir, name)).size, 0) / (1024 * 1024);
const relativeDest = isMac ? "src-tauri/engine-macos" : "src-tauri/engine";
console.log(
  `[bundle] 引擎库已就绪（${cached ? source : "预编译包"} → ${relativeDest}，` +
    `${totalMb.toFixed(1)} MB${copied > 0 ? `，本次拷贝 ${copied} 个` : ""}）`,
);
