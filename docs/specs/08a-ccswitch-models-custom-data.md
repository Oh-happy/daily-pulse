# Spec 08A：DailyPulse v1.2 第一阶段（CC-Switch 原生接入、多模型配置档案、自定义应用数据目录与 macOS Ad-Hoc 签名封口）

> **对应阶段**：v1.2 第一阶段（任务 8A）  
> **前置依赖**：阶段 1–7（`docs/specs/01`–`07`）全部完成并通过审查  
> **目标分支**：`liujianghao_daily_pulse_v1`  
> **配套文档**：[08b-wechat-and-wecom.md](./specs/08b-wechat-and-wecom.md)（任务 8B）  
> **参考基线**：[07-v1.1-cross-platform-ux.md](./specs/07-v1.1-cross-platform-ux.md)

---

## 1. 阶段目标与非目标

### 1.1 核心目标
本阶段聚焦 **AI 接入体验、模型管理效率、应用数据存储自由度与 macOS 本地打包可用性** 四大日常痛点：

1. **原生接入 `cc-switch`（只读、零原生依赖、零明文泄漏）**
   - 在 AI 总结引擎中新增 `cc_switch` Provider 模式，与 `magpie`、`api`、`cli` 并列且支持互为主/备兜底；
   - 复用内置 `sql.js`（WASM SQLite）**严格只读**读取 `~/.cc-switch/cc-switch.db`（支持自定义目录或文件路径），绝不写入、不锁库、不修改 `cc-switch.db`；
   - 运行时仅在主进程内存中解析目标 Provider 的协议（`anthropic` / `openai` / `gemini`）、`baseUrl`、本地代理与鉴权凭据发起请求，**严禁将 `cc-switch.db` 中的任何明文 API Key / Token 回传渲染进程或写入 DailyPulse 的 `app_settings`**；
   - 支持「一键探测 CC-Switch」「选择 Provider 与模型」「测试连接」以及「一键导入到自定义模型档案（密钥在主进程直接加密写入 `SecretStore`，前端不接触明文）」；
   - 在 `AiSessionsCollector` 中新增可选的 `ccSwitchUsageEnabled` 开关，只读读取 `usage_daily_rollups` 当日各模型调用次数、Token 与成本，缺表或无库时优雅降级不报错。

2. **多模型配置档案（Model Profiles）**
   - 在 `ai.config` 中扩展 `profiles?: AiModelProfile[]`、`activeProfileId?: string | null`、`fallbackProfileId?: string | null`，**100% 向后兼容**既有 `activeProvider`、`magpie`、`api`、`cli`、`fallback` 字段，老配置自动平滑升级不丢失；
   - 在 `SettingsPage.tsx`「AI 引擎」页提供可视化多档案管理（新建 / 编辑 / 复制 / 删除 / 测试连接 / 一键设为「主总结引擎」或「备用兜底引擎」/ 一键从 CC-Switch 导入），大幅降低日常切换模型的摩擦。

3. **应用自身数据自定义保存位置（Custom App Data Directory）**
   - 支持「应用数据目录」与「Markdown 知识库（Vault）目录」**分别自定义，且明确允许设为同一个目录**；
   - 系统默认 `userData` 下维护轻量引导指针 `storage-location.json`；默认模式下继续使用 `<defaultUserData>/dailypulse.sqlite`（无缝兼容既有安装）；自定义模式下将业务数据库隔离存放在 `<customDataDir>/.dailypulse-data/dailypulse.sqlite`，Electron 自身缓存仍保留在系统 `userData`，绝不污染用户 Vault 或云同步文件夹；
   - 在 `VaultGitSyncService` 的 `.gitignore` 规则中强制加入 `.dailypulse-data/` 与 `*.sqlite*`，防止本机 SQLite 二进制被推送到 Git 仓库引发冲突；
   - 提供安全迁移（`migrate`：同步落盘 → 拷贝临时文件 → 校验大小/SHA-256/`sql.js` 完整性打开 → 原子 rename → 原文件留 `.bak` → 写指针 → 提示重启）、目录切换（`switch`）、恢复默认（`reset`）与一键重启（`relaunchApp`）；
   - 冒烟隔离门禁（`--user-data-dir` / `DAILYPULSE_USER_DATA_DIR`）优先级严格高于 `storage-location.json`，确保冒烟测试绝不触碰用户真实自定义目录。

4. **macOS 无商业证书打包 Ad-Hoc 签名封口**
   - 增加 `scripts/after-pack-mac.mjs` 并在 `package.json` `"build"` 中配置 `"afterPack": "scripts/after-pack-mac.mjs"`，在无商业证书打包时自动对 `.app` 执行 `codesign --force --deep --sign -` 并校验签名完整性，彻底解决 `code has no resources but signature indicates they must be present` 问题，同时保留 `README.md` 中的 `xattr -cr` 传输指引。

### 1.2 非目标（Out of Scope）
- 不修改或写入 `~/.cc-switch/cc-switch.db`，不充当 CC-Switch 配置编辑器。
- 不修改 DailyPulse SQLite 表结构（本阶段沿用 Schema v1；Schema v2 `wechat_imports` 留给任务 8B）。
- 不实现热重载数据库迁移（变更应用数据目录后统一引导用户点击「立即重启生效」，避免内存库与磁盘路径分裂）。
- 不同步系统级硬件绑定密钥（macOS Keychain / Windows DPAPI）；换机使用同步目录时明确提示用户在新设备重新保存 API Key / Token。
- 不创建任何 `.yml` / `.yaml` 文件，不执行 `git commit` / `git push`。

---

## 2. 允许修改的文件范围与工程红线

### 2.1 允许新增 / 修改的文件
- **共享类型与常量**
  - `src/shared/types/ai.ts`（扩展 `AiProviderKind`、`AiRouting`；新增 `CcSwitch*` 探测/摘要/导入类型与 `AiModelProfile*` 类型）
  - `src/shared/types/settings.ts`（扩展 `AiConfig`、`AiFallbackConfig`、`fallbackProblem`；新增 `normalizeAiConfig` / 档案辅助函数）
  - `src/shared/types/collector.ts`（扩展 `AiSessionsCollectorConfig`：`ccSwitchUsageEnabled`、`ccSwitchDbPath`）
  - `src/shared/types/system.ts`（扩展 `SystemInfo`；新增 `DataLocationInfo`、`ChangeDataLocationInput`、`ChangeDataLocationResult`、`ResetDataLocationOptions`）
  - `src/shared/types/common.ts`（新增 `DATA_LOCATION_*` 错误码）
  - `src/shared/constants/defaults.ts`（补充 `ai.config.ccSwitch`、`ai.config.profiles`、`collectors.config.aiSessions.ccSwitchUsageEnabled` 默认值）
  - `src/shared/ipc/channels.ts`、`src/shared/ipc/contract.ts`
