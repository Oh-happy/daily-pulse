# Spec 02：内置定时任务器（仿 Codex Automation）、Catch-up 补跑与系统托盘集成

> **对应阶段**：阶段 2 / 6  
> **前置依赖**：阶段 1 已通过验收（SQLite、Electron 主进程壳、IPC 基础框架就绪）  
> **总基线参考**：[PRD.md](./PRD.md)

---

## 1. 阶段目标

构建 DailyPulse 的后台自动化与桌面常驻底座：
1. 实现基于 `croner` 的**内置定时任务引擎**，预置「每日总结（每天 21:00）」与「每月成长大总结（每月最后一天 21:30）」，支持用户创建/编辑/删除/启停自定义定时任务。
2. 实现**一键立即执行（Run Now）**、**系统休眠/关机错过自动补跑（Catch-up）**、同周期防重锁、完整运行历史记录（`job_runs`）、单次运行详情与失败重试。
3. 实现跨平台（macOS / Windows）桌面集成：
   - 系统托盘常驻（菜单含：打开主窗口、随手记、立即生成今日日报、暂停/恢复 App 追踪、退出应用）
   - 关闭主窗口最小化到托盘（可配置开关）
   - 开机自启（`app.setLoginItemSettings`）
   - 全局快捷键唤出「随手记」独立悬浮窗
   - 监听系统休眠/唤醒（`powerMonitor`），唤醒后自动检查并触发补跑。
4. 通过 `RunnerRegistry` 解耦任务执行器：本阶段提供可注入的 runner 接口与默认占位/回调注册机制，阶段 4 将真实的 DailyPipeline / MonthlyPipeline / CollectorHub 挂载进来，无需改动调度内核。

---

## 2. 允许修改的文件与目录范围

本阶段允许创建/修改：
- `package.json`、`package-lock.json`（新增运行时依赖 `croner`）
- `src/shared/types/scheduler.ts`、`src/shared/types/settings.ts`（如需补充系统配置类型）
- `src/shared/ipc/channels.ts`、`src/shared/ipc/contract.ts`（补全 `scheduler:*` 与 `system:*` 契约）
- `src/main/storage/repositories/scheduler.repo.ts`
- `src/main/scheduler/**`（`engine.ts`、`catch-up.ts`、`preset-jobs.ts`、`runner-registry.ts`）
- `src/main/system/**`（`tray.ts`、`autostart.ts`、`shortcuts.ts`、`power-monitor.ts`）
- `src/main/ipc/scheduler.ipc.ts`、`src/main/ipc/system.ipc.ts`、`src/main/ipc/index.ts`
- `src/main/windows.ts`、`src/main/index.ts`（接入托盘、关闭最小化、QuickNote 窗口、调度器生命周期）
- `src/preload/index.ts`（暴露 `scheduler` 与 `system` 新方法及 `scheduler:runUpdated` 监听）
- `resources/`（新增占位但可用的 PNG/SVG 托盘图标与 macOS Template 图标，保证开发态不报文件缺失）
- `tests/unit/scheduler/**`

**本阶段禁止**：
- 严禁创建任何 `.yml`/`.yaml` 文件。
- 严禁在本阶段实现真实 AI 调参、Git/App 采集逻辑或完整 6 页面前端 UI。

---

## 3. 核心类型与接口定义

### 3.1 调度领域类型（`src/shared/types/scheduler.ts`）

