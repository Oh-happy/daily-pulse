# Spec 06：跨平台打包配置（macOS dmg + Windows exe）、端到端联调验收与文档交付

> **对应阶段**：阶段 6 / 6  
> **前置依赖**：阶段 1–5 全部完成并通过审查  
> **总基线参考**：[PRD.md](./PRD.md)

---

## 1. 阶段目标

完成 DailyPulse 的跨平台打包、真实环境端到端联调脚本与项目使用文档，使项目达到可直接构建分发与日常自用的交付标准：
1. 在 `package.json` 的 `"build"` 字段中配置完整的 `electron-builder` 打包规范（**严禁新建 `electron-builder.yml` 等任何 YAML 文件**），同时支持：
   - **macOS**：`.dmg` + `.zip`（支持 `arm64` / `x64`）
   - **Windows**：NSIS `.exe` 安装包 + Portable `.exe`（`x64`）
2. 正确处理 `sql.js` WASM 文件与 `resources/` 图标在 ASAR 打包后的路径解析（`asarUnpack` / `extraResources`），确保打包后的应用启动不报 `ENOENT` 找不到 `sql-wasm.wasm` 或托盘图标。
3. 提供可自动执行的**端到端验收脚本（`scripts/e2e-verify.mjs` 或 `tests/integration/e2e-smoke.test.ts`）**，覆盖真实环境探测与核心链路无损验收。
4. 编写完整、面向用户的 `README.md`（快速上手、Magpie 零配置直连、Obsidian 双区用法、macOS 辅助功能权限说明、Windows 打包指引、外部连接器配置指南）。

---

## 2. 允许修改的文件与目录范围

本阶段允许创建/修改：
- `package.json`、`package-lock.json`（新增 `electron-builder` devDependency、打包 scripts 与 `"build"` 字段）
- `resources/`（补全合规应用图标 `icon.png` >= 512x512、`icon.icns`、`icon.ico`、托盘图标 `trayTemplate.png` / `trayTemplate@2x.png` / `tray.ico`）
- `src/main/storage/database.ts`、`src/main/system/tray.ts`（仅当打包态 ASAR 路径解析需要微调时）
- `scripts/e2e-verify.mjs`（端到端自动化验收脚本）
- `tests/integration/e2e-smoke.test.ts`（跨模块端到端冒烟集成测试）
- `README.md`

**本阶段禁止**：
- 严禁创建 `electron-builder.yml`、`application.yml`、`bootstrap.yml` 或任何 `.yml`/`.yaml` 配置文件。
- 严禁修改 OSS 生产脚本或执行 `git push` / 发布 release。
- 严禁在仓库中提交任何真实 API Key、Token、个人聊天记录或打包产物目录（`dist/`、`release/`、`out/` 必须加入 `.gitignore`）。

---

## 3. 核心打包配置规范（`package.json`）

### 3.1 必须提供的 npm scripts
```json
{
  "scripts": {
    "package:dir": "npm run build && electron-builder --dir",
    "package:mac": "npm run build && electron-builder --mac dmg zip",
    "package:win": "npm run build && electron-builder --win nsis portable",
    "e2e:verify": "node scripts/e2e-verify.mjs"
  }
}
```

### 3.2 `package.json` 中的 `"build"` 字段要求
```json
{
  "build": {
    "appId": "com.dailypulse.desktop",
    "productName": "DailyPulse",
    "directories": {
      "buildResources": "resources",
      "output": "release/${version}"
    },
    "files": [
      "out/**/*",
      "package.json",
      "node_modules/sql.js/dist/sql-wasm.wasm"
    ],
    "asar": true,
    "asarUnpack": [
      "node_modules/sql.js/dist/sql-wasm.wasm"
    ],
    "extraResources": [
      {
        "from": "resources",
        "to": "resources",
        "filter": ["**/*"]
      }
    ],
    "mac": {
      "category": "public.app-category.productivity",
      "icon": "resources/icon.icns",
      "target": [
        { "target": "dmg", "arch": ["arm64", "x64"] },
        { "target": "zip", "arch": ["arm64", "x64"] }
      ],
      "extendInfo": {
        "NSAppleEventsUsageDescription": "DailyPulse 需要读取前台应用名称与窗口标题以统计每日专注时长。"
      }
    },
    "dmg": {
      "artifactName": "DailyPulse-${version}-${arch}.${ext}"
    },
    "win": {
      "icon": "resources/icon.ico",
      "target": [
        { "target": "nsis", "arch": ["x64"] },
        { "target": "portable", "arch": ["x64"] }
      ],
      "artifactName": "DailyPulse-${version}-${arch}-${target}.${ext}"
    },
    "nsis": {
      "oneClick": false,
      "allowToChangeInstallationDirectory": true,
      "createDesktopShortcut": true,
      "createStartMenuShortcut": true
    }
  }
}
```

