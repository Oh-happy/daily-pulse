# DailyPulse 产品需求与系统架构文档（PRD）

> **版本**：v1.0.0  
> **状态**：已确认（作为 6 阶段研发 Spec 的总基线）  
> **目标仓库**：`<repo-root>`  
> **目标平台**：macOS（arm64 / x64）与 Windows（x64）  
> **配置管理铁律**：本项目严禁使用 `application.yml`、`bootstrap.yml` 或 `electron-builder.yml` 等 YAML 文件存放任何业务、环境或打包配置；所有打包配置统一写入 `package.json` 的 `"build"` 字段，所有应用运行时配置统一存储于本地 SQLite（非敏感项）与 Electron `safeStorage`（敏感凭据）。

---

## 1. 产品定位与核心价值

**DailyPulse** 是一款跨平台本地优先（Local-First）的个人自我总结与成长桌面软件，帮助知识工作者和工程师形成「**自动采集 -> AI 每日汇总 -> 人工反思沉淀 -> 月度成长跃迁 -> 长期计划闭环**」的持续复盘体系：

1. **零摩擦多源轨迹采集**：后台自动汇总 Git 提交、AI 编程助手会话（优先本机 Magpie，兼容 Orca / Claude Code / Codex / Cursor）、电脑前台 App 专注时长、每日随手记，以及飞书 / Notion / ICS 日历 / 待办等外部工作流。
2. **可控的内置定时任务器**：仿 Codex Automation 体验，软件内可视化配置每日总结、月度大总结及自定义采集任务，支持系统休眠/关机后自动补跑（Catch-up）、一键立即执行、完整运行日志与失败重试。
3. **双区保护的本地 Markdown 知识库**：完美兼容 Obsidian Vault，AI 生成内容与用户手写反思/计划严格物理隔离，任何自动或手动重新生成 **100% 不覆盖用户手写内容**。
4. **面向成长的月度大总结**：每月自动汇总整月日报（含 AI 摘要与用户手写反思）、App 精力分布、上月对比和计划完成度，沉淀可采纳的个人成长里程碑与下月行动路线图。

---

## 2. 技术栈与工程约束

| 维度 | 选型 | 理由与约束 |
| --- | --- | --- |
| 桌面框架 | Electron 33+ | 跨平台桌面能力、系统托盘、`safeStorage`、`powerMonitor`、`globalShortcut` |
| 构建工具 | `electron-vite` + Vite 5/6 + TypeScript 5.6+ | 统一管理 `main` / `preload` / `renderer` 三端编译与热更新 |
| 前端框架 | React 18.3+ + Tailwind CSS 3.4+ | 稳定兼容 Vite/Vitest 生态，跨平台无原生 CSS 引擎编译风险 |
| 本地持久化 | `sql.js`（WASM SQLite） | **禁止使用 `better-sqlite3` 等需原生 C++ ABI 编译的模块**，确保 macOS/Windows 零编译踩坑 |
| 密钥加密 | Electron `safeStorage` | 加密存储 LLM API Key、飞书 Secret、Notion Token、Todoist Token 等，密文落库 |
| 定时调度 | `croner` | 支持标准 Cron 与月末 `L` 语法、时区感知、下一次/上一次触发时间计算 |
| 单元测试 | `vitest` + `@testing-library/react`（可选） | 覆盖主进程核心引擎、双区 Markdown、采集器、调度器与流水线 |
| 应用打包 | `electron-builder` | 打包配置统一置于 `package.json` 的 `"build"` 字段，严禁单独建 `.yml` 配置 |

### 2.1 安全与跨平台硬性约束

