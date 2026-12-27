# Spec 08C：DailyPulse v1.2 第三阶段（以飞书为基底的存储与沉淀方案：云文档 Docx + 多维表格 Bitable）

> **对应阶段**：v1.2 第三阶段（任务 8C）  
> **前置依赖**：任务 8A（[08a-ccswitch-models-custom-data.md](./specs/08a-ccswitch-models-custom-data.md)）与任务 8B（[08b-wechat-and-wecom.md](./specs/08b-wechat-and-wecom.md)，占用 Schema v2）  
> **目标分支**：`liujianghao_daily_pulse_v1`  
> **参考基线**：[01-scaffold-storage-markdown.md](./specs/01-scaffold-storage-markdown.md)、[04-external-connectors-ai-pipeline.md](./specs/04-external-connectors-ai-pipeline.md)、[05-desktop-ui.md](./specs/05-desktop-ui.md)

---

## 1. 阶段目标与非目标

### 1.1 核心目标
针对不希望维护本地 Markdown / Obsidian 目录、习惯在飞书内直接阅读与协作沉淀的用户，提供**以飞书为存储基底**的完整解决方案，并在设置页支持 **本地 / 纯飞书 / 双写** 三种模式自由切换：

1. **① 三种存储基底模式自由切换（100% 向后兼容）**
   - 在 `vault.config` 中扩展 `storageMode: 'local' | 'feishu' | 'hybrid'`（默认 `'local'`，存量配置缺省时自动按 `'local'` 处理）：
     - **`local`（本地 Markdown 知识库）**：保持现有全部本地 Vault、文件监听、Git 双机同步逻辑 100% 不变；
     - **`feishu`（纯飞书基底，免配本地 Vault 目录）**：
       - 日报/月报正文直接创建并写入飞书云文档（Docx）；
       - 未来计划与个人成长里程碑直接读写飞书多维表格（Bitable）；
       - **即使未配置本地 `vaultPath`**，今日概览、每日总结、月度成长、计划看板、里程碑采纳与后台定时任务（含开机补跑）均完整可用，**绝不报 `VAULT_NOT_CONFIGURED`**；
     - **`hybrid`（本地 + 飞书双写）**：先按既有逻辑原子写入本地 Markdown（保证 100% 本地留底），再自动同步写入飞书云文档与多维表格；飞书侧网络波动、限流或权限异常一律按**非致命告警**记录，**绝不回滚或阻断本地文件落盘**。

2. **② 复用现有飞书认证与安全 HTTP 基座**
   - 默认直接复用 `collectors.config.feishu` 的认证配置与 `SecretStore` 加密凭据（`tenant_access_token` 内存缓存 / `user_access_token`），无需用户重复填写 App ID / App Secret；同时也支持切换为独立飞书基底凭据（`dedicated`）；
   - 即使 `collectors.config.feishu.enabled === false`（用户不采集飞书日程/任务），只要已填写有效凭据即可复用；
   - 全链路 HTTP 请求严格复用 `src/main/collectors/external/http-safety.ts`（强制 HTTPS、`allowHttp: false`、SSRF IP Pinning、`maxRedirects: 0`、响应体字节上限、敏感信息脱敏）。

3. **③ 飞书云文档（Docx）日报/月报正文 + 双区保护**
   - 新增 **Schema v3 迁移表 `feishu_doc_mappings`**（与任务 8B 的 Schema v2 严格隔离、零冲突），持久化 `(period_type, period_key) -> { document_id, document_url, last_revision_id, ... }`，实现**幂等复用同一篇飞书云文档**，绝不重复创建垃圾文档；
   - 实现**飞书云文档双区保护机制**：通过固定语义边界块（`<!-- DAILYPULSE:AI:START -->` / `<!-- DAILYPULSE:AI:END -->` 及 `<!-- DAILYPULSE:USER:START -->` / `<!-- DAILYPULSE:USER:END -->`）精确定位顶层 Block 索引区间，重复生成日报/月报时**仅删除并重建 AI 区间内的 Block，100% 保留用户在飞书云文档内手写的反思、批注、图片、表格与评论**；
   - 月度大总结在 `feishu` 模式下自动拉取当月全部飞书日报云文档的正文块（同时提取 AI 摘要与全部非 AI 区的用户手写反思）以及上月飞书月报、多维表格计划与成长里程碑作为上下文，汇总写入飞书月报云文档；
   - 软件内「每日总结」「月度成长」「今日概览」页面在 `feishu` 模式下支持直接读取展示云文档 AI 区与手写区、编辑手写区并带乐观并发校验（`revision_id`）回写飞书、以及一键点击「在飞书中打开」外链直达。

4. **④ 飞书多维表格（Bitable）未来计划 & 成长里程碑台账**
   - 配置 `bitableAppToken`、`plansTableId`、`milestonesTableId`；
   - 提供「**一键初始化 / 检测多维表格结构**」能力：检测目标多维表格连通性，自动复用或创建「未来计划」「成长里程碑」两张标准数据表并补齐缺失字段（绝不删除用户自定义列），将生成的 `table_id` 自动回填保存；
   - 所有写入/同步统一按 `来源ID`（结构化 Filter 精确查找，绝不拼接公式字符串）执行**幂等 Upsert**，绝不重复插入脏数据；
   - 打通 `MonthlyPipeline.adoptMilestone` 与「月度成长 → 未来计划看板 / 成长里程碑档案」在 `local` / `feishu` / `hybrid` 三种模式下的读写闭环。

5. **⑤ 群机器人卡片联动与设置页全链路诊断体验**
   - 保留既有「飞书群机器人卡片推送（`FeishuCollector.pushDigest`）」能力，并在 `feishu` / `hybrid` 模式下推送日报卡片时，自动附带刚生成的飞书云文档直达链接（卡片按钮/Markdown 外链）；
   - 设置页提供清晰的「存储基底模式选择卡片」、飞书凭据复用引导、云文档容器（云空间文件夹或可选知识库空间）与多维表格配置、一键初始化数据表、分项连接/权限测试与所需 Scope 清单提示。

### 1.2 非目标与合规红线（Out of Scope）
- 不实现飞书文档实时双向 WebSocket 协作编辑或离线双向冲突合并（采用读取最新快照 + `revision_id` 乐观并发检测）；
- 不自动迁移历史本地 Markdown Vault 全部旧文件到飞书（`hybrid` 模式增量双写新生成的日报/月报与采纳的里程碑/计划，避免大批量 API 限流与不可预期污染）；
- 不支持自建公网 OAuth 回调服务器（维持纯桌面端直连飞书开放平台 OpenAPI 架构）；
- 严禁创建任何 `.yml` / `.yaml` 文件；严禁明文存储 App Secret / User Token；严禁绕过 `http-safety.ts` 直接调用无防护 `fetch`。

---

## 2. 允许修改的文件范围与工程红线

### 2.1 允许新增 / 修改的文件
- **共享类型、错误码与默认常量**
  - `src/shared/types/feishu-workspace.ts`（新增：存储基底模式 `StorageBackendMode`、`FeishuWorkspaceConfig`、云文档映射与读写结果、多维表格计划/里程碑记录、初始化与诊断测试结果类型）
  - `src/shared/types/settings.ts`（扩展 `VaultConfig` 增加 `storageMode?: StorageBackendMode` 与 `feishuBase?: FeishuWorkspaceConfig`）
  - `src/shared/types/common.ts`（`ERROR_CODES` 新增 `FEISHU_WORKSPACE_NOT_CONFIGURED`、`FEISHU_AUTH_FAILED`、`FEISHU_PERMISSION_DENIED`、`FEISHU_DOC_CONFLICT`、`FEISHU_API_ERROR`）
  - `src/shared/types/markdown.ts`（扩展 `VaultStatus` 可选携带 `storageMode`、`feishuReady`、`effectiveReady`、`feishuErrorMessage`，完全向后兼容）
  - `src/shared/types/pipeline.ts`（`DailyPipelineResult` / `MonthlyPipelineResult` 扩展可选字段 `storageMode`、`feishuDoc`、`feishuSyncWarning`）
  - `src/shared/types/index.ts`（导出 `feishu-workspace.ts`）
  - `src/shared/constants/defaults.ts`（新增 `DEFAULT_FEISHU_WORKSPACE_CONFIG`，更新 `DEFAULT_APP_SETTINGS['vault.config']` 增加 `storageMode: 'local'` 与 `feishuBase`）
  - `src/shared/ipc/channels.ts`、`src/shared/ipc/contract.ts`
- **主进程数据库（Schema v3）**
  - `src/main/storage/migrations.ts`（追加 `version: 3`, `name: 'v3_feishu_doc_mappings'` 迁移，严格位于 v2 之后）
  - `src/main/storage/repositories/feishu-doc-mappings.repo.ts`（新增：`FeishuDocMappingsRepository`）
  - `src/main/storage/index.ts`（导出 `FeishuDocMappingsRepository`）
