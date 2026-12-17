# HandsMai

手势 · 语音控制电脑（Windows / macOS）。Tauri v2 + `tauri-plugin-mediapipe` + `@mediapipe/tasks-vision` + `enigo`。

进入即启动：没配置（没有激活的手部模型）先落在配置页；激活模型后自动启动识别。
关主窗 / 配置 / 调试窗只是藏到托盘，退出走托盘菜单或「系统配置 → 退出」。

## 默认手势

**手指数是档位，拇指是按键，双手食指是相机。**

| 手势 | 动作 |
| --- | --- |
| 只伸食指（掌心朝镜头，其余三指明显蜷起，指尖朝上） | 移动光标（需保持约 0.14 秒才进入，防放下手误触；画面边缘留白、平滑可调） |
| 光标档：拇指内扣压掌（拇指尖压向掌心） | 左键：按下瞬间光标落到食指尖并冻结，松开 = 左键 up（快按单击、连按两下双击）；按住后移动超过一小段 = 拖拽，松开结束 |
| 双指档：食指 + 中指伸直（掌心朝镜头） | 两指整体上下 / 左右滑动 = 滚轮；拇指内扣压掌 = 右键（按住移动 = 右键拖拽） |
| 手掌开合（掌心朝镜头）：攥拳 → 张开手掌 | 放大 10%（Ctrl + 滚轮一格）；张开手掌 → 攥拳 = 缩小 10%。冷却时间内只拦反向回程：攥拳→张掌→攥拳→张掌… 可连续放大 / 连续缩小，回程那一下不会误触发
| 双手食指取景（手背朝镜头，拇指别伸出成 L） | 两食指尖为对角，红框内实时预览摄像头画面；保持稳定约 0.38 秒锁定，任一拇指按下 = 快门 → 把摄像头画面里的矩形存入暂存区；松手 / 换手型 = 取消 |
| **一正一反**两只 L 形手（拇指 + 食指 90°，其余三指蜷起） | **红框提示（只锁定、不截图）**：四指尖外接矩形 = 红色矩形框（框内一层淡红），稳定约 0.38 秒锁定；松手 / 换手型后红框再保留约 2.5 秒才收起，方便旁边的人注意到你指的位置（保留期间不阻塞其他手势） |
| **手背朝镜头**只伸小指 + 小指靠近嘴唇 | 保持约 0.22 秒开始聆听语音；手放下 = 结束并识别；**竖大拇指朝上 👍 = 发送，朝下 👎 = 取消 / 丢弃**（聆听中、识别中、待确认都可用） |
| 食指放嘴边「嘘」并保持 | 持续快速降低音量（需启用人脸关键点模型） |

防误触规则：

- **指、按、挡分开**：食指只管指（连续移动），拇指只管按（离散按键，按的时候食指完全不动），手指数只管换挡。
- **先到档再动手**：光标档 0.14 秒、双指档 0.15 秒、取景锁框 0.38 秒、语音 0.22 秒，没到时间就换手型 = 作废；换挡时按住的键自动弹起。
- **取景锁定后不再要求手型一直成立**：按快门 / 锁定红框后手型不用保持；拍摄像头锁定后任一拇指按下 = 快门，红框提示不响应快门；松手后拍摄像头立即取消，红框提示保留约 2.5 秒。
- **拇指要先抬起过才计数**：进入光标档 / 双指档时拇指已经内扣不算按下，必须先松开再按一次（和鼠标按键一样）。
- **手掌缩放先稳手型再触发**：握拳 / 张掌要连续稳定约 0.11 秒才算换手型，第一个稳定手型只当基线不触发；缩放后 `zoomCooldownMs`（默认 650ms，可调）内只吞掉反向回程、同方向连做不受冷却限制；手型变成别的样子或手离开画面超过约 0.42 秒会重新取基线。
- **识别丢失冷却**：正在用的手势（光标 / 双指滚轮 / 取景框）突然识别不到时，冻结保持 `lostCooldownMs`（默认 300ms，可调）：期间**动作立即停住**（光标不动、不滚动且清空滚轮余量、取景框定格不重绘、按住的键不弹起），冷却内重新识别到直接接着用（不闪、不重新起框 / 不重新进档）；超过冷却才退出档位 / 收起取景框 / 松开按键。
- **安全区**：四指、三指等过渡手型一律不触发任何动作（握拳 / 张掌只用于手掌缩放）；待确认的语音卡片 15 秒没选会自动收起（不发送）。
- 每个默认手势都能在「手势配置 → 默认手势」单独开关或调阈值。

