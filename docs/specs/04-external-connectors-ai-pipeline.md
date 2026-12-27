# Spec 04：外部工具连接器、AI 总结引擎与日报/月度成长总结流水线

> **对应阶段**：阶段 4 / 6  
> **前置依赖**：阶段 1（存储+双区 MD）、阶段 2（调度引擎 `RunnerRegistry`）、阶段 3（`CollectorRegistry`+本地采集器）已通过验收  
> **总基线参考**：[PRD.md](./PRD.md)

---

## 1. 阶段目标

补齐 DailyPulse 的外部连接能力、多引擎 AI 能力与核心业务流水线，打通从「定时/手动触发 -> 全量采集 -> AI 总结 -> 双区无损写入 -> 成长沉淀 -> 外部可选推送」的完整后端闭环：
1. 实现 4 大外部连接器（全部实现 `CollectorPlugin` 接口，凭据经 `SecretStore` 加密存储）：
   - **飞书（Feishu）**：采集当日文档/日历/任务，支持可选推送日报摘要到飞书群机器人 Webhook（含可选加签）。
   - **Notion**：采集当日更新页面与 Database 待办，支持可选将日报摘要同步回指定 Notion Database。
   - **ICS 日历订阅**：支持多个 `.ics` URL，纯 TS RFC 5545 解析（含时区与基础 `RRULE` 展开）。
   - **待办（Todo）**：支持本地 Markdown TODO 文件、Todoist API v2、通用 JSON Webhook 三种模式。
2. 实现 **AI 总结引擎路由**（Magpie 直连优先 + 通用 LLM API + 本机 CLI）及自定义 Prompt 模板管理。
3. 实现 **日报总结流水线（`DailyPipeline`）** 与 **月度成长总结流水线（`MonthlyPipeline`）**：
   - 月度总结必须聚合整月日报（AI 摘要 + 用户手写反思）、上月月报对比、月度 App 精力分布、计划路线图完成度，并输出可采纳的结构化**个人成长里程碑**（存入 `growth_milestones`，支持采纳写入 `Growth/milestones.md`）。
4. 将 `daily_summary`、`monthly_summary`、`collect_only` 真实处理器注册进阶段 2 的 `RunnerRegistry`，使内置定时任务器具备完整生产能力。

---

## 2. 允许修改的文件与目录范围

本阶段允许创建/修改：
- `src/shared/types/ai.ts`、`src/shared/types/pipeline.ts`、`src/shared/types/collector.ts`（补充外部连接器配置类型）
- `src/shared/constants/defaults.ts`（补充高质量中文默认 Daily / Monthly Prompt 模板与外部连接器默认配置）
- `src/shared/ipc/channels.ts`、`src/shared/ipc/contract.ts`（补全 `ai:*` 与 `pipeline:*` 契约）
- `src/main/storage/repositories/summary.repo.ts`、`src/main/storage/repositories/growth.repo.ts`
- `src/main/collectors/external/**`（`feishu.collector.ts`、`notion.collector.ts`、`ics.collector.ts`、`todo.collector.ts`）
- `src/main/ai/**`（`router.ts`、`magpie.provider.ts`、`api.provider.ts`、`cli.provider.ts`、`prompts.ts`）
- `src/main/pipeline/**`（`context-builder.ts`、`daily.pipeline.ts`、`monthly.pipeline.ts`）
- `src/main/ipc/ai.ipc.ts`、`src/main/ipc/pipeline.ipc.ts`、`src/main/ipc/index.ts`
- `src/main/index.ts`（注册外部连接器至 `CollectorRegistry`，注册流水线至 `RunnerRegistry`）
- `src/preload/index.ts`
- `tests/unit/collectors/external/**`、`tests/unit/ai/**`、`tests/unit/pipeline/**`、`tests/integration/pipeline-e2e.test.ts`

**本阶段禁止**：
- 严禁创建任何 `.yml`/`.yaml` 文件。
- 严禁将任何 API Key / Token / Secret 写入 `app_settings` 明文表或日志。
- 严禁破坏阶段 1 双区 Markdown 引擎的任何用户区无损保护铁律。

---

## 3. 核心类型与接口定义

### 3.1 外部连接器配置规范（`src/main/collectors/external/`）

> **凭据引用原则**：所有配置对象中仅存 `secretRef`（如 `'feishu.appSecret'`、`'feishu.userToken'`、`'feishu.webhookSecret'`、`'notion.token'`、`'todo.todoistToken'`、`'todo.webhookAuthHeader'`），运行时由 `SecretStore.getSecret(secretRef)` 读取。