- **主进程飞书基底核心服务（`src/main/feishu/`）**
  - `src/main/feishu/client.ts`（新增：安全 HTTP + 飞书认证 Token 缓存 + 限流退避重试 + 错误/权限分类客户端 `FeishuApiClient`）
  - `src/main/feishu/markdown-blocks.ts`（新增：纯 TS 零依赖双向转换器 `markdownToFeishuBlocks` 与 `feishuBlocksToMarkdown`）
  - `src/main/feishu/docx.service.ts`（新增：云文档创建/查询、双区边界解析、仅替换 AI 区 / 仅替换手写区、`revision_id` 乐观锁与 404 重建逻辑）
  - `src/main/feishu/bitable.service.ts`（新增：多维表格一键初始化/补全字段、未来计划 CRUD & 幂等 Upsert、成长里程碑查询 & 幂等 Upsert、计划 Markdown 上下文格式化）
  - `src/main/feishu/workspace.service.ts`（新增：统一门面 `FeishuWorkspaceService`，聚合配置解析、就绪状态判断、连接与权限分项诊断、文档与多维表格操作）
  - `src/main/feishu/index.ts`（导出模块）
- **主进程既有模块最小必要改动**
  - `src/main/collectors/external/feishu.collector.ts`（扩展 `pushDigest` 可选参数 `options?: { docUrl?: string; docTitle?: string }`，卡片自动附带飞书云文档直达链接按钮）
  - `src/main/pipeline/daily.pipeline.ts`（按 `storageMode` 分发前置就绪校验、计划上下文读取、日报落盘（本地 / 飞书 / 双写）、`summary_records` 记录与群机器人卡片附带 `docUrl`）
  - `src/main/pipeline/monthly.pipeline.ts`（按 `storageMode` 分发月报上下文收集、月报落盘、与 `adoptMilestone` 归档至本地 / 多维表格 / 双写）
  - `src/main/ipc/feishu-workspace.ipc.ts`（新增：注册全部 `feishuWorkspace:*` IPC 通道与严格参数校验）
  - `src/main/ipc/settings.ipc.ts`（更新 `validateVaultConfig` 完整校验 `storageMode` 与 `feishuBase`）
  - `src/main/ipc/markdown.ipc.ts`（`markdown:getVaultStatus` 返回合并 `storageMode` / `feishuReady` / `effectiveReady` 的增强状态）
  - `src/main/ipc/index.ts`（挂载 `feishuWorkspaceService` 依赖并注册 `registerFeishuWorkspaceIpcHandlers`）
  - `src/main/index.ts`（实例化 `FeishuDocMappingsRepository` 与 `FeishuWorkspaceService`，注入 `DailyPipeline`、`MonthlyPipeline` 与 `registerIpcHandlers`；调度器摘要文案兼容飞书文档链接/标识）
- **Preload 与渲染进程 UI**
  - `src/preload/index.ts`（暴露 `window.dailyPulse.feishuWorkspace`）
  - `src/renderer/components/ui.tsx`（`failure()` 增加 5 个飞书基底错误码中文文案；`Workspace` 上下文透出 `storageMode` / `storageReady`）
  - `src/renderer/components/Generate.tsx`（按钮启用条件改为基于当前 `storageMode` 的有效就绪态 `effectiveReady`，不再硬编码 `!vault.exists`）
  - `src/renderer/components/FeishuDocEditor.tsx`（新增：飞书云文档双区阅读与手写区编辑组件，支持 AI 区只读预览/原文切换、手写区 `Cmd/Ctrl+S` 保存、`revision_id` 冲突三选一处理、「在飞书中打开」外链按钮）
  - `src/renderer/components/FeishuPlansBoard.tsx`（新增：基于飞书多维表格的未来计划看板，支持增删改、分组/状态/优先级/周期/备注编辑与外链直达）
  - `src/renderer/components/FeishuWorkspaceSettings.tsx`（新增：设置页「存储基底模式选择卡片 + 飞书云文档与多维表格配置 + 一键初始化 + 分项连接测试 + 权限清单提示」）
  - `src/renderer/App.tsx`（顶栏与未配置横幅适配 `local` / `feishu` / `hybrid` 三模式，纯飞书模式下不再强迫用户选择本地 Vault）
  - `src/renderer/pages/DashboardPage.tsx`（纯飞书模式展示「飞书基底已连接」、从飞书云文档加载当日日报预览并提供「在飞书中打开」）
  - `src/renderer/pages/Reviews.tsx`（每日总结/月度成长/成长里程碑档案/未来计划看板按 `storageMode` 切换本地或飞书组件；`hybrid` 模式保留本地编辑并提供飞书云文档/多维表格快捷外链与同步提示）
  - `src/renderer/pages/SettingsPage.tsx`（在「知识库与桌面」Tab 集成 `FeishuWorkspaceSettings`）
- **文档与测试**
  - `README.md`（补充三种存储基底模式与飞书应用配置指南）
  - `tests/unit/storage/feishu-doc-mappings.repo.test.ts`
  - `tests/unit/feishu/markdown-blocks.test.ts`
  - `tests/unit/feishu/docx.service.test.ts`
  - `tests/unit/feishu/bitable.service.test.ts`
  - `tests/unit/pipeline/feishu-workspace-pipelines.test.ts`
  - `tests/unit/ipc/feishu-workspace.ipc.test.ts`

### 2.2 严禁触碰的工程红线
- **Schema 版本严禁冲突**：任务 8B 使用 Schema v2，任务 8C **必须使用 Schema v3**，禁止修改 v1/v2 已有 DDL。
- **严禁破坏 `local` 默认兼容性**：老用户升级后 `vault.config` 中不含 `storageMode` / `feishuBase` 时，必须平滑按 `storageMode = 'local'` 运行，所有既有测试 100% 通过。
- **纯飞书模式零 `VAULT_NOT_CONFIGURED` 红线**：`storageMode === 'feishu'` 且 `vaultPath === null` 时，所有核心主流程（今日概览、日报生成、月报生成、定时任务、计划看板、里程碑采纳）均不得抛出 `VAULT_NOT_CONFIGURED`。
- **双写模式零本地回滚红线**：`storageMode === 'hybrid'` 下，本地写入必须先完成；飞书任何失败均不得导致本地写入回滚或整个 Pipeline 抛错失败。
- **云文档双区保护零覆盖红线**：严禁清空整篇飞书文档重写；必须严格通过顶层 Block 索引仅替换 `[AI_START + 1, AI_END)` 区间，标记损坏时必须拒绝覆盖并报错。
- **安全与零明文凭据红线**：所有 Token/Secret 仅存 `SecretStore`；所有 Token/ID 拼接进 URL Path 前必须通过严格正则白名单与 `encodeURIComponent` 校验；所有外部打开链接必须校验 `https://` 协议；所有请求必须走 `http-safety.ts`（`allowHttp: false`, `maxRedirects: 0`）。

---

## 3. 数据库 Schema v3 迁移设计

### 3.1 `src/main/storage/migrations.ts` 新增迁移 v3
在 `MIGRATIONS` 数组（v1 初始表、v2 `wechat_imports` 之后）追加：

```ts
{
  version: 3,
  name: 'v3_feishu_doc_mappings',
  statements: [
    `CREATE TABLE IF NOT EXISTS feishu_doc_mappings (
      id TEXT PRIMARY KEY,
      period_type TEXT NOT NULL CHECK(period_type IN ('daily', 'monthly')),
      period_key TEXT NOT NULL,
      document_id TEXT NOT NULL,
      document_url TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      container_type TEXT NOT NULL DEFAULT 'folder' CHECK(container_type IN ('folder', 'wiki')),
      container_token TEXT NOT NULL DEFAULT '',
      wiki_node_token TEXT,
      last_revision_id INTEGER NOT NULL DEFAULT 1,
      last_ai_sha256 TEXT,
      last_user_sha256 TEXT,
      last_synced_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(period_type, period_key)
    );`,
    `CREATE INDEX IF NOT EXISTS idx_feishu_doc_mappings_type_key
      ON feishu_doc_mappings(period_type, period_key);`
  ]
}
```

- **幂等升级保证**：`runMigrations(db)` 按 `schema_migrations.version` 顺序原子执行；v1 库自动依次升级 v1 → v2 → v3，v2 库自动升级 v2 → v3，绝不修改或破坏 v1/v2 表结构与数据。