> **重要说明**：
> - 未配置 Apple Developer 签名证书时，本地测试构建可通过 `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac` 完成无签名 dmg 验证，并在 README 中说明签名的环境变量配置方式（`APPLE_ID` / `CSC_LINK` 等，绝不硬编码进代码或仓库）。
> - 在 macOS 本机上：至少验证 `npm run package:dir` 与 `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac` 成功产出 `.app` / `.dmg`；同时校验 Windows `package.json` `"build.win"` 配置完整性（若本机无 Wine 不强制在 macOS 上跑通 NSIS，但必须验证 `electron-builder --win --dir` 或配置 schema 合法性，并在 README 明确 Windows 原生打包命令）。
> - `resources/` 下的图标文件须通过确定性脚本或有效 PNG/ICO/ICNS 生成（真实二进制合法格式，不可是空文件或假后缀文本文件，否则 `electron-builder` 会直接报错！）。

---

## 4. 真实环境端到端联调与验收规范

### 4.1 自动化冒烟集成测试（`tests/integration/e2e-smoke.test.ts`）
必须覆盖全链路 6 大闭环断言：
1. **存储与密钥闭环**：打开临时磁盘 SQLite -> 写入配置、随手记、加密密钥 -> 关闭重开 -> 全部数据与解密结果一致。
2. **采集中心闭环**：构造真实临时 Git 仓库 + 随手记 + 模拟 App 采样记录 + 离线 ICS/Todo fixture -> 执行 `CollectorRegistry.runAll()` -> 校验全部快照入库且无异常。
3. **双区保护与日报闭环**：在临时 Vault 预置含用户手写反思/计划的 `Daily/2026-12-27.md` -> 通过 `SchedulerEngine.runNow('builtin-daily-summary')` 执行日报流水线（Mock AI）-> 校验 AI 区更新成功、**用户手写区逐字节不变**、`job_runs` 与 `summary_records` 完整记录。
4. **休眠补跑 Catch-up 闭环**：模拟昨日 21:00 错过 + 今日 09:00 唤醒 -> `checkAndRunCatchUps()` 精确补跑昨日 `periodKey` 且再次调用不重复触发。
5. **月度成长与里程碑采纳闭环**：基于整月多日日报 + 上月月报 + App 月度统计执行 `MonthlyPipeline` -> 校验月报双区写入成功 + 候选里程碑入库 -> 执行 `adoptMilestone` -> 校验 `Growth/milestones.md` 正确追加。
6. **打包配置与零 YAML 铁律校验**：
   - 扫描仓库根目录及 `src/`（排除 `node_modules` / `.git`），断言不存在任何 `*.yml` / `*.yaml` 业务或打包配置文件。
   - 校验 `package.json` 中 `build.mac`、`build.win`、`build.asarUnpack` 均存在且包含 `sql-wasm.wasm`。

### 4.2 真实环境联调验收脚本（`scripts/e2e-verify.mjs`）
提供一键命令行验收脚本 `npm run e2e:verify`，在开发者本机（macOS 或 Windows）运行时输出清晰检查清单（**纯只读探测 + 临时目录沙箱测试，绝不污染用户真实 Obsidian Vault 或业务仓库**）：
1. 检查 Node / Electron 构建产物（`out/main/index.js`、`out/preload/index.js`、`out/renderer/index.html`）是否齐全。
2. 探测本机 `magpie` 网关（`~/.config/magpie/gateway.json` 或 `magpie status --json`）与 `/v1/models` 连通性（离线时打印 SKIP 提示，不误报阻塞）。
3. 探测当前平台 App 追踪器（macOS `osascript` 权限状态与已安装 App 扫描数量 / Windows PowerShell 前台窗口探测）。
4. 在 `os.tmpdir()` 创建临时沙箱 Vault，验证 `sql.js` WASM 加载、双区读写无损保护与清理临时目录。
5. 输出结构化 PASS / WARN / FAIL 汇总报告（存在 FAIL 时退出码非 0）。

---

## 5. `README.md` 必须包含的章节

1. **项目简介与核心特性**：跨平台定位、内置定时任务器、多源采集、电脑 App 追踪、双区 Obsidian 兼容、月度成长体系。
2. **环境要求与快速启动**：`npm install`、`npm run dev`、`npm run test`、`npm run build`。
3. **打包指南（macOS & Windows）**：`package:mac`、`package:win`、无签名本地打包命令与代码签名环境变量说明。
4. **核心功能配置指南**：
   - **Obsidian Vault 与双区标记规范**（解释 `<!-- DAILYPULSE:AI:START/END -->` 保护机制）。
   - **Magpie 零配置直连**（自动发现 `~/.config/magpie/gateway.json`）及通用 LLM API / 本机 CLI 切换说明。
   - **电脑 App 追踪隐私与权限**：macOS 开启「辅助功能」权限步骤、白名单/黑名单与窗口标题脱敏说明。
   - **外部连接器配置**：飞书自建应用/群机器人 Webhook、Notion Integration、ICS 订阅、Todoist/Markdown TODO。
5. **端到端验证命令**：`npm run typecheck && npm run test && npm run build && npm run e2e:verify`。

---

## 6. 必须通过的最终验收命令

```bash
npm run typecheck
npm run test
npm run build
npm run e2e:verify
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:dir
```

> 在 macOS 环境下同时执行一次 `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac` 验证 `.dmg` 产物生成，并在验收汇报中给出生成的产物路径与文件大小（不要将 `release/` 目录纳入 git 跟踪）。