```ts
export type ScheduledJobType = 'daily_summary' | 'monthly_summary' | 'collect_only';
export type CatchUpPolicy = 'run_latest' | 'skip';
export type JobRunTrigger = 'scheduled' | 'catch_up' | 'manual' | 'retry';
export type JobRunStatus = 'running' | 'success' | 'failed' | 'cancelled';

export interface ScheduledJob {
  id: string;
  name: string;
  description: string;
  jobType: ScheduledJobType;
  cronExpr: string;
  timezone: string;             // 'local' 或 IANA 时区名如 'Asia/Shanghai'
  enabled: boolean;
  isBuiltin: boolean;
  catchUpPolicy: CatchUpPolicy;
  catchUpWindowHours: number;   // 默认 48，限制范围 1..168
  payload: Record<string, unknown>;
  lastScheduledPeriod: string | null;
  lastRunAt: string | null;
  lastStatus: 'idle' | 'running' | 'success' | 'failed' | 'skipped';
  nextRunAt: string | null;     // 动态由 croner 计算，供 UI 展示
  createdAt: string;
  updatedAt: string;
}

export interface UpsertScheduledJobInput {
  id?: string;
  name: string;
  description?: string;
  jobType: ScheduledJobType;
  cronExpr: string;
  timezone?: string;
  enabled?: boolean;
  catchUpPolicy?: CatchUpPolicy;
  catchUpWindowHours?: number;
  payload?: Record<string, unknown>;
}

export interface JobRunRecord {
  id: string;
  jobId: string;
  jobName?: string;
  triggerType: JobRunTrigger;
  periodKey: string;            // daily/collect -> 'YYYY-MM-DD', monthly -> 'YYYY-MM'
  status: JobRunStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  summaryText: string | null;
  detail: Record<string, unknown>;
  errorMessage: string | null;
  errorStack: string | null;
  retryOfRunId: string | null;
}

export interface JobExecutionContext {
  job: ScheduledJob;
  runId: string;
  triggerType: JobRunTrigger;
  periodKey: string;
  signal: AbortSignal;
}

export interface JobExecutionResult {
  summaryText: string;
  detail: Record<string, unknown>;
}

export type JobRunnerHandler = (ctx: JobExecutionContext) => Promise<JobExecutionResult>;
```

### 3.2 预置定时任务定义（`src/main/scheduler/preset-jobs.ts`）

首次初始化数据库时自动幂等写入以下 2 个内置任务（用户可修改 Cron、修改补跑策略、启停，但禁止删除 `isBuiltin: true` 的任务）：

| 固定 ID | 名称 | `jobType` | 默认 `cronExpr` | 默认 `catchUpPolicy` | 默认 `catchUpWindowHours` |
| --- | --- | --- | --- | --- | --- |
| `builtin-daily-summary` | 每日总结 | `daily_summary` | `0 21 * * *`（每天 21:00） | `run_latest` | `36` |
| `builtin-monthly-summary` | 每月成长大总结 | `monthly_summary` | `30 21 L * *`（每月最后一天 21:30） | `run_latest` | `120` |

> **月末 Cron 校验要求**：`croner` 原生支持日期字段 `L`（月末最后一天）。必须在单测中显式验证 `30 21 L * *` 在平年 2 月（28 日）、闰年 2 月（29 日）、4 月（30 日）、12 月（31 日）均精确命中月末最后一天 21:30！同时提供 `validateCronExpression(expr)` 工具函数供 UI 与后端复用，非法表达式必须拒绝保存。

### 3.3 Catch-up 补跑策略算法（`src/main/scheduler/catch-up.ts`）

应用启动完成、或收到 `powerMonitor` `resume` / `unlock-screen` 事件时，触发 `evaluateMissedRuns(jobs, now)`：

```ts
export interface MissedRunCandidate {
  job: ScheduledJob;
  missedFireAt: Date;
  periodKey: string;
}

export function computePeriodKey(jobType: ScheduledJobType, fireDate: Date): string;
export function findLatestMissedFire(
  job: ScheduledJob,
  now: Date
): MissedRunCandidate | null;
```

**精确判定规则（防止补跑风暴与重复执行）**：
1. 仅检查 `enabled === true` 且 `catchUpPolicy === 'run_latest'` 的任务。
2. 计算补跑窗口下限：`windowStart = max(job.createdAt, now - job.catchUpWindowHours * 3600_000)`；若 `job.lastRunAt` 存在，进一步以 `lastRunAt` 作为参考。
3. 使用 `croner` 从 `windowStart` 向 `now` 枚举所有计划触发点，取**最近一次**（<= `now - 60_000` 避免与当前正要触发的正常调度竞争）的触发时间 `latestMissed`。
4. 计算该触发点对应的 `periodKey`：
   - `daily_summary` / `collect_only`：本地日期 `YYYY-MM-DD`
   - `monthly_summary`：本地月份 `YYYY-MM`