#### 1) 飞书连接器（`feishu.collector.ts`）
```ts
export interface FeishuCollectorConfig {
  enabled: boolean;
  baseUrl: string;                 // 默认 'https://open.feishu.cn'（兼容 Lark 'https://open.larksuite.com'）
  authMode: 'app_credentials' | 'user_token' | 'webhook_only';
  appId?: string;
  appSecretRef: string;            // 默认 'feishu.appSecret'
  userTokenRef: string;            // 默认 'feishu.userToken'
  collectCalendar: boolean;
  collectTasks: boolean;
  collectDocs: boolean;
  calendarId?: string;             // 默认 'primary'
  webhookUrl?: string;             // 群机器人 Webhook，用于推送日报摘要
  webhookSecretRef?: string;       // 可选签名校验密钥
  pushDailyDigest: boolean;        // 日报生成后是否自动推送摘要卡片到飞书群
}
```
- **采集逻辑**：
  - `app_credentials` 模式：调用 `POST /open-apis/auth/v3/tenant_access_token/internal` 换取 `tenant_access_token`（内存缓存并遵守 `expire`）。
  - `user_token` 模式：直接使用用户 Token。
  - 分别按开关请求日历事件（`/open-apis/calendar/v4/calendars/:id/events`）、任务（`/open-apis/task/v2/tasks`）、近期云文档（`/open-apis/drive/v1/files` 或搜索接口）。**任一子模块因权限范围不足返回 403/99991672 时，记录明确 warning 并降级跳过该子项，不得导致其余子项失败**。
  - 提供独立方法 `pushDigest(title: string, digestMarkdown: string, config: FeishuCollectorConfig)`：支持带 HMAC-SHA256 签名（`timestamp + "\n" + secret`）的 `interactive` 卡片或 `post` 消息推送。

#### 2) Notion 连接器（`notion.collector.ts`）
```ts
export interface NotionCollectorConfig {
  enabled: boolean;
  tokenRef: string;                // 默认 'notion.token'
  databaseIds: string[];           // 要采集的 Database ID 列表（为空时使用 /v1/search 查近期更新页）
  syncDailyToDatabaseId?: string;  // 可选：日报生成后同步写入的目标 Database ID
  syncDailySummary: boolean;
}
```
- 使用官方 REST API（`Notion-Version: 2022-06-28`）：
  - 若配置了 `databaseIds`，对每个库调用 `POST /v1/databases/:id/query`，按 `last_edited_time` 落在目标日期过滤，提取页面标题、状态/复选框属性与 URL。
  - 若 `databaseIds` 为空，调用 `POST /v1/search` 按 `last_edited_time` 降序拉取并过滤当日编辑的页面。
  - 可选同步方法 `syncDailyPage(date: string, title: string, aiMarkdown: string, config)`：向目标数据库创建/更新当日总结页（超长文本按 Notion 2000 字符 block 限制自动分段）。

#### 3) ICS 日历订阅连接器（`ics.collector.ts`）
```ts
export interface IcsFeedItem {
  id: string;
  name: string;
  url: string;                     // 支持 http(s):// 或本地 file://（便于离线测试）
  enabled: boolean;
}

export interface IcsCollectorConfig {
  enabled: boolean;
  feeds: IcsFeedItem[];
  timeoutMs: number;               // 默认 15000
}
```
- **纯 TS RFC 5545 解析要求**：
  - 正确处理折行（CRLF/LF 后跟单个空格或 Tab 的 unfolding）。
  - 解析 `BEGIN:VEVENT` .. `END:VEVENT` 中的 `UID`、`SUMMARY`、`DESCRIPTION`、`LOCATION`、`DTSTART`、`DTEND`、`STATUS`（跳过 `CANCELLED`）、`RRULE`、`EXDATE`。
  - 支持 `YYYYMMDD`（全天事件）、`YYYYMMDDTHHMMSSZ`（UTC）、`TZID=...:YYYYMMDDTHHMMSS`（本地/时区时间）。
  - 基础 `RRULE` 展开：必须支持 `FREQ=DAILY`、`FREQ=WEEKLY`（含 `BYDAY`）、`FREQ=MONTHLY`（含 `BYMONTHDAY`）以及 `INTERVAL`、`UNTIL`、`COUNT`，确保周期例会准确落入当日日程。

