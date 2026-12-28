# Spec 03：本地多源数据采集中心与跨平台电脑 App 活动追踪

> **对应阶段**：阶段 3 / 6  
> **前置依赖**：阶段 1 已通过验收（SQLite、`app_activity_samples` / `collector_snapshots` / `quick_notes` 表就绪）  
> **总基线参考**：[PRD.md](./PRD.md)

---

## 1. 阶段目标

构建统一插件化的本地多源数据采集中心，全部采集器可在软件内独立开关与配置：
1. 定义统一 `CollectorPlugin` 接口与 `CollectorRegistry` 编排器（统一超时控制、部分失败隔离、标准化结果写入 `collector_snapshots`）。
2. 实现 **Git 代码仓库采集器**：支持多个指定仓库路径或父目录自动扫描（1–2 层），按作者邮箱/姓名与日期区间采集提交记录、分支、变更文件数与增删行数。
3. 实现 **AI 助手会话采集器**：优先对接本机 **Magpie CLI**（已实测核对真实 JSON Schema），并兼容扫描本地 **Orca / Claude Code / Codex / Cursor** 会话日志，提取会话主题、目录、产出摘要、模型与成本。
4. 实现 **跨平台电脑 App 活动追踪引擎（用户重点强调）**：
   - macOS（`osascript`）与 Windows（PowerShell Win32 `GetForegroundWindow`）零原生模块编译依赖的轻量前台采样器。
   - 已安装/运行中 App 扫描器（供前端「电脑 App 追踪设置」可视化勾选）。
   - 关注白名单 / 隐私忽略黑名单 / 窗口标题脱敏规则（含 `full` / `redacted` / `app_only` 模式与自定义正则脱敏）。
   - 空闲挂机剔除（基于 `powerMonitor.getSystemIdleTime()`）。
   - 按日 / 按月聚合各 App 专注时长与高频上下文窗口。
5. 实现 **每日随手记采集器**：从 SQLite `quick_notes` 提取当日带标签的备忘、踩坑、灵感、计划。

---

## 2. 允许修改的文件与目录范围

本阶段允许创建/修改：
- `src/shared/types/collector.ts`、`src/shared/types/app-tracker.ts`、`src/shared/constants/defaults.ts`
- `src/shared/ipc/channels.ts`、`src/shared/ipc/contract.ts`（补全 `collectors:*` 与 `appTracker:*` 契约）
- `src/main/storage/repositories/collector.repo.ts`、`src/main/storage/repositories/app-usage.repo.ts`
- `src/main/collectors/registry.ts`
- `src/main/collectors/git.collector.ts`
- `src/main/collectors/notes.collector.ts`
- `src/main/collectors/ai-sessions/**`（`index.ts`、`magpie.source.ts`、`local-logs.source.ts`）
- `src/main/collectors/app-tracker/**`（`index.ts`、`platform-macos.ts`、`platform-windows.ts`、`sanitizer.ts`）
- `src/main/ipc/collector.ipc.ts`、`src/main/ipc/app-tracker.ipc.ts`、`src/main/ipc/index.ts`
- `src/main/index.ts`（接入 `AppTrackerService` 生命周期与 `powerMonitor` 联动）
- `src/preload/index.ts`
- `tests/unit/collectors/**`、`tests/fixtures/**`

**本阶段禁止**：
- 严禁创建任何 `.yml`/`.yaml` 文件。
- 严禁引入需要原生编译的窗口监听包（如 `active-win`、`node-ffi-napi`、`uiohook-napi`）。
- 严禁在本阶段实现飞书/Notion/ICS/Todo 连接器与 AI 总结流水线（留给阶段 4）。

---

## 3. 核心类型与接口定义

### 3.1 统一采集器插件接口（`src/shared/types/collector.ts`）