- **主进程核心实现**
  - `src/main/storage/database.ts`（导出 `loadSqlJs()` 复用单实例 WASM 加载器；导出 `verifySqliteFileIntegrity()` 只读校验工具）
  - `src/main/storage/data-location.ts`（新增：引导指针 `storage-location.json` 读写、启动路径解析、`migrate` / `switch` / `reset` 实现与并发锁）
  - `src/main/storage/index.ts`（导出 `data-location.ts` 模块）
  - `src/main/ai/cc-switch.reader.ts`（新增：`cc-switch.db` 只读 WASM 解析器、`providers` / `proxy_config` / `usage_daily_rollups` 读取与纯 TS TOML 提取器）
  - `src/main/ai/cc-switch.provider.ts`（新增：`CcSwitchProvider`，仅主进程内存提凭据、复用 HTTP 安全请求与脱敏）
  - `src/main/ai/api.provider.ts`（复用/导出通用协议调用与 `authHeaderMode` 支持，确保 `anthropic` 同时兼容 `x-api-key` 与 `Authorization: Bearer`）
  - `src/main/ai/router.ts`（支持 `cc_switch` Provider、多模型档案 `profiles` + `activeProfileId` + `fallbackProfileId` 路由与兼容老配置、档案级测试/拉取模型/一键从 CC-Switch 导入）
  - `src/main/ai/index.ts`（导出 `CcSwitchReader`、`CcSwitchProvider`）
  - `src/main/collectors/ai-sessions/cc-switch-usage.source.ts`（新增：`usage_daily_rollups` 当日用量采集源）
  - `src/main/collectors/ai-sessions/index.ts`（接入 `ccSwitchUsageEnabled`）
  - `src/main/markdown/git-sync.ts`（`ignores` 强制加入 `.dailypulse-data/` 与 `*.sqlite*`）
  - `src/main/ipc/ai.ipc.ts`（新增 `ai:detectCcSwitch`、`ai:importCcSwitchProfile`、`ai:testProfile`、`ai:listProfileModels`；扩展 `VALID_PROVIDERS` 包含 `cc_switch`）
  - `src/main/ipc/settings.ipc.ts`（扩展 `validateAiConfig` 支持 `ccSwitch`、`profiles`、`activeProfileId`、`fallbackProfileId`；支持无引用密钥清理校验）
  - `src/main/ipc/collector.ipc.ts`（扩展 `validateCollectors` 支持 `aiSessions.ccSwitchUsageEnabled` 与 `aiSessions.ccSwitchDbPath`）
  - `src/main/ipc/system.ipc.ts`（扩展 `resolveAllowedOpenPath` 放行 `activeDataDir`；新增 `system:getDataLocation`、`system:selectDataLocation`、`system:changeDataLocation`、`system:resetDataLocation`、`system:relaunchApp`）
  - `src/main/ipc/index.ts`（挂载 `dataLocationManager` 依赖）
  - `src/main/index.ts`（启动阶段按「冒烟/环境变量覆盖 > `storage-location.json` > 默认 `userData`」解析 `activeDataDir` 与 `databasePath`；传递 `dataLocationManager` 至 IPC）
  - `src/main/pipeline/daily.pipeline.ts`、`src/main/pipeline/monthly.pipeline.ts`、`src/main/storage/repositories/summary.repo.ts`（透出 `primaryProfileId` / `profileIdUsed` / `profileNameUsed` 等可选档案路由元信息）
- **Preload 与渲染进程 UI**
  - `src/preload/index.ts`（暴露新增 `ai.*` 与 `system.*` 方法）
  - `src/renderer/components/ui.tsx`（补充新错误码中文文案）
  - `src/renderer/pages/SettingsPage.tsx`（AI 引擎页重构升级为「多模型配置档案管理 + CC-Switch 探测/选择/一键导入 + 主备兜底」；知识库与桌面页新增「应用数据保存位置」卡片）
  - `src/renderer/pages/CollectorsPage.tsx`（AI 助手会话卡片增加「读取 CC-Switch 每日用量统计」开关与可选路径配置）
- **打包、文档与测试**
  - `scripts/after-pack-mac.mjs`（新增：macOS 无商业证书打包 ad-hoc 签名与验签钩子）
  - `package.json`（`"build"` 增加 `"afterPack": "scripts/after-pack-mac.mjs"`）
  - `README.md`（补充 CC-Switch 接入、多模型档案、自定义应用数据目录、macOS ad-hoc 签名与微信传输 `xattr -cr` 说明）
  - `tests/unit/ai/cc-switch.reader.test.ts`（新增）
  - `tests/unit/ai/cc-switch.provider.test.ts`（新增）
  - `tests/unit/ai/router.test.ts`（扩展：多档案路由、`cc_switch` 主备兜底与老配置兼容）
  - `tests/unit/storage/data-location.test.ts`（新增：指针解析、冒烟覆盖优先、`migrate` / `switch` / `reset`、同目录 Vault 共存与损坏恢复）
  - `tests/unit/collectors/ai-sessions-ccswitch.test.ts`（新增：`usage_daily_rollups` 采集与优雅降级）
  - `tests/unit/markdown/git-sync.test.ts`（扩展：校验 `.gitignore` 自动包含 `.dailypulse-data/` 与 `*.sqlite*`）
  - `tests/unit/ipc/`（扩展：`settings.ipc`、`system.ipc`、`ai.ipc` 校验单测）

### 2.2 严禁触碰的工程红线
- **零 YAML 铁律**：严禁新建或修改任何 `.yml` / `.yaml` 文件。
- **零明文密钥越界铁律**：`cc-switch.db` 中提取的 `ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`、`apiKey` 等任何密钥，严禁通过 IPC 返回给渲染进程、严禁写入 `app_settings`、严禁输出到日志或错误堆栈。
- **零写 `cc-switch.db` 铁律**：严禁对 `cc-switch.db` 执行任何写入、删除、`PRAGMA journal_mode` 修改或原位打开写锁操作；一律通过 `fs.promises.readFile` 读入内存缓冲区并交由 `sql.js` 只读查询，查询完毕在 `finally` 中 `close()`。
- **零静默付费切换铁律**：`fallback.enabled` 默认恒为 `false`；未显式开启时绝不触发备用档案或备用引擎。
- **零冒烟污染铁律**：当检测到 `--user-data-dir`、`DAILYPULSE_USER_DATA_DIR` 或 `--smoke-test` 时，强制忽略系统默认 `userData` 下的 `storage-location.json`，且冒烟模式拒绝执行 `system:relaunchApp`。

---

## 3. 模块一设计：CC-Switch 原生只读接入

### 3.1 `cc-switch.db` 实测 Schema 基线
已对本机 `~/.cc-switch/cc-switch.db` 进行只读核查，三张核心表真实结构如下（必须严格以真实列名与主键为准）：

1. **`providers` 表**（复合主键 `PRIMARY KEY (id, app_type)`）
   - 关键列：`id TEXT`, `app_type TEXT`, `name TEXT`, `settings_config TEXT` (JSON), `website_url TEXT`, `category TEXT`, `sort_index INTEGER`, `is_current BOOLEAN`, `in_failover_queue BOOLEAN`, `provider_type TEXT`
   - 实测 `app_type` 取值：`claude`, `codex`, `gemini`, `dsh`, `agy`, `claude-desktop`, `grokbuild`（代码应对未来新增 `app_type` 做宽容解析，而非写死白名单崩溃）。
   - **重要约束**：必须以 `(appType, providerId)` 复合键唯一标识一个 CC-Switch Provider，绝不能仅用 `providerId`。

2. **`proxy_config` 表**（主键 `app_type TEXT PRIMARY KEY`）
   - 关键列：`app_type`, `proxy_enabled INTEGER`, `listen_address TEXT`（默认 `'127.0.0.1'`）, `listen_port INTEGER`（默认 `15721`）, `enabled INTEGER`, `live_takeover_active INTEGER`
   - 判定某 `app_type` 本地代理是否启用：`Boolean(row && (Number(row.enabled) === 1 || Number(row.proxy_enabled) === 1))`。