### 3.2 `FeishuDocMappingsRepository`（`src/main/storage/repositories/feishu-doc-mappings.repo.ts`）
```ts
export interface FeishuDocMapping {
  id: string;
  periodType: 'daily' | 'monthly';
  periodKey: string;
  documentId: string;
  documentUrl: string;
  title: string;
  containerType: 'folder' | 'wiki';
  containerToken: string;
  wikiNodeToken: string | null;
  lastRevisionId: number;
  lastAiSha256: string | null;
  lastUserSha256: string | null;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}
```
提供方法：
- `getByPeriod(periodType: 'daily' | 'monthly', periodKey: string): FeishuDocMapping | null`
- `upsert(input: UpsertFeishuDocMappingInput): Promise<FeishuDocMapping>`（`ON CONFLICT(period_type, period_key) DO UPDATE`，更新 `document_id`、`document_url`、`title`、`container_type`、`container_token`、`wiki_node_token`、`last_revision_id`、`last_ai_sha256`、`last_user_sha256`、`last_synced_at`、`updated_at` 并 `db.persist()`）
- `listByType(periodType: 'daily' | 'monthly', limit = 500): FeishuDocMapping[]`（按 `period_key DESC` 排序）
- `listDailyByMonth(targetMonth: LocalMonthString): FeishuDocMapping[]`（查询 `period_type = 'daily' AND period_key LIKE ?` 参数 `${targetMonth}-%`，按 `period_key ASC` 排序，供 `MonthlyPipeline` 使用）
- `deleteByPeriod(periodType: 'daily' | 'monthly', periodKey: string): Promise<boolean>`

---

## 4. 共享类型、配置模型与默认值设计

### 4.1 核心配置类型（`src/shared/types/feishu-workspace.ts` & `settings.ts`）

```ts
export type StorageBackendMode = 'local' | 'feishu' | 'hybrid';
export type FeishuCredentialSource = 'reuse_collector' | 'dedicated';
export type FeishuDocContainerMode = 'folder' | 'wiki';
export type FeishuWorkspaceAuthMode = 'app_credentials' | 'user_token';

export interface FeishuWorkspaceConfig {
  /** 认证凭据来源：默认复用 collectors.config.feishu，避免重复配置 */
  credentialSource: FeishuCredentialSource;
  /** 仅 credentialSource === 'dedicated' 时生效；必须为 https:// */
  baseUrl: string;
  authMode: FeishuWorkspaceAuthMode;
  appId: string;
  appSecretRef: string;
  userTokenRef: string;

  /** 云文档存放容器类型：云空间文件夹（默认）或知识库空间 */
  docContainerMode: FeishuDocContainerMode;
  /** docContainerMode === 'folder' 时必填：目标云空间文件夹 token */
  folderToken: string;
  /** docContainerMode === 'wiki' 时必填：知识库空间 ID */
  wikiSpaceId: string;
  /** docContainerMode === 'wiki' 时可选：父节点 node_token（留空放空间根目录） */
  wikiParentNodeToken: string;
  /** 文档标题前缀，默认 'DailyPulse'（留空则仅输出日期/月份标题） */
  docTitlePrefix: string;

  /** 多维表格（Bitable）配置 */
  bitableAppToken: string;
  plansTableId: string;
  milestonesTableId: string;

  /** 请求超时毫秒数，默认 15000，范围 3000..30000 */
  timeoutMs: number;
}
```

#### `VaultConfig` 扩展（`src/shared/types/settings.ts`）
```ts
export interface VaultConfig {
  vaultPath: string | null;
  gitSync?: VaultGitSyncConfig;
  autoWatch: boolean;
  backupBeforeRepair: boolean;
  /** 存储基底模式：默认 'local'，缺省时向后兼容视为 'local' */
  storageMode?: StorageBackendMode;
  /** 飞书基底配置（storageMode 为 'feishu' 或 'hybrid' 时生效） */
  feishuBase?: FeishuWorkspaceConfig;
}
```

#### 默认常量（`src/shared/constants/defaults.ts`）
```ts
export const DEFAULT_FEISHU_WORKSPACE_CONFIG: FeishuWorkspaceConfig = {
  credentialSource: 'reuse_collector',
  baseUrl: 'https://open.feishu.cn',
  authMode: 'app_credentials',
  appId: '',
  appSecretRef: 'feishuWorkspace.appSecret',
  userTokenRef: 'feishuWorkspace.userToken',
  docContainerMode: 'folder',
  folderToken: '',
  wikiSpaceId: '',
  wikiParentNodeToken: '',
  docTitlePrefix: 'DailyPulse',
  bitableAppToken: '',
  plansTableId: '',
  milestonesTableId: '',
  timeoutMs: 15_000
};
```
`DEFAULT_APP_SETTINGS['vault.config']` 追加：
```ts
storageMode: 'local',
feishuBase: DEFAULT_FEISHU_WORKSPACE_CONFIG
```

### 4.2 领域数据结构（`src/shared/types/feishu-workspace.ts`）

```ts
export type FeishuPlanStatus = '待开始' | '进行中' | '已完成';
export type FeishuPlanPriority = '高' | '中' | '低';
export type FeishuMilestoneCategoryLabel =
  | '技术突破'
  | '项目交付'
  | '能力跃迁'
  | '方法沉淀'
  | '其他';
export type FeishuMilestoneStatusLabel = '已采纳' | '待确认';

export interface FeishuWorkspaceStatus {
  storageMode: StorageBackendMode;
  localConfigured: boolean;
  localExists: boolean;
  feishuConfigured: boolean;
  feishuDocConfigured: boolean;
  feishuBitableConfigured: boolean;
  effectiveReady: boolean;
  feishuDocUrlBase?: string;
  feishuBitableUrl?: string;
  issues: string[];
}

export interface FeishuCheckItem {
  key: 'auth' | 'doc_container' | 'bitable_app' | 'plans_table' | 'milestones_table';
  label: string;
  ok: boolean;
  message: string;
  missingScopes?: string[];
}

export interface FeishuWorkspaceTestResult {
  ok: boolean;
  message: string;
  checks: FeishuCheckItem[];
  recommendedScopes: string[];
}

export interface FeishuBitableInitResult {
  ok: boolean;
  message: string;
  appToken: string;
  appName?: string;
  appUrl?: string;
  plansTable: {
    tableId: string;
    tableName: string;
    action: 'created' | 'reused';
    addedFields: string[];
  };
  milestonesTable: {
    tableId: string;
    tableName: string;
    action: 'created' | 'reused';
    addedFields: string[];
  };
  warnings: string[];
}

export interface FeishuDocListItem {
  periodType: 'daily' | 'monthly';
  periodKey: string;
  documentId: string;
  documentUrl: string;
  title: string;
  lastRevisionId: number;
  lastSyncedAt: string;
}

export interface FeishuDualZoneDoc {
  exists: boolean;
  periodType: 'daily' | 'monthly';
  periodKey: string;
  documentId: string | null;
  documentUrl: string | null;
  title: string;
  revisionId: number | null;
  hasAiMarkers: boolean;
  hasUserMarkers: boolean;
  aiContent: string;
  userContent: string;
  /** 当用户在飞书文档 USER:END 之外追加了手写块时，返回额外正文供月报读取与前端提示 */
  extraUserContent?: string;
  lastSyncedAt?: string;
}

export interface FeishuPlanRecord {
  recordId: string;
  sourceId: string;
  title: string;
  group: string;
  status: FeishuPlanStatus;
  priority: FeishuPlanPriority;
  period: string;
  notes: string;
}

export interface UpsertFeishuPlanInput {
  recordId?: string;
  sourceId?: string;
  title: string;
  group: string;
  status: FeishuPlanStatus;
  priority?: FeishuPlanPriority;
  period?: string;
  notes?: string;
}

export interface ListFeishuPlansFilter {
  status?: FeishuPlanStatus;
  group?: string;
}

export interface FeishuMilestoneRecord {
  recordId: string;
  sourceId: string;
  title: string;
  periodKey: string;
  category: FeishuMilestoneCategoryLabel;
  description: string;
  adoptedDate: string;
  status: FeishuMilestoneStatusLabel;
}

export interface ListFeishuMilestonesFilter {
  periodKey?: string;
  status?: FeishuMilestoneStatusLabel;
}
```

### 4.3 `VaultStatus` 与 Pipeline 结果扩展
- `VaultStatus`（`src/shared/types/markdown.ts`）新增可选字段：
  - `storageMode?: StorageBackendMode`
  - `feishuReady?: boolean`
  - `effectiveReady?: boolean`
  - `feishuErrorMessage?: string`
- `DailyPipelineResult` / `MonthlyPipelineResult`（`src/shared/types/pipeline.ts`）新增可选字段：
  - `storageMode?: StorageBackendMode`
  - `feishuDoc?: { documentId: string; documentUrl: string; revisionId: number; created: boolean }`
  - `feishuSyncWarning?: string`
- `ERROR_CODES`（`src/shared/types/common.ts`）新增：
  - `FEISHU_WORKSPACE_NOT_CONFIGURED: 'FEISHU_WORKSPACE_NOT_CONFIGURED'`
  - `FEISHU_AUTH_FAILED: 'FEISHU_AUTH_FAILED'`
  - `FEISHU_PERMISSION_DENIED: 'FEISHU_PERMISSION_DENIED'`
  - `FEISHU_DOC_CONFLICT: 'FEISHU_DOC_CONFLICT'`
  - `FEISHU_API_ERROR: 'FEISHU_API_ERROR'`

