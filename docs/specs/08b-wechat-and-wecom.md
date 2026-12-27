# Spec 08B：DailyPulse v1.2 第二阶段（微信记录三合一安全合规接入与企业微信集成）

> **对应阶段**：v1.2 第二阶段（任务 8B）  
> **前置依赖**：任务 8A（[08a-ccswitch-models-custom-data.md](./specs/08a-ccswitch-models-custom-data.md)）完成并通过审查  
> **目标分支**：`liujianghao_daily_pulse_v1`  
> **参考基线**：[03-local-collectors.md](./specs/03-local-collectors.md)、[04-external-connectors-ai-pipeline.md](./specs/04-external-connectors-ai-pipeline.md)

---

## 1. 阶段目标与非目标

### 1.1 核心目标
在 **100% 安全合规、零破解、零封号风险、跨 macOS & Windows 通用** 的前提下，打通微信与企业微信的工作记录采集与日报推送闭环：

1. **① 本地微信导出目录自动采集器（`WeChatCollector`，接入 `CollectorRegistry`）**
   - 自动扫描用户指定的本地微信导出文件夹，纯 TypeScript 零外部/零 DOM 依赖解析 `.txt` / `.md` / `.json` / `.csv` / `.html`（含 `.htm`）聊天记录导出文件；
   - 支持联系人/群聊白名单（`allowedChats`）与高优先级隐私忽略黑名单（`ignoredChats`）；
   - 内置手机号、18 位身份证号、银行卡号与 Token/凭据脱敏，并支持自定义 `redactPatterns`（复用 `AppTracker` 防 ReDoS 沙箱）；
   - 严格路径与资源边界：递归深度上限、单文件大小上限（默认 10 MiB）、单次扫描文件数上限、**严格跳过所有符号链接（symlink）防止路径逃逸**。

2. **② 软件内一键粘贴 / 拖入微信聊天记录（WeChat Quick Import）**
   - 在 SQLite 新增 **Schema v2 迁移表 `wechat_imports`**（独立按日存储、查看与删除，绝不混入或污染 `quick_notes`）；
   - 编写高鲁棒性微信复制文本解析器 `parseWeChatPastedText`：全面兼容微信电脑端「多选 → 复制 / 合并转发」常见格式（完整日期时间、仅时分、日期分隔行、多行拼接、`[图片]`/`[文件]`/`[链接]`/`[语音]`/`[视频]` 占位识别、自动按日期拆分或绑定到当前选定日期与群聊/会话名）；
   - 在落库前与送入 AI 前双重脱敏，并基于 `(import_date, content_sha256)` 防重复导入；
   - 提供 `wechat:previewImport`、`wechat:importPasted`、`wechat:listImports`、`wechat:deleteImport` 完整 IPC；
   - `WeChatCollector` 采集当日数据时自动聚合「本地导出目录记录」+「软件内粘贴/拖入记录」，无缝参与 `DailyPipeline` 日报总结与 `MonthlyPipeline` 月度成长大总结；
   - 在「今日概览（`DashboardPage`）」与「采集与追踪 → 本地采集 → 微信记录（`CollectorsPage`）」提供便捷粘贴/拖拽导入、导入前实时预览与已导入记录管理入口。

3. **③ 企业微信（WeCom）接入（群机器人推送 + 可选摘要 Webhook 采集）**
   - 新增外部连接器 `WeComCollector`（`id: 'wecom'`, `category: 'external'`）；
   - 群机器人完整 Webhook URL（含 `?key=...`）或 `key` **仅加密存储在 `SecretStore`**（`webhookSecretRef`，默认 `'wecom.webhookUrl'`），绝不明文写入 `app_settings` 或日志；
   - 全部网络请求复用 `http-safety.ts`（`safeFetchJson`、`allowHttp: false`、SSRF/内网拦截、`maxRedirects: 0`）；
   - 在 `DailyPipeline`（及可选 `MonthlyPipeline`）生成完成后，与飞书/Notion 一样作为**非致命外部推送**发送精美 Markdown 或纯文本摘要至企业微信群机器人，**严格按 UTF-8 字节数截断（Markdown <= 4096 字节、Text <= 2048 字节，绝不截断半个多字节字符）**，推送失败绝不回滚已写入的本地日报/月报；
   - 可选配置 `feedWebhookUrl` + `feedAuthSecretRef` 拉取企业微信待办/日程摘要参与采集；
   - 提供独立「保存并测试推送 / 连接」按钮与即时清晰结果反馈。

### 1.2 非目标与合规红线（Out of Scope）
- **严禁触碰微信客户端加密数据库**：绝不读取、解密、Hook、注入或扫描微信本地加密 DB（如 `EnMicroMsg.db`、`msg_*.db`、内存 Key 提取等），绝不模拟点击或自动化操控微信客户端 UI。
- 不解析微信私有二进制图片/语音/视频媒体文件，仅保留语义占位摘要（如 `[图片]`、`[文件]`、`[链接]`）。
- 不实现企业微信自建应用 OAuth 登录或后台回调公网服务器（保持纯本地桌面软件架构，无需公网域名）。
- 不创建任何 `.yml` / `.yaml` 文件，不执行 `git commit` / `git push`。

---

## 2. 允许修改的文件范围与工程红线