3. **`usage_daily_rollups` 表**（复合主键 `(date, app_type, provider_id, model, request_model, pricing_model)`）
   - 关键列：`date TEXT` (`YYYY-MM-DD`), `app_type TEXT`, `provider_id TEXT`, `model TEXT`, `request_count INTEGER`, `success_count INTEGER`, `input_tokens INTEGER`, `output_tokens INTEGER`, `cache_read_tokens INTEGER`, `cache_creation_tokens INTEGER`, `total_cost_usd TEXT`（字符串存储，解析时使用 `Number(...)` 并校验 `Number.isFinite`）
   - 按日查询必须 `GROUP BY app_type, provider_id, model` 对 `request_count`、`success_count`、`*_tokens` 与 `CAST(total_cost_usd AS REAL)` 汇总，避免同一模型因 `request_model`/`pricing_model` 细分而产生重复条目。

### 3.2 路径解析与只读 WASM 加载（`src/main/ai/cc-switch.reader.ts`）

- **默认路径**：`path.join(os.homedir(), '.cc-switch', 'cc-switch.db')`（跨 macOS / Windows 通用）。
- **自定义路径解析 `resolveCcSwitchDbPath(customPath?: string)`**：
  - `customPath` 为空时返回默认路径；
  - 非空时须为绝对路径且不含 `\0`；若指向已存在目录，则自动拼接 `path.join(resolved, 'cc-switch.db')`；否则按文件路经处理；
  - 读取前执行 `fs.promises.stat(dbPath)`：
    - 必须为普通文件（`stat.isFile()`）；
    - 文件大小硬上限 **`100 * 1024 * 1024`（100 MiB）**，防止超大异常文件导致 WASM 内存溢出。
- **只读加载生命周期**：
  - 从 `src/main/storage/database.ts` 导出 `loadSqlJs()` 共享缓存的 `SqlJsStatic` 实例；
  - `const buf = await fs.promises.readFile(dbPath);`
  - `const db = new SQL.Database(new Uint8Array(buf));`
  - 先查询 `SELECT name FROM sqlite_master WHERE type = 'table'` 探测存在的表，缺表时按空集降级；
  - `try { ... } finally { db.close(); }` 确保每次读取结束后立即释放 WASM 堆内存。

### 3.3 协议识别、模型提取与凭据解析规则

定义两套严格隔离的数据结构：

#### IPC 安全摘要类型（`src/shared/types/ai.ts`，允许传给渲染进程）
```ts
export type CcSwitchProtocol = 'anthropic' | 'openai' | 'gemini';

export interface CcSwitchProviderSummary {
  providerId: string;
  appType: string;
  name: string;
  protocol: CcSwitchProtocol;
  /** 仅展示脱敏后的协议 + 域名/路径前缀，绝不含 userinfo、query 密钥或 Token */
  baseUrlPreview: string;
  hasCredential: boolean;
  isCurrent: boolean;
  inFailoverQueue: boolean;
  sortIndex: number | null;
  defaultModel: string;
  models: string[];
  proxyEnabled: boolean;
  proxyUrl?: string;
  supported: boolean;
  unsupportedReason?: string;
}

export interface CcSwitchDetectResult {
  available: boolean;
  dbPath: string;
  isCustomPath: boolean;
  providers: CcSwitchProviderSummary[];
  hasUsageTable: boolean;
  error?: string;
}

export interface CcSwitchProviderConfig {
  /** 可选自定义 ~/.cc-switch 目录或 cc-switch.db 路径，留空走跨平台默认路径 */
  dbPath?: string;
  /** 复合键之一：如 'claude' | 'codex' | 'gemini' | 'dsh' */
  appType: string;
  /** 复合键之二：providers.id */
  providerId: string;
  /** 选定模型 ID；留空时使用该 Provider 默认模型 */
  model: string;
  /** 当 proxy_config 开启时，是否通过本地代理转发（默认 false，直连上游 baseUrl） */
  useLocalProxy?: boolean;
}
```

#### 主进程私有凭据类型（仅存于 `cc-switch.reader.ts` / `cc-switch.provider.ts`，严禁导出到 IPC）
```ts
export interface ResolvedCcSwitchRuntime {
  summary: CcSwitchProviderSummary;
  protocol: CcSwitchProtocol;
  baseUrl: string;
  apiKey: string;
  authHeaderMode: 'x-api-key' | 'bearer' | 'x-goog-api-key';
  defaultModel: string;
}
```

#### 各 `app_type` 解析规范
解析 `settings_config`（JSON，解析失败时标记 `supported: false, unsupportedReason: 'settings_config JSON 解析失败'`）：

| `app_type` | 协议推断 | `baseUrl` 提取优先级 | 鉴权密钥提取优先级 | 认证头模式 | 候选模型提取 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `claude` / `claude-desktop` | `'anthropic'` | `env.ANTHROPIC_BASE_URL` → 默认 `https://api.anthropic.com` | `env.ANTHROPIC_AUTH_TOKEN` 或 `env.ANTHROPIC_API_KEY`（优先 `ANTHROPIC_API_KEY` 若存在则 `x-api-key`，仅 `ANTHROPIC_AUTH_TOKEN` 则 `bearer`） | `'x-api-key'` / `'bearer'` | 去重收集 `env.ANTHROPIC_MODEL`、`env.ANTHROPIC_DEFAULT_SONNET_MODEL`、`env.ANTHROPIC_DEFAULT_OPUS_MODEL`、`env.ANTHROPIC_DEFAULT_HAIKU_MODEL`、`env.ANTHROPIC_SMALL_FAST_MODEL`、`settings_config.model` |
| `codex` | `'openai'` | 解析 `settings_config.config`（TOML）：若指定 `model_provider = "<key>"` 则优先取 `[model_providers.<key>]` 节内 `base_url`，否则取顶层 `base_url` 或首个 `model_providers.*` 的 `base_url` → 默认 `https://api.openai.com` | `auth.OPENAI_API_KEY` → `env.OPENAI_API_KEY` | `'bearer'` | 去重收集 TOML 顶层 `model` + `modelCatalog` 中的模型 ID（兼容数组与对象键） |
| `gemini` | `'gemini'` | `env.GOOGLE_GEMINI_BASE_URL` → 默认 `https://generativelanguage.googleapis.com` | `env.GEMINI_API_KEY` | `'x-goog-api-key'` | `env.GEMINI_MODEL` |
| `dsh` / `agy` / `grokbuild` / 其他 | 检查 `settings_config.api`（含 `anthropic` → `'anthropic'`；含 `gemini` → `'gemini'`；否则 `'openai'`） | `baseURL` → `baseUrl` → `options.baseURL` → `options.baseUrl` → `env.OPENAI_BASE_URL` | `apiKey` → `options.apiKey` → `auth.OPENAI_API_KEY` → `env[apiKeyEnv]`（**严禁读取宿主 `process.env` 任意变量**） | 对应协议默认 | `models`（数组项字符串/`id` 或对象键）+ `model` |

- **纯 TS 轻量 TOML 提取器**：针对 `codex` 的 `settings_config.config` 字符串，按行剥离 `#` 注释、识别 `[section]` 节头与 `key = "value"` / `key = 'value'`，零额外依赖。
- **URL 与本地代理安全校验**：
  - 提取到的 `baseUrl` 必须为有效 `http:` 或 `https:` URL 且不含 `username`/`password`；
  - 若 `config.useLocalProxy === true` 且对应 `app_type` 的 `proxy_config` 已启用，校验 `listen_address` 为合法回环地址（`127.0.0.1`、`localhost`、`::1`）且 `listen_port` 为 `1..65535` 整数，构造 `http://${host}:${port}` 覆盖请求基址；否则报错或回退并记录脱敏原因；
  - `baseUrlPreview` 仅保留 `${url.origin}${url.pathname.replace(/\/+$/, '')}`，彻底剥离 query string 与凭据。