```ts
export type CollectorId =
  | 'git'
  | 'ai_sessions'
  | 'app_tracker'
  | 'quick_notes'
  | 'feishu'
  | 'notion'
  | 'ics'
  | 'todo';

export interface CollectDateRange {
  targetDate: string;      // 'YYYY-MM-DD'
  startIso: string;        // 当天本地 00:00:00 对应 ISO UTC
  endIso: string;          // 当天本地 23:59:59.999 对应 ISO UTC
}

export interface CollectedItem {
  id: string;
  source: CollectorId;
  category: string;        // 例: 'commit' | 'ai_session' | 'app_usage' | 'note' | 'meeting' | 'doc' | 'task'
  title: string;
  summary: string;
  timestamp?: string;      // ISO-8601
  projectOrContext?: string;
  metrics?: Record<string, number | string>;
  tags?: string[];
  rawRef?: string;
}

export interface CollectorResult {
  collectorId: CollectorId;
  targetDate: string;
  status: 'success' | 'partial' | 'failed' | 'skipped';
  items: CollectedItem[];
  stats: Record<string, number | string>;
  warnings: string[];
  errorMessage?: string;
  collectedAt: string;
}

export interface CollectorTestResult {
  ok: boolean;
  message: string;
  details?: Record<string, unknown>;
}

export interface CollectorPlugin<TConfig = unknown> {
  readonly id: CollectorId;
  readonly displayName: string;
  readonly description: string;
  readonly category: 'local' | 'external';
  isEnabled(config: TConfig): boolean;
  collect(range: CollectDateRange, config: TConfig, signal: AbortSignal): Promise<CollectorResult>;
  testConnection(config: TConfig): Promise<CollectorTestResult>;
}
```

### 3.2 Git 仓库采集器规格（`src/main/collectors/git.collector.ts`）

**配置结构**：
```ts
export interface GitCollectorConfig {
  enabled: boolean;
  repoPaths: string[];          // 明确指定的本地 Git 仓库路径
  scanRootPaths: string[];      // 父目录，自动发现其下 1..2 层含 .git 的仓库
  maxScanDepth: number;         // 默认 2，最大 3
  authorFilters: string[];      // 作者姓名或邮箱子串；为空时自动尝试 `git config user.email`
  includeMergeCommits: boolean; // 默认 false
}
```

**采集命令与解析规则**：
- 必须使用 `execFile('git', [...], { cwd: repoPath, timeout: 15000 })`，严禁 shell 拼接。
- 命令参数建议：
  `git log --all --since=<startIso> --until=<endIso> --no-merges (可配) --date=iso-strict --pretty=format:---COMMIT---%n%H%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%s --shortstat`
- 为每个仓库解析：当前分支（`git rev-parse --abbrev-ref HEAD`）、提交 Hash、作者、提交时间、提交信息、变更文件数（`filesChanged`）、新增行数（`insertions`）、删除行数（`deletions`）。
- 仓库去重：同一真实路径（`fs.realpathSync`）若同时出现在 `repoPaths` 与 `scanRootPaths` 下，只采集一次。
- 容错：单个目录不存在、不是合法 Git 仓库、空仓库无提交（exit code 128）均不得导致整体失败；记录 `warnings`，其余仓库正常返回，状态为 `partial` 或 `success`。

### 3.3 AI 助手会话采集器规格（`src/main/collectors/ai-sessions/`）

**配置结构**：
```ts
export interface AiSessionsCollectorConfig {
  enabled: boolean;
  useMagpie: boolean;             // 默认 true（最高优先）
  magpieBinaryPath?: string;      // 默认 'magpie'（回退检查 ~/.local/bin/magpie 等常见路径）
  fetchTranscriptSnippets: boolean; // 默认 true，对当日 Top N 会话拉取摘要片段
  maxSnippetSessions: number;     // 默认 10
  maxSnippetChars: number;        // 默认 1200
  enableLocalLogFallback: boolean;// 默认 true，扫描本地 Orca/Claude Code/Codex/Cursor 日志
  localSources: {
    orca: boolean;
    claudeCode: boolean;
    codex: boolean;
    cursor: boolean;
  };
  customLogPaths?: Partial<Record<'orca' | 'claudeCode' | 'codex' | 'cursor', string>>;
}
```

#### A. Magpie 真实 CLI 契约（已在当前主机实测确认，务必严格遵循！）
1. **当日汇总统计**：`magpie sessions --days today --json`（或按需 `--days N`）返回**汇总对象**（注意不是数组！）：
   ```json
   {
     "from": "2026-12-27",
     "to": "2026-12-27",
     "input": 145300,
     "output": 22359,
     "cache_read": 1419501,
     "cache_write": 0,
     "cost": 1.31471115,
     "active": 1057,
     "days": [{ "date": "2026-12-27", "input": 145300, "output": 22359, "cost": 1.31471115, "active": 1057 }],
     "models": [{ "name": "gemini-4-neon", "input": 141968, "output": 19871, "cost": 0.7859 }],
     "folders": [{ "name": "/Users/.../project", "input": 113097, "output": 18521, "cost": 0.6754 }]
   }
   ```