### 2.1 允许新增 / 修改的文件
- **共享类型、错误脱敏与默认常量**
  - `src/shared/types/wechat.ts`（新增：微信解析消息、粘贴/拖入导入请求与预览、已导入记录 `WeChatImportRecord` 与查询过滤类型）
  - `src/shared/types/collector.ts`（扩展 `CollectorId` 增加 `'wechat' | 'wecom'`；扩展 `ExternalPushResult['target']` 增加 `'wecom'`；新增 `WeChatCollectorConfig` 与 `WeComCollectorConfig`）
  - `src/shared/types/settings.ts`（`CollectorsConfig` 增加 `wechat` 与 `wecom`）
  - `src/shared/types/pipeline.ts`（`MonthlyPipelineResult` 可选增加 `externalPushResults?: ExternalPushResult[]`）
  - `src/shared/types/index.ts`（导出 `wechat.ts`）
  - `src/shared/errors.ts`（增强 `sanitizeSensitiveText`：增加企业微信 Webhook 查询参数 `key=` 脱敏、常见敏感凭据兜底）
  - `src/shared/constants/defaults.ts`（新增 `DEFAULT_WECHAT_CONFIG`、`DEFAULT_WECOM_CONFIG` 并挂载到 `DEFAULT_APP_SETTINGS['collectors.config']`）
  - `src/shared/ipc/channels.ts`、`src/shared/ipc/contract.ts`
- **主进程存储（Schema v2）**
  - `src/main/storage/migrations.ts`（新增 `version: 2`, `name: 'v2_wechat_imports'` 迁移，建表 `wechat_imports` 及索引）
  - `src/main/storage/repositories/wechat-imports.repo.ts`（新增：`WeChatImportsRepository`）
  - `src/main/storage/index.ts`（导出 `WeChatImportsRepository`）
- **主进程采集器与解析器**
  - `src/main/collectors/wechat/redactor.ts`（新增：内置 PII 脱敏 + 复用 `validPattern` 与 `node:vm` 有界超时的自定义正则脱敏引擎）
  - `src/main/collectors/wechat/parsers.ts`（新增：`parseWeChatPastedText` 及 `.txt`/`.md`/`.json`/`.csv`/`.html` 纯 TS 零依赖多格式解析器）
  - `src/main/collectors/wechat/index.ts`（新增：`WeChatCollector`，聚合本地导出目录 + `WeChatImportsRepository`）
  - `src/main/collectors/external/wecom.collector.ts`（新增：`WeComCollector` + `truncateUtf8Bytes` 严格字节截断工具）
  - `src/main/collectors/external/index.ts`（导出 `WeComCollector`）
- **主进程管道、IPC 与入口挂载**
  - `src/main/pipeline/context-builder.ts`（`COLLECTOR_LABELS` 新增 `wechat: '微信聊天记录'`、`wecom: '企业微信摘要'`）
  - `src/main/pipeline/daily.pipeline.ts`（集成 `wecomCollector` 非致命日报推送）
  - `src/main/pipeline/monthly.pipeline.ts`（可选集成 `wecomCollector` 非致命月报摘要推送，需注入 `settingsRepo` 与 `wecomCollector`）
  - `src/main/ipc/wechat.ipc.ts`（新增：`wechat:previewImport`、`wechat:importPasted`、`wechat:listImports`、`wechat:deleteImport`）
  - `src/main/ipc/collector.ipc.ts`（`sections` 新增 `wechat`、`wecom`；`validateCollectors` 增加 `wechat` 与 `wecom` 完整校验）
  - `src/main/ipc/index.ts`（挂载 `wechatImportsRepo` 依赖并注册 `registerWeChatIpcHandlers`）
  - `src/main/index.ts`（实例化 `WeChatImportsRepository`、`WeChatCollector`、`WeComCollector` 并注册至 `CollectorRegistry`、`DailyPipeline`、`MonthlyPipeline` 与 `registerIpcHandlers`）
- **Preload 与渲染进程 UI**
  - `src/preload/index.ts`（暴露 `window.dailyPulse.wechat`）
  - `src/renderer/components/WeChatImportModal.tsx` 或 `WeChatImportPanel.tsx`（新增：支持粘贴文本与文件拖拽、实时预览解析条数/日期分布、确认导入与已导入列表管理组件）
  - `src/renderer/pages/DashboardPage.tsx`（在「今日概览」提供「导入微信记录」快捷入口与当日已导入计数）
  - `src/renderer/pages/CollectorsPage.tsx`（本地采集增加「微信记录」卡片与快捷导入管理；外部连接器增加「企业微信」卡片与独立测试推送/连接按钮）
- **文档与测试**
  - `README.md`（补充微信三合一使用指引、合规说明与企业微信群机器人配置说明）
  - `tests/unit/storage/wechat-imports.repo.test.ts`（新增：Schema v2 迁移幂等性与 CRUD/去重测试）
  - `tests/unit/collectors/wechat-parsers.test.ts`（新增：粘贴文本 + `.txt`/`.md`/`.json`/`.csv`/`.html` + PII/自定义正则脱敏测试）
  - `tests/unit/collectors/wechat.collector.test.ts`（新增：导出目录扫描、symlink 防逃逸、白名单/黑名单优先级、大文件上限、导出+导入合并去重）
  - `tests/unit/collectors/wecom.collector.test.ts`（新增：`truncateUtf8Bytes` 边界、SecretStore URL/key 解析、SSRF 与 `maxRedirects: 0`、`errcode` 处理、可选 feed 采集）
  - `tests/unit/pipeline/daily-wecom-push.test.ts`（新增：企业微信推送失败绝不回滚本地日报测试）
  - `tests/unit/ipc/wechat.ipc.test.ts`（新增：IPC 参数校验与载荷上限测试）

### 2.2 严禁触碰的工程红线
- **合规零越界铁律**：严禁引入任何读取微信客户端加密 DB 或自动化控制微信窗口的代码与依赖。
- **零 DOM / 零原生依赖铁律**：HTML/CSV/JSON/TXT 解析全部使用纯 TypeScript 实现，严禁引入原生 C++ 模块或重型 DOM 库。
- **零明文 Webhook Key 铁律**：企业微信群机器人 URL/key 严禁出现在 `app_settings`、`collectors.config.wecom` 普通字段或任何日志/报错字符串中。
- **零路径逃逸与 ReDoS 铁律**：目录扫描必须用 `lstat` 跳过全部软链接；自定义正则必须经过 `validPattern` 校验并在有界超时沙箱内执行。
- **零推送阻塞落盘铁律**：企业微信推送失败绝不能导致 `DailyPipeline` / `MonthlyPipeline` 整体失败或回滚已写入的本地 Markdown 日报/月报。