### 3.4 `CcSwitchProvider` 实现（`src/main/ai/cc-switch.provider.ts`）
- `detect(dbPath?: string): Promise<CcSwitchDetectResult>`：返回所有 Provider 的 IPC 安全摘要列表（按 `isCurrent DESC, sortIndex ASC, appType ASC, name ASC` 排序）。
- `listModels(config: CcSwitchProviderConfig, signal?: AbortSignal): Promise<AiModelOption[]>`：
  - 先合并 `cc-switch.db` 中该 Provider 静态声明的 `models`；
  - 若 Provider 有效且支持远程 `/models` 接口，可尝试拉取远程模型并与静态列表去重合并（远程失败时优雅回退到静态列表，不抛错阻塞选择）。
- `generate(request: AiGenerateRequest, config: CcSwitchProviderConfig): Promise<AiGenerateResponse>`：
  - 每次调用时现读内存凭据（不跨会话长期缓存明文密钥）；
  - 复用 `ApiProvider` 的协议适配逻辑（`openai` / `anthropic` / `gemini`），支持 `authHeaderMode: 'bearer' | 'x-api-key' | 'x-goog-api-key'`，全程强制 `redirect: 'error'`、10 MiB 响应上限、`combineSignals(180_000, request.signal)` 与全链路脱敏；
  - 返回 `provider: 'cc_switch'`，真实 `model` 与 `usage`。
- `testConnection(config: CcSwitchProviderConfig, signal?: AbortSignal): Promise<AiProviderTestResult>`：
  - 校验数据库可读、Provider 存在且 `supported === true`、`hasCredential === true`；
  - 发起轻量化探测请求（优先拉取模型接口；对不支持 `/models` 的中转站回退执行最小 `maxTokens: 16` 探活或返回明确诊断），返回 `provider: 'cc_switch'`。

### 3.5 一键导入 CC-Switch 到自定义模型档案（零明文暴露）
- **IPC 通道**：`AI_IMPORT_CC_SWITCH_PROFILE: 'ai:importCcSwitchProfile'`
- **请求体 `ImportCcSwitchProfileInput`**：
  ```ts
  export interface ImportCcSwitchProfileInput {
    dbPath?: string;
    appType: string;
    providerId: string;
    /** 可选档案名称，留空默认 `${summary.name} (${summary.appType})` */
    profileName?: string;
    /** 可选默认模型，留空取 summary.defaultModel */
    model?: string;
    /** 是否在主进程直接把密钥加密写入 SecretStore（默认 true） */
    importSecretToStore?: boolean;
  }

  export interface ImportCcSwitchProfileResult {
    profile: AiModelProfile;
    secretSaved: boolean;
    warning?: string;
  }
  ```
- **执行流程（全在主进程闭环）**：
  1. 校验参数并通过 `CcSwitchReader` 在主进程内存读取 `ResolvedCcSwitchRuntime`；
  2. 生成新档案 ID `profileId = 'ccs-' + crypto.randomUUID().slice(0, 8)` 与独立 `secretRef = 'ai.profile.' + profileId`；
  3. 构造 `provider: 'api'` 类型的 `AiModelProfile`（映射 `vendor = runtime.protocol`, `baseUrl = runtime.baseUrl`, `model = input.model?.trim() || runtime.defaultModel`, `secretRef`, `authHeaderMode = runtime.authHeaderMode`）；
  4. 若 `importSecretToStore !== false` 且 `runtime.apiKey` 非空，主进程直接调用 `secretStore.setSecret(secretRef, runtime.apiKey)`；若 `safeStorage` 不可用则抛出 `SAFE_STORAGE_UNAVAILABLE` 或在未存密钥时返回 `secretSaved: false` 与明确警告；
  5. 将新档案追加写入 `ai.config.profiles` 并持久化（校验总数 `<= 50`），**仅返回不含任何明文密钥的 `ImportCcSwitchProfileResult`**。

### 3.6 `AiSessionsCollector` 扩展：CC-Switch 当日用量统计
- **配置扩展**（`src/shared/types/collector.ts`）：
  ```ts
  export interface AiSessionsCollectorConfig {
    // ... 既有字段保持不变 ...
    /** 可选：是否只读采集 ~/.cc-switch/cc-switch.db 的 usage_daily_rollups 当日用量，默认 false */
    ccSwitchUsageEnabled?: boolean;
    /** 可选：自定义 cc-switch.db 或 .cc-switch 目录路径，留空使用默认路径 */
    ccSwitchDbPath?: string;
  }
  ```
  `DEFAULT_AI_SESSIONS_CONFIG` 增加 `ccSwitchUsageEnabled: false`。
- **采集逻辑**（`src/main/collectors/ai-sessions/cc-switch-usage.source.ts`）：
  - 当 `config.ccSwitchUsageEnabled === true` 时：
    - 只读打开 `cc-switch.db`；若文件不存在或不含 `usage_daily_rollups` 表，返回空数组并追加温和提示（不置 `failed`）；
    - 按 `date = range.targetDate` 执行聚合 SQL：
      ```sql
      SELECT
        u.app_type,
        u.provider_id,
        COALESCE(p.name, u.provider_id) AS provider_name,
        u.model,
        SUM(u.request_count) AS request_count,
        SUM(u.success_count) AS success_count,
        SUM(u.input_tokens) AS input_tokens,
        SUM(u.output_tokens) AS output_tokens,
        SUM(u.cache_read_tokens) AS cache_read_tokens,
        SUM(u.cache_creation_tokens) AS cache_creation_tokens,
        SUM(CAST(u.total_cost_usd AS REAL)) AS total_cost_usd
      FROM usage_daily_rollups u
      LEFT JOIN providers p ON p.id = u.provider_id AND p.app_type = u.app_type
      WHERE u.date = ?
      GROUP BY u.app_type, u.provider_id, u.model
      ORDER BY total_cost_usd DESC, request_count DESC
      ```
    - 为每条聚合记录构造 `CollectedItem`：
      - `id`: `'ccswitch:' + range.targetDate + ':' + row.app_type + ':' + row.provider_id + ':' + row.model`
      - `source`: `'ai_sessions'`
      - `category`: `'ai_usage'`
      - `title`: `CC-Switch 用量：${row.model}（${row.provider_name}）`
      - `summary`: `调用 ${row.request_count} 次（成功 ${row.success_count}），输入 ${inputTokens} / 输出 ${outputTokens} Tokens，预估成本 $${cost.toFixed(4)}`
      - `projectOrContext`: `cc-switch/${row.app_type}`
      - `metrics`: `{ appType, providerId, model, requests, successes, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, cost }`
    - 在 `AiSessionsCollector` 的 `stats` 中写入 `ccSwitchRequests`、`ccSwitchInputTokens`、`ccSwitchOutputTokens`、`ccSwitchCost`（字符串保留 4 位小数），并将模型名并入 `stats.models`；若 Magpie 未产出 `stats.cost` 则可回填 `stats.cost`，避免与 Magpie 成本双重叠加。

---

## 4. 模块二设计：多模型配置档案（Model Profiles）

### 4.1 类型定义与向后兼容契约