---

## 5. 飞书认证复用与安全 HTTP 基座（`src/main/feishu/client.ts`）

### 5.1 认证配置解析逻辑
`resolveFeishuAuthContext(settingsRepo)`:
1. 读取 `vault.config.feishuBase`（与 `DEFAULT_FEISHU_WORKSPACE_CONFIG` 合并）；
2. 若 `feishuBase.credentialSource === 'reuse_collector'`：
   - 读取 `collectors.config.feishu`（与 `DEFAULT_FEISHU_CONFIG` 合并）；
   - **不要求** `collectors.config.feishu.enabled === true`；
   - 若 `collectors.config.feishu.authMode === 'webhook_only'`，立即抛出 `AppError(ERROR_CODES.FEISHU_AUTH_FAILED, '当前飞书采集器认证模式为仅群机器人 Webhook，无法读写云文档与多维表格；请改为应用凭据或用户 Token，或在飞书基底中启用独立凭据。')`；
   - 提取 `{ baseUrl, authMode, appId, appSecretRef, userTokenRef }`；
3. 若 `feishuBase.credentialSource === 'dedicated'`：
   - 直接使用 `feishuBase` 自身的 `{ baseUrl, authMode, appId, appSecretRef, userTokenRef }`；
4. 校验 `baseUrl` 必须为合法 `https://` URL 且不含内嵌凭据（复用 `validateRemoteUrl(..., { allowHttp: false })`）。

### 5.2 Token 解析与缓存策略
- `authMode === 'user_token'`：
  - 从 `SecretStore.getSecret(userTokenRef)` 读取；缺失则抛 `FEISHU_AUTH_FAILED`；
- `authMode === 'app_credentials'`：
  - 读取 `appId` 与 `SecretStore.getSecret(appSecretRef)`；
  - 内存缓存键：`${normalizedBaseUrl}|${appId}|${sha256(appSecret)}`（确保修改 App Secret 后自动失效）；
  - 提前刷新余量：`TOKEN_REFRESH_MARGIN_MS = 120_000`（与 `FeishuCollector` 一致）；
  - 调用 `POST ${baseUrl}/open-apis/auth/v3/tenant_access_token/internal` 获取并缓存；
  - 若后续业务请求返回鉴权失效（HTTP `401` 或飞书错误码 `99991661 / 99991663 / 99991664 / 99991668 / 99991671`），自动清除该缓存键并**仅重试 1 次**重新获取 Token（`user_token` 模式不重试直接抛 `FEISHU_AUTH_FAILED`）。

### 5.3 安全请求封装与限流退避
`FeishuApiClient.request<T>(method, apiPath, options)`:
- **强制安全参数**：全部调用 `safeFetchJson`（来自 `src/main/collectors/external/http-safety.ts`）：
  - `allowHttp: false`
  - `maxRedirects: 0`
  - `maxBytes: 5 * 1024 * 1024`（5 MiB）
  - `timeoutMs`: `feishuBase.timeoutMs`（默认 `15_000`）
  - 支持注入 `fetchImpl` / `dnsLookup` / `now` / `sleep` 以便单元测试 100% Mock，不发真实外网请求；
- **Token 路径安全校验**：所有拼接到 `apiPath` 的外部标识（`documentId`、`folderToken`、`wikiSpaceId`、`parentNodeToken`、`bitableAppToken`、`tableId`、`recordId`）在调用前必须通过 `assertSafeFeishuToken(value, fieldName)`：仅允许 `/^[a-zA-Z0-9_-]{1,128}$/`，再执行 `encodeURIComponent`；
- **429 / 限流重试**：当收到 HTTP `429` 或飞书业务码 `99991400` 时，最多重试 2 次（指数退避 `600ms -> 1500ms`，若响应头有 `Retry-After` 则取 `min(retryAfterMs, 5000)`，全程响应 `AbortSignal` 立即中断）；
- **统一错误翻译与脱敏**：
  - 权限不足（HTTP `403` 或业务码 `99991672`）：提取飞书响应中的 `error.permission_violations` 缺失权限列表，抛出 `AppError(ERROR_CODES.FEISHU_PERMISSION_DENIED, ...)` 并附带 `missingScopes`；
  - 资源不存在（HTTP `404` 或业务码 `1770002` / `1254040` / `1254041` / `131005`）：抛出 `AppError(ERROR_CODES.NOT_FOUND, ...)`，便于上层识别已删文档并重建；
  - 其他错误：全部经 `sanitizeSensitiveText` 脱敏后抛出 `AppError(ERROR_CODES.FEISHU_API_ERROR, ...)`，绝不泄露 Token 或 Secret。

---

## 6. 飞书云文档（Docx）设计与双区保护协议

### 6.1 文档幂等创建与链接解析（`src/main/feishu/docx.service.ts`）

#### 文档标题规则
- 日报：`${prefix ? `${prefix} ` : ''}${periodKey} 每日总结`（例：`DailyPulse 2026-12-27 每日总结`）
- 月报：`${prefix ? `${prefix} ` : ''}${periodKey} 月度成长大总结`（例：`DailyPulse 2026-12 月度成长大总结`）

#### 幂等定位与创建流程（`ensureDocument(periodType, periodKey)`）
1. 查询 `FeishuDocMappingsRepository.getByPeriod(periodType, periodKey)`：
   - 若存在映射，调用 `GET /open-apis/docx/v1/documents/:document_id` 校验文档是否仍存在；
   - 若存在，返回 `{ mapping, revisionId, created: false }`；
   - 若飞书返回 `NOT_FOUND`（用户在飞书回收站彻底删除了该文档），记录告警日志并走新建流程，随后覆盖更新映射行；
2. 新建文档：
   - **`docContainerMode === 'folder'`**：
     - 校验 `folderToken` 非空且合法；
     - 调用 `POST /open-apis/docx/v1/documents`，请求体 `{ folder_token: folderToken, title }`；
     - 提取 `documentId = data.document.document_id`、`revisionId = data.document.revision_id ?? 1`；
   - **`docContainerMode === 'wiki'`**：
     - 校验 `wikiSpaceId` 非空且合法；
     - 调用 `POST /open-apis/wiki/v2/spaces/:space_id/nodes`，请求体 `{ obj_type: 'docx', node_type: 'origin', title, ...(wikiParentNodeToken ? { parent_node_token: wikiParentNodeToken } : {}) }`；
     - 提取 `documentId = data.node.obj_token`、`wikiNodeToken = data.node.node_token`；
3. 解析真实可点击 URL（适配企业自定义域名）：
   - 调用 `POST /open-apis/drive/v1/metas/batch_query`，请求体 `{ request_docs: [{ doc_token: documentId, doc_type: 'docx' }], with_url: true }`；
   - 若返回有效 `https://` URL 则采纳；失败时降级拼接默认域名：
     - `open.larksuite.com` -> `https://larksuite.com/${wikiNodeToken ? `wiki/${wikiNodeToken}` : `docx/${documentId}`}`
     - 其余默认 -> `https://feishu.cn/${wikiNodeToken ? `wiki/${wikiNodeToken}` : `docx/${documentId}`}`
4. 将新文档信息写入 `feishu_doc_mappings` 表。

### 6.2 飞书云文档双区保护协议（核心算法）

#### 边界标记定义
复用 `src/shared/constants/markers.ts` 中的 4 个标准标记常量，作为**顶层独立 Text Block（`block_type: 2`）**写入文档（`text_element_style: { inline_code: true }`，视觉清晰、不可误合并、所有飞书版本通用）：
- `AI_ZONE_START`: `<!-- DAILYPULSE:AI:START -->`
- `AI_ZONE_END`: `<!-- DAILYPULSE:AI:END -->`
- `USER_ZONE_START`: `<!-- DAILYPULSE:USER:START -->`
- `USER_ZONE_END`: `<!-- DAILYPULSE:USER:END -->`

#### 顶层 Block 索引扫描与完整性校验
1. 分页调用 `GET /open-apis/docx/v1/documents/:document_id/blocks?page_size=500&document_revision_id=-1`（上限 `MAX_BLOCK_PAGES = 20`，即 10,000 块，防止超长文档死循环）；
2. 构建 `blockMap: Map<string, FeishuDocxBlock>`，定位根 Page Block（`block.block_id === documentId`），取得有序顶层子块 ID 数组 `rootChildren: string[]`；
3. 遍历 `rootChildren[0..N-1]`，提取每个顶层块的纯文本并 `.trim()`，分别记录 4 个标记出现的索引列表：`aiStarts`、`aiEnds`、`userStarts`、`userEnds`；
4. **严格完整性校验（与本地 `dual-zone.ts` 完全对等）**：
   - 任一标记出现 `> 1` 次 -> 抛出 `AppError(ERROR_CODES.DUAL_ZONE_INTEGRITY_ERROR, ...)`；
   - 仅有 START 无 END，或仅有 END 无 START -> 抛出 `AppError(ERROR_CODES.DUAL_ZONE_INTEGRITY_ERROR, ...)`；
   - `aiEnd < aiStart` 或 `userEnd < userStart` 或两区间重叠 -> 抛出 `AppError(ERROR_CODES.DUAL_ZONE_INTEGRITY_ERROR, ...)`；
   - **标记损坏时严禁删除任何 Block**，保护用户在飞书文档中的原始数据。