---

## 3. 数据库 Schema v2 迁移设计

### 3.1 `src/main/storage/migrations.ts` 新增迁移 v2
在现有 `MIGRATIONS` 数组（当前仅含 `version: 1`）末尾追加：

```ts
{
  version: 2,
  name: 'v2_wechat_imports',
  statements: [
    `CREATE TABLE IF NOT EXISTS wechat_imports (
      id TEXT PRIMARY KEY,
      import_date TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK(source_type IN ('paste', 'file_drop')),
      source_name TEXT NOT NULL DEFAULT '',
      chat_name TEXT NOT NULL DEFAULT '未命名会话',
      message_count INTEGER NOT NULL DEFAULT 0,
      participants_json TEXT NOT NULL DEFAULT '[]',
      messages_json TEXT NOT NULL DEFAULT '[]',
      summary_preview TEXT NOT NULL DEFAULT '',
      content_sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );`,
    `CREATE INDEX IF NOT EXISTS idx_wechat_imports_date ON wechat_imports(import_date);`,
    `CREATE INDEX IF NOT EXISTS idx_wechat_imports_date_sha ON wechat_imports(import_date, content_sha256);`
  ]
}
```

- **升级兼容性**：`runMigrations` 通过 `schema_migrations` 表幂等执行；存量 v1 数据库打开时自动原子升级至 v2 并 `persist()`，绝不影响任何既有表数据。
- **数据安全**：写入 `messages_json` 与 `summary_preview` 的消息文本在入库前已完成 PII 与敏感凭据脱敏。

### 3.2 `WeChatImportsRepository`（`src/main/storage/repositories/wechat-imports.repo.ts`）
提供以下方法：
- `create(input: CreateWeChatImportInput): Promise<WeChatImportRecord>`（事务写入并 `db.persist()`）
- `findByDateAndHash(importDate: LocalDateString, sha256: string): WeChatImportRecord | null`（同日同内容去重）
- `listByDate(importDate: LocalDateString): WeChatImportRecord[]`（按 `created_at DESC` 排序）
- `list(filter?: ListWeChatImportsFilter): WeChatImportRecord[]`（支持 `date`、`fromDate`、`toDate`、`limit` 默认 100 最大 500）
- `getById(id: string): WeChatImportRecord | null`
- `delete(id: string): Promise<boolean>`（删除并 `db.persist()`）

---

## 4. 模块一设计：本地微信导出目录自动采集器（`WeChatCollector`）

### 4.1 配置类型与默认值

#### `src/shared/types/collector.ts`
```ts
export interface WeChatCollectorConfig {
  enabled: boolean;
  /** 本地微信导出目录列表（绝对路径，可配置多个） */
  exportDirs: string[];
  /** 联系人或群聊白名单（空数组 = 不过滤；大小写不敏感精确匹配会话名） */
  allowedChats: string[];
  /** 隐私忽略黑名单（优先级严格高于 allowedChats） */
  ignoredChats: string[];
  /** 是否启用内置 PII 脱敏（手机号 / 身份证 / 银行卡 / Token），默认 true */
  redactBuiltInPii: boolean;
  /** 用户自定义脱敏正则表达式列表（每条需通过 validPattern 校验，最多 30 条） */
  redactPatterns: string[];
  /** 每日汇总上限条数（默认 200，范围 10..1000） */
  maxItemsPerDay: number;
  /** 单文件最大读取字节数（默认 10 MiB = 10485760，范围 65536..52428800） */
  maxFileSizeBytes: number;
  /** 目录递归扫描最大深度（默认 3，范围 1..5） */
  maxScanDepth: number;
}
```

#### `src/shared/constants/defaults.ts`
```ts
export const DEFAULT_WECHAT_CONFIG: WeChatCollectorConfig = {
  enabled: false,
  exportDirs: [],
  allowedChats: [],
  ignoredChats: [],
  redactBuiltInPii: true,
  redactPatterns: [],
  maxItemsPerDay: 200,
  maxFileSizeBytes: 10 * 1024 * 1024,
  maxScanDepth: 3
};
```

### 4.2 多格式纯 TS 解析器（`src/main/collectors/wechat/parsers.ts`）

#### 统一解析结果类型（`src/shared/types/wechat.ts`）
```ts
export type WeChatMessageType =
  | 'text'
  | 'image'
  | 'file'
  | 'link'
  | 'voice'
  | 'video'
  | 'system'
  | 'other';

export interface ParsedWeChatMessage {
  chatName: string;
  sender: string;
  /** 本地日期 'YYYY-MM-DD' */
  localDate: string;
  /** 本地时间 'HH:mm' 或 'HH:mm:ss'（可选） */
  localTime?: string;
  /** 若可构造完整时间则附带 ISO-8601 */
  timestamp?: string;
  content: string;
  msgType: WeChatMessageType;
}

export interface WeChatParseOptions {
  /** 当消息行不含日期时用于回退的本地日期 'YYYY-MM-DD' */
  defaultDate: string;
  /** 默认群聊/会话名（若文本/文件内未声明） */
  defaultChatName?: string;
  /** 是否忽略文本内自带日期，强制归属到 defaultDate（粘贴导入场景可选） */
  forceDate?: boolean;
  /** 解析消息条数安全上限（默认 5000） */
  maxMessages?: number;
}

export interface WeChatParseOutput {
  messages: ParsedWeChatMessage[];
  detectedDates: string[];
  detectedChats: string[];
  warnings: string[];
}
```