#### `src/shared/types/ai.ts` 扩展
```ts
export type AiProviderKind = 'magpie' | 'cc_switch' | 'api' | 'cli';

export interface AiRouting {
  fallbackUsed?: boolean;
  fallbackReason?: string;
  primaryProvider?: AiProviderKind;
  primaryModel?: string;
  providerUsed?: AiProviderKind;
  modelUsed?: string;
  /** v1.2 新增：档案级可观测性字段 */
  primaryProfileId?: string;
  primaryProfileName?: string;
  profileIdUsed?: string;
  profileNameUsed?: string;
}
```

#### `src/shared/types/settings.ts` 扩展
```ts
export interface ApiProviderConfig {
  vendor: 'openai' | 'anthropic' | 'gemini' | 'ollama';
  baseUrl: string;
  model: string;
  secretRef: string;
  /** 可选认证头模式（默认随 vendor 推导；从 CC-Switch Claude AUTH_TOKEN 导入时为 'bearer'） */
  authHeaderMode?: 'x-api-key' | 'bearer' | 'x-goog-api-key';
}

export type AiModelProfile =
  | {
      id: string;
      name: string;
      provider: 'magpie';
      magpie: AiConfig['magpie'];
      createdAt?: string;
      updatedAt?: string;
    }
  | {
      id: string;
      name: string;
      provider: 'cc_switch';
      ccSwitch: CcSwitchProviderConfig;
      createdAt?: string;
      updatedAt?: string;
    }
  | {
      id: string;
      name: string;
      provider: 'api';
      api: ApiProviderConfig;
      createdAt?: string;
      updatedAt?: string;
    }
  | {
      id: string;
      name: string;
      provider: 'cli';
      cli: AiConfig['cli'];
      createdAt?: string;
      updatedAt?: string;
    };

export interface AiFallbackConfig {
  enabled: boolean;
  mode: AiFallbackMode;
  magpieModel: string;
  provider: AiProviderKind;
  providerModelOverride?: string;
}

export interface AiConfig {
  activeProvider: AiProviderKind;
  magpie: {
    gatewayUrlOverride?: string;
    selectedModel: string;
    gatewaySecretRef?: string;
  };
  ccSwitch?: CcSwitchProviderConfig;
  api: ApiProviderConfig;
  cli: {
    tool: 'claude' | 'codex';
    binaryPath?: string;
    extraArgs?: string[];
    timeoutMs: number;
  };
  fallback?: AiFallbackConfig;
  /** v1.2 多模型配置档案（完全可选，老配置平滑升级） */
  profiles?: AiModelProfile[];
  /** 当前启用的主模型档案 ID（优先于 activeProvider） */
  activeProfileId?: string | null;
  /** 备用兜底模型档案 ID（当 fallback.enabled === true 时优先于传统 fallback 目标） */
  fallbackProfileId?: string | null;
}
```

### 4.2 老配置平滑升级与同步策略
- 提供纯函数 `ensureAiProfiles(config: AiConfig)`（在 `src/shared/types/settings.ts`）：
  - 若 `config.profiles` 未定义或为空数组：自动基于老字段生成最多 3 个默认迁移档案（`legacy-magpie`、`legacy-api`、`legacy-cli`，以及若已配置 `ccSwitch.providerId` 则生成 `legacy-cc-switch`），将 `activeProfileId` 指向对应 `config.activeProvider` 的迁移档案，**且沿用原有 `secretRef`（如 `ai.apiKey`），确保已保存的 API Key 零丢失**；
  - 若老配置 `fallback.enabled === true` 且 `fallback.mode === 'provider'`，自动将 `fallbackProfileId` 对应到该备用 Provider 的迁移档案；若 `fallback.mode === 'magpie_model'` 且 `magpieModel` 非空，可继续保留传统 `magpie_model` 兜底行为或生成一个备用 Magpie 档案；
  - 保存 `ai.config` 时，同步将当前 `activeProfile` 的 `provider` 和对应子配置回写到顶层 `activeProvider` 与 `magpie` / `ccSwitch` / `api` / `cli`，保证所有旧版调用路径与测试脚本 100% 兼容。

### 4.3 `AiRouter` 路由与主备兜底升级（`src/main/ai/router.ts`）
- **主目标解析 `resolvePrimaryTarget(config: AiConfig)`**：
  1. 若 `config.activeProfileId` 命中 `config.profiles` 中某档案 `p`，直接使用 `p`（记录 `primaryProfileId = p.id`、`primaryProfileName = p.name`、`primaryProvider = p.provider`）；
  2. 否则沿用既有逻辑 `config.activeProvider` + 对应顶层配置。
- **备用目标解析 `resolveFallbackExecution(config: AiConfig, primaryModel: string)`**：
  1. 若 `config.fallback?.enabled !== true`，返回 `null`（**严格维持默认关闭红线**）；
  2. 若 `config.fallbackProfileId` 命中 `config.profiles` 中某档案 `fp` 且 `fp.id !== config.activeProfileId`，返回档案级兜底目标 `fp`；
  3. 否则回退既有 `resolveFallbackTarget(config, primaryModel)`（已扩展支持 `cc_switch` Provider）。
- **单次重试与异常分类**：
  - 延续既有 `shouldTriggerFallback(error, request.signal)`：外部 `AbortSignal` 主动取消、`SSRF_BLOCKED`、`INVALID_INPUT`、`RESPONSE_TOO_LARGE` 绝不兜底；超时、网络错误、HTTP 429/5xx、`AI_PROVIDER_UNAVAILABLE`、`AI_GENERATION_FAILED` 至多自动切换重试 1 次；
  - `AiGenerateResponse`、`DailyPipelineResult`、`MonthlyPipelineResult`、`summary_records.source_stats_json.aiRouting` 均透出 `primaryProfileId`、`primaryProfileName`、`profileIdUsed`、`profileNameUsed`。
- **档案级操作方法**：
  - `testProfile(profileId: string, signal?: AbortSignal): Promise<AiProviderTestResult>`
  - `listProfileModels(profileId: string, signal?: AbortSignal): Promise<AiModelOption[]>`
  - `detectCcSwitch(dbPath?: string): Promise<CcSwitchDetectResult>`
  - `importCcSwitchProfile(input: ImportCcSwitchProfileInput): Promise<ImportCcSwitchProfileResult>`

### 4.4 `validateAiConfig` 严格校验（`src/main/ipc/settings.ipc.ts`）
- 顶层白名单扩展为 `['activeProvider', 'magpie', 'ccSwitch', 'api', 'cli', 'fallback', 'profiles', 'activeProfileId', 'fallbackProfileId']`；
- `profiles`：须为数组，长度 `<= 50`，`id` 匹配 `/^[a-zA-Z0-9._-]{1,64}$/` 且无重复，`name` trim 后 `1..80` 字符；每条档案仅允许对应其 `provider` 的子配置对象并复用相同严格校验（URL 禁止内嵌凭据、`secretRef` 正则校验、`cli.binaryPath` 白名单、`ccSwitch.dbPath` 绝对路径无 `\0`、`ccSwitch.appType`/`providerId` 长度 `<= 128`）；
- `activeProfileId`：为 `null`/`undefined` 或必须存在于 `profiles` 中；
- `fallbackProfileId`：为 `null`/`undefined` 或必须存在于 `profiles` 中；当 `fallback.enabled === true` 且设置了 `fallbackProfileId` 时，`fallbackProfileId` 不得等于 `activeProfileId`；
- **档案删除与密钥清理**：在删除某 `api` 档案时，前端可调用 `settings.deleteSecret(secretRef)` 清理孤立密钥，但**必须先检查该 `secretRef` 未被其他剩余档案或顶层 `ai.config.api.secretRef` 引用**，防止误删共享密钥。