- **进程隔离**：所有 `BrowserWindow` 必须启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`（或最小权限 preload），仅通过 `contextBridge.exposeInMainWorld('dailyPulse', ...)` 暴露白名单 IPC 接口。
- **严禁命令注入**：调用 `git`、`magpie`、`osascript`、`powershell`、`claude`、`codex` 时，必须使用 `child_process.execFile` / `spawn` 并传参数数组（`shell: false`），禁止将用户输入拼接进 shell 命令字符串。
- **严禁路径穿越**：Markdown Vault 读写必须校验解析后的真实路径严格位于用户配置的 `vaultPath` 目录内。
- **凭据不落明文、不进日志**：任何 Secret 均只存 `safeStorage.encryptString()` 后的 Base64 密文；日志、错误堆栈与导出快照中自动脱敏包含 `token`/`secret`/`key`/`authorization` 的字段。
- **零原生二进制编译**：所有功能（含 SQLite、App 追踪、ICS 解析）均采用纯 JS/TS、WASM 或系统自带命令行工具实现。

---

## 3. 系统整体架构

```text
┌───────────────────────────────────────────────────────────────────────────┐
│                         Renderer Process (React + Tailwind)               │
│  Dashboard | DailyReview | MonthlyGrowth | Automations | Collectors |     │
│  Settings  | QuickNote Floating Window                                    │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ Typed Preload Bridge (window.dailyPulse)
┌───────────────────────────────▼───────────────────────────────────────────┐
│                         Main Process (Electron + Node)                    │
│  ┌────────────────┐  ┌───────────────────┐  ┌──────────────────────────┐  │
│  │  IPC Handlers  │  │ System Integration│  │   Scheduler Engine       │  │
│  │ (channels.ts)  │  │ Tray/Autostart/   │  │ (croner + catch-up +     │  │
│  │                │  │ Shortcut/PowerMon │  │  run lock + history)     │  │
│  └───────┬────────┘  └─────────┬─────────┘  └────────────┬─────────────┘  │
│          │                     │                         │                │
│  ┌───────▼─────────────────────▼─────────────────────────▼─────────────┐  │
│  │                    Summary Pipeline Orchestrator                     │  │
│  │       DailyPipeline  &  MonthlyPipeline  &  ContextBuilder          │  │
│  └───────┬─────────────────────┬─────────────────────────┬─────────────┘  │
│          │                     │                         │                │
│  ┌───────▼────────┐   ┌────────▼─────────┐    ┌──────────▼─────────────┐  │
│  │ Collector Hub  │   │  AI Engine Router│    │ Markdown Vault Engine  │  │
│  │ - Git          │   │ - Magpie Direct  │    │ - Dual-Zone Guard      │  │
│  │ - AI Sessions  │   │ - Generic API    │    │ - Atomic Write         │  │
│  │ - App Tracker  │   │ - Local CLI      │    │ - External File Watch  │  │
│  │ - Quick Notes  │   │ - Prompt Manager │    └──────────┬─────────────┘  │
│  │ - Feishu/Notion│   └──────────────────┘               │                │
│  │ - ICS / Todo   │                                      │                │
│  └───────┬────────┘                                      ▼                │
│          │                                    Local Markdown Vault        │
│  ┌───────▼─────────────────────────────────┐  (Obsidian Compatible)       │
│  │ Storage Layer (sql.js WASM + safeStorage)│  Daily/ Monthly/ Plans/     │
│  │ atomic db file flush + versioned schema │  Growth/                     │
│  └─────────────────────────────────────────┘                              │
└───────────────────────────────────────────────────────────────────────────┘
```

### 3.1 代码目录规范

```text
daily-pulse/
├── package.json                      # 含 electron-builder "build" 配置
├── electron.vite.config.ts
├── tsconfig.json / tsconfig.node.json / tsconfig.web.json
├── vitest.config.ts
├── tailwind.config.ts / postcss.config.cjs
├── resources/                        # 应用图标与托盘图标
├── scripts/                          # 阶段 6 端到端联调与打包校验脚本
├── docs/
│   ├── PRD.md
│   └── specs/
│       ├── 01-scaffold-storage-markdown.md
│       ├── 02-scheduler-tray.md
│       ├── 03-local-collectors.md
│       ├── 04-external-connectors-ai-pipeline.md
│       ├── 05-desktop-ui.md
│       └── 06-packaging-e2e.md
├── src/
│   ├── shared/
│   │   ├── constants/                # markers.ts, defaults.ts
│   │   ├── ipc/                      # channels.ts, contract.ts
│   │   └── types/                    # 全模块共享 TypeScript 类型
│   ├── main/
│   │   ├── index.ts
│   │   ├── windows.ts
│   │   ├── ipc/                      # 各域 IPC handler
│   │   ├── storage/                  # database.ts, migrations.ts, secret-store.ts, repositories/
│   │   ├── markdown/                 # dual-zone.ts, templates.ts, vault-manager.ts, watcher.ts
│   │   ├── scheduler/                # engine.ts, catch-up.ts, preset-jobs.ts, runner-registry.ts
│   │   ├── system/                   # tray.ts, autostart.ts, shortcuts.ts, power-monitor.ts
│   │   ├── collectors/               # registry.ts, git, ai-sessions, app-tracker, notes, external/
│   │   ├── ai/                       # router.ts, magpie.provider.ts, api.provider.ts, cli.provider.ts, prompts.ts
│   │   └── pipeline/                 # daily.pipeline.ts, monthly.pipeline.ts, context-builder.ts
│   ├── preload/
│   │   └── index.ts
│   └── renderer/
│       ├── index.html
│       ├── main.tsx
│       ├── App.tsx
│       ├── styles/globals.css
│       ├── lib/ipc-client.ts
│       ├── components/
│       └── pages/
└── tests/
    ├── unit/
    ├── integration/
    └── fixtures/