#### 并发锁
`FeishuDocxService` 内部维护 `docLocks = new Map<string, Promise<void>>()`（键为 `${periodType}:${periodKey}`），串行化对同一篇飞书文档的 `writeAiZone` 与 `writeUserZone` 操作，避免并发删除/插入导致 Block 索引漂移。

#### 写入 AI 区间（`writeAiZone(periodType, periodKey, aiMarkdown)`）
1. 标记防注入：对 `aiMarkdown` 执行与 `dual-zone.ts` 相同的 `neutralizeMarkers`，将正文中意外出现的 `<!-- DAILYPULSE:... -->` 转义为 `<!-- ESCAPED:... -->`；
2. 通过 `markdownToFeishuBlocks(safeAiMarkdown)` 生成飞书 Block Payload 数组 `aiBlocks`；
3. 按扫描结果分 3 种情况执行：
   - **情况 A（全新空文档，`rootChildren.length === 0`）**：
     - 组装完整初始模板 Block 序列：
       `[markerBlock(AI_ZONE_START), ...aiBlocks, markerBlock(AI_ZONE_END), dividerBlock(), markerBlock(USER_ZONE_START), ...defaultUserTemplateBlocks(periodType), markerBlock(USER_ZONE_END)]`
     - 按每批 `<= 50` 个 Block 分批调用 `POST /open-apis/docx/v1/documents/:document_id/blocks/:document_id/children?document_revision_id=-1`，`index` 依次累加；
   - **情况 B（已有有效 AI 边界 `[aiStart, aiEnd]`）**：
     - 若 `aiEnd > aiStart + 1`：调用 `DELETE /open-apis/docx/v1/documents/:document_id/blocks/:document_id/children/batch_delete?document_revision_id=-1`，请求体 `{ start_index: aiStart + 1, end_index: aiEnd }`（**仅删除 AI 开始标记与结束标记之间的旧块，前后所有用户内容、评论、图片、表格 100% 原封不动**）；
     - 将 `aiBlocks` 按每批 `<= 50` 个 Block 插入 `index = aiStart + 1 + offset`；
   - **情况 C（已有非空文档但无 AI 边界标记）**：
     - 不删除任何原有块，直接将 `[markerBlock(AI_ZONE_START), ...aiBlocks, markerBlock(AI_ZONE_END), dividerBlock()]` 分批插入顶部 `index = 0`；
4. 重新读取文档最新 `revision_id`，更新 `feishu_doc_mappings` 的 `last_revision_id`、`last_ai_sha256`、`last_synced_at` 并返回 `{ documentId, documentUrl, revisionId, created }`。

#### 写入用户手写区（`writeUserZone(periodType, periodKey, userMarkdown, expectedRevisionId?)`）
1. 若 `expectedRevisionId !== undefined`：先调用 `GET /open-apis/docx/v1/documents/:document_id` 校验当前 `revision_id`；若不一致，立即抛出 `AppError(ERROR_CODES.FEISHU_DOC_CONFLICT, '该飞书云文档已在飞书端被修改，请刷新后合并或选择覆盖保存。', { currentRevisionId, documentUrl })`；
2. 若该周期尚无映射文档，先调用 `ensureDocument` 创建并初始化双区模板；
3. 扫描顶层块索引，对 `userMarkdown` 执行 `neutralizeMarkers` 并转换为 `userBlocks`：
   - 若存在有效 `[userStart, userEnd]`：仅删除 `[userStart + 1, userEnd)` 并在 `userStart + 1` 分批插入 `userBlocks`；
   - 若不存在 USER 标记但存在 AI 标记：在文档末尾 `rootChildren.length` 追加 `[dividerBlock(), markerBlock(USER_ZONE_START), ...userBlocks, markerBlock(USER_ZONE_END)]`（若用户在飞书直接写在 `AI:END` 下方且无 USER 标记，为防误删用户在飞书插入的图片/表格，优先追加标记区或仅当 `userMarkdown` 显式编辑时按范围替换；推荐策略：无 USER 标记时先检查 `aiEnd + 1..end` 是否存在非文本复杂块，若有则不删除复杂块，改为在末尾新建 USER 区间并在返回中带提示；若纯文本/列表则包裹为 USER 区间替换）；
4. 更新 `feishu_doc_mappings` 的 `last_revision_id`、`last_user_sha256`、`last_synced_at`。

#### 读取双区文档（`readDoc(periodType, periodKey)`）
1. 查 `feishu_doc_mappings`；若无映射返回 `{ exists: false, documentId: null, documentUrl: null, ... }`；
2. 拉取最新文档元信息与全部 Block；若飞书返回 `NOT_FOUND`，返回 `{ exists: false, ... }`；
3. 还原两区文本：
   - `aiContent`：`feishuBlocksToMarkdown` 转换 `(aiStart, aiEnd)` 区间块；
   - `userContent`：若存在 `[userStart, userEnd]`，转换 `(userStart, userEnd)` 区间块；否则转换所有位于 `[aiStart, aiEnd]` 之外的顶层块（忽略紧邻分隔线）；
   - `extraUserContent`：若存在 `[userStart, userEnd]` 且用户在 `userEnd` 之后（或 `aiStart` 之前）额外写了内容，单独提取到 `extraUserContent`，使：
     - **月度总结上下文**合并 `userContent + extraUserContent`（用户无论写在飞书文档哪个手写位置都不漏掉！）；
     - **软件内编辑器**展示温和提示「检测到你在飞书端手写区之外追加了额外内容，保存软件内手写区不会覆盖它们」。

### 6.3 纯 TS 双向转换器（`src/main/feishu/markdown-blocks.ts`）
严禁引入外部 DOM 或重量级 AST 库，纯 TypeScript 实现：

| Markdown 语法 | Feishu Docx Block (`block_type`) | 反向还原规则 |
|---|---|---|
| `# ` .. `###### ` | `3`..`8` (`heading1`..`heading6`) | 还原 `# `..`###### ` |
| `- [ ] ` / `- [x] ` | `17` (`todo`, `style.done`) | 还原 `- [ ] ` / `- [x] ` |
| `- ` / `* ` | `12` (`bullet`) | 还原 `- ` |
| `1. ` | `13` (`ordered`) | 还原 `1. ` |
| ```` ```lang ... ``` ```` | `14` (`code`, `style.language` 常见语言映射表，未知降级 `1` PlainText) | 还原围栏代码块 |
| `> ` | `15` (`quote`) | 还原 `> ` |
| `---` | `22` (`divider`) | 还原 `---` |
| 普通段落（含 `**加粗**`、`` `行内代码` ``、`[文本](https://...)`） | `2` (`text`, `elements[]` 支持 `bold`/`inline_code`/`link`，链接仅放行 `http:`/`https:`) | 还原行内加粗、行内代码、Markdown 链接 |
| 飞书特有块（读取方向） | `19` Callout（递归读取子块）、`27` Image、`23` File、`31` Table | 降级为可读 Markdown 或语义占位 `[图片]`/`[文件]`/`[表格]`，**绝不抛错崩溃** |

**健壮性边界**：
- 单段落超过 4,000 字符时按换行或长度自动切分为多个 `text` Block；
- 空行不生成无意义空白 Block，保留紧凑清晰排版；
- `children` 批量写入接口严格分片，每批 `<= 50` 个 Block（遵循飞书 Docx API 硬上限）。

---

## 7. 飞书多维表格（Bitable）设计与台账闭环（`src/main/feishu/bitable.service.ts`）

### 7.1 标准表结构定义

#### 表 1：未来计划表（默认表名：`DailyPulse 未来计划`）
| 字段名（精确匹配） | Feishu Field Type | 属性 / 选项配置 | 说明 |
|---|---|---|---|
| `标题` | `1`（多行文本） | 主字段 | 计划核心标题，必填 |
| `分组` | `3`（单选） | `长期目标`、`本月重点`、`本周待办`、`其他计划`（若已有表为文本类型 `1` 也兼容读写） | 计划分类分组 |
| `状态` | `3`（单选） | `待开始`、`进行中`、`已完成` | 计划执行状态 |
| `优先级` | `3`（单选） | `高`、`中`、`低` | 优先级 |
| `计划周期` | `1`（多行文本） | — | 如 `2026-12`、`2026-Q4`、`长期` |
| `备注` | `1`（多行文本） | — | 补充说明 |
| `来源ID` | `1`（多行文本） | — | 幂等去重唯一键 |