### 4.5 前端 UI 设计（`src/renderer/pages/SettingsPage.tsx`「AI 引擎」）
1. **顶部状态条**：直观展示当前「主总结引擎档案」与「备用兜底引擎档案」（未开启时明确标示「未开启自动兜底」）。
2. **模型配置档案列表区**：
   - 以紧凑卡片列表展示全部 `AiModelProfile`，标注 Provider 徽章（`Magpie` / `CC-Switch` / `API` / `CLI`）、模型名、当前角色标签（「主引擎」「备用兜底」）；
   - 每个档案提供操作按钮：**设为默认主引擎**、**设为备用兜底**、**编辑**、**复制**、**测试连接**、**删除**（最后一个档案或当前主引擎删除前给出明确确认/防呆提示）；
   - 顶部提供「＋ 新建模型档案」与「⚡ 从 CC-Switch 导入」两个快捷按钮。
3. **档案编辑表单区**（选中编辑或新建时展开）：
   - 通用项：档案名称（如「主力 DeepSeek」「备用 Luna」「公司 CC-Switch」）、引擎类型（`Magpie` / `CC-Switch` / `通用 LLM API` / `本机 CLI`）；
   - 当选择 `CC-Switch` 时：
     - 可选自定义路径输入框 + 「选择文件/目录」按钮 + 「探测 CC-Switch」按钮；
     - 探测后以下拉/列表展示全部 Provider（显示 `name`、`appType`、`protocol`、`isCurrent` 标记、`baseUrlPreview`、是否有凭据、是否开启本地代理）；
     - 选中 Provider 后自动填充候选模型下拉（允许手工输入任意模型 ID）；
     - 若对应 `appType` 已开启本地代理，显示「优先走 CC-Switch 本地代理 (`proxyUrl`)」可选开关；
     - 提供「测试连接」与「一键转为独立 API 档案（加密导入密钥到本机密钥库）」按钮。
   - 当选择 `API` / `Magpie` / `CLI` 时：沿用既有清晰表单体验，每个新建 `API` 档案自动分配独立 `secretRef = 'ai.profile.' + profileId`，避免多套 API 档案互相覆盖密钥。
4. **主备自动兜底开关区**：
   - 保留「主引擎失败时自动切换备用模型（默认关闭）」开关与清晰说明；
   - 开启后可直接从档案列表下拉选择「备用兜底档案」（过滤掉当前主档案），也兼容老用户 `Magpie` 同网关备用模型 ID。

---

## 5. 模块三设计：应用自身数据自定义保存位置（Custom App Data Directory）

### 5.1 目录架构与防污染设计

```text
系统默认 userData 目录（如 ~/Library/Application Support/DailyPulse 或 %APPDATA%/DailyPulse）
├── storage-location.json        # 轻量引导指针（仅记录 customDataDir 与 updatedAt）
├── Cache/ GPUCache/ ...         # Electron Chromium 自身运行缓存（始终留在默认 userData，绝不污染自定义目录）
└── dailypulse.sqlite            # 仅当 customDataDir === null 时生效（100% 兼容既有版本）

当用户配置 customDataDir（允许与 Markdown Vault 完全相同！）时：
<customDataDir>/
├── Daily/ Monthly/ Plans/ Growth/   # 若与 Vault 重合，Markdown 知识库结构正常共存
├── .gitignore                       # Vault Git 同步自动强制写入 .dailypulse-data/ 与 *.sqlite*
└── .dailypulse-data/                # 应用业务数据隔离目录（VaultWatcher 仅监听 4 个子目录，互不干扰）
    └── dailypulse.sqlite            # 实际生效的 DailyPulse SQLite 数据库
```

#### 引导指针文件格式（`storage-location.json`）
```json
{
  "version": 1,
  "customDataDir": "/Users/alice/Documents/DailyPulseSync",
  "updatedAt": "2026-12-27T11:30:00.000Z"
}
```
- 写入必须使用原子落盘（同目录 `.tmp` + `fs.renameSync` / `fs.promises.rename`）。

### 5.2 启动解析优先级与冒烟门禁（`src/main/storage/data-location.ts` & `src/main/index.ts`）

启动时在 `app.whenReady()` 前记录 `defaultUserDataDir = path.resolve(app.getPath('userData'))`，按以下严格优先级确定 `activeDataDir` 与 `databasePath`：

1. **优先级 1（最高）：`overrideUserDataDir`（`--user-data-dir=<dir>` 或 `DAILYPULSE_USER_DATA_DIR`）或 `isSmokeTest`**
   - 完全跳过 `storage-location.json`；
   - `activeDataDir = overrideUserDataDir`；
   - `databasePath = path.join(overrideUserDataDir, 'dailypulse.sqlite')`；
   - `overriddenByEnvOrFlag = true`。
2. **优先级 2：有效的 `storage-location.json`（`customDataDir` 非空）**
   - 校验 `customDataDir` 为合法绝对路径、非文件系统根目录、非 `.app` 等可执行包后缀、不指向自身 `.dailypulse-data` 子目录；
   - 尝试 `fs.mkdirSync(path.join(customDataDir, '.dailypulse-data'), { recursive: true })` 并验证可写（`fs.accessSync(..., fs.constants.W_OK)`）；
   - 成功则：`activeDataDir = path.resolve(customDataDir)`，`databasePath = path.join(activeDataDir, '.dailypulse-data', 'dailypulse.sqlite')`；
   - **故障容错**：若自定义目录暂不可访问（如外接硬盘未挂载）或 `storage-location.json` JSON 损坏，**不崩溃启动**：自动回退到默认 `defaultUserDataDir/dailypulse.sqlite`，并在 `DataLocationInfo.warning` 中记录清晰中文警告供 UI 提示用户处理。
3. **优先级 3（默认）：`customDataDir === null` 或指针文件不存在**
   - `activeDataDir = defaultUserDataDir`；
   - `databasePath = path.join(defaultUserDataDir, 'dailypulse.sqlite')`。

### 5.3 安全迁移 / 切换 / 重置与重启流程

#### 共享类型（`src/shared/types/system.ts`）
```ts
export interface SystemInfo {
  appName: string;
  appVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  electronVersion: string;
  nodeVersion: string;
  userDataPath: string;
  databasePath: string;
  /** v1.2 新增 */
  activeDataDir: string;
  isCustomDataDir: boolean;
  isPackaged: boolean;
}

export interface DataLocationInfo {
  defaultUserDataDir: string;
  customDataDir: string | null;
  activeDataDir: string;
  activeDatabasePath: string;
  pendingCustomDataDir: string | null;
  requiresRestart: boolean;
  isSameAsVault: boolean;
  overriddenByEnvOrFlag: boolean;
  pointerFilePath: string;
  warning?: string;
}

export interface ChangeDataLocationInput {
  targetDir: string;
  mode: 'migrate' | 'switch';
  /** 仅 migrate 模式：当目标目录已存在 dailypulse.sqlite 时是否先备份并覆盖（默认 false） */
  overwriteExisting?: boolean;
}

export interface ChangeDataLocationResult {
  ok: boolean;
  mode: 'migrate' | 'switch';
  requiresRestart: boolean;
  activeDatabasePath: string;
  nextDatabasePath: string;
  backupPath?: string;
  existingDatabaseFound?: boolean;
  bytesCopied?: number;
  sha256?: string;
  message: string;
}

export interface ResetDataLocationOptions {
  /** 是否把当前自定义目录的数据库迁移回系统默认目录（默认 false，仅切回默认指针） */
  migrateBack?: boolean;
  overwriteExisting?: boolean;
}
```

