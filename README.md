# DailyPulse

**DailyPulse** 是一款跨平台（macOS / Windows）、本地优先（Local-First）的个人每日复盘与长期成长桌面软件。它通过 **零原生依赖的纯 JS/TS + WASM 架构** 串联起「多源工作轨迹采集 -> AI 每日汇总 -> 人工反思沉淀 -> 月度成长大总结 -> 长期路线图闭环」。

> **第一次使用？** 请先阅读 [DailyPulse 安装文档](docs/安装说明.md) 与 [DailyPulse 详细使用说明书](docs/使用说明.md)，其中包含安装、初始化、各采集源配置、每日/每月复盘、目标与计划、全局分类搜索、数据同步、隐私安全和故障排查的完整步骤。

---

## 核心亮点

- **内置定时任务器（仿 Codex Automation）**：基于 `croner` 原生支持标准 Cron 与月末 `L` 语法（如 `30 21 L * *`），预置「每日总结」与「每月成长大总结」，支持系统休眠/关机后自动补跑（Catch-up，单次只补跑最近错过的周期）、并发防重锁、完整运行历史与失败重试。
- **多源本地轨迹自动采集**：支持本地 Git 仓库（只读）、AI 会话（Magpie 优先，兼容 Orca / Claude Code / Codex / Cursor）、前台电脑 App 专注时长统计与每日随手记。
- **双区保护的本地 Markdown 知识库**：100% 兼容 Obsidian Vault，AI 生成区与用户手写反思/计划区严格物理隔离；无论自动还是手动重新生成日报/月报，**100% 逐字节保留用户手写内容**。
- **月度成长大总结与里程碑档案**：自动聚合整月日报（含 AI 摘要与手写反思）、上月对比、App 精力分布和路线图，提炼可采纳的个人成长里程碑并幂等归档至 `Growth/milestones.md`。
- **目标与计划（长期成长路线图）**：左侧独立「目标与计划」页，基于 `Plans/goals.md` 管理长期愿景 / 季度目标 / 本月重点，支持关键步骤拆解与自动进度计算，并自动联动进入每日总结与月度成长的 AI 上下文，点评今日/本月工作对长期目标的推进度和偏差。
- **全局分类搜索（⌘/Ctrl + K）**：任一页面按快捷键呼出搜索面板，统一检索每日总结、月度成长、随手记（全历史）、待办事项、路线图、目标与计划、成长里程碑七类内容；支持空格分隔多关键词（AND / OR）、分类标签与实时命中计数、关键词高亮，点击结果直接跳转到对应日期/月份页面并定位高亮原文（随手记可展开原文查看）。
- **飞书基底（云文档 Docx + 多维表格 Bitable）**：支持 `本地 Markdown` / `纯飞书基底` / `本地 + 飞书双写` 三种存储模式自由切换；飞书云文档支持双区无损保护与版本并发校验，多维表格支持一键初始化计划与成长里程碑台账。
- **移动端伴侣（PWA + 电脑端实时交互）**：桌面端内置默认关闭的轻量安全 HTTP + RFC 6455 WebSocket 服务（零新增第三方依赖），支持局域网 / Tailscale 扫码一次性配对与设备吊销，手机端添加到主屏幕即可实时记随手记、看日报月报、勾计划、采纳里程碑并远程触发电脑采集与生成。
- **主流 AI 产品全面适配**：内置 12 家国内/海外模型服务商一键预设（豆包/火山方舟、通义千问/百炼、DeepSeek、Kimi、智谱 GLM、腾讯混元、MiniMax、硅基流动等），14 个本地 AI 会话源（含 WorkBuddy/CodeBuddy、Trae、Windsurf、Qwen Code、Gemini CLI、OpenCode、豆包、千问办公等）以及 22 类 AI 办公/编程工具自动协作时长识别。
- **内置安全浏览器 & 好文精读库**：基于 Electron 原生沙箱 `WebContentsView`（独立登录态、无 Node/IPC 暴露），飞书文档/微信文章等 HTTP(S) 链接在应用内直达，支持一键「读正文入总结」与「收藏并 AI 总结」沉淀至 `Growth/reading.md`。
- **多场景 AI 复盘对话（⌘/Ctrl + J）**：复用统一 `AiRouter`（原生支持 `dsh` 与全部已配置引擎），覆盖日报/月报追问改写并一键应用到 AI 总结区（手写区 100% 保留）、目标卡片 AI 拆解追加步骤、浏览器伴读问答与全局上下文对话。
- **Vault Git 双机自动同步（可选）**：支持 macOS / Windows 通过专用私有 Git 仓库双向同步本地知识库，默认关闭；启动自动拉取、日报/月报生成后非致命提交推送，凭据零落盘并彻底脱敏，冲突时自动 `rebase --abort` 无损保留本地手写内容。
- **AI 主备模型自动兜底切换（可选）**：默认关闭，绝不静默切换付费 API；显式开启后，支持同 Magpie 网关备用模型或跨 Provider 兜底，在超时/网络/429/5xx 等异常时至多自动重试一次，并全程记录主备路由与脱敏原因。
- **隐私与安全优先**：
  - 零原生 C++ 模块（使用 `sql.js` WASM SQLite 与系统内置命令行工具采集窗口信息）。
  - 敏感凭据统一使用 Electron `safeStorage` 加密存储，密文落库，日志自动脱敏。
  - 全部 `BrowserWindow` 启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true` 与严格 CSP。
  - 全局打包配置统一维护在 `package.json` 的 `"build"` 字段，不使用任何 `.yml`/`.yaml` 配置文件。

---

## 环境要求与快速启动

### 环境要求
- Node.js `>= 20`（如使用 Node 26，请阅读下方安装注意事项）
- npm `>= 10`
- macOS（Apple Silicon `arm64` / Intel `x64`）或 Windows（`x64`）

### 安装依赖与开发运行

> **Node 26 安装 Electron 专项说明**：在 Node 26 环境下直接运行 `npm install` 时，npm 的生命周期脚本可能干扰 Electron 预编译包解压，导致 `node_modules/electron/dist` 损坏。建议首次安装或新增依赖时统一使用 `--ignore-scripts`：

```bash
npm install --ignore-scripts
```

安装完成后验证 Electron 二进制完整性：

```bash
node -e "console.log(require('electron'))"
```

如果 `node_modules/electron/dist/Electron.app` 缺失或损坏，可用本地缓存 zip 手动恢复（以 macOS arm64 + Electron `33.4.11` 为例）：

```bash
rm -rf node_modules/electron/dist && mkdir -p node_modules/electron/dist
ditto -x -k ~/Library/Caches/electron/*/electron-v33.4.11-darwin-arm64.zip node_modules/electron/dist
printf 'Electron.app/Contents/MacOS/Electron' > node_modules/electron/path.txt
node -e "console.log(require('electron'))"
```

### 常用开发命令

```bash
npm run dev        # 启动 electron-vite 开发模式
npm run typecheck  # 同时检查 main/preload (node) 与 renderer (web) 类型
npm run test       # 运行全部 Vitest 单元测试与冒烟集成测试
npm run build      # 编译 out/main、out/preload 与 out/renderer
```

---

## 跨平台打包指南（macOS & Windows）

所有 `electron-builder` 打包配置均位于 `package.json` 的 `"build"` 字段中（**严禁创建 `electron-builder.yml`**）。打包会自动：
- 通过 `asarUnpack` 将 `node_modules/sql.js/dist/sql-wasm.wasm` 解包到 `app.asar.unpacked/`，确保打包态 SQLite WASM 正常定位；
- 通过 `extraResources` 将 `resources/` 下的应用图标与托盘图标打入安装包 `Resources/resources/`；
- 在 macOS 写入 `NSAppleEventsUsageDescription` 权限描述，在 Windows 生成 NSIS 安装向导与 Portable 免安装包；
- macOS 的 `mac-*/` 未压缩构建目录自动设为 Finder 隐藏并尽力注销 Launch Services 注册，避免开发机启动台或 Dock 出现多个 DailyPulse；DMG/ZIP 内的安装应用保持正常显示。打包态冒烟结束后会再次清理注册。

归档内的 sql.js dist 只保留 sql-wasm.js 和 sql-wasm.wasm。排除模式使用 *-asm* 区分 asm 与 wasm。打包态冒烟会检查文件集合、解包 WASM、托盘资源和 app.asar 的 8 MiB 上限。

### 打包命令

```bash
# 生成未压缩的目录包（用于本地校验 WASM / 托盘图标 / 冒烟启动）
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:dir
# 等效别名
CSC_IDENTITY_AUTO_DISCOVERY=false npm run pack:dir