5. **去重检查**：
   - 若 `job.lastScheduledPeriod === periodKey`，或 `job_runs` 中已存在 `(job_id, period_key)` 且状态为 `success` 或 `running` 的记录，则判定为**已执行，跳过补跑**。
   - 若此前该周期仅存在 `failed` 记录：按策略在补跑窗口内不无限自动循环（仅当从未尝试过该周期才自动 Catch-up；失败任务由用户手动点击「重试」或等待显式重试策略，避免死循环消耗 API 额度！）。
6. 最多只补跑**最近一个错过周期**（`run_latest`），绝不因关机一周而连续补跑 7 次。

### 3.4 调度引擎接口（`src/main/scheduler/engine.ts`）

```ts
export class SchedulerEngine {
  constructor(
    repo: SchedulerRepository,
    registry: RunnerRegistry,
    options?: {
      now?: () => Date;
      onRunUpdated?: (run: JobRunRecord) => void;
    }
  );

  /** 初始化预置任务、清理上次崩溃遗留的 running 僵尸记录、注册所有启用任务的 croner 实例并执行一次启动 Catch-up */
  start(): Promise<void>;
  stop(): Promise<void>;
  listJobs(): Promise<ScheduledJob[]>;
  upsertJob(input: UpsertScheduledJobInput): Promise<ScheduledJob>;
  deleteJob(jobId: string): Promise<void>;
  toggleJob(jobId: string, enabled: boolean): Promise<ScheduledJob>;

  /** 一键立即执行（手动触发，可传自定义 periodKey 覆盖默认当天/当月） */
  runNow(jobId: string, options?: { periodKey?: string }): Promise<JobRunRecord>;

  /** 对失败的历史运行发起重试，继承其 jobId 与 periodKey 并记录 retryOfRunId */
  retryRun(runId: string): Promise<JobRunRecord>;

  /** 供 powerMonitor 唤醒事件调用 */
  checkAndRunCatchUps(): Promise<JobRunRecord[]>;

  listRuns(filter?: { jobId?: string; limit?: number; offset?: number }): Promise<JobRunRecord[]>;
  getRunDetail(runId: string): Promise<JobRunRecord | null>;
}
```

> **崩溃恢复与并发锁要求**：
> - 应用异常退出可能导致 `job_runs` 残留 `status = 'running'` 的记录；`start()` 时必须先将所有残留的 `running` 标记为 `failed`（`errorMessage: '应用异常退出，任务中断'`），防止锁死后续调度。
> - 引擎内部维护 `runningJobs: Set<string>` 互斥锁：同一 `jobId` 正在执行时，若又来一次触发，直接拒绝并返回结构化错误 `JOB_ALREADY_RUNNING`（定时触发则静默跳过）。
> - 每次任务状态变化（开始、成功、失败）通过 `onRunUpdated` 回调向主窗口广播 `scheduler:runUpdated` IPC 事件。

### 3.5 系统托盘、开机自启、快捷键与休眠监听（`src/main/system/`）

1. **`tray.ts`（系统托盘）**：
   - 创建托盘图标（macOS 使用 `Template` 风格单色图标适配明暗菜单栏，Windows 使用标准 ICO/PNG）。
   - 托盘右键菜单包含：
     - 打开 DailyPulse 主界面
     - 随手记（快速记录）
     - 立即生成今日日报（调用 `schedulerEngine.runNow('builtin-daily-summary')`）
     - 暂停 / 恢复 App 活动追踪（动态状态文本，钩子预留）
     - 开机自启（checkbox 联动 `autostart.ts`）
     - 退出 DailyPulse（设 `isQuitting = true` 并优雅 `app.quit()`）
   - Windows 左键单击托盘图标直接唤起主窗口；macOS 单击弹出菜单或按系统习惯展示。
   - 关闭主窗口拦截：当 `system.config.minimizeToTray === true` 且非真实退出时，拦截 `close` 事件改为 `mainWindow.hide()`（macOS 同步可保持 Dock 图标或可配置）。
2. **`autostart.ts`（开机自启）**：
   - 封装 `app.getLoginItemSettings()` 与 `app.setLoginItemSettings({ openAtLogin, openAsHidden: true })`。
   - 开发态（`!app.isPackaged`）安全保护：记录设置并跳过误将裸 `electron` 二进制注册为系统开机项（或明确标注仅打包态生效/可配置），返回清晰状态对象 `{ enabled, supported, isPackaged }`。