```

---

## 4. SQLite 数据模型设计（Schema v1）

数据库文件默认位于 `path.join(app.getPath('userData'), 'dailypulse.sqlite')`。使用 `sql.js` 在内存中运行，所有写事务完成后通过「写临时文件 `.tmp` + `fs.rename`」原子落盘（带防抖/即时刷盘选项，应用退出前强制同步落盘）。

### 4.1 表结构明细

#### 1) `schema_migrations`
记录已执行的数据库迁移版本。
```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
```

#### 2) `app_settings`
存储非敏感应用配置（JSON 序列化值，按 namespace/key 组织）。
```sql
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```
核心 Key 约定：
- `vault.config`: `{ vaultPath, autoWatch, backupBeforeRepair }`
- `system.config`: `{ minimizeToTray, autoStart, quickNoteShortcut, theme, language }`
- `ai.config`: `{ activeProvider: 'magpie' | 'api' | 'cli', magpie: { gatewayUrlOverride?, selectedModel }, api: { vendor: 'openai' | 'anthropic' | 'gemini' | 'ollama', baseUrl, model, secretRef }, cli: { tool: 'claude' | 'codex', binaryPath?, extraArgs?, timeoutMs } }`
- `prompts.config`: `{ dailyTemplate, monthlyTemplate }`
- `collectors.config`: `{ git, aiSessions, appTracker, quickNotes, feishu, notion, ics, todo }`（不含明文密钥，密钥仅存 `secretRef` 键名）

#### 3) `secrets`
存储经 `safeStorage.encryptString` 加密的凭据密文。
```sql
CREATE TABLE IF NOT EXISTS secrets (
  secret_key TEXT PRIMARY KEY,
  encrypted_base64 TEXT NOT NULL,
  encryption_mode TEXT NOT NULL CHECK(encryption_mode IN ('safe_storage', 'plain_fallback_test')),
  updated_at TEXT NOT NULL
);
```
> 生产环境仅允许 `safe_storage`；若平台密钥链暂不可用，禁止静默降级为明文落盘，须显式报错提示用户解锁系统钥匙串；`plain_fallback_test` 仅用于无 Electron 运行时的 Vitest 单元测试替身。

#### 4) `quick_notes`
存储每日随手记条目。
```sql
CREATE TABLE IF NOT EXISTS quick_notes (
  id TEXT PRIMARY KEY,
  note_date TEXT NOT NULL,           -- YYYY-MM-DD (本地日期)
  content TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'memo', -- memo | pitfall | idea | plan
  tags_json TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,          -- ISO-8601 UTC
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quick_notes_date ON quick_notes(note_date);
```

#### 5) `scheduled_jobs`
内置定时任务器定义表（仿 Codex Automation）。
```sql
CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  job_type TEXT NOT NULL CHECK(job_type IN ('daily_summary', 'monthly_summary', 'collect_only')),
  cron_expr TEXT NOT NULL,           -- 例: '0 21 * * *', '30 21 L * *'
  timezone TEXT NOT NULL DEFAULT 'local',
  enabled INTEGER NOT NULL DEFAULT 1,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  catch_up_policy TEXT NOT NULL DEFAULT 'run_latest' CHECK(catch_up_policy IN ('run_latest', 'skip')),
  catch_up_window_hours INTEGER NOT NULL DEFAULT 48,
  payload_json TEXT NOT NULL DEFAULT '{}',
  last_scheduled_period TEXT,        -- 去重周期键，如 '2026-12-27' 或 '2026-12'
  last_run_at TEXT,
  last_status TEXT CHECK(last_status IN ('idle', 'running', 'success', 'failed', 'skipped')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

#### 6) `job_runs`
定时任务与手动触发的完整运行历史。
```sql
CREATE TABLE IF NOT EXISTS job_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK(trigger_type IN ('scheduled', 'catch_up', 'manual', 'retry')),
  period_key TEXT NOT NULL,          -- 例: '2026-12-27' / '2026-12'
  status TEXT NOT NULL CHECK(status IN ('running', 'success', 'failed', 'cancelled')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  summary_text TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}', -- 各步骤耗时、采集条数、模型名、目标 MD 路径
  error_message TEXT,
  error_stack TEXT,
  retry_of_run_id TEXT,
  FOREIGN KEY (job_id) REFERENCES scheduled_jobs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_job_runs_job_started ON job_runs(job_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_job_runs_period ON job_runs(job_id, period_key);
```

#### 7) `app_activity_samples`
前台 App 采样聚合切片表（按「本地日期 + App 标识 + 脱敏后窗口标题 + 小时」合并累计，避免高频写入导致数据库膨胀）。
```sql
CREATE TABLE IF NOT EXISTS app_activity_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_date TEXT NOT NULL,       -- YYYY-MM-DD
  hour_bucket INTEGER NOT NULL,      -- 0..23
  app_id TEXT NOT NULL,              -- macOS bundleId 或 Windows processName (小写归一)
  app_name TEXT NOT NULL,            -- 展示名，如 'Visual Studio Code'
  window_title TEXT NOT NULL DEFAULT '', -- 已按规则脱敏后的窗口标题
  duration_sec INTEGER NOT NULL DEFAULT 0,
  sample_count INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE(activity_date, hour_bucket, app_id, window_title)
);
CREATE INDEX IF NOT EXISTS idx_app_activity_date ON app_activity_samples(activity_date);
```

#### 8) `collector_snapshots`
各采集器按日期保存的结构化快照缓存（支持查看当日原始素材、失败重试及月报统计）。
```sql
CREATE TABLE IF NOT EXISTS collector_snapshots (
  id TEXT PRIMARY KEY,
  collector_id TEXT NOT NULL,        -- git | ai_sessions | app_tracker | quick_notes | feishu | notion | ics | todo
  target_date TEXT NOT NULL,         -- YYYY-MM-DD
  status TEXT NOT NULL CHECK(status IN ('success', 'partial', 'failed', 'skipped')),
  item_count INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,        -- 标准化 CollectedItem[] 与 stats
  error_message TEXT,
  collected_at TEXT NOT NULL,
  UNIQUE(collector_id, target_date)
);
CREATE INDEX IF NOT EXISTS idx_collector_snapshots_date ON collector_snapshots(target_date);
```

#### 9) `summary_records`
日报与月报生成元数据索引（正文权威存储仍在本地 Markdown Vault）。
```sql
CREATE TABLE IF NOT EXISTS summary_records (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('daily', 'monthly')),
  period_key TEXT NOT NULL,          -- 'YYYY-MM-DD' 或 'YYYY-MM'
  file_path TEXT NOT NULL,           -- 相对 Vault 的路径，如 'Daily/2026-12-27.md'
  provider_used TEXT NOT NULL,       -- magpie | api | cli
  model_used TEXT NOT NULL,
  token_usage_json TEXT,
  source_stats_json TEXT NOT NULL DEFAULT '{}',
  generated_at TEXT NOT NULL,
  UNIQUE(kind, period_key)
);
```

#### 10) `growth_milestones`
月度总结提炼的成长里程碑候选与已采纳档案。
```sql
CREATE TABLE IF NOT EXISTS growth_milestones (
  id TEXT PRIMARY KEY,
  period_key TEXT NOT NULL,          -- 来源月份 'YYYY-MM'
  title TEXT NOT NULL,
  category TEXT NOT NULL,            -- skill | delivery | breakthrough | habit | leadership
  description TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'dismissed')),
  adopted_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_growth_milestones_period ON growth_milestones(period_key);
```

---

## 5. 本地 Markdown 知识库与双区隔离协议

### 5.1 标准 Vault 目录结构（100% 兼容 Obsidian）

```text
<vaultPath>/
├── Daily/
│   └── YYYY-MM-DD.md           # 每日总结（AI 区 + 用户手写区）
├── Monthly/
│   └── YYYY-MM.md              # 月度成长大总结（AI 区 + 用户手写区）
├── Plans/
│   └── roadmap.md              # 长期 / 月度 / 周未来计划池（纯用户主控，支持软件内编辑）
├── Growth/
│   └── milestones.md           # 个人成长里程碑与技能跃迁档案
└── .dailypulse-backups/        # 仅在检测到异常标记修复前自动备份原文
```

### 5.2 双区保护不可变铁律（Dual-Zone Invariant）

固定标记常量定义在 `src/shared/constants/markers.ts`：
```ts
export const AI_ZONE_START = '<!-- DAILYPULSE:AI:START -->';
export const AI_ZONE_END = '<!-- DAILYPULSE:AI:END -->';
export const USER_ZONE_START = '<!-- DAILYPULSE:USER:START -->';
export const USER_ZONE_END = '<!-- DAILYPULSE:USER:END -->';
```

**强制规则**：
1. **AI 更新只允许替换 `AI_ZONE_START` 与 `AI_ZONE_END` 之间的内容**：文件内 `AI_ZONE_START` 之前的全部字节（包括 YAML Frontmatter 与用户自定义标题）和 `AI_ZONE_END` 之后的全部字节（包括 `USER_ZONE` 及用户在 Obsidian 中写在任意位置的内容）必须 **逐字节原样保留**。
2. **新建文档骨架**：当目标 `Daily/YYYY-MM-DD.md` 或 `Monthly/YYYY-MM.md` 不存在时，使用标准模板初始化（含 Frontmatter、AI 区块、以及带引导小节的用户手写区：`今日反思 / 未来计划增补 / 个人成长感悟`）。
3. **无标记存量文件（用户先在 Obsidian 手建）**：若文件已存在但完全不含 `AI_ZONE_START` 与 `AI_ZONE_END`，**禁止覆盖原文**；将 AI 区块插入到 YAML Frontmatter 之后（无 Frontmatter 则插入到文件顶部），原有全部文本完整保留在其后。
4. **损坏或重复标记保护**：若文件中仅出现 `AI_ZONE_START` 或仅出现 `AI_ZONE_END`、出现顺序颠倒、或出现多对 AI 标记，**严禁静默覆盖**；引擎必须先将原文件复制到 `.dailypulse-backups/<filename>.<timestamp>.bak.md`，并返回结构化 `DualZoneIntegrityError`，由 UI 提示用户处理或提供「安全追加」恢复。
5. **用户手写区编辑与外部编辑同步**：
   - 软件内编辑用户区时，仅替换 `USER_ZONE_START..USER_ZONE_END` 区间（若原文件无 `USER_ZONE` 标记，则在文件末尾追加或编辑 `AI_ZONE_END` 之后的用户区域，绝不触碰 AI 区块）。
   - 写入采用同目录 `.tmp` + `fs.rename` 原子替换；Vault 文件监听器检测 `mtime` + 内容 SHA-256 变化后向渲染进程推送 `markdown:fileChanged` 事件，实现与 Obsidian 双向无损协作。

---

## 6. IPC 协议总规范

所有 IPC 通道名集中声明于 `src/shared/ipc/channels.ts`，请求/响应类型集中声明于 `src/shared/ipc/contract.ts`。统一响应信封：

```ts
export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; details?: unknown } };
```

### 6.1 通道分组清单

| 分组 | 通道前缀 | 核心接口 |
| --- | --- | --- |
| 应用与系统 | `system:*` | `system:getInfo`, `system:selectDirectory`, `system:selectFile`, `system:openExternal`, `system:openPath`, `system:getAutoStart`, `system:setAutoStart`, `system:openQuickNoteWindow`, `system:hideQuickNoteWindow` |
| 设置与密钥 | `settings:*` | `settings:getAll`, `settings:updateSection`, `settings:setSecret`, `settings:hasSecret`, `settings:deleteSecret` |
| 随手记 | `notes:*` | `notes:list`, `notes:create`, `notes:update`, `notes:delete` |
| Markdown 知识库 | `markdown:*` | `markdown:listFiles`, `markdown:readDocument`, `markdown:saveUserZone`, `markdown:readRawFile`, `markdown:saveRawFile`, `markdown:getVaultStatus`；主->渲染事件：`markdown:fileChanged` |
| 定时任务器 | `scheduler:*` | `scheduler:listJobs`, `scheduler:upsertJob`, `scheduler:deleteJob`, `scheduler:toggleJob`, `scheduler:runNow`, `scheduler:listRuns`, `scheduler:getRunDetail`, `scheduler:retryRun`；主->渲染事件：`scheduler:runUpdated` |
| 采集中心 | `collectors:*` | `collectors:getCatalog`, `collectors:runOne`, `collectors:runAll`, `collectors:getSnapshots`, `collectors:testConnection` |
| App 追踪 | `appTracker:*` | `appTracker:getStatus`, `appTracker:setEnabled`, `appTracker:scanApps`, `appTracker:getDailyStats`, `appTracker:getMonthlyStats`, `appTracker:checkPermission` |
| AI 引擎 | `ai:*` | `ai:detectMagpie`, `ai:listModels`, `ai:testProvider`, `ai:getPrompts`, `ai:savePrompts`, `ai:resetPrompts` |
| 总结与成长流水线 | `pipeline:*` | `pipeline:generateDaily`, `pipeline:generateMonthly`, `pipeline:listSummaries`, `pipeline:listMilestones`, `pipeline:adoptMilestone`, `pipeline:dismissMilestone`；主->渲染事件：`pipeline:progress` |

---

## 7. 6 阶段研发路线图与依赖关系

| 阶段 | Spec 文档 | 核心交付物 | 前置依赖 |
| --- | --- | --- | --- |
| 阶段 1 | [01-scaffold-storage-markdown.md](./specs/01-scaffold-storage-markdown.md) | 工程脚手架、Electron 安全壳、SQLite (`sql.js`) + `safeStorage`、双区 Markdown 引擎与监听、核心共享类型 | 无 |
| 阶段 2 | [02-scheduler-tray.md](./specs/02-scheduler-tray.md) | 仿 Codex 定时任务引擎 (`croner`)、休眠补跑 Catch-up、运行历史/重试、系统托盘、开机自启、全局随手记快捷键 | 阶段 1 |
| 阶段 3 | [03-local-collectors.md](./specs/03-local-collectors.md) | 统一 `CollectorPlugin` 注册表、Git 采集器、AI 会话采集（Magpie 优先 + Orca/Claude/Codex/Cursor）、跨平台电脑 App 追踪与扫描脱敏、随手记采集 | 阶段 1 |
| 阶段 4 | [04-external-connectors-ai-pipeline.md](./specs/04-external-connectors-ai-pipeline.md) | 飞书/Notion/ICS/Todo 连接器、AI 路由引擎（Magpie/API/CLI）、日报与月度成长总结流水线、里程碑采纳、接入阶段 2 调度器 | 阶段 1, 2, 3 |
| 阶段 5 | [05-desktop-ui.md](./specs/05-desktop-ui.md) | 6 大主页面 + 随手记悬浮窗、双区 Markdown 编辑器、App 追踪可视化配置页、定时任务器 UI、完整 IPC 对接 | 阶段 1–4 |
| 阶段 6 | [06-packaging-e2e.md](./specs/06-packaging-e2e.md) | macOS dmg + Windows exe 打包配置（`package.json` `"build"`）、真实环境端到端联调脚本、README 与交付验收 | 阶段 1–5 |

---

## 8. 非目标（一期明确不做）

- 不建设云端账号系统与云端同步服务器（所有数据本地存储，外部同步仅限用户自配的飞书/Notion/Obsidian Vault）。
- 不支持移动端（iOS/Android）及 Web SaaS 部署。
- 不做屏幕截图 OCR 或键盘记录（App 追踪仅记录前台应用名与可选脱敏窗口标题，严格保护用户隐私）。
- 不自动执行 `git push` 或修改用户业务代码仓库，Git 采集器严格只读。