#### 表 2：成长里程碑表（默认表名：`DailyPulse 成长里程碑`）
| 字段名（精确匹配） | Feishu Field Type | 属性 / 选项配置 | 说明 |
|---|---|---|---|
| `里程碑标题` | `1`（多行文本） | 主字段 | 里程碑标题，必填 |
| `周期` | `1`（多行文本） | — | `YYYY-MM` |
| `类别` | `3`（单选） | `技术突破`、`项目交付`、`能力跃迁`、`方法沉淀`、`其他` | 里程碑类别 |
| `详细描述` | `1`（多行文本） | — | 成长价值与证据来源 |
| `采纳日期` | `1`（多行文本） | — | `YYYY-MM-DD`（若目标表用户已手动建为日期列 `5`，写入时自动转为 UTC 毫秒时间戳，读取时自动格式化为 `YYYY-MM-DD`） |
| `状态` | `3`（单选） | `已采纳`、`待确认` | 里程碑状态 |
| `来源ID` | `1`（多行文本） | — | 幂等防重键（对应 `growth_milestones.id`） |

#### 内部 `GrowthMilestoneCategory` 与多维表格 `类别` 精确映射表
| 内部枚举 (`GrowthMilestoneCategory`) | 多维表格 `类别` 选项 | 反向映射说明 |
|---|---|---|
| `breakthrough` | `技术突破` | `技术突破` -> `breakthrough` |
| `delivery` | `项目交付` | `项目交付` -> `delivery` |
| `skill` | `能力跃迁` | `能力跃迁` -> `skill` |
| `habit` | `方法沉淀` | `方法沉淀` -> `habit` |
| `leadership` | `其他` | `其他` / `影响协同` -> `leadership` |

### 7.2 一键初始化 / 检测多维表格结构（`initBitableTables`）
1. 校验 `bitableAppToken` 非空且符合安全 Token 规范；
2. `GET /open-apis/bitable/v1/apps/:app_token` 校验多维表格存在与可访问性，获取 `appName` 与 `appUrl`（`batch_query` 或降级 `https://feishu.cn/base/${bitableAppToken}`）；
3. `GET /open-apis/bitable/v1/apps/:app_token/tables?page_size=100` 拉取现有数据表列表；
4. 分别处理「未来计划表」与「成长里程碑表」：
   - 优先级：① 若配置中已有 `tableId` 且存在于列表则复用；② 否则按表名精确匹配（`DailyPulse 未来计划` / `未来计划`；`DailyPulse 成长里程碑` / `成长里程碑`）复用；③ 否则调用 `POST /open-apis/bitable/v1/apps/:app_token/tables` 一次性带全量标准字段建表；
   - 若为复用已有表：调用 `GET .../tables/:table_id/fields?page_size=100` 核对缺失字段，逐个调用 `POST .../tables/:table_id/fields` **只补齐缺失字段，绝不删除或改动用户原有自定义列**；
5. 自动将 `plansTableId` 与 `milestonesTableId` 回填保存到 `vault.config.feishuBase` 并返回 `FeishuBitableInitResult`。

### 7.3 幂等 Upsert 与查询实现
- **安全精确查重（防注入）**：
  - 使用飞书 Bitable 记录检索接口 `POST /open-apis/bitable/v1/apps/:app_token/tables/:table_id/records/search`，请求体采用结构化 JSON `filter`：
    ```json
    {
      "filter": {
        "conjunction": "and",
        "conditions": [
          { "field_name": "来源ID", "operator": "is", "value": ["<sourceId>"] }
        ]
      },
      "page_size": 10
    }
    ```
  - **严禁**使用字符串拼接老式 `filter=CurrentValue.[来源ID]="..."` 表达式，彻底杜绝引号注入与转义错误。
- **Upsert 规则**：
  - 传入 `recordId` 时直接调用 `PUT .../records/:record_id`；
  - 未传入 `recordId` 时先按 `来源ID` 检索：命中则 `PUT .../records/:matchedRecordId` 更新；未命中则 `POST .../records` 新建；
- **列表查询**：
  - `listPlans` / `listMilestones` 分页调用 `POST .../records/search`（`page_size: 100`，最多 `MAX_BITABLE_PAGES = 10` 即 1,000 条），统一将飞书文本字段值（兼容纯字符串与 `[{ type: 'text', text: '...' }]` 富文本数组格式）规范化为纯字符串；
- **格式化为 Prompt 上下文**：
  - `formatPlansAsRoadmapMarkdown(plans: FeishuPlanRecord[])`：按 `分组` 聚合输出与 `Plans/roadmap.md` 风格一致的 Markdown（`## 分组` + `- [x]/[ ] 标题（优先级/周期/备注）`），供 `DailyPipeline` 与 `MonthlyPipeline` 无缝消费；
  - `formatMilestonesAsMarkdown(milestones: FeishuMilestoneRecord[])`：输出结构化里程碑清单供 `MonthlyPipeline` 防重复提炼。

---

## 8. 流水线与定时任务适配（三种模式行为矩阵）

### 8.1 三模式核心行为矩阵

| 能力环节 | `local`（默认，向后兼容） | `feishu`（纯飞书基底，免配本地 Vault） | `hybrid`（本地 + 飞书双写） |
|---|---|---|---|
| **前置就绪校验** | 必须 `vault.configured && vault.exists`；否则报 `VAULT_NOT_CONFIGURED` / `VAULT_NOT_FOUND` | **不校验本地 `vaultPath`**；校验飞书认证 + Docx 容器配置，缺项报 `FEISHU_WORKSPACE_NOT_CONFIGURED` | 校验本地 Vault 必须就绪（确保本地优先落盘）；飞书缺项仅记告警不阻断 |
| **日报：读取计划上下文** | 读本地 `Plans/roadmap.md` | 若 Bitable 已配置，拉取 `listPlans()` 转为 Markdown（失败按空计划降级并记日志） | 读本地 `Plans/roadmap.md` |
| **日报：正文落盘** | `vaultManager.writeAiZone('daily', ...)` | `feishuWorkspace.writeDailyAiZone(...)`（双区保护写入飞书云文档） | 先写本地 `vaultManager.writeAiZone`，再同步 `feishuWorkspace.writeDailyAiZone`（失败记 `feishuSyncWarning`，**绝不回滚本地**） |
| **`summary_records.file_path`** | `Daily/YYYY-MM-DD.md` | `feishu://docx/<documentId>`（`sourceStats.feishuDoc` 存完整 URL/revisionId） | `Daily/YYYY-MM-DD.md`（`sourceStats.feishuDoc` 存同步后的文档信息） |
| **日报：飞书群机器人卡片** | 推送摘要卡片（无变动） | 推送摘要卡片 + **自动附带本次飞书云文档直达链接按钮** | 推送摘要卡片 + 若双写成功**自动附带飞书云文档直达链接按钮** |
| **日报：Vault Git Sync** | 按配置执行 | 跳过（无本地 Vault） | 按配置执行 |
| **月报：聚合当月日报与上月月报** | 扫描本地 `Daily/`、`Monthly/` | 查询 `feishu_doc_mappings` 当月全部日报映射并拉取飞书云文档（AI 区 + 全部手写反思区），并拉取上月飞书月报；单篇异常跳过不中止 | 读本地 `Daily/`、`Monthly/` |
| **月报：读取计划与已有里程碑** | 读本地 `Plans/roadmap.md` + `Growth/milestones.md` + `growthRepo` | 拉取 Bitable `listPlans()` + `listMilestones()` + `growthRepo` | 读本地文件 + `growthRepo` |
| **月报：正文落盘** | `vaultManager.writeAiZone('monthly', ...)` | `feishuWorkspace.writeMonthlyAiZone(...)`（双区保护） | 先写本地，再同步飞书云文档（失败记非致命告警，不回滚本地） |
| **采纳成长里程碑 (`adoptMilestone`)** | 写 `Growth/milestones.md` -> 更新 `growthRepo` 为 `accepted` | **不校验本地 Vault**；先按 `来源ID = milestone.id` 幂等 Upsert 至飞书多维表格（`状态='已采纳'`）-> 成功后再更新 `growthRepo` 为 `accepted` | 先写本地 `Growth/milestones.md` 并更新 `growthRepo` -> 再非致命同步 Upsert 至飞书多维表格（失败记告警，绝不回滚本地） |
| **定时任务 (`daily_summary` / `monthly_summary`)** | 保持不变 | 直接通过 `DailyPipeline` / `MonthlyPipeline` 执行，免配本地 Vault 正常运行；`job_runs.summary_text` 展示飞书云文档标题/链接状态 | 优先本地落盘并在摘要附加飞书双写异常提示（如有） |