3. **`shortcuts.ts`（全局快捷键）**：
   - 默认快捷键：`CommandOrControl+Shift+N`（可由用户在设置中修改，自动注销旧快捷键再注册新快捷键）。
   - 触发后切换显示/隐藏 `QuickNoteWindow`（居中或鼠标所在屏幕上方、置顶 `alwaysOnTop: true`、按 `Esc` 隐藏）。
   - 注册失败（如与其他软件冲突）不得抛未捕获异常，返回 `{ registered: false, error }` 供设置页提示。
4. **`power-monitor.ts`**：
   - 监听 Electron `powerMonitor` 的 `suspend`、`resume`、`lock-screen`、`unlock-screen`。
   - `resume` / `unlock-screen` 延迟 5 秒（待网络恢复）调用 `schedulerEngine.checkAndRunCatchUps()`，并通知后续阶段的 `AppTrackerService` 暂停/恢复采样。

---

## 4. 边界条件与异常处理

1. **禁止删除内置任务**：`deleteJob('builtin-daily-summary')` 或任何 `isBuiltin === true` 的任务必须拒绝并抛出 `CANNOT_DELETE_BUILTIN_JOB`（允许禁用 `enabled: false`）。
2. **非法 Cron 表达式**：`upsertJob` 传入无法解析的 Cron 时必须先校验失败并抛出 `INVALID_CRON_EXPRESSION`，不能破坏已注册的其他定时任务。
3. **跨午夜 / 跨月边界**：若定时任务设为次日 `00:15` 汇总昨天，或在 1 号凌晨补跑昨日 21:00 的日报，`computePeriodKey` 必须基于**计划触发时刻 `missedFireAt`（而非补跑时的 `now`）**计算 `periodKey`！例如 12 月 27 日 21:00 错过，12 月 28 日 09:00 开机补跑，生成的 `periodKey` 必须是 `2026-12-27`！
4. **未注册 Runner 处理**：当阶段 2 尚未接入阶段 4 流水线时，`RunnerRegistry` 找不到对应 `jobType` 处理器时应清晰抛出 `RUNNER_NOT_REGISTERED`，并在 `job_runs` 记录为 `failed` 而非崩溃进程。
5. **优雅退出**：`before-quit` 中调用 `schedulerEngine.stop()`、`globalShortcut.unregisterAll()`、`db.persistSync()`。

---

## 5. 必须通过的构建与单测验证标准

```bash
npm run typecheck
npm run test
npm run build
```

### 5.1 必测单测用例清单（`tests/unit/scheduler/`）
1. **预置任务初始化幂等性**：连续两次 `start()` 仅存在 2 个内置任务，不重复插入；尝试删除内置任务抛出 `CANNOT_DELETE_BUILTIN_JOB`。
2. **Cron 校验与月末 `L` 表达式**：验证 `30 21 L * *` 在 2025-02（28 日）、2024-02（29 日）、2026-04（30 日）、2026-12（31 日）准确计算触发日期；非法表达式被拒绝。
3. **Catch-up 补跑核心场景**（注入虚拟时钟 `now`）：
   - 昨天 21:00 关机错过，今天 09:00 启动 -> 触发 1 次 `catch_up`，且 `periodKey` 为**昨天日期**。
   - 连续关机 5 天后启动（窗口 48h）-> 仅补跑最近 1 个周期，不产生补跑风暴。
   - 该周期已成功执行过 -> 不重复补跑。
   - `catchUpPolicy: 'skip'` 或 `enabled: false` -> 不补跑。
   - 月末最后一天 21:30 错过，次月 1 号 10:00 开机 -> 补跑上个月份 `YYYY-MM`。
4. **运行历史、并发锁与失败重试**：
   - `runNow` 成功与失败均正确落库 `job_runs`（含耗时、detail、errorMessage）。
   - 并发同时对同一 `jobId` 调用两次 `runNow`，第二次返回 `JOB_ALREADY_RUNNING`。
   - `retryRun(failedRunId)` 继承原 `periodKey`、写入 `retryOfRunId` 并成功执行。
   - 崩溃僵尸记录清理：预置一条 `status = 'running'` 记录，`start()` 后自动被回收为 `failed`。