## 配置界面

- **系统配置**：开机启动、启动时打开 Debug 界面、主题、程序目录、退出
- **模型配置**：`手势识别模型`（手部关键点 / 手势分类 / 人脸关键点）与 `语音识别模型` 两个选项卡分开管理；同类型单选、选中即激活；可下载内置模型（支持多 URL 回退、`.tar.bz2` 自动解包）、登记本地目录、打开模型目录
- **手势配置**：
  - 默认手势：开关 + 灵敏度阈值（每个手势附可点击播放的演示动画）
  - 自定义手势：录三遍动作（单姿势 / 连续动作 12 帧重采样），绑定任意动作
  - 操作录制：全局键鼠钩子实录（F10 停止），步骤可改延时 / 插入等待与文字 / 上下移动，保存为「宏」
  - 语音指令：关键词 → 动作；语音输入行为（自动输入 / 回车 / 剪贴板兜底）
- **硬件配置**：多摄像头切换、分辨率、帧率、镜像；麦克风选择、增益、试录识别
- **关于作者**：王小明、[GitHub](https://github.com/wangxm-spec/HandsMai)、版本与绿色版目录

## 自定义手势

录三遍取平均做模板：单姿势每遍 1 帧（63 维姿态向量：21 点相对手腕平移、按手掌尺寸归一化）；
连续动作每遍连续采集约 1.6 秒并线性重采样成 12 帧。识别时实时维护 12 帧滑窗比对。
录制弹窗与识别引擎共用同一套 `engine/geometry.ts` 特征。

## 自定义操作 / 语音

- 自定义手势与语音指令共用 `Action` 联合类型：`launch` / `keys` / `media` / `macro` / `window` / `shot` / `text` / `wait` / `none`（Rust `features/action.rs` 解释）
- 操作录制步骤 `MacroStep`：`key` / `button` / `move` / `wheel` / `text` / `wait`，每条带 `delayMs`

## 截图与暂存（与 Echo 内置截图工具同款）

- 反手双手食指取景：两只食指指尖当对角 → 桌面取景框（`#/frame`）实时画出**红色矩形框**，框内铺**实时摄像头预览**（引擎推整幅画面 + 归一化矩形，页面裁剪显示，框动不重裁不清空、不闪）；稳定约 0.38 秒后锁定（虚线呼吸 → 实线亮红），任一拇指按下 = 快门（拇指动作不影响食指尖，框不抖）→ 裁剪像头画面里的矩形（`shot_save_cam`）直接存入 `runtime/shots/`（最多 60 张），主窗「最近截图」可再次打开；松手 / 换手型取消
- 一正一反 L 形手（拇指 + 食指 90°）：四指尖外接矩形 = 红色提示框，只锁定、**不截图**；松手后红框保留约 2.5 秒再收起，用来指着屏幕上的位置让别人注意到
- 屏幕截图走命令入口（语音指令「截屏」/ 自定义手势动作 `shot`）→ `shot_trigger` 抓屏打开截图浮层；浮层里可预裁 / 标注
- 截图浮层：选区 / 8 手柄调整 / 标注（矩形、圆、箭头、画笔、马赛克、文字）/ 撤销重做 / 复制 / 另存 / 钉图（`#/pin`，置顶透明小窗）/ 完成；完成 / 复制 / 另存 / 钉图都会把结果写进 `runtime/shots/`
- 取景框：透明全屏、鼠标穿透的 `#/frame` 窗，按 `hm://frame-rect` 实时画红框 + 尺寸 + 提示（`mode` 区分 `camera` / `highlight`，`locked` 区分锁框中 / 已锁定）

## 目录（绿色版）

由 `HANDSMAI_ROOT` 环境变量 / 开发期仓库根 / Windows 发布版 exe 目录 / macOS 的 `~/Library/Application Support/HandsMai` 决定根目录：

```text
config/settings.json              整份配置（Rust 只强类型读 models.*、system.autostart）
resource/models/<id>/             模型文件；内置模型可下载到本地，也可自己拷目录
resource/models/index.json        本地登记的模型清单
runtime/log/app/YYYY-MM-DD.log    日志
runtime/shots/                    截图暂存（history.json + PNG）
runtime/cache/                    下载 / 解包临时目录
```

## 开发

```bash
pnpm install
pnpm run dev        # vite（端口 1430）
pnpm run run        # 起 dev server + tauri dev
pnpm build          # vue-tsc --noEmit && vite build
pnpm rust:check     # cargo check
```

## 打包发布

本机构建（在哪个系统上打哪个系统的包）：

```bash
pnpm run bundle:prepare # 准备 sherpa-onnx 运行库（首次 / 干净环境会自动下载预编译包）
pnpm run pack           # Windows → NSIS 安装包；macOS → DMG（arm64 本机为 arm64）
pnpm run pack:portable  # 仅 Windows：再组装绿色版目录与 zip（需先 pack）
```

产物：

| 平台 | 内容 | 路径 |
| --- | --- | --- |
| Windows | NSIS 安装包（当前用户安装，免管理员） | `src-tauri/target/release/bundle/nsis/HandsMai_<版本>_x64-setup.exe` |
| Windows | 绿色版目录 / zip | `release/HandsMai_<版本>_x64-portable/`、同名 `.zip` |
| macOS | DMG（Apple Silicon / Intel 分别构建） | `src-tauri/target/<target>/release/bundle/dmg/HandsMai_<版本>_<arch>.dmg` |

说明：

- 版本号用 `pnpm run version:set 0.2.0` 一处同步（`package.json`、`tauri.conf.json`、`Cargo.toml`、`Cargo.lock`）。
- `bundle:prepare` 按平台把 sherpa-onnx 运行库摆到 `src-tauri/engine/`（Windows DLL，随 `tauri.windows.conf.json` 的 `bundle.resources` 打到 exe 同级）或 `src-tauri/engine-macos/`（macOS dylib，随 `tauri.macos.conf.json` 的 `bundle.macOS.frameworks` 进 `Contents/Frameworks`）。新克隆仓库首次 `cargo check` 前需要先跑一次（或设置 `SHERPA_ONNX_ARCHIVE_DIR`）。
- 只打 NSIS 不打 MSI：Windows 程序按「根目录 = exe 所在目录」写配置、模型、截图，MSI 默认装到 Program Files 会没有写权限；NSIS 是当前用户安装，装完即可直接使用。
- 绿色版 zip 只含 `HandsMai.exe` 与引擎 DLL，不包含本机的 `config/`、`resource/models/`、`runtime/`；首次启动会在 exe 目录自动创建它们。
- macOS 的配置 / 模型 / 截图 / 日志放在 `~/Library/Application Support/HandsMai`（DMG 里的 `.app` 包内不可写）。
- macOS 首次使用需要授权：系统设置 → 隐私与安全性 → 打开「辅助功能」（模拟键鼠、全局录制、输入框焦点）、「屏幕录制」（截屏手势与截图工具）、摄像头与麦克风（首次使用时弹窗）；未签名 DMG 首次打开请右键 → 打开（若提示已损坏：`xattr -cr /Applications/HandsMai.app`）。
- macOS 截屏 / 取景 / 钉图目前以主屏为范围；多显示器扩展屏截取尚未适配。

### GitHub Release 生成步骤（手动触发）

工作流文件：`.github/workflows/release.yml`，只支持手动触发，不需要本地先打安装包。

**前置条件**

- 代码已提交并推送到 GitHub 仓库（`origin/main` 或任意分支均可，但工作流文件必须在仓库里）。
- 仓库设置里 Actions 处于启用状态；`permissions: contents: write` 已写在 workflow 里，用于创建标签和 Release，无需额外配置 Token。

**步骤**

1. **更新并推送代码**：发版前先在本地把版本号改好（也可以不改，工作流会按填写的版本号临时同步并构建）：
   ```bash
   pnpm run version:set 0.2.0
   git add .
   git commit -m "release: v0.2.0"
   git push
   ```
2. **打开 Actions 页面**：进入 GitHub 仓库 → 顶部 **Actions** → 左侧选择 **Release**。
3. **手动运行工作流**：点击右上角 **Run workflow**，在弹窗里填写：
   - **版本号**（`version`）：不带 `v`，例如 `0.2.0`（必填）
   - **草稿**（`draft`）：默认勾选，先生成草稿 Release，检查附件后再正式发布
   点击绿色 **Run workflow** 按钮。
4. **等待构建完成**：工作流会并行跑三个构建任务，最后统一发布：
   - `build-windows`：Windows 安装包（NSIS）+ 绿色版 zip
   - `build-macos (arm64)`：Apple Silicon DMG
   - `build-macos (x64)`：Intel Mac DMG
   - `publish`：全部构建成功后创建 `v<版本>` 标签与 GitHub Release，并上传 4 个附件
5. **到 Releases 发布**：打开仓库 **Releases** 页面，找到名为 `HandsMai v<版本>` 的草稿，检查附件是否齐全（见下表），补一下更新说明，点击 **Publish release**。
6. **失败/重跑**：任一平台构建失败时不会创建 Release；在 Actions 里点 **Re-run failed jobs**，或重新 **Run workflow** 填同一版本号即可。重跑前建议先删掉旧的草稿 Release，避免附件重复。

**生成的 Release 附件**

| 文件 | 对应平台 |
| --- | --- |
| `HandsMai_<版本>_x64-setup.exe` | Windows x64 NSIS 安装包（当前用户安装，免管理员） |
| `HandsMai_<版本>_x64-portable.zip` | Windows x64 绿色版（解压即用） |
| `HandsMai_<版本>_macos_arm64.dmg` | macOS Apple Silicon |
| `HandsMai_<版本>_macos_x64.dmg` | macOS Intel |

**说明**

- 工作流里 `macos-latest` 会交叉编译 arm64 与 x64 两份 DMG；目前使用 ad-hoc 签名（`APPLE_SIGNING_IDENTITY=-`），用户首次打开需右键 → 打开，未做 Apple 公证。
- 以后要正式签名，可在仓库 **Settings → Secrets and variables → Actions** 配置 `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID`，再把 workflow 中的 ad-hoc 身份换成证书身份。
- 工作流不会自动修改仓库里的版本文件并提交；它只在构建环境和产出的安装包 / DMG / zip 文件名里使用你填写的版本号。需要让 `main` 分支版本号也同步时，发版前先执行 `pnpm run version:set <版本>` 并提交。

## 代码约定（与 Echo 同口径）

- 前端：`src/api`（IPC 封装，一命令一函数）、`src/stores`（Pinia）、`src/engine`（识别运行时，每窗一份单例）、`src/components/config`（配置面板）、`src/pages/<Window>/index.vue`（一个窗体一页）
- 路由：一个 `index.html` 承载所有窗体，`#/main` `#/settings` `#/debug` `#/shot` `#/pin` `#/frame`；配置页当前菜单 / 子页签写 query（`?tab=…&sub=…`）
- 命名：Tauri 事件 `hm://*`；自定义协议 `hm-media://`（模型文件）、`hm-shot://`（截图）；CSS 变量 `--hm-*`（配置面板），`--lg-*` / `--echo-*` 只给截图工具栏、钉图页用
- Rust：`src/infra`（paths / config / logger / errors）、`src/kernel`（state / window / tray）、`src/features`（capture / model / input / system / voice / macros / shot / action）、`src/ipc/commands`（一域一文件）
- 前后端字段：IPC 命令参数 camelCase 由 Tauri 自动转 snake_case；放进 `Value` 的对象（动作、`customGestures` 等）按 `api/types.ts` 的写法