#### 4) 待办连接器（`todo.collector.ts`）
```ts
export interface TodoCollectorConfig {
  enabled: boolean;
  markdownFiles: string[];         // 本地 Markdown TODO 文件路径（支持解析 `- [ ]` 与 `- [x]`）
  todoistEnabled: boolean;
  todoistTokenRef: string;         // 默认 'todo.todoistToken'
  webhookEnabled: boolean;
  webhookUrl?: string;
  webhookAuthHeaderRef?: string;   // 可选 Authorization header
}
```
- 支持三源并行采集并汇总为 `CollectedItem[]`（标注完成态 `completed: true/false` 与来源名称）：
  1. 本地 Markdown：解析 `- [ ] ...`（未完成）和 `- [x]` / `- [X]`（已完成），支持识别所在二级标题分类。
  2. Todoist REST API v2：拉取当日到期或当日活跃任务（`GET https://api.todoist.com/rest/v2/tasks`）。
  3. 通用 JSON Webhook：发起 `GET`，兼容返回数组 `[{ title, status, dueDate, project, completed }]` 或 `{ items: [...] }` / `{ data: [...] }`。

---

### 3.2 AI 总结引擎架构（`src/main/ai/`）

`src/shared/types/ai.ts`：
```ts
export type AiProviderKind = 'magpie' | 'api' | 'cli';
export type GenericApiVendor = 'openai' | 'anthropic' | 'gemini' | 'ollama';

export interface AiModelOption {
  id: string;
  name: string;
  provider: AiProviderKind;
  ownedBy?: string;
  contextLength?: number;
}

export interface AiGenerateRequest {
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface AiGenerateResponse {
  content: string;
  provider: AiProviderKind;
  model: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export interface MagpieDetectResult {
  available: boolean;
  gatewayUrl: string | null;
  source: 'override' | 'gateway_json' | 'cli_status' | 'none';
  version?: string;
  models: AiModelOption[];
  error?: string;
}
```

#### 三大 Provider 实现规范
1. **`magpie.provider.ts`（默认最高优先）**：
   - **自动探测顺序**：
     1. 用户显式覆盖地址 `ai.config.magpie.gatewayUrlOverride`（如有）。
     2. 读取本机网关配置文件：macOS/Linux `~/.config/magpie/gateway.json`，Windows `%USERPROFILE%\.config\magpie\gateway.json` 或 `%APPDATA%\magpie\gateway.json` -> 解析 `addr`（如 `127.0.0.1:3425` -> `http://127.0.0.1:3425`）。
     3. 执行 `execFile('magpie', ['status', '--json'])` -> 读取 `url` 或 `addr`（验证 `running === true`）。
   - **拉取模型列表**：`GET <gatewayUrl>/v1/models`（无需 API Key；若用户可选配置了 gateway key 则附加 `Authorization: Bearer ...`），解析 `data[].{ id, display_name, name, magpie_label, owned_by, context_length }`。
   - **生成调用**：`POST <gatewayUrl>/v1/chat/completions`（标准 OpenAI Chat Completions 格式，`stream: false`），超时默认 180 秒。
2. **`api.provider.ts`（通用 LLM API）**：
   - API Key 从 `SecretStore` 读取（Ollama 允许 Key 为空）。
   - `openai` / `ollama`：`POST <baseUrl>/v1/chat/completions`（兼容 Ollama 原生 `/api/chat` 或 `/v1/chat/completions`）。
   - `anthropic`：`POST <baseUrl>/v1/messages`（带 `x-api-key`、`anthropic-version: 2023-06-01`）。
   - `gemini`：`POST <baseUrl>/v1beta/models/<model>:generateContent`（API Key 通过 header `x-goog-api-key` 传递，避免出现在 URL 日志中）。
   - 统一提供 `listModels`（支持拉取或回退为预设/手动填写模型名）与 `testConnection`。
3. **`cli.provider.ts`（本机 CLI 模式）**：
   - 支持 `claude`（`claude -p --output-format text`）与 `codex`（`codex exec -`），通过 `spawn(binary, args, { shell: false })` 将完整 Prompt 写入 **stdin**（严禁把长 Prompt 当命令行参数，避免 Windows 32KB 命令行长度上限与转义注入风险！），读取 stdout 作为返回内容，带超时强杀（默认 180s）。
4. **`router.ts`（统一路由）**：
   - 按 `ai.config.activeProvider` 分发；若 `activeProvider === 'magpie'` 且用户启用了可选回退开关，可在 Magpie 离线时提示清晰错误（默认不静默切换付费 API，保证成本透明）。