### 8.2 飞书群机器人卡片直达链接增强（`FeishuCollector.pushDigest`）
扩展 `FeishuCollector.pushDigest` 签名（保持第 5 参数完全可选、100% 向后兼容）：
```ts
async pushDigest(
  title: string,
  digestMarkdown: string,
  config: FeishuCollectorConfig,
  signal?: AbortSignal,
  options?: { docUrl?: string; docTitle?: string }
): Promise<ExternalPushResult>
```
- 当 `options?.docUrl` 为合法 `https://` URL 时：
  1. 若正文被截断，尾注改为 `...（已截断，完整内容请查看飞书云文档）`；
  2. 在交互卡片 `elements` 末尾追加：
     ```json
     {
       "tag": "action",
       "actions": [
         {
           "tag": "button",
           "text": { "tag": "plain_text", "content": "📄 在飞书中打开完整文档" },
           "type": "primary",
           "url": "<validated https docUrl>"
         }
       ]
     }
     ```
- `DailyPipeline` 在 `feishu` / `hybrid` 模式写入飞书云文档成功后，将 `{ docUrl: feishuDoc.documentUrl, docTitle }` 透传给 `feishuCollector.pushDigest(...)`。

---

## 9. IPC 契约与参数校验设计

### 9.1 新增 IPC 通道（`src/shared/ipc/channels.ts`）
```ts
// Feishu Workspace Backend (v1.2 Task 8C)
FEISHU_WORKSPACE_GET_STATUS: 'feishuWorkspace:getStatus',
FEISHU_WORKSPACE_TEST_CONNECTION: 'feishuWorkspace:testConnection',
FEISHU_WORKSPACE_INIT_BITABLE_TABLES: 'feishuWorkspace:initBitableTables',
FEISHU_WORKSPACE_LIST_DOCS: 'feishuWorkspace:listDocs',
FEISHU_WORKSPACE_READ_DOC: 'feishuWorkspace:readDoc',
FEISHU_WORKSPACE_SAVE_USER_ZONE: 'feishuWorkspace:saveUserZone',
FEISHU_WORKSPACE_LIST_PLANS: 'feishuWorkspace:listPlans',
FEISHU_WORKSPACE_UPSERT_PLAN: 'feishuWorkspace:upsertPlan',
FEISHU_WORKSPACE_DELETE_PLAN: 'feishuWorkspace:deletePlan',
FEISHU_WORKSPACE_LIST_MILESTONES: 'feishuWorkspace:listMilestones',
```

### 9.2 Preload 暴露接口（`src/shared/ipc/contract.ts` & `src/preload/index.ts`）
```ts
feishuWorkspace: {
  getStatus: () => Promise<IpcResult<FeishuWorkspaceStatus>>;
  testConnection: (
    override?: Partial<FeishuWorkspaceConfig>
  ) => Promise<IpcResult<FeishuWorkspaceTestResult>>;
  initBitableTables: (
    override?: Partial<FeishuWorkspaceConfig>
  ) => Promise<IpcResult<FeishuBitableInitResult>>;
  listDocs: (kind: 'daily' | 'monthly') => Promise<IpcResult<FeishuDocListItem[]>>;
  readDoc: (
    kind: 'daily' | 'monthly',
    periodKey: string
  ) => Promise<IpcResult<FeishuDualZoneDoc>>;
  saveUserZone: (
    kind: 'daily' | 'monthly',
    periodKey: string,
    userMarkdown: string,
    expectedRevisionId?: number
  ) => Promise<IpcResult<{ documentId: string; documentUrl: string; revisionId: number }>>;
  listPlans: (filter?: ListFeishuPlansFilter) => Promise<IpcResult<FeishuPlanRecord[]>>;
  upsertPlan: (input: UpsertFeishuPlanInput) => Promise<IpcResult<FeishuPlanRecord>>;
  deletePlan: (recordId: string) => Promise<IpcResult<boolean>>;
  listMilestones: (
    filter?: ListFeishuMilestonesFilter
  ) => Promise<IpcResult<FeishuMilestoneRecord[]>>;
};
```

### 9.3 IPC 严格参数校验规则（`src/main/ipc/feishu-workspace.ipc.ts` & `settings.ipc.ts`）
- `validateVaultConfig`：
  - 允许字段扩展为 `['vaultPath', 'autoWatch', 'backupBeforeRepair', 'gitSync', 'storageMode', 'feishuBase']`；
  - `storageMode` 仅允许 `'local' | 'feishu' | 'hybrid'`；
  - `feishuBase` 校验白名单字段：
    - `credentialSource`: `'reuse_collector' | 'dedicated'`
    - `baseUrl`: 必须为 `https://` 且无内嵌账号密码（`http://` 一律拒绝）
    - `authMode`: `'app_credentials' | 'user_token'`
    - `appId`: 字符串 `<= 128` 字符
    - `appSecretRef` / `userTokenRef`: 符合 `SECRET_KEY_RE`
    - `docContainerMode`: `'folder' | 'wiki'`
    - `folderToken` / `wikiSpaceId` / `wikiParentNodeToken` / `bitableAppToken` / `plansTableId` / `milestonesTableId`: 允许空串或严格匹配 `/^[a-zA-Z0-9_-]{1,128}$/`
    - `docTitlePrefix`: 字符串 `<= 64` 字符，无换行与 `\0`
    - `timeoutMs`: 整数 `3000..30000`
- `feishuWorkspace:readDoc` / `saveUserZone`：
  - `kind` 仅允许 `'daily' | 'monthly'`；
  - `periodKey` 必须分别通过 `isValidDailyPeriodKey` / `isValidMonthlyPeriodKey`；
  - `userMarkdown` 必须为字符串且 `<= 500_000` 字符；
  - `expectedRevisionId` 可选，若传入必须为正整数；
- `feishuWorkspace:upsertPlan`：
  - `title` 必填 `1..200` 字符；`group` `<= 64` 字符；`status` 仅限 `'待开始' | '进行中' | '已完成'`；`priority` 仅限 `'高' | '中' | '低'`；`period` `<= 64` 字符；`notes` `<= 2000` 字符；`recordId` / `sourceId` 可选且合法；
- `feishuWorkspace:deletePlan`：
  - `recordId` 必填且严格匹配 `/^[a-zA-Z0-9_-]{1,128}$/`；
- `feishuWorkspace:testConnection` / `initBitableTables`：
  - 可接收未保存的表单草稿 `override`（先经同一套 `validateFeishuWorkspaceConfig` 校验），使用户在保存前即可测试或初始化；`initBitableTables` 成功后自动合并落盘 `plansTableId` 与 `milestonesTableId`。

---

## 10. 桌面端 UI 交互与体验设计

### 10.1 系统设置 → 「知识库与桌面」→ 「知识库与存储基底」（`FeishuWorkspaceSettings.tsx`）
1. **顶部模式选择卡片（3 张单选卡片，清晰直观）**：
   - **本地 Markdown 知识库（`local`）**：适配 Obsidian / 本地目录，完全离线留底，支持 Git 双机同步；
   - **纯飞书基底（`feishu`）**：免配本地 Vault 目录！日报/月报直写飞书云文档，计划与成长里程碑直连飞书多维表格；
   - **本地 + 飞书双写（`hybrid`）**：优先本地 Markdown 留底，每次生成与采纳自动同步飞书云文档与多维表格。
2. **动态展示区域**：
   - 选中 `local` 或 `hybrid` 时显示「本地 Markdown 知识库 + Git 双机自动同步」区域；
   - 选中 `feishu` 或 `hybrid` 时显示「飞书基底配置」区域：
     - **认证凭据**：单选「复用采集器中的飞书凭据（推荐）」vs「独立飞书基底凭据」。
       - 复用模式下自动展示当前 `collectors.config.feishu` 状态摘要（如「已复用 App ID: `cli_xxx`，密钥已保存」）；若采集器未配置或为 `webhook_only`，显示醒目警告并附一键跳转「采集与追踪」按钮；
       - 独立模式下提供 `baseUrl`、`authMode`、`appId` 与 `Secret` 加密输入框（走 `settings:setSecret`，永不回显明文）；
     - **飞书云文档配置（日报/月报）**：
       - 存储容器切换：`云空间文件夹 (Folder)` / `知识库空间 (Wiki)`；
       - 对应输入框：`folderToken`（附 URL 示例提示 `feishu.cn/drive/folder/<FolderToken>`）或 `wikiSpaceId` + `wikiParentNodeToken`；
       - 文档标题前缀（默认 `DailyPulse`）；
     - **飞书多维表格配置（未来计划 & 成长里程碑）**：
       - `bitableAppToken`（附 URL 示例提示 `feishu.cn/base/<AppToken>`）；
       - `plansTableId`（未来计划表 ID）与 `milestonesTableId`（成长里程碑表 ID）；
       - 显著按钮：「**一键初始化 / 检测多维表格结构**」（调用 `feishuWorkspace:initBitableTables`，自动创建/补齐两张表与标准字段，即时回填表 ID 并展示创建/复用结果）；
     - **飞书开放平台权限清单与协作提示卡片**：
       - 明确列出所需应用权限：`docx:document`、`drive:drive`、`bitable:app`（知识库模式另需 `wiki:wiki`）；
       - 醒目提示：使用企业自建应用（`tenant_access_token`）时，请务必在飞书中将应用机器人添加为目标文件夹与多维表格的「**可编辑**」协作者；
     - **诊断操作栏**：
       - 「保存存储基底配置」「测试连接与权限诊断」；
       - 测试结果以分项清单展示：认证状态、云文档目录/知识库、多维表格应用、未来计划表、成长里程碑表（含缺失 Scope 精确指引）。

