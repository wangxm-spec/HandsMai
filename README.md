# HandsMai

手势 · 语音控制电脑（Windows / macOS）。Tauri v2 + `tauri-plugin-mediapipe` + `@mediapipe/tasks-vision` + `enigo`。

进入即启动：没配置（没有激活的手部模型）先落在配置页；激活模型后自动启动识别。
关闭主窗 / 配置 / 调试窗只是藏到托盘，退出走托盘菜单或「系统配置 → 退出」。

## 界面截图

**语音 HUD 悬浮窗**（桌面右下角，透明置顶、鼠标穿透）：

| 聆听（波形 + 实时文字） | 待确认（👍 发送 / 👎 丢弃） |
| --- | --- |
| ![语音 HUD · 聆听](docs/screenshots/hud-listening.png) | ![语音 HUD · 待确认](docs/screenshots/hud-pending.png) |

**配置窗口**：

| 手势配置 · 默认手势 | 手势配置 · 语音指令 |
| --- | --- |
| ![手势配置 · 默认手势](docs/screenshots/settings-default.png) | ![手势配置 · 语音指令](docs/screenshots/settings-voice.png) |

![系统配置](docs/screenshots/settings-system.png)

## 默认手势

**手指数是档位，拇指是按键，双手食指是相机。**

| 手势 | 动作 |
| --- | --- |
| 只伸食指（掌心朝镜头，其余三指明显蜷起，指尖朝上） | 移动光标（保持约 0.14 秒进入，防放下手误触；画面边缘留白、平滑可调） |
| 光标档：拇指内扣压掌（拇指尖压向掌心、指节弯折） | 左键：按下瞬间光标落到食指尖并冻结，松开 = 左键 up（快按单击、连按两下双击）；按住后移动超过一小段 = 拖拽，松开结束 |
| 双指档：食指 + 中指伸直（掌心朝镜头） | 两指整体上下 / 左右滑动 = 滚轮；拇指内扣压掌 = 右键（按住移动 = 右键拖拽） |
| 手掌开合（掌心朝镜头）：攥拳 ↔ 张掌 | 攥拳 → 张掌 = 放大 10%（Ctrl + 滚轮向上）；张掌 → 攥拳 = 缩小 10%（Ctrl + 滚轮向下）；每次触发后进入 **2 秒等待区**，期间手型变化只更新基线不触发，准备好后再做下一个动作 |
| 双手食指取景（手背朝镜头，拇指别伸出成 L） | 两食指尖为对角，红框内实时预览摄像头画面；稳定约 0.38 秒锁定，任一拇指按下 = 快门 → 把摄像头画面里的矩形存入暂存区；松手 / 换手型 = 取消 |
| **一正一反**两只 L 形手（拇指 + 食指 90°，其余三指蜷起） | **红框提示（只锁定、不截图）**：四指尖外接矩形 = 红色矩形框（框内一层淡红），稳定约 0.38 秒锁定；松手 / 换手型后红框再保留约 2.5 秒才收起，保留期间不阻塞其他手势 |
| **手背朝镜头**只伸小指 + 小指靠近嘴唇 | 保持约 0.22 秒开始聆听语音；手放下 = 结束并识别；**竖大拇指朝上 👍 = 发送，朝下 👎 = 取消 / 丢弃**（聆听中、识别中、待确认都可用） |
| 食指放嘴边「嘘」并保持 | 持续快速降低音量（需启用人脸关键点模型） |

### 防误触规则