#### 各格式解析规范（零外部库 / 零 DOM）
1. **文本与 Markdown（`.txt` / `.md` / `parseWeChatPastedText`）**：
   - 统一去除 UTF-8 BOM 并归一化 `\r\n` 为 `\n`；
   - 识别会话标题行：如 Markdown 一级标题 `# 产品研发群` 或微信合并转发首行 `「xxx的聊天记录」` / `—— xxx 的聊天记录 ——`；
   - 识别日期分隔行：如 `----- 2026-12-27 -----`、`2026年12月27日`、`==== 2026/12/27 ====`，更新当前上下文日期 `currentDate`；
   - 识别常见微信消息头（按优先级匹配）：
     - 格式 A（电脑端多选复制标准格式）：`^(.{1,64}?)\s+(\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?)\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*$`
     - 格式 B（日期在前）：`^\[?(\d{4}[-/]\d{1,2}[-/]\d{1,2})\s+(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+(.{1,64}?)(?:[:：]\s*(.*))?$`
     - 格式 C（仅时间，复用 `currentDate` 或 `defaultDate`）：`^(.{1,64}?)\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*$`
     - 格式 D（简洁冒号格式，如合并转发单行 `张三: 明天上午10点评审`）：当无法匹配时间头但符合 `sender: content` 模式时，提取 `sender` 与 `content` 并归属 `currentDate`；
   - 多行消息拼接：非消息头、非日期分隔的非空行自动拼接到上一条消息的 `content`（用 `\n` 连接，单条内容上限 2000 字符）；
   - 若整个文本完全不匹配任何微信格式（例如用户随手复制了一段纯文字备忘）：优雅降级为 1 条 `sender: '未知'`, `localDate: defaultDate` 的记录，并附带 `warnings` 提示「未识别到标准微信时间头，已按整段内容归档」；
   - 媒体占位识别：匹配 `[图片]` / `[动画表情]` → `'image'`、`[文件]` → `'file'`、`[链接]` / `[小程序]` → `'link'`、`[语音]` → `'voice'`、`[视频]` → `'video'`。

2. **JSON（`.json`）**：
   - 兼容顶层数组 `[...]` 与常见对象包装（`messages` / `records` / `data` / `list` / `chats`）；
   - 兼容主流导出工具字段名：
     - `sender`: `sender` | `senderName` | `nickName` | `NickName` | `from` | `user` | `author`
     - `chatName`: `chatName` | `roomName` | `sessionName` | `talkerName` | `talker` | `conversation` → 回退容器字段 → 文件名去后缀
     - `time`: `timestamp` | `createTime` | `CreateTime` | `strTime` | `StrTime` | `time` | `date`（自动识别 10 位秒级时间戳、13 位毫秒级时间戳、ISO 字符串、`YYYY-MM-DD HH:mm:ss`）
     - `content`: `content` | `StrContent` | `text` | `message` | `msg`
   - 解析失败时不抛出致命异常，跳过该文件并记录脱敏 warning。

3. **CSV（`.csv`）**：
   - 纯 TS 实现 RFC-4180 状态机解析器（支持双引号字段、`""` 转义、字段内换行、UTF-8 BOM）；
   - 自动按首行表头大小写无关映射列索引：
     - 时间列：`strtime` / `time` / `timestamp` / `createtime` / `date` / `时间` / `日期`
     - 发言人列：`nickname` / `sender` / `sendername` / `from` / `issender` / `发送人` / `发言人` / `昵称`
     - 内容列：`strcontent` / `content` / `message` / `msg` / `text` / `内容` / `消息`
     - 会话列：`talker` / `chatname` / `roomname` / `session` / `群聊` / `会话` / `联系人`
   - 若无表头匹配必要的内容列，跳过并记录 warning。

4. **HTML（`.html` / `.htm`）**：
   - 纯 TS 零 DOM 文本提取：
     - 提取 `<title>...</title>` 作为备选 `chatName`；
     - 剥离 `<script>...</script>`、`<style>...</style>`、`<head>...</head>`、`<svg>...</svg>`；
     - 将 `<br\s*/?>`、`</p>`、`</div>`、`</li>`、`</tr>`、`</h[1-6]>` 替换为 `\n`，`</td>` / `</th>` 替换为 ` `；
     - 去除剩余 `<...>` 标签并解码常见 HTML 实体（`&amp;`、`&lt;`、`&gt;`、`&quot;`、`&#39;`、`&apos;`、`&nbsp;` 及十进制/十六进制字符引用）；
     - 将归一化后的纯文本行送入 `parseWeChatPastedText` 完成消息提取。

### 4.3 隐私过滤与脱敏管线（`src/main/collectors/wechat/redactor.ts`）
- **会话过滤 `shouldIncludeChat(chatName, config)`**：
  - 规范化 `norm = chatName.trim().toLowerCase()`；
  - 若 `ignoredChats` 任一项（trim + lower）等于 `norm` → **直接排除（黑名单绝对优先）**；
  - 若 `allowedChats.length > 0` 且无任一项匹配 `norm` → 排除；
  - 否则保留。
- **敏感信息脱敏 `redactWeChatText(raw, config)`**：
  1. 先执行 `sanitizeSensitiveText(raw)`（复用 `src/shared/errors.ts`，自动脱敏 Bearer/Basic/API Key/Token/密码/URL 内嵌凭据）；
  2. 当 `config.redactBuiltInPii !== false` 时，依次脱敏：
     - 中国大陆手机号：`/(?<!\d)1[3-9]\d{9}(?!\d)/g` → `'[PHONE]'`
     - 18 位公民身份证号：`/(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g` → `'[ID_CARD]'`
     - 16–19 位银行卡号：`/(?<!\d)\d{16,19}(?!\d)/g` → `'[BANK_CARD]'`
  3. 遍历用户自定义 `config.redactPatterns`：每条先通过 `validPattern(pattern)`（复用 `src/main/collectors/app-tracker/sanitizer.ts`），并在独立的 `node:vm` 沙箱中以单条 30ms / 总预算 150ms 硬超时执行替换，彻底杜绝 ReDoS 攻击。