2. **近期会话明细列表**：`magpie sessions --limit 100 --json`（不带 `--days`）返回**会话对象数组**：
   ```json
   [
     {
       "read_only": true,
       "agent": "agy",
       "id": "ea5ac814-3548-4508-8de7-4ffe7093a2a6",
       "cwd": "/Users/.../project",
       "title": "会话标题",
       "start": "2026-12-26T17:00:44Z",
       "last": "2026-12-26T17:01:19Z",
       "models": [{ "model": "gemini-4-neon", "input": 38271, "output": 2532, "cost": 0.1697 }],
       "input": 35541,
       "output": 2102,
       "cache_read": 81363,
       "cache_write": 0,
       "cost": 0.15035745,
       "transcript": true
     }
   ]
   ```
   - 会话起止时间只证明活动时间，不证明历史标题、未标时间的全文或累计用量属于目标自然日。仅取带明确时间且落入 CollectDateRange 的消息；无逐条时间显示为仅活动信息，使用本地时间日志补足。每日用量只接受按日期的明确汇总。
3. **单会话内容片段**：对过滤后按 `last` 倒序/高成本的 Top `maxSnippetSessions` 个 `transcript === true` 会话，执行：
   `magpie sessions show <agent>:<id> --max-chars <maxSnippetChars> --json`
   返回 `{ session, transcript, next, notes }`，提取关键主题与产出摘要（并对潜在密钥文本脱敏）。
4. **优雅降级**：若本机未安装 `magpie` 或 `magpie` 报错，记录 warning，不中断采集，继续执行本地日志源扫描。

#### B. 本地会话日志兼容源（`local-logs.source.ts`）
支持以**只读**方式扫描以下路径（路径不存在直接跳过，绝不报错），并与 Magpie 返回的 `id` 去重：
- **Claude Code**：`~/.claude/projects/**/*.jsonl`（按文件 `mtime` 预过滤，仅解析目标日期有更新的文件，提取 `cwd`、首条 user prompt 主题、message 计数、model）。
- **Codex**：`~/.codex/sessions/YYYY/MM/DD/*.jsonl`（或递归扫描按 `mtime` 过滤，提取任务标题、cwd、时间戳）。
- **Orca**：macOS `~/Library/Application Support/orca/` / Windows `%APPDATA%/orca/` 下的 `transcript.jsonl`（按 `mtime` 过滤，提取会话目录与首条用户请求）。
- **Antigravity**：macOS/Windows 用户目录 `~/.gemini/antigravity` 和 `~/.gemini/antigravity-cli` 下的 `conversation_summaries.db`。优先读取 brain/<会话ID>/.system_generated/logs/transcript.jsonl 中有明确时间、落在目标本地自然日的会话事件；无逐条时间时会话索引只证明活动时间，不导入历史标题、预览、累计步骤、二进制轨迹或凭据。按 ID 去重。
- **Cursor**：macOS `~/Library/Application Support/Cursor/User/workspaceStorage` / Windows `%APPDATA%/Cursor/User/workspaceStorage` 中轻量可读 JSON 元数据（读取失败时优雅跳过并记 warning）。

### 3.4 跨平台电脑 App 活动追踪系统（`src/main/collectors/app-tracker/`）