# macOS 打包（产出 release/<version>/ 下的 .dmg 与 .zip，支持 arm64 / x64）
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac

# 仅打包本机 Apple Silicon 架构（离线或无需 x64 下载时）
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac:arm64

# Windows 打包（建议在 Windows 原生环境运行，产出 NSIS 安装包与 Portable 可执行文件）
npm run package:win

# macOS 无 Wine 交叉构建 Windows x64（产出 NSIS 与 Portable .exe；因 -c.win.signAndEditExecutable=false 不写入 PE 自定义图标/版本资源且不进行代码签名，正式发布请在 Windows 原生环境运行 npm run package:win）
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:win:cross
```

### Windows 开机静默自启（`--hidden`）

打包后的应用开启「开机自启」后，Windows 启动项会自动追加 `--hidden` 参数；若以 Portable 便携版运行（存在 `PORTABLE_EXECUTABLE_FILE` 环境变量），则注册便携版启动器路径而非 `%TEMP%` 解压目录。应用启动检测到 `--hidden` 且已启用「关闭最小化到托盘」时，会直接静默驻留系统托盘而不弹出主窗口。macOS 则通过 `openAsHidden` / `wasOpenedAsHidden` 自动支持。

### 代码签名与公证（环境变量）

- **无商业证书自动 Ad-Hoc 签名封口**：`package.json` 的 `"build.afterPack"` 已配置 `scripts/after-pack-mac.mjs`。在 macOS 本地无商业证书打包时，自动执行 `codesign --force --deep --sign -` 并通过 `codesign --verify --deep --strict` 校验完整性，避免 `code has no resources but signature indicates they must be present` 报错。
- **macOS 安装与未公证 DMG 首次打开放行**：
  1. 将 DMG 中的 `DailyPulse.app` 拖入 `/Applications` 后，若因外部下载/微信/AirDrop 传输被加上 Quarantine 隔离属性而提示「已损坏，无法打开」，可执行以下命令放行（也可直接双击运行仓库提供的 `scripts/fix-macos-quarantine.command`，仅对 `/Applications/DailyPulse.app` 执行 `xattr -cr` 并启动应用）：

```bash
xattr -cr /Applications/DailyPulse.app
```

  2. 若系统提示无法验证开发者并阻止打开，请前往 **「系统设置 → 隐私与安全 → 仍要打开」** 手动放行（请仅对来源可信的安装包操作）。
- **Windows 安装与安全拦截排查**：
  1. **SmartScreen 蓝屏提示**：确认安装包来源可信后，点击 **「更多信息 → 仍要运行」**。
  2. **Windows 11「智能应用控制（Smart App Control）」拦截排查**：若安装包或程序直接被系统阻止且没有「仍要运行」按钮，可前往 **「Windows 安全中心 → 应用和浏览器控制 → 智能应用控制」** 检查状态；如需安装未签名安装包可将其关闭（**注意**：Windows 提示智能应用控制关闭后无法直接重新开启，仅能通过重置系统恢复，请用户按需自行权衡决定）。

正式发布如使用商业证书签名，切勿将证书或密码硬编码进仓库，请通过环境变量注入：

- **macOS**：`CSC_LINK`、`CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`
- **Windows**：`CSC_LINK`、`CSC_KEY_PASSWORD`（或 `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`）

---

## 核心功能配置指南

### 1. Magpie 零配置直连与模型切换

DailyPulse 默认优先自动探测本机 **Magpie** 网关：
1. 读取 `~/.config/magpie/gateway.json`（Windows 同时兼容 `%USERPROFILE%\.config\magpie\gateway.json` 与 `%APPDATA%\magpie\gateway.json`）；
2. 若未找到配置文件，回退执行 `magpie status --json`；
3. 自动拉取 `/v1/models` 模型列表，在「系统设置 → AI 引擎」中选择模型即可使用。

如需切换其他引擎，可在设置页选择：
- **CC-Switch 原生只读接入**：复用内置 `sql.js` 只读加载 `~/.cc-switch/cc-switch.db`（支持自定义路径），解析 `providers` / `proxy_config` / `usage_daily_rollups`，绝不写入原库；运行时仅在主进程内存提取凭据发起请求，不将明文密钥回传渲染进程或写入 `app_settings`；支持「一键导入为独立 API 档案（主进程直接加密写入 `safeStorage`）」及在「采集与追踪 → AI 助手会话」中按需开启当日用量统计。
- **多模型配置档案（Model Profiles）**：在「系统设置 → AI 引擎」支持新建、编辑、复制、删除、测试、一键设为「主总结引擎」或「备用兜底引擎」，老配置自动平滑迁移且保留原有密钥槽；未显式开启兜底开关时绝不静默切换付费 API。
- **通用 API**：兼容 OpenAI / Anthropic / Gemini / Ollama（API Key 经 `safeStorage` 加密存库）。
- **本机 CLI**：支持调用本机 `claude` 或 `codex` CLI（`execFile` 参数数组调用，禁止 shell 拼接）。

#### 主备自动兜底

默认关闭。先保存并测试目标引擎，再回到主引擎开启兜底。Magpie 可从已获取列表选择另一模型，或切至其他已配置引擎。备用 API 和 Magpie 的模型覆写留空时使用其自身配置。切换引擎会把生成请求发给备用服务，可能产生费用。仅超时、网络故障、限流、服务异常或引擎不可用及生成失败时重试一次。主动取消、安全拦截、输入错误或响应过大时停止。运行记录和总结索引保留主模型、实际模型及脱敏后的切换原因。

#### 两台设备同步同一 Vault

1. 两端安装 Git，准备专用私有仓库。首次同步前备份笔记，确认未忽略文件都可以上传。不要把业务仓库或其子目录用作同步目录。
2. 在第一台设备的「系统设置 → 知识库与桌面」选择 Vault，启用 Git，填写不含凭据的 HTTPS 或 SSH 地址和分支。可用系统凭据、已解锁的 SSH 密钥，或单独保存 HTTPS 访问令牌。令牌由本机 safeStorage 加密，第二台设备须独立配置。
3. 测试连接，初始化或关联后立即同步。第二台设备选择空目录，配置相同地址和分支，关联后同步。已有仓库请先切换到对应分支。可分别启用启动拉取和生成日月报后推送，顶部按钮可手动同步。
4. 拉取前会把本地改动提交为快照。自动变基冲突时会撤销本次变基并保留本地提交。点击冲突提示查看文件，在 Git 客户端对比合并后再同步。已有手动冲突需自行处理。同步失败不会撤销已生成的报告。

### 2. Obsidian Vault 与双区 Markdown 保护

在「系统设置」中选择任意本地目录或现有 Obsidian Vault，应用会自动维护以下结构：

```text
<vaultPath>/
├── Daily/YYYY-MM-DD.md      # 每日总结（AI 区 + 用户手写区）
├── Monthly/YYYY-MM.md       # 月度成长大总结（AI 区 + 用户手写区）
├── Plans/goals.md           # 长期愿景 / 季度目标 / 本月重点（自动联动 AI 复盘）
├── Plans/roadmap.md         # 长期 / 月度 / 周计划路线图与待办事项
├── Growth/milestones.md     # 已采纳的个人成长里程碑档案
├── Growth/reading.md        # 好文收藏与 AI 精读要点笔记
└── .dailypulse-backups/     # 异常标记修复前的自动备份目录
```

双区保护协议使用固定注释标记隔离内容：

```markdown
<!-- DAILYPULSE:AI:START -->
...AI 自动生成总结（仅更新此处）...
<!-- DAILYPULSE:AI:END -->