### 4.4 目录扫描安全边界与采集汇总（`src/main/collectors/wechat/index.ts`）
- **扫描护栏**：
  - 仅扫描 `config.exportDirs` 中已存在的绝对目录；
  - 递归使用 `fs.promises.lstat`：**遇任何符号链接（无论目录还是文件）一律跳过并计入统计**，彻底杜绝目录逃逸与循环软链；
  - 严格遵守 `depth <= config.maxScanDepth`（1..5）与单次总文件数上限 `MAX_FILES_PER_RUN = 500`；
  - 仅读取扩展名为 `.txt` / `.md` / `.json` / `.csv` / `.html` / `.htm` 的普通文件；
  - 单文件超过 `config.maxFileSizeBytes`（默认 10 MiB）时跳过该文件并追加 warning，绝不 OOM；
  - 每处理完一个目录/文件检查 `signal.throwIfAborted()`。
- **双源汇聚与去重**：
  - `WeChatCollector` 构造注入 `WeChatImportsRepository`；
  - `collect(range, config, signal)` 同时拉取：
    1. `wechatImportsRepo.listByDate(range.targetDate)` 中的软件内导入记录；
    2. `exportDirs` 扫描解析出 `localDate === range.targetDate` 的导出消息；
  - 统一执行 `shouldIncludeChat` 过滤与 `redactWeChatText` 脱敏，按 `(chatName, localTime ?? '', sender, content)` 的 SHA-256 去重；
  - 按 `chatName` 分组或保留按时间顺序的精选条目（总数受 `config.maxItemsPerDay` 控制）：
    - 推荐**按会话分组生成结构化 `CollectedItem`**（每个会话 1 条主项，若单会话消息很多则拆分为合理分段，总 `CollectedItem` 不超过 `maxItemsPerDay`），`category: 'wechat_chat'`，`projectOrContext: chatName`，`title: '微信会话：' + chatName + '（' + count + ' 条消息）'`，`summary` 包含参与者列表与关键消息摘录（受字符预算约束），`metrics: { messageCount, participantCount, fromExport, fromQuickImport }`；
    - `testConnection(config)`：校验已配置的 `exportDirs` 是否存在可读、统计可用文件数与近期手动导入条数，并给出清晰中文状态说明（即便未配置 `exportDirs`，只要启用了微信记录并准备使用软件内粘贴/拖入导入，也返回 `ok: true` 并提示「未配置导出目录，当前仅通过软件内粘贴/拖入采集」）。

---

## 5. 模块二设计：软件内一键粘贴 / 拖入微信聊天记录

### 5.1 共享类型与 IPC 契约

#### `src/shared/types/wechat.ts`
```ts
export type WeChatImportSourceType = 'paste' | 'file_drop';

export interface WeChatImportInput {
  rawText: string;
  sourceType: WeChatImportSourceType;
  /** 拖拽文件时的文件名（仅作展示与扩展名格式识别，绝不作为磁盘路径读取） */
  fileName?: string;
  /** 当消息缺少日期或 forceDate=true 时归属的目标日期 'YYYY-MM-DD' */
  defaultDate: string;
  /** 用户指定的会话/群聊名（可选） */
  chatName?: string;
  /** 若为 true，忽略文本内解析出的日期，全部绑定到 defaultDate（默认 false） */
  forceDate?: boolean;
}

export interface WeChatImportPreviewResult {
  totalMessages: number;
  dateDistribution: Record<string, number>;
  chats: string[];
  participants: string[];
  /** 脱敏后的前 20 条预览样本 */
  sampleMessages: ParsedWeChatMessage[];
  warnings: string[];
}

export interface WeChatImportRecord {
  id: string;
  importDate: string;
  sourceType: WeChatImportSourceType;
  sourceName: string;
  chatName: string;
  messageCount: number;
  participants: string[];
  messages: ParsedWeChatMessage[];
  summaryPreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface WeChatImportSaveResult {
  imports: WeChatImportRecord[];
  skippedDuplicates: number;
  totalMessages: number;
  warnings: string[];
}

export interface ListWeChatImportsFilter {
  date?: string;
  fromDate?: string;
  toDate?: string;
  limit?: number;
}
```

#### 新增 IPC 通道（`src/shared/ipc/channels.ts` & `contract.ts`）
- `WECHAT_PREVIEW_IMPORT: 'wechat:previewImport'` → `previewImport(input: WeChatImportInput): Promise<IpcResult<WeChatImportPreviewResult>>`
- `WECHAT_IMPORT_PASTED: 'wechat:importPasted'` → `importPasted(input: WeChatImportInput): Promise<IpcResult<WeChatImportSaveResult>>`
- `WECHAT_LIST_IMPORTS: 'wechat:listImports'` → `listImports(filter?: ListWeChatImportsFilter): Promise<IpcResult<WeChatImportRecord[]>>`
- `WECHAT_DELETE_IMPORT: 'wechat:deleteImport'` → `deleteImport(id: string): Promise<IpcResult<boolean>>`

### 5.2 `wechat.ipc.ts` 校验与处理流程
- **载荷上限保护**：
  - `sourceType === 'paste'`：`rawText` 字节上限 2 MiB；
  - `sourceType === 'file_drop'`：`rawText` 字节上限 10 MiB（与 `maxFileSizeBytes` 一致，渲染进程在 `sandbox: true` 下通过浏览器标准 `File.text()` 读取拖入文件内容后经 IPC 送入主进程，**无需也绝不传递渲染进程本地绝对路径**）；
  - 校验 `defaultDate` 为有效 `YYYY-MM-DD`、`fileName` 不含路径分隔符与 `\0` 且长度 `<= 255`、`chatName` 长度 `<= 128`；
  - 若 `sourceType === 'file_drop'`，仅允许 `.txt` / `.md` / `.json` / `.csv` / `.html` / `.htm` 后缀。