#### 错误码补充（`src/shared/types/common.ts`）
- `DATA_LOCATION_INVALID`: 目标路径非法、不可写或为受限目录
- `DATA_LOCATION_TARGET_EXISTS`: `migrate` 模式下目标位置已存在数据库且未确认覆盖
- `DATA_LOCATION_BUSY`: 数据目录迁移/切换正在进行中
- `DATA_LOCATION_VERIFY_FAILED`: 拷贝后校验大小/SHA-256 或 SQLite 完整性失败

#### `migrate` 模式步骤（严格原子与零丢失）
1. 加内存操作锁 `inFlight`（并发请求抛出 `DATA_LOCATION_BUSY`）；若 `overriddenByEnvOrFlag === true`，拒绝变更并提示当前处于环境变量/命令行覆写模式；
2. 校验 `targetDir` 合法性（绝对路径、无 `\0`、非系统根目录、非 `.app`/`.bundle` 等包后缀、不位于现有 `.dailypulse-data` 内部、可创建且可写），解析 `nextDbPath = path.join(path.resolve(targetDir), '.dailypulse-data', 'dailypulse.sqlite')`；若与当前 `activeDatabasePath` 规范化路径相同则直接返回错误；
3. 调用 `database.persistSync()` 将内存 SQLite 最新快照同步落盘至 `activeDatabasePath`；
4. 读取 `activeDatabasePath` 字节内容，计算 `srcSize` 与 `srcSha256`；
5. 检查 `nextDbPath` 是否已存在：
   - 若存在且 `overwriteExisting !== true`：抛出 `DATA_LOCATION_TARGET_EXISTS`（前端可提示用户选择「直接切换使用已有数据（`switch`）」或「备份并覆盖」）；
   - 若存在且 `overwriteExisting === true`：先将既有 `nextDbPath` 拷贝备份为 `dailypulse.sqlite.<timestamp>.bak`；
6. 写入临时文件 `tmpPath = ${nextDbPath}.${process.pid}.${Date.now()}.tmp`；
7. **三重完整性校验**：
   - `stat.size === srcSize`；
   - `sha256(tmpPath) === srcSha256`；
   - 调用 `verifySqliteFileIntegrity(tmpPath)`：用 `sql.js` 只读加载并执行 `PRAGMA integrity_check`（结果必须为 `'ok'`）与 `SELECT COUNT(*) FROM schema_migrations`（确保可读有效表结构）；
   - 任意校验失败则清理 `tmpPath` 并抛出 `DATA_LOCATION_VERIFY_FAILED`，绝不修改指针文件；
8. 原子 `fs.promises.rename(tmpPath, nextDbPath)`；
9. 在原目录创建留底备份 `backupPath = ${activeDatabasePath}.migrated-${timestamp}.bak`（保留原文件同时留下明确迁移快照，防极端丢失）；
10. 原子更新 `storage-location.json`（`{ version: 1, customDataDir: path.resolve(targetDir), updatedAt }`），记录进程内 `pendingCustomDataDir` 与 `requiresRestart = true`；
11. 若当前 Vault 启用了 Git 同步且 `targetDir` 与 Vault 存在包含/重合关系，确保目标 `.gitignore` 已写入 `.dailypulse-data/` 与 `*.sqlite*`。

#### `switch` 模式步骤
1. 校验 `targetDir` 合法性并先 `database.persistSync()`；
2. 若目标 `nextDbPath` 已存在：先通过 `verifySqliteFileIntegrity(nextDbPath)` 校验其为合法未损坏的 SQLite 数据库（校验失败则拒绝切换并报错，保护用户不切进损坏库）；若不存在，则创建空 `.dailypulse-data/` 目录（重启后自动初始化全新数据库）；
3. 原子写入 `storage-location.json`，返回 `existingDatabaseFound` 与 `requiresRestart: true`。

#### `reset` 与 `relaunchApp`
- `system:resetDataLocation(options?)`：若 `options?.migrateBack === true`，按与 `migrate` 同等三重校验将当前库迁移回 `<defaultUserDataDir>/dailypulse.sqlite` 后把指针置为 `customDataDir: null`；否则直接原子写入 `customDataDir: null` 并返回 `requiresRestart: true`。
- `system:relaunchApp()`：
  - 冒烟模式拒绝执行并抛出 `INVALID_INPUT`；
  - 执行 `cleanupResources()`（注：若 `requiresRestart === true`，注意不要覆盖新迁移目标——因为当前进程 `database` 句柄仍绑定在旧路径，安全落盘旧路径后退出即可）→ `app.relaunch()` → `app.exit(0)`。

### 5.4 `system:openPath` 白名单与 Vault Git 同步 `.gitignore` 联动
- **`src/main/ipc/system.ipc.ts`**：
  - `resolveAllowedOpenPath(targetPath, { vaultPath, userDataPath, activeDataDir })` 将 `activeDataDir` 纳入 `realAllowedRoots`；仍严格坚持仅放行目录或 `.md` 文件、拦截可执行包目录与越界软链接。
- **`src/main/markdown/git-sync.ts`**：
  - `ignores` 常量强制追加：
    ```ts
    '.dailypulse-data/',
    '*.sqlite*'
    ```
  - 因 `ensureIgnore(cwd)` 在每次 `prepare()` 与初次拉取后都会检查并补齐缺失行，老仓库也会自动安全补全这两条忽略规则，绝不会把 `dailypulse.sqlite` 推上 Git！
- **`VaultWatcher` 不变性确认**：`src/main/markdown/watcher.ts` 仅监听 `Daily/`、`Monthly/`、`Plans/`、`Growth/` 四个子目录下的 `.md` 文件，因此 `<vaultPath>/.dailypulse-data/dailypulse.sqlite` 的任何写入均不会触发多余的文件变更事件。

### 5.5 前端 UI 设计（`SettingsPage.tsx`「知识库与桌面」）
新增「应用数据保存位置」卡片，位于「Markdown 知识库」卡片下方：
- 显示：当前生效目录（标记「系统默认」或「自定义目录」，若与 Vault 目录相同显示友好徽章「与知识库同目录 · 已自动隔离至 `.dailypulse-data/`」）、当前数据库路径；
- 若存在 `warning`（如上次自定义目录挂载不可用已回退）或 `requiresRestart === true`（变更待生效），显示醒目提示条与「立即重启应用生效」主按钮；
- 操作按钮：
  - **迁移到新目录**（`selectDataLocation` → `changeDataLocation({ targetDir, mode: 'migrate' })`；若目标已存在库，二次确认引导选择「直接切换到已有数据」或「备份后覆盖」）；
  - **切换到已有目录**（适用于换机接管云同步/移动硬盘目录，`mode: 'switch'`）；
  - **恢复系统默认位置**（`resetDataLocation`）；
  - **打开数据目录**（调用 `system:openPath(activeDataDir)`）；
- **硬件绑定密钥提示（常驻说明）**：
  > 提示：API Key 与 Token 通过系统级安全存储（macOS 钥匙串 / Windows DPAPI）加密保存，与当前设备硬件/用户绑定。更换电脑或在新设备接入已有数据目录时，历史配置与随手记会完整保留，仅需在新设备重新保存一次各 API Key / Token。

---

## 6. 模块四设计：macOS 打包 Ad-Hoc 签名封口

### 6.1 `scripts/after-pack-mac.mjs` 设计
在 `package.json` 的 `"build"` 字段中增加：
```json
"afterPack": "scripts/after-pack-mac.mjs"
```