### 10.2 全局导航与顶栏（`App.tsx`）
- 顶栏右侧状态按钮按 `storageMode` 动态切换：
  - `local`：现有「打开 Vault / 未连接」不变；
  - `feishu`：显示「飞书基底 · 已就绪 / 待配置」，点击已就绪时跳转到设置或打开飞书云空间/多维表格，**不展示**「选择本地 Markdown 目录」横幅；若飞书基底未配齐，展示「纯飞书基底尚未配置完成，前往『系统设置 → 知识库与存储基底』完成配置」引导条与快捷按钮；
  - `hybrid`：展示本地 Vault 按钮 + 飞书双写状态徽章。
- `Generate.tsx`：按钮禁用态由 `!vault.exists` 改为 `!vault.effectiveReady`（`feishu` 模式下 `feishuReady === true` 即可一键生成！）。

### 10.3 今日概览（`DashboardPage.tsx`）
- 状态徽章按模式显示：`Vault 已连接` / `飞书基底已连接` / `本地 + 飞书双写`；
- 在 `feishu` 模式下，「日报预览」卡片改为调用 `api.feishuWorkspace.readDoc('daily', day)` 展示当日 AI 摘要，并在卡片标题栏提供「在飞书中打开」外链按钮。

### 10.4 每日总结 & 月度成长（`Reviews.tsx`、`FeishuDocEditor.tsx`、`FeishuPlansBoard.tsx`）
- **每日总结 / 月度大总结 Tab**：
  - `local`：保持既有 `MarkdownDualEditor` 与本地历史列表不变；
  - `feishu`：
    - 历史日报/月报列表来自 `api.feishuWorkspace.listDocs(kind)`；
    - 主编辑区渲染 `FeishuDocEditor`：左侧只读展示飞书云文档 AI 总结区（支持预览/原文切换与复制），右侧可编辑个人手写区（`Cmd/Ctrl+S` 调用 `feishuWorkspace:saveUserZone` 回写飞书，带 `revision_id` 冲突提示条「重新加载飞书最新版 / 覆盖保存我的修改 / 复制我的修改」），顶部提供显著的「**在飞书中打开**」按钮（调用 `api.system.openExternal(documentUrl)`）及双区保护说明条；
  - `hybrid`：主编辑区仍操作本地 `MarkdownDualEditor`（保证 100% 本地流畅编辑），顶部自动查询 `feishu_doc_mappings`，若存在对应飞书云文档则附加「**在飞书中打开**」按钮。
- **月度成长 → 成长里程碑档案 Tab**：
  - `local`：保持既有 `Milestones` + `Growth/milestones.md` 编辑器；
  - `feishu`：展示 `Milestones` 候选审核/时间线 + 飞书多维表格成长里程碑实时台账列表（来自 `feishuWorkspace:listMilestones`）+「在飞书多维表格中打开」外链按钮；
  - `hybrid`：在本地档案视图上方附加飞书多维表格同步提示与「在飞书多维表格中打开」外链按钮。
- **月度成长 → 未来计划路线图 Tab**：
  - `local`：保持既有 `MarkdownDualEditor kind="roadmap"` + 本地看板；
  - `feishu`：渲染 `FeishuPlansBoard`，支持新增计划（分组/标题/状态/优先级/计划周期/备注）、一键切换状态（待开始/进行中/已完成）、行内编辑与删除，全部直连 `feishuWorkspace:listPlans / upsertPlan / deletePlan`，顶部附「刷新飞书数据」与「在飞书多维表格中打开」按钮；
  - `hybrid`：保留本地 `Plans/roadmap.md` 看板，每次通过看板新增/修改/切换状态时按稳定 `来源ID` 非致命同步至飞书多维表格（失败仅 Toast 提示告警，不阻断本地保存），并提供「同步全部计划至飞书」手动按钮。

---

## 11. 测试与验收标准（Acceptance Criteria）

### 11.1 自动化测试清单（必须全部通过）
1. **`tests/unit/storage/feishu-doc-mappings.repo.test.ts`**
   - v1 -> v2 -> v3 幂等迁移，不破坏 `wechat_imports` 等既有表；
   - `upsert` 同 `(period_type, period_key)` 幂等覆盖不产生重复行；
   - `listDailyByMonth('2026-12')` 精确按日期升序返回当月日报映射。
2. **`tests/unit/feishu/markdown-blocks.test.ts`**
   - 标题 H1..H6、无序/有序列表、Todo 勾选框、代码块、引用、分隔线、行内加粗/代码/HTTPS 链接双向转换；
   - 拦截 `javascript:` / `file:` 非法链接不生成可点链接属性；
   - 超长段落自动切分；未知/图片/表格/Callout 飞书 Block 优雅降级不崩溃；
   - `neutralizeMarkers` 阻止 AI 内容伪造双区边界标记。
3. **`tests/unit/feishu/docx.service.test.ts`**
   - 首次写入创建新文档（Folder 模式 & Wiki 模式）并生成双区模板；
   - 重复调用 `writeAiZone` 时**仅删除 `[aiStart + 1, aiEnd)` 区间并重插**，验证用户手写文本、图片块、自定义块 100% 保留；
   - 超过 50 个 AI Block 时自动分片调用 `children` 创建接口；
   - 标记损坏（缺结束标记、重复标记、倒序）时抛出 `DUAL_ZONE_INTEGRITY_ERROR` 且**零删除调用**；
   - `saveUserZone` 在 `expectedRevisionId` 不匹配时抛出 `FEISHU_DOC_CONFLICT`；
   - 飞书端文档返回 404 时自动重建并更新映射；
   - 429 限流重试与 401 清除 `tenant_access_token` 缓存后单次重试。
4. **`tests/unit/feishu/bitable.service.test.ts`**
   - `initBitableTables` 在空多维表格下自动创建两张标准表并返回 ID；
   - `initBitableTables` 在已有表缺少 `来源ID` 等字段时仅补齐缺失字段、绝不删改自定义字段；
   - `upsertPlan` 与 `upsertMilestone` 按结构化 JSON `filter` 查询 `来源ID`，验证重复写入触发 `PUT` 而非 `POST`（零重复脏数据）；
   - `GrowthMilestoneCategory` 与中文 `类别` 单选双向映射正确；日期列类型 `5` 与文本列类型 `1` 兼容。
5. **`tests/unit/pipeline/feishu-workspace-pipelines.test.ts`**
   - **`feishu` 模式 + `vaultPath: null`**：
     - `DailyPipeline.run` 成功生成日报、写入飞书云文档、写入 `summary_records`、且群机器人卡片自动附带 `docUrl`，**全程零 `VAULT_NOT_CONFIGURED`**；
     - `MonthlyPipeline.run` 成功拉取当月飞书日报（含 AI 区与手写区）+ 上月飞书月报 + Bitable 计划/里程碑，生成飞书月报并产出候选里程碑；
     - `MonthlyPipeline.adoptMilestone` 成功 Upsert 至飞书多维表格并更新 SQLite 状态为 `accepted`，全程无需本地 Vault；
   - **`hybrid` 模式容错**：
     - 模拟飞书 API 返回 500 / 429 / 网络断开，验证本地 `Daily/YYYY-MM-DD.md`、`Monthly/YYYY-MM.md`、`Growth/milestones.md` 均 100% 成功落盘且不被回滚，同时返回 `feishuSyncWarning`；
   - **`local` 模式回归**：现有行为与返回值 100% 保持一致。
6. **`tests/unit/ipc/feishu-workspace.ipc.test.ts`**
   - 校验全部 10 个 `feishuWorkspace:*` 通道注册与返回结构；
   - 校验非法 Token（含 `../`、空格、特殊字符）、`http://` baseUrl、超长 `userMarkdown`、非法 `storageMode` 均被拒绝返回 `INVALID_INPUT`。

### 11.2 交付验收命令
实现完成后必须全部通过：
- `npm run typecheck`
- `npm test`
- `npm run build`
- 核对 `git status`：无任何 `.yml`/`.yaml` 文件产生，无未声明的跨范围改动。
