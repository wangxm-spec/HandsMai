import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

/**
 * 开发端口从 **`src-tauri/app.config.json`** 读 —— 与 Rust 侧、`scripts/dev.mjs`
 * 是同一份配置。改端口只改那一个文件。
 */
const appConfigUrl = new URL("./src-tauri/app.config.json", import.meta.url);

function readDevPort(): number {
  try {
    const raw = JSON.parse(readFileSync(appConfigUrl, "utf8")) as {
      dev?: { port?: number };
    };
    const port = Number(raw.dev?.port);
    return Number.isFinite(port) && port > 0 ? Math.trunc(port) : 1430;
  } catch {
    return 1430;
  }
}

const devPort = readDevPort();

/** 仓库根目录（正斜杠、去掉末尾斜杠，下面拼正则时不会再出现重复分隔符） */
const rootDir = fileURLToPath(new URL(".", import.meta.url))
  .replace(/\\/g, "/")
  .replace(/\/+$/, "");

/**
 * 只匹配根目录下这几个运行期目录本身及其子路径（兼容 chokidar 给的 `/` 与 `\` 分隔符）。
 * 手写正则而不是 glob：避免误伤 `src/components/config` 这类源码目录。
 * Windows 盘符 / 目录大小写不固定，带 `i` 标志。
 */
const IGNORED_DIRS: RegExp[] = [
  ...["src-tauri", "runtime", "config", "resource", "dist"].map((name) => {
    const escapedRoot = rootDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\//g, "[\\\\/]");
    return new RegExp(`^${escapedRoot}[\\\\/]${name}(?:[\\\\/]|$)`, "i");
  }),
  /[\\/]\.[^\\/]*\.tmp(?:[/\\]|$)/,
];

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [vue()],

  resolve: {
    // 与 tsconfig.json 的 compilerOptions.paths 保持一致
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },

  // ⚠️ mediapipe 插件按自身模块位置找 WASM 运行时，依赖预打包会破坏这个路径
  // （开发期必须排除；生产构建不需要额外配置）
  optimizeDeps: {
    exclude: ["tauri-plugin-mediapipe"],
  },

  clearScreen: false,
  server: {
    port: devPort,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          // HMR 占端口 + 1（与 dev 端口永远错开一格）
          port: devPort + 1,
        }
      : undefined,
    watch: {
      // 只排除**仓库根目录下**运行期写入的目录：src-tauri（Rust 构建产物）、
      // runtime（日志 / 模型解压缓存 / 截图暂存）、config / resource（运行期配置与模型）、
      // dist（构建输出）。这些文件在解压模型或截图落盘时会被占用，watch 到就 EBUSY 崩 dev。
      //
      // ⚠️ 必须锚定根目录，不能用 `**/config/**` 这种通用 glob —— 那会把
      // `src/components/config/**` 也一起忽略，改配置界面就不会热更新了。
      ignored: IGNORED_DIRS,
    },
  },

  build: {
    // WebView2 内核版本足够新，直接按现代浏览器打
    target: "chrome110",
    sourcemap: false,
  },
}));