**配置结构（`src/shared/types/app-tracker.ts`）**：
```ts
export type AppTrackingMode = 'all_except_blacklist' | 'whitelist_only';
export type WindowTitleMode = 'full' | 'redacted' | 'app_only';

export interface TitleRedactionRule {
  id: string;
  name: string;
  pattern: string;          // 正则表达式字符串
  replacement: string;      // 默认 '[REDACTED]'
  enabled: boolean;
}

export interface AppTrackerConfig {
  enabled: boolean;
  samplingIntervalSec: number;     // 默认 15，范围 5..300
  idleThresholdSec: number;        // 默认 180（超过 3 分钟无键鼠操作不计入专注时长）
  trackingMode: AppTrackingMode;   // 默认 'all_except_blacklist'
  trackedApps: string[];           // 白名单 appId 列表（whitelist_only 模式下仅记录这些）
  ignoredApps: string[];           // 隐私黑名单 appId 列表（任何模式下均忽略，内置密码管理器等默认黑名单）
  windowTitleMode: WindowTitleMode;// 默认 'redacted'
  redactionRules: TitleRedactionRule[];
}

export interface DiscoveredApp {
  appId: string;                   // 归一 ID：macOS bundleId 或小写进程名；Windows 小写进程名
  appName: string;                 // 人类可读展示名
  source: 'running' | 'installed' | 'both';
  executablePath?: string;
}

export interface ActiveWindowSample {
  appId: string;
  appName: string;
  windowTitle: string;
  sampledAt: string;
}

export interface AppUsageSummaryItem {
  appId: string;
  appName: string;
  totalDurationSec: number;
  percentage: number;              // 0..100
  topWindowTitles: Array<{ title: string; durationSec: number }>;
  hourlyDistribution: number[];    // 长度 24，每小时秒数
}

export interface AppUsageReport {
  periodKey: string;               // 'YYYY-MM-DD' 或 'YYYY-MM'
  totalActiveSec: number;
  apps: AppUsageSummaryItem[];
}
```

#### 默认隐私忽略黑名单与脱敏规则（写入 `src/shared/constants/defaults.ts`）
- **默认隐私黑名单**：`1password`、`com.1password.1password`、`bitwarden`、`com.apple.keychainaccess`、`keepassxc`、`com.apple.loginwindow`、`lockapp`、`screensaverengine`
- **默认标题脱敏规则**：
  1. 隐身/无痕窗口标题（匹配 `InPrivate|Incognito|无痕|私密浏览` -> `[PRIVATE_WINDOW]`）
  2. URL 中的敏感 token/code/key 参数（匹配 `([?&](?:token|key|secret|password|auth|code)=)[^&\s]+` -> `$1[REDACTED]`）
  3. 邮箱或长数字卡号/密钥串（可开关）

#### 跨平台采样与 App 扫描实现规范
1. **macOS（`platform-macos.ts`）**：
   - 前台窗口采样：通过 `execFile('osascript', ['-e', script], { timeout: 3000 })` 获取 `System Events` 前台进程的 `name`、`bundle identifier`、`front window name`。
   - 权限检查 `checkPermission()`：当 `osascript` 返回错误 `-1719` / `-25211` / `not allowed assistive access` 时，明确返回 `{ granted: false, needsAccessibility: true, guide: '请在 系统设置 -> 隐私与安全性 -> 辅助功能 中勾选 DailyPulse' }`，**切勿崩溃或疯狂刷错误日志**；若仅能拿到 App 名称但拿不到窗口标题，优雅降级为 `windowTitle: ''` 并继续统计 App 时长！
   - App 扫描 `scanApps()`：
     - 运行中 App：`osascript` 枚举 `background only is false` 的进程名与 bundleId。
     - 已安装 App：扫描 `/Applications`、`~/Applications` 下的 `*.app`，尝试读取 `Contents/Info.plist`（或通过 `defaults read` / 轻量解析）提取 `CFBundleIdentifier` 与 `CFBundleDisplayName`/`CFBundleName`。