#### Prompt 模板系统（`src/main/ai/prompts.ts`）
- 预置两套高质量、结构化中文 Prompt 模板：
  1. **每日总结模板（`dailyTemplate`）**：支持变量 `{{date}}`、`{{weekday}}`、`{{collected_context}}`、`{{existing_roadmap}}`、`{{user_notes}}`。要求输出清晰 Markdown：今日核心成果、开发与 AI 协作亮点、时间精力分布点评、今日踩坑与随手记归类、明日建议行动项（不重复生成最外层日期 H1 标题，避免与文档头冲突）。
  2. **月度成长大总结模板（`monthlyTemplate`）**：支持变量 `{{month}}`、`{{daily_summaries}}`、`{{user_reflections}}`、`{{previous_month_summary}}`、`{{monthly_app_stats}}`、`{{roadmap}}`、`{{existing_milestones}}`。要求输出两部分：
     - 主体月度成长报告 Markdown：本月核心成果总览、时间与精力分布分析（含环比变化）、难题突破与能力成长轨迹、用户反思提炼、计划达成度复盘、下月重点行动建议。
     - 尾部附带标准 JSON 代码块（包裹在 `<!-- DAILYPULSE:MILESTONES:START -->` 与 `<!-- DAILYPULSE:MILESTONES:END -->` 之间，格式为 `Array<{ title, category, description, evidence }>`），流水线自动解析出候选成长里程碑写入 `growth_milestones` 表，并将原始 JSON 块从写入月报正文的 Markdown 中剥离（保持月报阅读整洁）！
- 支持用户自定义编辑保存，以及一键 `resetPrompts()` 恢复内置默认模板。

---

### 3.3 日报与月度成长总结流水线（`src/main/pipeline/`）

#### 1) 上下文组装与 Token 预算控制（`context-builder.ts`）
- 单个数据源过多条目（例如某天有 200 条 commit 或 30 个超长会话）时，按优先级截断并保留统计摘要（默认上下文预算约 48,000 字符，可配），避免超出中小上下文模型限制。
- 所有发往 AI 的上下文中，再次经过敏感信息清洗器（过滤常见 `sk-...`、`ghp_...`、`Bearer ...` 密钥模式）。

#### 2) 日报流水线（`daily.pipeline.ts`）
```ts
export interface DailyPipelineOptions {
  targetDate: string;          // 'YYYY-MM-DD'
  skipCollect?: boolean;       // 若为 true 则直接复用当日已有 collector_snapshots
  collectorIds?: CollectorId[];// 可选仅运行指定采集器
  pushExternal?: boolean;      // 默认按配置决定是否推飞书/同步 Notion
  signal?: AbortSignal;
  onProgress?: (event: PipelineProgressEvent) => void;
}

export interface DailyPipelineResult {
  targetDate: string;
  filePath: string;
  relativePath: string;
  providerUsed: AiProviderKind;
  modelUsed: string;
  collectorStats: Record<string, { status: string; itemCount: number }>;
  externalPushResults: Array<{ target: 'feishu' | 'notion'; ok: boolean; message: string }>;
  generatedAt: string;
}
```
**执行步骤**：
1. 校验 Vault 路径已配置；发送 `progress: collecting`。
2. 调用 `CollectorRegistry.runAll(targetDate)` 采集全部已启用来源（或复用快照）。
3. 读取当前 `Plans/roadmap.md`（若存在）作为上下文参考，调用 `ContextBuilder` 组装 Prompt。
4. 发送 `progress: generating`，调用 `AiRouter.generate()` 生成日报正文。
5. 发送 `progress: writing`，调用 `VaultManager.writeAiZone('daily', targetDate, aiMarkdown)` —— **100% 保留用户手写区**。
6. 写入/更新 SQLite `summary_records`。
7. 若配置开启飞书推送或 Notion 同步，异步执行并记录结果（外部推送失败不得回滚已成功生成的本地日报，记入 `externalPushResults` 提示用户）。

#### 3) 月度成长总结流水线（`monthly.pipeline.ts`）
```ts
export interface MonthlyPipelineOptions {
  targetMonth: string;         // 'YYYY-MM'
  signal?: AbortSignal;
  onProgress?: (event: PipelineProgressEvent) => void;
}

export interface MonthlyPipelineResult {
  targetMonth: string;
  filePath: string;
  relativePath: string;
  dailyCountIncluded: number;
  hasPreviousMonthComparison: boolean;
  candidateMilestonesCount: number;
  providerUsed: AiProviderKind;
  modelUsed: string;
  generatedAt: string;
}
```
**执行步骤**：
1. 扫描 Vault 下 `Daily/<targetMonth>-*.md`，通过 `parseDualZoneMarkdown` 分别提取**每日 AI 摘要**与**用户手写反思**（缺部分日期正常继续；若整月无任何日报且无 App/随手记数据，仍给出友好提示或基于 SQLite 月度数据生成）。
2. 读取上月 `Monthly/<prevMonth>.md`（如 `2026-12` 读 `2026-11`，跨年 `2026-01` 读 `2025-12`），供环比成长对比。
3. 从 `AppUsageRepository.getMonthlyStats(targetMonth)` 读取整月 App 专注时长与占比分布；读取 `Plans/roadmap.md` 与 `Growth/milestones.md`。
4. 组装月度 Prompt 调用 `AiRouter.generate()`。
5. 从模型输出中解析候选里程碑 JSON（若模型未严格按格式输出 JSON，优雅降级为 0 条候选里程碑，绝不导致月报写入失败！），清洗后存入 `growth_milestones`（`status: 'pending'`）。
6. 调用 `VaultManager.writeAiZone('monthly', targetMonth, cleanMonthlyMarkdown)` —— **100% 保留月报用户手写区**。
7. 写入 `summary_records`。
8. **里程碑采纳逻辑（`adoptMilestone(id)`）**：将状态置为 `accepted`，并将结构化条目追加到 Vault 的 `Growth/milestones.md`（若不存在先从模板初始化）。