- **格式分发**：根据 `fileName` 后缀自动路由至 `.json` / `.csv` / `.html` / `.txt` 解析器（粘贴模式走 `parseWeChatPastedText`）。
- **脱敏与按日拆分入库**：
  - 读取当前 `collectors.config.wechat` 脱敏规则，对所有解析出的消息执行 `redactWeChatText`；
  - 按 `(localDate, chatName)` 分组（若 `forceDate === true` 则全部归入 `defaultDate`）；
  - 对每组计算规范化内容的 `contentSha256`，先查 `findByDateAndHash(date, sha256)`：命中则 `skippedDuplicates += 1` 跳过；未命中则调用 `wechatImportsRepo.create(...)` 落库；
  - **自动体验提示**：若用户尚未开启 `collectors.config.wechat.enabled`，导入依然成功保存，且前端提示「记录已保存；请在采集配置中启用『微信记录』以纳入每日 AI 日报汇总」（或提供一键开启按钮）。

### 5.3 前端交互设计
1. **可复用导入组件（`WeChatImportPanel.tsx`）**：
   - 支持双模式输入：文本粘贴框（支持直接 `Cmd/Ctrl+V` 粘贴微信复制文本）+ 文件拖拽/选择区（支持 `.txt`/`.md`/`.json`/`.csv`/`.html`）；
   - 顶部可编辑「目标日期（默认当日 `day`）」、「会话/群聊名称（选填，留空自动识别）」以及勾选框「强制全部归属到上述目标日期」；
   - 输入文本或拖入文件后自动防抖调用 `api.wechat.previewImport`（300ms），实时展示：**识别消息总数、日期分布徽章（如 `2026-12-27: 18 条`）、识别出的会话名与脱敏后前 5 条预览样本**；
   - 点击「确认导入」调用 `api.wechat.importPasted`，提示新增条数与跳过重复数并刷新列表；
   - 下方展示所选日期的「已导入微信记录」列表（显示会话名、来源类型徽章、消息数、时间、摘要预览与「展开详情 / 删除」按钮）。
2. **双入口挂载**：
   - **今日概览（`DashboardPage.tsx`）**：在顶部操作区或随手记区块旁提供「导入微信记录」快捷按钮（点击展开导入抽屉/面板），并显示今日已导入微信会话数；
   - **采集与追踪 → 本地采集（`CollectorsPage.tsx`）**：在「微信记录」`<Source title="微信记录" name="wechat" id="wechat">` 卡片中完整提供导出目录选择、白名单/黑名单、自定义脱敏规则、上限参数配置，并内嵌快捷粘贴/拖拽导入与历史管理区块。

---

## 6. 模块三设计：企业微信（WeCom）接入

### 6.1 配置类型与默认值

#### `src/shared/types/collector.ts`
```ts
export interface WeComCollectorConfig {
  enabled: boolean;
  /** 是否在日报生成后推送摘要到企业微信群机器人 */
  webhookPushEnabled: boolean;
  /** 可选：是否在月报生成后推送月度摘要到企业微信群机器人（默认 false） */
  pushMonthlyDigest: boolean;
  /** SecretStore 密钥引用名（默认 'wecom.webhookUrl'），存储完整 Webhook URL 或 key，绝不明文落盘 */
  webhookSecretRef: string;
  /** 推送消息格式：'markdown'（<= 4096 字节）或 'text'（<= 2048 字节） */
  pushFormat: 'markdown' | 'text';
  /** 可选：是否拉取企业微信待办/日程摘要 Webhook */
  feedEnabled: boolean;
  /** 可选：仅 https:// 且不含凭据的摘要拉取地址 */
  feedWebhookUrl?: string;
  /** 可选：摘要拉取认证头 SecretStore 键名（默认 'wecom.feedAuth'） */
  feedAuthSecretRef?: string;
  /** 请求超时毫秒数（默认 15000，范围 1000..60000） */
  timeoutMs: number;
}
```

#### `src/shared/constants/defaults.ts`
```ts
export const DEFAULT_WECOM_CONFIG: WeComCollectorConfig = {
  enabled: false,
  webhookPushEnabled: false,
  pushMonthlyDigest: false,
  webhookSecretRef: 'wecom.webhookUrl',
  pushFormat: 'markdown',
  feedEnabled: false,
  feedWebhookUrl: '',
  feedAuthSecretRef: 'wecom.feedAuth',
  timeoutMs: 15_000
};
```