- **指、按、挡分开**：食指只管指（连续移动），拇指只管按（离散按键，按的时候食指完全不动），手指数只管换挡。
- **先到档再动手**：光标档 0.14 秒、双指档 0.15 秒、取景锁框 0.38 秒、语音 0.22 秒；没到时间就换手型 = 作废，换挡时按住的键自动弹起。
- **拇指要先抬起过才计数**：进入光标档 / 双指档时拇指已经内扣不算按下，必须先松开再按一次（和鼠标按键一样）。
- **拇指按压口径**：拇指尖到掌心距离 `thumbPalm < thumbPress` + 拇指尖跨过食指根进入掌心（`thumbAcross > -0.2`）+ 落进指根连线以下（`thumbInPalm > -0.1`）+ **指节弯折（`thumbIpAngle < 150°`）或压得很深**。实测 MediaPipe「食指指向」时拇指自然扣在掌边（`thumbPalm≈0.30 / thumbInPalm≈0.01 / 指节≈134°`），旧版要求 `thumbInPalm > 0.2` 会把整个按压拒掉；双指放松时拇指平搭在蜷起手指上（指节≈160°）不会被当成按下。
- **拇指状态跨帧保留**：手短暂丢帧 / MediaPipe 左右手标签抖动时不清空「按下 / 已抬起」状态（单手左右手抖动自动迁移）；状态按稳定 key 保留 1.2 秒。
- **换挡并行起档**：光标档 ↔ 双指档切换时，新档位从看到手型那一刻就开始计时（0.14 / 0.15 秒），到时间直接换挡，不再先等完 `lostCooldownMs`；没到时间就换回原手型 = 新档作废、原档继续。
- **识别丢失冷却**（`lostCooldownMs`，默认 300ms，可调）：正在用的手势（光标 / 双指滚轮 / 取景框）突然识别不到时冻结保持——光标不动、不滚动且清空滚轮余量、取景框定格不重绘、按住的键不弹起；冷却内重新识别到直接接着用（不重新起档 / 起框），超时才退出档位 / 收框 / 松键。冻结期间仍处理拇指松开（不会卡键），但不接受新的按下（手型已走样，防握拳误点）。
- **多手同框**：光标 / 双指档绑定进入档位的那只手（稳定 key），其他手不影响；语音「小指靠嘴」、👍/👎、取景、彩蛋对任意一只手生效，不会被最高分手的切换打断。
- **取景锁定后不再要求手型一直成立**：按快门 / 锁定红框后手型不用保持；拍摄像头锁定后任一拇指按下 = 快门，红框提示不响应快门；松手后拍摄像头立即取消，红框提示保留约 2.5 秒。
- **竖大拇指 👍/👎 判定**：四指至少三指蜷起 + 拇指伸直（长度 / 指节角）+ 拇指尖远离蜷起手指与掌心 + 拇指尖高出指根连线（朝下则低于）约 0.25 个手掌；同时用图像坐标与 MediaPipe 世界坐标（米制 3D，不受画幅 / 手远近影响）各判一遍，任一套命中即算，手掌稍斜 / 稍松也能认出来。
- **语音确认窗口**：聆听中、手放下到识别结果回来之间（识别中）、待确认卡片都响应 👍 / 👎；保持 0.18 秒生效（允许 0.16 秒短暂漏检不打断计时）；一段语音结束后小指必须先离开嘴边，才能开始下一段；整段没识别到文字时直接取消本次语音（不弹待确认、不等 👍/👎）。
- **手掌缩放先稳手型再触发**：握拳 / 张掌要连续稳定约 0.11 秒才算换手型（中途漏检 ≤ 90ms 不重置计时），第一个稳定手型只当基线不触发；攥拳 → 张掌放大 10%、张掌 → 攥拳缩小 10%；每次触发后进入等待区 `zoomCooldownMs`（默认 / 最少 2 秒，可调），等待期间手型怎么变都只更新基线不触发，给用户准备下一个动作；手型变成别的样子或手离开画面超过约 0.65 秒会重新取基线。竖大拇指 👍/👎 不算握拳，不会把缩放基线弄乱。
- **安全区**：四指、三指等过渡手型一律不触发任何动作（握拳 / 张掌只用于手掌缩放）；待确认的语音卡片 15 秒没选会自动收起（不发送）。
- 每个默认手势都能在「手势配置 → 默认手势」单独开关或调阈值。

## 语音输入与 HUD

### 语音流程与路由

- **开始 / 结束**：手背朝镜头只伸小指，小指靠嘴保持约 0.22 秒开始聆听（手放下 = 结束并识别）；结束后手要先离开嘴边才能重开。
- **确认 / 取消**：竖大拇指朝上 👍 = 发送，朝下 👎 = 取消 / 丢弃；聆听中、识别中、待确认都可用。待确认卡片 15 秒没选会自动收起；整段没识别到文字时直接取消本次语音。
- **结果路由**（`engine/voiceRoute.ts`，**指令优先**）：
  1. 命中启用的语音指令（关键词包含匹配，命中多个取最长关键词）→ 执行指令动作（失败不回退文本输入）；
  2. 没命中指令、前台焦点可输入且 `autoType` 开启 → 把识别文字输入到焦点（`enterAfterType` 可补回车）；
  3. 没命中指令、没有输入焦点且 `copyWhenNoFocus` 开启 → 写入剪贴板；
  4. 以上都不满足 → 只提示，不动作。
