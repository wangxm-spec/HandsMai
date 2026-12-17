/**
 * 开发启动脚本：`pnpm run` 等价于 `pnpm tauri dev`。
 * 单独抽一层是为了以后加「检查端口 / 先起前端」之类的准备步骤时，
 * 不用改 package.json 里的命令。
 */
import { spawn } from "node:child_process";

const child = spawn("pnpm", ["tauri", "dev"], { stdio: "inherit", shell: true });
child.on("exit", (code) => process.exit(code ?? 0));