#### 4) 与阶段 2 调度器打通
在 `src/main/index.ts` 启动时向 `RunnerRegistry` 注册三个真实 Runner：
- `daily_summary` -> 调用 `dailyPipeline.run({ targetDate: ctx.periodKey, signal: ctx.signal })`
- `monthly_summary` -> 调用 `monthlyPipeline.run({ targetMonth: ctx.periodKey, signal: ctx.signal })`
- `collect_only` -> 调用 `collectorRegistry.runAll(ctx.periodKey, ctx.signal)`

---

## 4. 边界条件与异常处理

1. **网络请求超时与重试**：所有外部 HTTP 请求（Feishu、Notion、ICS、Todoist、Webhook、LLM API）均使用 `AbortSignal.timeout(timeoutMs)`（或组合外部 `signal`），不得永久挂起。
2. **跨年上月计算**：`2026-01` 的上月必须是 `2025-12`，需专门单测覆盖。
3. **空数据优雅处理**：某一天没有任何 Git 提交、无 AI 会话、无随手记时，流水线仍应可正常产出简洁日报（注明当日无自动采集记录，引导用户在手写区补充），不抛空指针异常。
4. **重复生成幂等与去重**：同一月份多次重跑月度总结时，先清理该月份仍处于 `pending` 状态的旧候选里程碑再插入新候选，**绝不删除或改动用户已 `accepted` / `dismissed` 的里程碑**！

---

## 5. 必须通过的构建与单测验证标准

```bash
npm run typecheck
npm run test
npm run build
```

### 5.1 必测单测用例清单
1. **外部连接器单测**（`tests/unit/collectors/external/`，全部通过注入 `fetch` mock 离线运行）：
   - `ics.collector.test.ts`：折行解析、全天事件、UTC/TZID 事件、`CANCELLED` 过滤、`FREQ=WEEKLY;BYDAY=MO,WE,FR` 与 `FREQ=DAILY` 规则展开。
   - `feishu.collector.test.ts`：tenant token 获取、单子接口 403 部分降级、Webhook HMAC-SHA256 加签请求体验证。
   - `notion.collector.test.ts`：Database 查询过滤、长文本分块同步。
   - `todo.collector.test.ts`：本地 Markdown `- [ ]`/`- [x]` 解析、Todoist 与通用 JSON Webhook 解析。
2. **AI 引擎单测**（`tests/unit/ai/`）：
   - `magpie.provider.test.ts`：`gateway.json` 自动探测 -> 回退 `magpie status --json` -> `/v1/models` 解析 -> `/v1/chat/completions` 调用。
   - `api.provider.test.ts`：OpenAI / Anthropic / Gemini / Ollama 请求头与响应解析（验证 Gemini Key 不拼进 URL）。
   - `cli.provider.test.ts`：通过 mock 子进程验证 stdin 投递 Prompt 与超时终止。
3. **端到端流水线集成测试**（`tests/integration/pipeline-e2e.test.ts`）：
   - 构造临时 Vault + 内存 SQLite + Mock AI Provider + 预先在 `Daily/2026-12-27.md` 写入用户手写反思。
   - 通过 `SchedulerEngine.runNow('builtin-daily-summary')` 触发完整日报流水线 -> 断言 `job_runs` 状态 `success`、AI 区块写入成功、**用户手写反思逐字节零损保留**、`summary_records` 正确入库。
   - 构造多日 Daily 文档 + 上月 Monthly 文档 + App 时长数据 -> 触发 `MonthlyPipeline` -> 断言月报双区写入成功、候选里程碑解析入库 -> 调用 `adoptMilestone` -> 断言追加到 `Growth/milestones.md` 且重跑月报不覆盖已采纳里程碑。