2. **Windows（`platform-windows.ts`）**：
   - 前台窗口采样：使用 `execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript], { windowsHide: true, timeout: 4000 })`（或复用一个长驻隐藏 PowerShell 子进程按行响应，超时自动重启），调用内联 C# `Add-Type` P/Invoke Win32 `GetForegroundWindow` + `GetWindowThreadProcessId` + `GetWindowText` + `Process.GetProcessById`，输出 UTF-8 JSON `{ appId, appName, windowTitle }`。
   - **重要性能与编码注意**：PowerShell 输出强制 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`，防止中文窗口标题乱码；若使用常驻子进程，务必确保 `Add-Type` 只编译一次，每次采样延迟 < 30ms；提供优雅退出与 3 次连续失败熔断保护。
   - App 扫描 `scanApps()`：
     - 运行中 App：PowerShell `Get-Process | Where-Object { $_.MainWindowTitle -ne '' }` 提取进程名与描述。
     - 已安装 App：读取注册表 `HKLM/HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*` 中的 `DisplayName`（去重排序）。
3. **清洗器纯函数（`sanitizer.ts`）**：
   - `shouldTrackApp(appId, config)`：
     - 始终先检查黑名单（大小写不敏感匹配）：命中直接返回 `false`。
     - `whitelist_only` 模式下仅当 `trackedApps` 命中返回 `true`。
     - `all_except_blacklist` 模式下返回 `true`。
   - `sanitizeWindowTitle(rawTitle, config)`：
     - `app_only` -> 返回 `''`
     - `full` -> 截断至最大 200 字符
     - `redacted` -> 按启用顺序应用 `redactionRules`（非法正则自动跳过不抛错），截断至 200 字符。
4. **聚合与持久化（`AppTrackerService`）**：
   - 定时器每 `samplingIntervalSec` 采样一次：若 `idleSec >= config.idleThresholdSec` 或系统休眠中，本次直接跳过。
   - 有效样本通过 `AppUsageRepository.recordSample(date, hourBucket, appId, appName, sanitizedTitle, samplingIntervalSec)` 以 `INSERT ... ON CONFLICT DO UPDATE SET duration_sec = duration_sec + ?, sample_count = sample_count + 1, last_seen_at = ?` 合并写入 `app_activity_samples`。
   - 实现 `CollectorPlugin` 接口（`id: 'app_tracker'`）：采集指定日期的 `AppUsageReport` 并格式化为标准化 `CollectedItem[]` 供 AI 总结使用。

### 3.5 每日随手记采集器（`src/main/collectors/notes.collector.ts`）

- 从 `NotesRepository.listByDate(range.targetDate)` 读取当日所有随手记，转换为 `CollectedItem[]`（保留 `category`、`tags`、`pinned`、`createdAt`）。

---

## 4. 边界条件与异常处理

1. **并行采集隔离**：`CollectorRegistry.runAll()` 使用 `Promise.allSettled`，单个采集器超时（默认 30s）或抛错绝不影响其他采集器，且每个采集器的结果单独落库 `collector_snapshots`。
2. **自定义正则防 ReDoS / 非法语法**：用户在 UI 输入非法正则表达式时，`sanitizer.ts` 必须 `try/catch` 跳过该规则，且配置保存接口返回校验提示。
3. **采样器启停幂等与内存防泄漏**：修改采样间隔或启停开关时，先 `clearInterval` 清理旧定时器再建新定时器；Windows 长驻 PowerShell 子进程在 `stop()` 与应用退出时必须 `kill()`。
4. **跨平台单测可运行性**：`platform-macos.ts` 和 `platform-windows.ts` 均须通过依赖注入接收 `execFile` 执行器，确保无论在 macOS 还是 Windows 上运行 `npm run test` 都能完整测试双平台解析逻辑。

---

## 5. 必须通过的构建与单测验证标准

```bash
npm run typecheck
npm run test
npm run build
```

### 5.1 必测单测用例清单（`tests/unit/collectors/`）
1. **Git 采集器**（`git.collector.test.ts`）：在临时目录真实 `git init` + `git commit` 构造 2 个仓库（含子目录扫描与重复路径去重），验证按作者、按日期范围准确提取 commit、branch、增删行数；验证非法目录/空仓库优雅降级。
2. **Magpie 与本地 AI 会话采集器**（`ai-sessions.collector.test.ts`）：
   - Mock `magpie sessions --days today --json`（汇总对象）+ `magpie sessions --limit 100 --json`（数组）+ `magpie sessions show ... --json` 真实结构，验证日期过滤、模型/成本统计与片段提取。
   - Mock `magpie` 不存在时优雅降级并成功解析 Fixture 中的 Claude Code / Codex / Orca JSONL 日志，且去重生效。
3. **App 追踪与脱敏引擎**（`app-tracker.test.ts`）：
   - 验证黑名单优先级高于白名单、`whitelist_only` 与 `all_except_blacklist` 模式切换。
   - 验证 `full` / `redacted` / `app_only` 窗口标题处理及非法正则不崩溃。
   - 验证空闲超阈值（`idleSec >= idleThresholdSec`）时跳过记录。
   - 验证 `AppUsageRepository` 同小时同标题增量累加、按日/按月汇总百分比与 24 小时分布计算准确。
   - 验证 macOS `osascript` 输出解析（含辅助功能权限缺失报错识别）与 Windows PowerShell JSON 输出解析（含中文标题）。
4. **随手记采集器与 Registry**（`registry.test.ts`）：验证单采集器超时/失败不影响其他采集器并写入 `collector_snapshots`。