<!-- DAILYPULSE:USER:START -->
...用户手写反思、计划与感悟（逐字节原样保留）...
<!-- DAILYPULSE:USER:END -->
```

- 包含 Emoji、`$1` / `$&` / `$$` 等特殊替换字符的用户文本在重新生成 AI 总结时均 **100% 逐字节未变**；
- 存量无标记 Markdown 不会覆盖原文，而是安全插入 AI 区块；
- 若标记缺失/重复/顺序颠倒，系统拒绝静默覆盖，会先备份到 `.dailypulse-backups/` 并返回完整性错误；
- 文件监听支持与 Obsidian 双向协作，保存用户区时通过 SHA-256 检测外部修改冲突。

### 2.1 应用自身数据自定义保存位置

在「系统设置 → 知识库与桌面 → 应用数据保存位置」可将 DailyPulse 的 SQLite 数据库从系统默认 `userData` 迁移或切换到任意自定义目录（支持与 Obsidian Vault 设为同一目录）：

- 默认路径继续兼容 `<defaultUserData>/dailypulse.sqlite`；自定义目录隔离存放在 `<customDataDir>/.dailypulse-data/dailypulse.sqlite`，Electron 缓存仍保留在系统 `userData`。
- `VaultGitSyncService` 会自动在 `.gitignore` 中补齐 `.dailypulse-data/` 与 `*.sqlite*`，避免数据库二进制文件进入 Git 同步。
- 迁移过程采用同步落盘 + 临时文件 + 大小/SHA-256/`sql.js` `PRAGMA integrity_check` 三重校验 + 原子重命名，并在原位置保留 `.bak` 留底备份；变更后重启应用生效。
- 冒烟测试模式（`--user-data-dir` / `DAILYPULSE_USER_DATA_DIR` / `--smoke-test`）优先级严格高于 `storage-location.json`。
- **换机提示**：API Key 与 Token 通过系统级安全存储（macOS 钥匙串 / Windows DPAPI）与当前设备硬件/用户绑定；更换电脑接入已有数据目录后，历史数据完整保留，仅需在新设备重新保存各 API Key / Token。

### 3. 电脑 App 活动追踪与隐私保护

- **macOS 权限开启步骤**：
  - 新版 macOS（macOS 26/27 及后续版本）：打开 **「系统设置 → 隐私与安全 → 系统与 App 保护覆盖」**，添加并勾选 `DailyPulse`（开发调试模式下需勾选启动它的终端或宿主应用）；
  - 旧版 macOS：打开 **「系统设置 → 隐私与安全性 → 辅助功能」**，添加并勾选 `DailyPulse`；
  - 覆盖升级后若权限失效：先选中旧的 `DailyPulse` 点击左下角 `-` 号移除，再点击 `+` 号重新添加 `/Applications/DailyPulse.app` 并勾选，随后完全退出并重启应用。
- **隐私策略**：
  - 不截图、不记录键盘输入，仅统计前台应用名与可选脱敏窗口标题；
  - 默认内置密码管理器（1Password / Bitwarden / 钥匙串等）黑名单与锁屏应用过滤；
  - 支持「仅保留应用名」「正则脱敏后标题」「完整标题」三种模式，默认开启无痕窗口、敏感 URL 参数与邮箱脱敏规则，可在设置页实时预览脱敏效果。

### 4. 外部连接器配置

在「采集与追踪」页按需启用并配置：
- **飞书**：支持自建应用凭据（`appId` + 加密 `appSecret` / `userToken`）采集日程、任务与文档，或配置群机器人 Webhook（可选签名密钥）推送每日总结摘要；Webhook 推送失败不会回滚本地日报写入。
- **企业微信（WeCom）**：在「采集与追踪 → 外部连接器 → 企业微信」配置群机器人推送（可选开启月报摘要推送）与可选待办/日程摘要拉取 Webhook。
  - **密钥安全存储**：群机器人完整 Webhook URL（含 `?key=...`）或 8–128 位裸 `key` **仅通过系统 `safeStorage` 加密存于密钥库**（默认键名 `wecom.webhookUrl`），绝不写入普通配置 `app_settings` 或日志；报错信息会自动将 `?key=` 脱敏为 `?key=[REDACTED]`。
  - **安全网络与字节截断**：全链路强制 HTTPS + SSRF 防护（DNS IP Pinning）+ `maxRedirects: 0`；发送内容按 Unicode 码点安全截断至 UTF-8 字节上限（Markdown `<= 4096B` / Text `<= 2048B`），避免切碎中文或 Emoji。
  - **非致命推送**：日报/月报推送失败绝不会回滚已写入的本地 Markdown 报告或数据库记录；点击「保存并测试连接」会向群发送一条轻量测试消息并展示结果。
- **Notion**：填入加密存储的 Integration Token 与目标 Database ID，可读取工作记录或将每日总结同步至指定数据库。
- **ICS 日历订阅**：添加公开或私密 `.ics` URL（内置 SSRF 与私网地址安全校验），自动拉取当日会议日程。
- **Todo**：支持本地 Markdown TODO 文件列表、Todoist（加密 Token）或自定义 Webhook。

### 5. 微信记录三合一安全合规接入

DailyPulse 在 **100% 安全合规、零破解、零封号风险** 的前提下，提供三种微信工作记录接入方式（绝不读取/解密微信客户端加密数据库，也不做 UI 自动化控制）：

1. **本地导出目录自动采集（`WeChatCollector`）**：在「采集与追踪 → 本地采集 → 微信记录」添加本地导出文件夹，纯 TypeScript 零 DOM 依赖自动解析 `.txt` / `.md` / `.json` / `.csv` / `.html`（含 `.htm`）导出文件。
   - **安全与隐私边界**：严格跳过全部符号链接（防路径逃逸），限制递归深度（默认 3，上限 5）、单文件大小（默认 10 MiB，上限 50 MiB）与单次扫描文件数（500 个）。
   - **白名单与脱敏**：支持 `allowedChats` 会话白名单与优先级更高的 `ignoredChats` 隐私忽略黑名单；默认内置手机号、18 位身份证号、银行卡号与 Token/凭据脱敏，并支持自定义正则（经 `validPattern` 与有界 `node:vm` 沙箱防 ReDoS 执行）。
2. **软件内一键粘贴 / 拖拽导入（独立 `wechat_imports` 表，Schema v2）**：在「今日概览 → 导入微信记录」或「采集与追踪 → 本地采集 → 微信记录」中，可直接粘贴微信电脑端「多选 → 复制 / 合并转发」文本，或拖入/选择导出文件（通过浏览器 `File.text()` 读取内容，不传本地文件路径）。
   - 实时预览识别消息总数、日期分布、会话名及脱敏样本，落库前完成 PII 脱敏并按 `(import_date, content_sha256)` 自动去重。
   - `WeChatCollector` 采集当日数据时会自动聚合「本地导出目录记录」+「软件内导入记录」去重合并，统一参与每日总结与月度成长大总结。
3. **企业微信群机器人推送与可选摘要拉取**：详见上节「外部连接器配置 → 企业微信（WeCom）」。

---

## 端到端验收命令

在本地执行完整类型检查、单测与集成测试、构建以及真实环境全链路验收：

```bash
npm run typecheck && npm run test && npm run build && npm run e2e:verify
```

如需严格要求本机 Magpie 在线且真实上游模型可用（离线或上游失败直接计为 `FAIL`）：

```bash
npm run e2e:verify -- --strict-live-ai
```

`npm run e2e:verify` 会在系统临时目录中执行沙箱实测（绝不污染你的真实 Obsidian Vault 或业务仓库），覆盖：
1. 构建产物、图标资产与零 `.yml`/`.yaml`/`.tsbuildinfo` 校验；
2. 本机真实 Magpie 网关探测与模型列表拉取：默认模式下，离线计为 `SKIP`；若 `/v1/models` 在线但上游 `/v1/chat/completions` 不可用，则记录 `WARN` 并自动启用本地回环 Magpie 协议栈完成后续闭环验证；在 `--strict-live-ai` 模式下，离线或上游失败均计为 `FAIL`；
3. 平台 App 追踪权限与已安装应用扫描 + 临时沙箱 Git 仓库（默认不扫描上级兄弟仓库；仅在显式设置 `DAILYPULSE_E2E_EXTRA_REPO=/path/to/repo` 时只读附加该仓库）+ 随手记 + App 使用统计采集；
4. 调用 Magpie（或默认模式下的回环兜底协议栈）生成今日日报，并在用户手写区写入 Emoji + `$1/$&` 后重新生成，逐字节校验用户区未变；
5. 调用 Magpie（或默认模式下的回环兜底协议栈）生成月度成长大总结并验证 `Growth/milestones.md` 采纳幂等性；
6. SQLite 磁盘持久化与重启重开无损校验；
7. 冒烟模式 `userData` 隔离门禁拦截校验（未指定独立目录时必须拒绝启动）；
8. 真实拉起开发态 Electron 桌面应用及打包态产物（macOS `DailyPulse.app` / Windows `DailyPulse.exe`，均使用 `--smoke-test` + 独立临时 `userData`），校验 `sql.js` 加载、`window.dailyPulse` Preload 桥接、IPC 通信、渲染进程加载均零报错并平滑退出。

---

## 常见问题排查

1. **安装依赖后 `require('electron')` 报错或启动失败**  
   请确认使用 `npm install --ignore-scripts`，并按上文「Node 26 安装 Electron 专项说明」从缓存 zip 恢复 `node_modules/electron/dist`。
2. **macOS 下无法读取前台窗口标题或提示权限不足（`-1719` / `-25211` / `-1743`）**  
   前往 **「系统设置 → 隐私与安全 → 系统与 App 保护覆盖」**（旧版 macOS 为 **「系统设置 → 隐私与安全性 → 辅助功能」**）勾选 DailyPulse（或终端），然后重启应用。若是覆盖升级后失效，请先选中旧的 `DailyPulse` 点左下角 `-` 号移除，再点 `+` 号重新添加 `/Applications/DailyPulse.app` 并重启。
3. **Magpie 检测不到或提示网关不可用**  
   确认 Magpie 服务已在运行并生成 `~/.config/magpie/gateway.json`，或在设置页手动填写网关覆盖地址测试连通性。
4. **保存 API Key 时提示 `SAFE_STORAGE_UNAVAILABLE`**  
   应用禁止将密钥静默降级为明文落盘。请在 macOS 解锁「登录」钥匙串或确认 Windows 当前用户凭据服务正常后重试。
5. **全局随手记快捷键未生效**  
   默认快捷键为 `CommandOrControl+Shift+N`，若与其他软件冲突，设置页会提示并自动回滚到上一个可用快捷键，更换组合即可。
6. **在 macOS 上打包 Windows `.exe`**  
   可执行 `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:win:cross` 在无 Wine 的 macOS 环境下直接产出 Windows x64 NSIS（`DailyPulse-<version>-x64-setup.exe`）与 Portable（`DailyPulse-<version>-x64-portable.exe`）安装包。由于启用了 `-c.win.signAndEditExecutable=false`，跨平台构建不会修改 `.exe` 的 PE 自定义图标/版本资源，也不会执行 Authenticode 代码签名；正式发布建议在 Windows 机器上原生运行 `npm run package:win`。

### 飞书云文档与多维表格

在「系统设置 → 知识库与桌面 → 知识库与存储基底」选择模式并保存。旧配置默认使用本地模式。

| 模式 | 日报、月报 | 计划和成长里程碑 |
| --- | --- | --- |
| 本地 | Markdown Vault，可用 Git 同步 | 本地路线图与成长档案 |
| 纯飞书 | 直接读写 Docx，无需 Vault，跳过 Git | 用 Bitable 管理计划，采纳成功后更新本地审核状态 |
| 双写 | 先保存 Markdown，再更新 Docx 的 AI 区 | 看板新增、编辑、切换状态和里程碑采纳后同步，失败保留本地内容并提示 |

1. 在飞书开放平台为应用开通 `docx:document`、`drive:drive`、`bitable:app`。使用知识库时还需 `wiki:wiki`。发布应用权限后，将应用机器人添加为目标文件夹或知识库及多维表格的可编辑协作者。
2. 复用「采集与追踪」中的飞书应用凭据或用户 Token，无需启用采集。仅群机器人或免应用模式请改用独立凭据。密钥通过系统安全存储单独保存。开放平台地址默认使用 `https://open.feishu.cn`，只填写可信 HTTPS 服务地址。
3. 填写云空间目录链接中 `/drive/folder/` 后的标识，或填写知识库空间 ID 和可选父节点。填写多维表格链接中 `/base/` 后的 App Token，执行「一键初始化 / 检测多维表格结构」。该操作创建缺少的表或字段，保存表格标识，保留自定义列。连接诊断只验证读取权限，写入仍需编辑权限。
4. 保存配置后生成日报或月报。请保留云文档内的四个 DAILYPULSE 标记。应用仅在对应区域更新正文，遇到版本冲突可复制修改、重载或明确覆盖。图片、表格等复杂内容请直接在飞书编辑。启用日报群机器人推送后，卡片附带本次成功写入的云文档链接。

双写不自动迁移历史文件，手写区不会双向同步。可以在未来计划路线图手动同步全部计划。目标页和全局搜索的本地文档索引仍依赖本地 Vault。文档映射保存在当前应用数据库中，切换目录不会迁移已映射的文档。