- **焦点判断**（Rust `features/system::text_focus`）：前台是 HandsMai 自己（按 PID 判断）或桌面 / 任务栏外壳时不算输入焦点；其它第三方前台窗口一律尝试输入（WPF / UWP / Electron 等拿不到 caret / Edit 类名也能正常打字）。确认语音后文字打进用户当前程序的光标位置，不会打进 HandsMai 自己的设置页。
- **流式出字**：语音识别逐句累积到界面实时文字；整段结束时 Rust 一定补发一个 `final` 结束事件（空文本也算），前端收到空 `final` 直接取消本次语音，不会卡在「识别中」。

### 语音 HUD 悬浮窗（桌面右下角）

透明、置顶、鼠标穿透、不进任务栏的全屏透明叠层（窗口 label `hud`，路由 `#/hud`），只在语音相关时出现（小指靠嘴蓄力 / 聆听 / 识别中 / 待确认 / 文字停留），结束后淡出隐藏；可在「系统配置 → 语音 HUD 悬浮窗」关闭。窗体 `focusable(false)`（`WS_EX_NOACTIVATE`），显示时不会抢走前台焦点。

- **语音识别圆环**（桌面右下角）：中心模式代号（`VOICE / REC / AWAIT`）+ 外圈刻度与旋转弧 + 下方英文状态 + 左侧中文状态；小指靠嘴蓄力与 👍👎 保持时显示**预激活进度环**，聆听时显示扫描弧并向外扩散红色脉冲。
- **语音面板**（圆环上方，右对齐贴屏幕右边）：聆听时显示波形条 + 实时文字；识别中 / 待确认显示 `▲ SEND` / `▼ DISCARD` 徽章、保持进度条与提示；识别文字用胶囊显示在面板上方。
- HUD 只保留语音部分，已去掉手部全息骨架、光标准星、缩放脉冲与四角装饰。主窗识别引擎通过 `hm://hud-state`（约 30fps 节流）只推语音状态与进度；截屏前 Rust 先藏 HUD，截图浮层打开期间不推 HUD，避免入镜 / 盖住浮层工具栏。

## 离开自动黑屏

系统配置 → 离开自动黑屏（默认开启；需要启用人脸关键点模型，否则事件流会提示未生效）。主窗识别引擎每帧看画面里有没有人脸（FaceLandmarker）或手（HandLandmarker）：

- **无人判定**：人脸和手都检测不到连续 3 秒 → 显示纯黑遮罩（复用黑屏窗 `#/blackout`，空文字即纯黑）；重新检测到人脸或手 → 立即关闭；暂停 / 停止识别 / 关闭开关也会自动收起。
- **远程让位（只在真正建立远程连接时）**：每秒检测一次，命中任一才关闭黑屏并暂停计时，保证远程工具能看到并操作桌面；ToDesk / 向日葵的常驻服务、托盘进程不算远程：
  - **mstsc（RDP）**：当前会话是远程会话（`SM_REMOTESESSION`）；
  - **ToDesk**：`ToDesk.exe` 命令行带 `--isVideoSession=true`（会话进程），或主客户端派生出的无 `--runservice / --localPort / --isVideoSession / --hide` 参数的同名会话子进程（`NtQueryInformationProcess(ProcessCommandLineInformation)` 读命令行）；
  - **向日葵**：`AweSun.exe` 命令行带 `--mod=desktopagent`（远程桌面会话）或 `--mod=dragserver`（文件拖拽会话）。
- **限制**：这只是本地遮罩，不是系统锁屏；`Ctrl+Alt+Del` / 重启可绕过；mstsc 连入时本机会话被切走，本机看到的是 Windows 锁屏而非这个遮罩。

## 配置界面

- **系统配置**：开机启动、启动时打开 Debug 界面、语音 HUD 悬浮窗（默认开启）、离开自动黑屏（默认开启）、界面主题、程序目录、退出
- **模型配置**：`手势识别模型`（手部关键点 / 手势分类 / 人脸关键点）与 `语音识别模型` 两个选项卡分开管理；同类型单选、选中即激活；支持下载内置模型（多 URL 回退、`.tar.bz2` 自动解包）、登记本地目录、打开模型目录
- **手势配置**：
  - 默认手势：开关 + 灵敏度阈值（每个手势附可点击播放的演示动画）
  - 自定义手势：录三遍动作（单姿势 / 连续动作 12 帧重采样），绑定任意动作
  - 操作录制：全局键鼠钩子实录（F10 停止），步骤可改延时 / 插入等待与文字 / 上下移动，保存为「宏」
  - 语音指令：关键词 → 动作（指令优先于文本输入）；语音输入行为（自动输入 / 回车 / 剪贴板兜底）