### 6.2 企业微信凭据解析、SSRF 防护与脱敏（`src/main/collectors/external/wecom.collector.ts`）
- **Webhook URL 解析 `resolveWeComWebhookUrl(secretValue: string)`**：
  - 允许用户在密钥框保存以下任一格式：
    1. 完整 HTTPS Webhook URL：`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<uuid-or-token>`（或企业私有化部署 HTTPS 域名，但仍受公网 SSRF 校验保护）；
    2. 仅机器人 `key`（匹配 `/^[a-zA-Z0-9_-]{8,128}$/`）：自动拼装为 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${trimmed}`；
  - 校验协议必须为 `https:`，禁止 URL userinfo，且必须含非空 `key` 参数；
  - **脱敏增强（`src/shared/errors.ts`）**：在 `sanitizeSensitiveText` 中增加规则：
    ```ts
    .replace(/([?&](?:key|webhook_key)=)[^&\s"',;}\]]+/gi, '$1[REDACTED]')
    ```
    确保任何错误消息、超时日志或 IPC 返回中绝不泄漏企业微信机器人 `key`。
- **HTTP 请求安全参数**：
  - 全部通过 `safeFetchJson`（来自 `src/main/collectors/external/http-safety.ts`）发出：
    - `allowHttp: false`（强制 HTTPS）；
    - `allowPrivateNetwork: false`（完整 DNS Pinning + 阻断内网/回环/云元数据 IP）；
    - `maxRedirects: 0`（严禁重定向，防止 `key` 或 `Authorization` 头跨源泄漏）；
    - `maxBytes: 2 * 1024 * 1024`（推送响应） / `5 * 1024 * 1024`（Feed 拉取响应）；
    - `timeoutMs: config.timeoutMs`。

### 6.3 严格 UTF-8 字节截断与消息推送（`pushDigest`）
- **纯函数 `truncateUtf8Bytes(text: string, maxBytes: number, suffix?: string): string`**：
  - 企业微信群机器人硬性限制：`markdown.content` 最长 **4096 字节（UTF-8）**，`text.content` 最长 **2048 字节（UTF-8）**；
  - 若 `Buffer.byteLength(text, 'utf8') <= maxBytes`，原样返回；
  - 否则预留 `suffixBytes = Buffer.byteLength(suffix, 'utf8')`，按 Unicode 码点遍历 `for (const ch of text)` 累加 `Buffer.byteLength(ch, 'utf8')`，确保绝不切碎多字节中文或 Emoji 代理对，且最终 `Buffer.byteLength(result, 'utf8') <= maxBytes` 恒成立。
- **推送报文格式**：
  - `pushFormat === 'markdown'`：
    ```json
    {
      "msgtype": "markdown",
      "markdown": {
        "content": "<truncateUtf8Bytes(`### ${title}\n\n${markdownContent}`, 4096)>"
      }
    }
    ```
  - `pushFormat === 'text'`：先对 Markdown 做轻量去语法符号（去除标题 `#`、粗体 `**` 等，保留清晰换行与列表），再 `truncateUtf8Bytes(..., 2048)` 发送 `{ msgtype: 'text', text: { content } }`。
- **结果判定**：HTTP 2xx 且返回 JSON 中 `errcode === 0` 才判定为 `ok: true`；否则返回 `ok: false` 并携带脱敏后的 `errcode` / `errmsg`。

### 6.4 可选企业微信摘要拉取（`collect`）与连接测试（`testConnection`）
- **`collect(range, config, signal)`**：
  - 若 `config.feedEnabled === true` 且 `config.feedWebhookUrl?.trim()` 非空：
    - 读取可选 `feedAuthSecretRef`（若存在且不含 CRLF，若含空格如 `Bearer xxx` 直接作为 `Authorization` 头，否则自动拼 `Bearer ${token}`）；
    - `GET` 请求 `feedWebhookUrl`（可追加或由远端支持查询参数 `date=${range.targetDate}`？注意：仅当 URL 无 `date` 参数时可按需附加 `?date=YYYY-MM-DD`，或在解析响应时按日期字段过滤当日项）；
    - 兼容响应格式：顶层数组或 `{ items | todos | tasks | schedules | events | data: [...] }`，每条映射为 `CollectedItem`（`source: 'wecom'`, `category: 'task' | 'meeting' | 'message'`），经 `sanitizeSensitiveText` 清洗后返回；
  - 若 `config.feedEnabled === false`：直接返回 `status: 'success'`, `items: []`, `stats: { mode: 'push_only' }`（确保仅开启群机器人推送时，点击「采集今日数据」不会报错）。
- **`testConnection(config)`**：
  - 校验至少开启了 `webhookPushEnabled` 或 `feedEnabled` 之一（否则返回 `ok: false, message: '请先开启群机器人推送或待办摘要拉取'`）；
  - 若 `webhookPushEnabled` 开启：从 `SecretStore` 读取 `webhookSecretRef` 并发送一条轻量化测试消息（例如 `### DailyPulse 连接测试\n> 企业微信群机器人配置正常（${timestamp}）`），确认真实收到 `errcode === 0`；
  - 若 `feedEnabled` 开启：校验 `feedWebhookUrl` 发起受控探测请求确认返回 2xx 且为有效 JSON；
  - 返回汇总结果（含推送测试与拉取测试状态）。

### 6.5 与 `DailyPipeline` / `MonthlyPipeline` 非致命集成
- **`src/shared/types/collector.ts`**：`ExternalPushResult['target']` 扩展为 `'feishu' | 'notion' | 'wecom'`。
- **`DailyPipeline`**（`src/main/pipeline/daily.pipeline.ts`）：
  - `DailyPipelineDeps` 新增可选 `wecomCollector?: WeComCollector`；
  - 在 `vaultManager.writeAiZone` 与 `summaryRepo.upsert` **成功落盘之后**，当 `shouldPushExternal && wecomConfig?.enabled && wecomConfig?.webhookPushEnabled` 时：
    - 在独立 `try { ... } catch (error) { ... }` 中调用 `wecomCollector.pushDigest(`${targetDate} 每日总结`, generated.content, wecomConfig, options.signal)`；
    - 成功或失败均写入 `externalPushResults`，**绝不抛出异常、绝不回滚本地已生成的日报文件与数据库记录**。
- **`MonthlyPipeline`**（`src/main/pipeline/monthly.pipeline.ts`）：
  - `MonthlyPipelineDeps` 新增可选 `settingsRepo?: SettingsRepository` 与 `wecomCollector?: WeComCollector`；
  - 在月报写入与 `summaryRepo.upsert` 完成后，若 `wecomConfig?.enabled && wecomConfig?.webhookPushEnabled && wecomConfig?.pushMonthlyDigest`，同样以非致命 `try/catch` 推送 `${targetMonth} 月度成长大总结`，并将结果附于 `MonthlyPipelineResult.externalPushResults`。

### 6.6 `CollectorsPage.tsx` 外部连接器 UI 设计
在「采集与追踪 → 外部连接器」新增「企业微信（WeCom）」卡片（`<Source title="企业微信（WeCom）" name="wecom" id="wecom">`）：
- 群机器人推送区：
  - 开关「推送每日总结摘要至企业微信群」；
  - 开关「推送月度成长大总结摘要至企业微信群（可选）」；
  - `<Secret name="群机器人 Webhook URL 或 Key" id={c.webhookSecretRef || 'wecom.webhookUrl'} />`（附清晰说明：仅加密存于系统密钥库，可填完整 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...` 或仅填 `key`）；
  - 下拉选择推送格式：「Markdown（推荐，上限 4096 字节）」 / 「纯文本（上限 2048 字节）」；
- 可选摘要拉取区：
  - 开关「拉取企业微信待办 / 日程摘要 Webhook（可选）」；
  - `feedWebhookUrl` 输入框（HTTPS，不含凭据）+ `<Secret name="拉取认证头（可选）" id={c.feedAuthSecretRef || 'wecom.feedAuth'} />`；
  - 超时设置（毫秒）；
- 复用 `<Source>` 的「保存并测试连接」操作（测试时会向企业微信群发送真实测试消息并返回直观反馈）。

---

## 7. IPC 通道与校验规则汇总（任务 8B）

### 新增通道（`src/shared/ipc/channels.ts`）
```ts
// WeChat Quick Import (v1.2)
WECHAT_PREVIEW_IMPORT: 'wechat:previewImport',
WECHAT_IMPORT_PASTED: 'wechat:importPasted',
WECHAT_LIST_IMPORTS: 'wechat:listImports',
WECHAT_DELETE_IMPORT: 'wechat:deleteImport',
```

### `validateCollectors` 新增校验规则（`src/main/ipc/collector.ipc.ts`）
- **`wechat`**：
  - `exportDirs`：数组长度 `<= 50`，每项为非空绝对路径且不含 `\0`；
  - `allowedChats` / `ignoredChats`：数组长度 `<= 500`，每项为非空字符串 `<= 256` 字符；
  - `redactBuiltInPii`：布尔值；
  - `redactPatterns`：数组长度 `<= 30`，每项为非空字符串 `<= 256` 字符且必须通过 `validPattern(pattern)` 校验；
  - `maxItemsPerDay`：整数 `10..1000`；
  - `maxFileSizeBytes`：整数 `65_536..52_428_800`（64 KiB .. 50 MiB）；
  - `maxScanDepth`：整数 `1..5`。
- **`wecom`**：
  - `webhookPushEnabled` / `pushMonthlyDigest` / `feedEnabled`：布尔值；
  - `webhookSecretRef` / `feedAuthSecretRef`：匹配 `SECRET_REF_RE`；
  - `pushFormat`：仅限 `'markdown' | 'text'`；
  - `feedWebhookUrl`：空串或有效 `https://` URL 且不含 userinfo；
  - `timeoutMs`：整数 `1_000..60_000`。

---

## 8. 验收标准与测试清单

### 8.1 单元测试与集成测试矩阵
1. **`tests/unit/storage/wechat-imports.repo.test.ts`**
   - 验证从 Schema v1 数据库打开自动升级至 Schema v2（`schema_migrations` 记录 `version = 2`）且重复执行幂等；
   - 验证 `create` / `listByDate` / `list(range)` / `findByDateAndHash` / `delete` 全流程及持久化。
2. **`tests/unit/collectors/wechat-parsers.test.ts`**
   - 覆盖微信电脑端多选复制格式（完整日期时间、仅时分、日期分隔行、多行消息拼接、`[图片]`/`[文件]`/`[链接]` 占位、纯文本降级）；
   - 覆盖 `.json`（数组 + 对象包裹 + 多种时间戳）、`.csv`（含引号/逗号/内嵌换行/UTF-8 BOM）、`.html`（含 `<script>`/`<style>`/实体解码/零 DOM）；
   - 覆盖 PII 脱敏（手机号、18 位身份证、银行卡、Token）与自定义正则防 ReDoS 超时保护。
3. **`tests/unit/collectors/wechat.collector.test.ts`**
   - 验证导出目录多文件递归扫描与日期过滤；
   - 验证符号链接文件与符号链接目录被严格跳过（防路径逃逸）；
   - 验证超过 `maxFileSizeBytes` 文件跳过并产 warning；
   - 验证 `ignoredChats` 黑名单优先级严格高于 `allowedChats` 白名单；
   - 验证「导出目录记录 + `wechat_imports` 软件内导入记录」合并去重并输出结构化 `CollectedItem`。
4. **`tests/unit/collectors/wecom.collector.test.ts`**
   - 验证 `truncateUtf8Bytes` 对纯 ASCII、纯中文（3 字节/字）、Emoji（4 字节代理对）在 4096 / 2048 字节上限处严格不超限且绝不产出非法孤立代理字符（U+FFFD）；
   - 验证完整 URL 与裸 `key` 两种密钥输入解析；
   - 验证内网地址/HTTP URL 被 SSRF 防护拦截、HTTP 302 重定向因 `maxRedirects: 0` 被拦截；
   - 验证报错信息与日志中 `?key=...` 被彻底脱敏为 `?key=[REDACTED]`；
   - 验证 `errcode === 0` 成功、非 0 失败；验证可选 `feedEnabled` 拉取与 `push_only` 静默成功模式。
5. **`tests/unit/pipeline/daily-wecom-push.test.ts`**
   - 验证 `DailyPipeline` 集成 `WeChatCollector`（产出写入上下文并生成日报）与 `WeComCollector` 推送；
   - 验证企业微信推送网络异常或 `errcode !== 0` 时，本地 `Daily/YYYY-MM-DD.md` 与 `summary_records` 完整落盘不受影响，`externalPushResults` 忠实记录失败原因。
6. **`tests/unit/ipc/wechat.ipc.test.ts` & `collector.ipc` 测试**
   - 验证 `wechat:previewImport` 不写库、`wechat:importPasted` 写库且二次导入同内容自动去重、超大小限制拒绝；
   - 验证 `validateCollectors` 对 `wechat` 与 `wecom` 非法输入（如 ReDoS 正则、`http://` feed URL、相对导出路径）全部拒绝。

### 8.2 工程构建与回归验证命令
- `npm run typecheck` 通过（0 错误）；
- `npm run test` 全量通过（含既有 v1.0 / v1.1 / 8A 测试零回归）；
- `npm run build` 通过；
- 确认仓库无任何新增 `.yml` / `.yaml` 文件。