钩子执行逻辑：
1. 仅当 `context.electronPlatformName === 'darwin'` 且 `process.platform === 'darwin'` 时执行，非 macOS 平台（如 Windows 或交叉构建 Windows）直接 `return`；
2. 检测是否已配置正式 Apple 商业签名凭据：若 `process.env.CSC_IDENTITY_AUTO_DISCOVERY !== 'false'` 且存在 `process.env.CSC_LINK` 或 `process.env.CSC_NAME`，跳过 ad-hoc 覆盖，以免破坏正式开发者签名；
3. 定位产物路径：`const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);` 并校验目录存在；
4. 使用 `execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' })`（严禁 `shell: true`）补全整个 `.app` 与嵌套 Frameworks/Helpers 的 ad-hoc 签名封口；
5. 立即执行 `execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' })` 验签，确保不再出现 `code has no resources but signature indicates they must be present`。

### 6.2 `README.md` 文档更新要点
- 说明 macOS 无商业证书打包已自动集成 `scripts/after-pack-mac.mjs` 执行 ad-hoc 签名封口与严校验；
- 保留并清晰突出通过微信 / AirDrop / 浏览器传输 `.dmg` 或 `.app` 后首次打开时的 Quarantine 解除命令：
  ```bash
  xattr -cr /Applications/DailyPulse.app
  ```
- 补充 CC-Switch 接入、多模型档案管理与自定义应用数据目录（含与 Vault 共用同目录的隔离策略和换机重填密钥提示）的简明使用说明。

---

## 7. IPC 通道与契约汇总（任务 8A）

### 新增通道（`src/shared/ipc/channels.ts`）
```ts
// AI Engine (v1.2)
AI_DETECT_CC_SWITCH: 'ai:detectCcSwitch',
AI_IMPORT_CC_SWITCH_PROFILE: 'ai:importCcSwitchProfile',
AI_TEST_PROFILE: 'ai:testProfile',
AI_LIST_PROFILE_MODELS: 'ai:listProfileModels',

// System Data Location (v1.2)
SYSTEM_GET_DATA_LOCATION: 'system:getDataLocation',
SYSTEM_SELECT_DATA_LOCATION: 'system:selectDataLocation',
SYSTEM_CHANGE_DATA_LOCATION: 'system:changeDataLocation',
SYSTEM_RESET_DATA_LOCATION: 'system:resetDataLocation',
SYSTEM_RELAUNCH_APP: 'system:relaunchApp',
```

### `DailyPulseApi` 扩展（`src/shared/ipc/contract.ts` & `src/preload/index.ts`）
- `api.ai.detectCcSwitch(dbPath?: string): Promise<IpcResult<CcSwitchDetectResult>>`
- `api.ai.importCcSwitchProfile(input: ImportCcSwitchProfileInput): Promise<IpcResult<ImportCcSwitchProfileResult>>`
- `api.ai.testProfile(profileId: string): Promise<IpcResult<AiProviderTestResult>>`
- `api.ai.listProfileModels(profileId: string): Promise<IpcResult<AiModelOption[]>>`
- `api.system.getDataLocation(): Promise<IpcResult<DataLocationInfo>>`
- `api.system.selectDataLocation(options?: SelectDirectoryOptions): Promise<IpcResult<string | null>>`
- `api.system.changeDataLocation(input: ChangeDataLocationInput): Promise<IpcResult<ChangeDataLocationResult>>`
- `api.system.resetDataLocation(options?: ResetDataLocationOptions): Promise<IpcResult<ChangeDataLocationResult>>`
- `api.system.relaunchApp(): Promise<IpcResult<void>>`

---

## 8. 验收标准与测试清单

### 8.1 单元测试与集成测试矩阵
1. **`tests/unit/ai/cc-switch.reader.test.ts`**
   - 用 `sql.js` 在临时目录构造模拟 `cc-switch.db`（覆盖 `claude`、`codex`（含 TOML `model_provider` + `modelCatalog`）、`gemini`、`dsh`、`proxy_config`、`usage_daily_rollups`）；
   - 验证复合主键 `(id, app_type)` 不串扰；
   - 验证 `CcSwitchDetectResult` / `CcSwitchProviderSummary` JSON 序列化后**绝对不包含任何明文 API Key / Token**；
   - 验证缺表、损坏 JSON `settings_config`、文件不存在与超 100 MiB 上限均优雅处理且**原 `cc-switch.db` 文件 mtime 与 SHA-256 零变化**。
2. **`tests/unit/ai/cc-switch.provider.test.ts`**
   - Mock `fetch` 验证 `anthropic`（`x-api-key` 与 `Authorization: Bearer` 两种模式）、`openai`、`gemini` 三种协议请求格式、本地代理转发校验（拒绝非回环代理地址）、`redirect: 'error'` 拦截与报错脱敏；
   - 验证 `importCcSwitchProfile` 在主进程将密钥加密写入 `SecretStore` 且返回值零明文。
3. **`tests/unit/ai/router.test.ts`**
   - 验证老版无 `profiles` 的 `ai.config` 100% 兼容并正确路由；
   - 验证多档案 `activeProfileId` + `fallbackProfileId` 切换与单次兜底重试（含 `cc_switch` 互为主/备）；
   - 验证 `fallback.enabled === false` 时绝不触发备用档案；外部 `AbortSignal` 取消绝不触发兜底；
   - 验证 `primaryProfileId` / `profileIdUsed` 透出到结果与 `summary_records`。
4. **`tests/unit/collectors/ai-sessions-ccswitch.test.ts`**
   - 验证 `ccSwitchUsageEnabled: true` 时正确按日聚合 `usage_daily_rollups`（同模型多 `request_model` 合并求和、`total_cost_usd` 字符串解析）；
   - 验证数据库不存在或缺表时优雅降级不报错。
5. **`tests/unit/storage/data-location.test.ts`**
   - 验证默认无指针 → 使用 `<defaultUserData>/dailypulse.sqlite`；
   - 验证 `--user-data-dir` / `DAILYPULSE_USER_DATA_DIR` / 冒烟模式优先级高于 `storage-location.json`；
   - 验证 `migrate`（落盘、临时文件、SHA-256 与 `sql.js` 校验、原子 rename、原库 `.bak`、目标已存在未授权覆盖被拒、同目录与 Vault 共存隔离到 `.dailypulse-data/`）；
   - 验证 `switch`（接管已有合法 DB 成功、接管损坏 DB 被拒）与 `reset`；
   - 验证损坏的 `storage-location.json` 自动回退默认路径并返回 `warning`。
6. **`tests/unit/markdown/git-sync.test.ts` & `tests/unit/ipc/*`**
   - 验证 `VaultGitSyncService` 自动写入 `.gitignore` 包含 `.dailypulse-data/` 与 `*.sqlite*`；
   - 验证 `resolveAllowedOpenPath` 放行 `activeDataDir` 同时拦截越界路径与可执行包后缀；
   - 验证 `validateAiConfig` 校验 `profiles`、`ccSwitch`、`activeProfileId`、`fallbackProfileId` 边界条件。

### 8.2 工程构建与打包验证命令
- `npm run typecheck` 通过（0 错误）；
- `npm run test` 全量通过（无回归）；
- `npm run build` 通过；
- macOS 本机可执行 `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:dir` 验证 `scripts/after-pack-mac.mjs` 自动执行 ad-hoc 签名并 `codesign --verify --deep --strict` 通过，随后运行 `npm run e2e:verify` 冒烟校验通过；
- 确认仓库无任何新增 `.yml` / `.yaml` 文件。