- **硬件配置**：多摄像头切换、分辨率、帧率、镜像；麦克风选择、增益、试录识别
- **关于作者**：王小明、[GitHub](https://github.com/wangxm-spec/HandsMai)、版本与绿色版目录

## 自定义手势 / 操作录制 / 语音指令

- **自定义手势**：录三遍取平均做模板。单姿势每遍 1 帧（63 维姿态向量：21 点相对手腕平移、按手掌尺寸归一化）；连续动作每遍连续采集约 1.6 秒并线性重采样成 12 帧，识别时实时维护 12 帧滑窗比对。录制弹窗与识别引擎共用 `engine/geometry.ts` 特征。
- **动作 `Action`**（自定义手势与语音指令共用，Rust `features/action.rs` 解释）：`launch` / `keys` / `media` / `macro` / `window` / `shot` / `text` / `wait` / `none`。
- **操作录制**：`MacroStep` 步骤类型 `key` / `button` / `move` / `wheel` / `text` / `wait`，每条带 `delayMs`；回放走统一输入层。
- **语音指令**：每条含展示说法 `phrase`、命中关键词 `keywords`、动作 `action` 与启用开关 `enabled`；归一化（去空白与标点、转小写）后做包含匹配。

## 截图与暂存（与 Echo 内置截图工具同款）

- **反手双手食指取景（拍摄像头）**：两只食指指尖当对角 → 桌面取景框（`#/frame`）实时画出红色矩形框，框内铺实时摄像头预览（引擎推整幅画面 + 归一化矩形，页面裁剪显示，框动不重裁不清空、不闪）；稳定约 0.38 秒后锁定（虚线呼吸 → 实线亮红），任一拇指按下 = 快门 → 裁剪摄像头画面里的矩形（`shot_save_cam`）直接存入 `runtime/shots/`（最多 60 张），主窗「最近截图」可再次打开。
- **一正一反 L 形手（红框提示）**：四指尖外接矩形 = 红色提示框，只锁定、**不截图**；松手后红框保留约 2.5 秒再收起，用来指着屏幕上的位置让别人注意到。
- **屏幕截图**：走命令入口（语音指令「截屏」/ 自定义手势动作 `shot` / 按钮）→ `shot_trigger` 抓屏打开截图浮层；浮层里可预裁 / 标注。
- **截图浮层**：选区 / 8 手柄调整 / 标注（矩形、圆、箭头、画笔、马赛克、文字）/ 撤销重做 / 复制 / 另存 / 钉图（`#/pin`，置顶透明小窗）/ 完成；完成 / 复制 / 另存 / 钉图都会把结果写进 `runtime/shots/`。
- **取景框**：透明全屏、鼠标穿透的 `#/frame` 窗，按 `hm://frame-rect` 实时画红框 + 尺寸 + 提示（`mode` 区分 `camera` / `highlight`，`locked` 区分锁框中 / 已锁定）。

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
pnpm run dev          # vite（端口 1430）
pnpm run run          # 起 dev server + tauri dev
pnpm run build        # vue-tsc --noEmit && vite build
pnpm run lint         # eslint
pnpm run rust:check   # cargo check（离线：cargo check --offline）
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
6. **失败 / 重跑**：任一平台构建失败时不会创建 Release；在 Actions 里点 **Re-run failed jobs**，或重新 **Run workflow** 填同一版本号即可。重跑前建议先删掉旧的草稿 Release，避免附件重复。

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
- 路由：一个 `index.html` 承载所有窗体，`#/main` `#/settings` `#/debug` `#/shot` `#/pin` `#/frame` `#/hud`；配置页当前菜单 / 子页签写 query（`?tab=…&sub=…`）
- 命名：Tauri 事件 `hm://*`；自定义协议 `hm-media://`（模型文件）、`hm-shot://`（截图）；CSS 变量 `--hm-*`（配置面板），`--lg-*` / `--echo-*` 只给截图工具栏、钉图页用
- Rust：`src/infra`（paths / config / logger / errors）、`src/kernel`（state / window / tray）、`src/features`（capture / model / input / system / voice / macros / shot / action）、`src/ipc/commands`（一域一文件）
- 前后端字段：IPC 命令参数 camelCase 由 Tauri 自动转 snake_case；放进 `Value` 的对象（动作、`customGestures` 等）按 `api/types.ts` 的写法
