#!/usr/bin/env node
/**
 * 同步版本号：`node scripts/set-version.mjs 0.2.0`
 *
 * 改动四处（发版时以这个脚本为准，避免三处版本号漂移）：
 * - `package.json`
 * - `src-tauri/tauri.conf.json`（Tauri 安装包 / DMG 版本号）
 * - `src-tauri/Cargo.toml` 的 `[package] version`
 * - `src-tauri/Cargo.lock` 里 `HandsMai` 包的 version
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2]?.trim().replace(/^v/i, "");

if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("用法：node scripts/set-version.mjs <版本号>（例如 0.2.0，不带 v）");
  process.exit(1);
}

function updateJson(relativePath) {
  const file = join(root, relativePath);
  const data = JSON.parse(readFileSync(file, "utf8"));
  data.version = version;
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function updateCargoToml() {
  const file = join(root, "src-tauri", "Cargo.toml");
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  let inPackage = false;
  let updated = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === "[package]") {
      inPackage = true;
      continue;
    }
    if (inPackage && line.startsWith("[")) break;
    if (inPackage && /^version\s*=\s*"/.test(line)) {
      lines[index] = `version = "${version}"`;
      updated = true;
      break;
    }
  }
  if (!updated) throw new Error("Cargo.toml 的 [package] 里没找到 version");
  writeFileSync(file, `${lines.join("\n")}\n`, "utf8");
}

function updateCargoLock() {
  const file = join(root, "src-tauri", "Cargo.lock");
  const text = readFileSync(file, "utf8");
  const pattern = /(\[\[package\]\]\r?\nname = "HandsMai"\r?\nversion = ")[^"]+(")/;
  if (!pattern.test(text)) throw new Error("Cargo.lock 里没找到 HandsMai 包");
  writeFileSync(file, text.replace(pattern, `$1${version}$2`), "utf8");
}

updateJson("package.json");
updateJson("src-tauri/tauri.conf.json");
updateCargoToml();
updateCargoLock();
console.log(`[version] 已同步版本号：${version}`);
