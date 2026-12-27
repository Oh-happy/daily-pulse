# Spec 01：工程脚手架、Electron 安全壳、SQLite 存储层与双区 Markdown 引擎

> **对应阶段**：阶段 1 / 6  
> **前置依赖**：无（空仓库 `liujianghao_daily_pulse_v1` 分支起步）  
> **总基线参考**：[PRD.md](./PRD.md)

---

## 1. 阶段目标

搭建 DailyPulse 可编译、可启动、可测试的跨平台桌面工程底座：
1. 初始化 Electron + React + TypeScript + Vite（`electron-vite`）+ Tailwind CSS 3.4 + Vitest 工程脚手架（**严禁引入任何 `.yml`/`.yaml` 配置文件**）。
2. 完成 Electron 主进程安全壳、Preload 类型化 IPC Bridge 及基础渲染进程占位壳。
3. 实现基于 `sql.js`（WASM SQLite）的持久化存储层（Schema v1 迁移、原子落盘、全套核心 Repository）和基于 Electron `safeStorage` 的加密凭据存储。
4. 实现 **100% 无损双区保护 Markdown 引擎**、Vault 文件管理器与外部编辑变更监听（兼容 Obsidian）。
5. 补齐存储层、加密层与双区 Markdown 引擎的高覆盖率单元测试。

---

## 2. 允许修改的文件与目录范围

本阶段允许创建/修改：
- 根目录工程配置文件：
  - `package.json`、`package-lock.json`
  - `tsconfig.json`、`tsconfig.node.json`、`tsconfig.web.json`
  - `electron.vite.config.ts`、`vitest.config.ts`
  - `tailwind.config.ts`、`postcss.config.cjs`
  - `.gitignore`、`.eslintrc.cjs`（可选）
- `src/shared/**`（共享类型、常量、IPC 通道与契约）
- `src/main/index.ts`、`src/main/windows.ts`
- `src/main/storage/**`
- `src/main/markdown/**`
- `src/main/ipc/index.ts`、`src/main/ipc/system.ipc.ts`、`src/main/ipc/settings.ipc.ts`、`src/main/ipc/notes.ipc.ts`、`src/main/ipc/markdown.ipc.ts`
- `src/preload/index.ts`
- `src/renderer/**`（仅基础可启动入口与最小联通壳，完整 UI 在阶段 5 实现）
- `tests/unit/storage/**`、`tests/unit/markdown/**`

**本阶段禁止**：
- 严禁创建 `application.yml`、`bootstrap.yml`、`electron-builder.yml` 等任何 YAML 配置文件。
- 严禁安装 `better-sqlite3`、`node-gyp` 原生 C++ SQLite 模块。
- 严禁在本阶段实现调度器、采集器、AI Provider 或完整 6 页面 UI（留给后续阶段）。
- 严禁修改 `docs/` 目录下的 PRD 和 Spec 文件（除非协调者明确要求）。

---

## 3. 核心依赖与脚本约定（`package.json`）

### 3.1 必须包含的运行时依赖
- `sql.js`（配 `@types/sql.js`）
- `react`（`^18.3.1`）、`react-dom`（`^18.3.1`）
- `lucide-react`（供后续 UI 图标使用，可在本阶段或阶段 5 引入）

### 3.2 必须包含的开发依赖
- `electron`（`^33.0.0`）
- `electron-vite`（`^2.3.0` 或兼容版本）
- `vite`、`@vitejs/plugin-react`
- `typescript`（`^5.6.0`）、`@types/node`、`@types/react`、`@types/react-dom`
- `tailwindcss`（`^3.4.0`）、`postcss`、`autoprefixer`
- `vitest`（`^2.1.0`）

### 3.3 必须提供的 npm scripts
```json
{
  "scripts": {
    "dev": "electron-vite dev",
    "build": "electron-vite build",
    "typecheck": "tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json",
    "test": "vitest run",
    "test:watch": "vitest"
  }
}
```

---

## 4. 核心类型与接口定义

### 4.1 共享标记与通用类型

`src/shared/constants/markers.ts`：
```ts
export const AI_ZONE_START = '<!-- DAILYPULSE:AI:START -->';
export const AI_ZONE_END = '<!-- DAILYPULSE:AI:END -->';
export const USER_ZONE_START = '<!-- DAILYPULSE:USER:START -->';
export const USER_ZONE_END = '<!-- DAILYPULSE:USER:END -->';
```

`src/shared/types/common.ts`：
```ts
export type IpcError = {
  code: string;
  message: string;
  details?: unknown;
};

export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: IpcError };

export type LocalDateString = string;   // 'YYYY-MM-DD'
export type LocalMonthString = string;  // 'YYYY-MM'
```

### 4.2 SQLite 存储层接口（`src/main/storage/`）

`src/main/storage/database.ts`：
```ts
export interface DatabaseOptions {
  /** 磁盘文件路径；传 ':memory:' 时仅内存运行（用于单测） */
  filePath: string;
  /** 可选覆盖 sql-wasm.wasm 路径，确保打包后与单测环境均可定位 */
  wasmLocateFile?: (file: string) => string;
}

export class DailyPulseDatabase {
  static async open(options: DatabaseOptions): Promise<DailyPulseDatabase>;
  run(sql: string, params?: unknown[]): void;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): T | undefined;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[];
  transaction<T>(fn: () => T): T;
  /** 将内存数据库原子写入 filePath（.tmp + rename）；':memory:' 时为 no-op */
  persist(): Promise<void>;
  /** 同步落盘，用于 Electron before-quit 钩子 */
  persistSync(): void;
  close(): Promise<void>;
}
```

> **实现要点**：
> - `sql.js` 的 WASM 文件在开发、Vitest、以及 `electron-builder` 打包为 ASAR 后路径不同；必须通过 `require.resolve('sql.js/dist/sql-wasm.wasm')`（打包时处理 `app.asar.unpacked`）可靠解析，并在 `DailyPulseDatabase.open()` 中允许注入 `wasmLocateFile`。
> - 每次 `transaction()` 成功提交或独立写操作完成后，调用原子持久化（可做串行写队列避免并发 rename 冲突）。
> - `migrations.ts` 必须完整创建 PRD 第 4 节全部 10 张表（`schema_migrations`, `app_settings`, `secrets`, `quick_notes`, `scheduled_jobs`, `job_runs`, `app_activity_samples`, `collector_snapshots`, `summary_records`, `growth_milestones`），并确保重复执行 `open()` 幂等。

### 4.3 密钥存储接口（`src/main/storage/secret-store.ts`）

```ts
export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export class SecretStore {
  constructor(
    db: DailyPulseDatabase,
    adapter: SafeStorageAdapter,
    options?: { allowPlainFallbackForTests?: boolean }
  );
  setSecret(key: string, plainValue: string): Promise<void>;
  getSecret(key: string): Promise<string | null>;
  hasSecret(key: string): Promise<boolean>;
  deleteSecret(key: string): Promise<void>;
  listSecretKeys(): Promise<string[]>;
}
```

> **安全边界**：
> - 当 `adapter.isEncryptionAvailable()` 为 `false` 且 `allowPlainFallbackForTests !== true` 时，`setSecret` 必须抛出错误码 `SAFE_STORAGE_UNAVAILABLE`，严禁静默存明文。
> - `deleteSecret` 删除不存在的 key 时应幂等成功。

### 4.4 本阶段需实现的 Repository

在 `src/main/storage/repositories/` 下提供以下 Repository（后续阶段扩展其余 repo）：
- `settings.repo.ts`：`getSection<T>(key, fallback)`、`setSection<T>(key, value)`、`getAll()`
- `notes.repo.ts`：`listByDate(date)`、`listByRange(fromDate, toDate)`、`create(input)`、`update(id, patch)`、`delete(id)`
- `growth.repo.ts`（基础 CRUD 预留或阶段 4 补齐，至少确保表已建好）

### 4.5 双区 Markdown 引擎（`src/main/markdown/`）

`src/shared/types/markdown.ts`：
```ts
export type MarkdownDocKind = 'daily' | 'monthly' | 'roadmap' | 'milestones';

export interface ParsedDualZoneDocument {
  raw: string;
  frontmatter: string | null;
  hasAiMarkers: boolean;
  hasUserMarkers: boolean;
  aiContent: string;
  userContent: string;
  prefixBeforeAi: string;
  suffixAfterAi: string;
  sha256: string;
}

export interface DualZoneReplaceResult {
  content: string;
  strategy: 'replaced_existing_zone' | 'inserted_after_frontmatter' | 'inserted_at_top' | 'created_from_template';
  preservedUserBytes: boolean;
}
```

`src/main/markdown/dual-zone.ts` 必须导出纯函数（便于单测与复用）：
```ts
export class DualZoneIntegrityError extends Error {
  readonly code: 'UNMATCHED_START' | 'UNMATCHED_END' | 'REVERSED_MARKERS' | 'DUPLICATE_MARKERS';
  constructor(code: DualZoneIntegrityError['code'], message: string);
}

/** 解析现有 Markdown 文本，校验标记完整性；若标记损坏抛出 DualZoneIntegrityError */
export function parseDualZoneMarkdown(raw: string): ParsedDualZoneDocument;

/**
 * 仅替换 AI 区块，逐字节保留 AI 区块之外的全部内容。
 * - 若 raw 为 null/undefined，则使用模板创建完整文档。
 * - 若 raw 无 AI 标记，保留全部原文并在 Frontmatter 后（或顶部）插入 AI 区块。
 * - 若 raw 标记损坏/重复，抛出 DualZoneIntegrityError（调用方负责备份后报错）。
 */
export function replaceAiZone(
  raw: string | null,
  newAiMarkdown: string,
  options: { kind: 'daily' | 'monthly'; periodKey: string; title?: string }
): DualZoneReplaceResult;

/**
 * 仅更新用户手写区，逐字节保留 AI 区块及 Frontmatter。
 * - 存在 USER_ZONE 标记时替换其内部内容。
 * - 不存在 USER_ZONE 标记但存在 AI_ZONE 标记时，替换 AI_ZONE_END 之后的用户区内容并包裹 USER_ZONE 标记（不触碰 AI 区）。
 */
export function replaceUserZone(
  raw: string,
  newUserMarkdown: string
): string;
```

`src/main/markdown/vault-manager.ts`：
```ts
export class VaultManager {
  constructor(getVaultPath: () => string | null);
  /** 校验相对路径绝不逃逸出 vaultPath（防 ../ 与软链越界） */
  resolveSafePath(relativePath: string): string;
  ensureVaultStructure(): Promise<void>;
  getRelativePath(kind: MarkdownDocKind, periodKey?: string): string;
  readDocument(kind: MarkdownDocKind, periodKey?: string): Promise<ParsedDualZoneDocument | null>;
  writeAiZone(kind: 'daily' | 'monthly', periodKey: string, aiMarkdown: string): Promise<{
    filePath: string;
    relativePath: string;
    strategy: DualZoneReplaceResult['strategy'];
    sha256: string;
  }>;
  writeUserZone(kind: 'daily' | 'monthly', periodKey: string, userMarkdown: string, expectedSha256?: string): Promise<{
    filePath: string;
    sha256: string;
  }>;
  readRawFile(relativePath: string): Promise<{ content: string; sha256: string; mtimeMs: number } | null>;
  writeRawFile(relativePath: string, content: string, expectedSha256?: string): Promise<{ sha256: string; mtimeMs: number }>;
  listDocuments(kind: 'daily' | 'monthly'): Promise<Array<{ periodKey: string; relativePath: string; mtimeMs: number }>>;
}
```

> **并发/外部修改冲突保护**：
> - `writeUserZone` 与 `writeRawFile` 支持可选 `expectedSha256`；当磁盘当前内容哈希与 `expectedSha256` 不一致（例如用户在 Obsidian 刚刚保存了新版）时，抛出错误码 `MARKDOWN_CONFLICT`（附最新内容与最新哈希），防止静默覆盖外部编辑。
> - 当 `parseDualZoneMarkdown` 抛出 `DualZoneIntegrityError` 时，`VaultManager.writeAiZone` 必须先把原文件复制到 `<vaultPath>/.dailypulse-backups/<safeName>.<timestamp>.bak.md`，然后再将错误透传给上层，确保用户原文 100% 安全。
> - 文件监听 `src/main/markdown/watcher.ts` 使用 Node `fs.watch`（或分目录监听 `Daily/`、`Monthly/`、`Plans/`、`Growth/`）+ 防抖 300ms + 忽略本进程刚刚写入的同哈希事件，变化时回调发出 `{ relativePath, sha256, mtimeMs }`。

### 4.6 模板规范（`src/main/markdown/templates.ts`）

- **Daily 模板**（`Daily/YYYY-MM-DD.md`）：
  - YAML Frontmatter：`type: daily`、`date: YYYY-MM-DD`、`generated_by: DailyPulse`
  - 标题：`# YYYY-MM-DD 每日总结`
  - `<!-- DAILYPULSE:AI:START -->` ... `<!-- DAILYPULSE:AI:END -->`
  - `---`
  - `<!-- DAILYPULSE:USER:START -->`
    - `## ✍️ 今日反思与总结`
    - `## 🎯 未来计划增补`
    - `## 🌱 个人成长感悟`
  - `<!-- DAILYPULSE:USER:END -->`
- **Monthly 模板**（`Monthly/YYYY-MM.md`）：
  - YAML Frontmatter：`type: monthly`、`month: YYYY-MM`、`generated_by: DailyPulse`
  - 标题：`# YYYY-MM 月度成长大总结`
  - AI 区块 + 分隔线 + 用户手写区（`## ✍️ 本月自评与复盘`、`## 🗺️ 下月重点计划调整`）
- **Plans 模板**（`Plans/roadmap.md`）：包含「长期目标」「本月重点」「本周待办」「待归档想法」四个标准分节。
- **Growth 模板**（`Growth/milestones.md`）：包含成长档案说明与按月份倒序追加的里程碑格式。

---

## 5. 边界条件与异常处理

1. **中文与跨平台换行符（CRLF / LF）**：Windows 上用户用编辑器保存的 `.md` 可能是 `\r\n`，`replaceAiZone` 不得破坏原文件用户区的换行风格或 BOM/Unicode 字符（含 Emoji、代码块、HTML 注释）。
2. **用户手写区含特殊内容**：用户手写区可能包含 Markdown 代码块（甚至在代码块里提到其他 HTML 注释）、正则特殊字符（`$`、`$&`、`$'`）——替换实现严禁使用 `String.prototype.replace(regex, replacement)` 直接拼接未转义字符串，必须使用切片拼接（`raw.slice(0, startIdx) + ... + raw.slice(endIdx)`）！
3. **Vault 路径未配置或目录被删除**：`VaultManager` 必须抛出结构化错误 `VAULT_NOT_CONFIGURED` / `VAULT_NOT_FOUND`，不得崩溃主进程。
4. **重复启动应用**：`src/main/index.ts` 使用 `app.requestSingleInstanceLock()` 防止多开导致 SQLite 文件互相覆盖；第二次启动时唤起并聚焦已有主窗口。
5. **Preload 沙箱安全**：`src/preload/index.ts` 仅暴露白名单方法，不暴露原始 `ipcRenderer.send`/`invoke` 给渲染进程。

---

## 6. 必须通过的构建与单测验证标准

在 `<repo-root>` 下执行并全部通过：

```bash
npm run typecheck
npm run test
npm run build
```

### 6.1 必测单测用例清单（`tests/unit/`）
- **SQLite 存储层**（`tests/unit/storage/database.test.ts`、`notes.repo.test.ts`、`secret-store.test.ts`）：
  1. 磁盘持久化 + 重新 `open()` 数据完整保留，迁移幂等执行无报错。
  2. `transaction()` 抛错时正确回滚，不写入脏数据。
  3. `SecretStore` 正常加密/解密、删除、列举；`isEncryptionAvailable() === false` 时（非测试降级模式）拒绝写入明文并抛出 `SAFE_STORAGE_UNAVAILABLE`。
  4. `NotesRepository` 增删改查、按日期和日期区间筛选、标签 JSON 序列化正确。
- **双区 Markdown 引擎**（`tests/unit/markdown/dual-zone.test.ts`、`vault-manager.test.ts`）：
  1. 新建 Daily / Monthly 文档生成正确 Frontmatter 与双区结构。
  2. 多次连续调用 `replaceAiZone`：**用户区（含中文、Emoji、代码块、`$1`/`$&`、CRLF 换行、标记外附加文本）逐字节 100% 保持不变**。
  3. 存量无标记文件（带 Frontmatter 与不带 Frontmatter 两种场景）：插入 AI 区块且原文 100% 保留。
  4. 损坏标记 4 种情况（缺 END、缺 START、END 在 START 前、重复多对标记）：抛出对应 `DualZoneIntegrityError`，且 `VaultManager.writeAiZone` 自动备份原文到 `.dailypulse-backups/` 且不覆盖原文件。
  5. `replaceUserZone` 更新用户区时 AI 区块逐字节不变。
  6. `VaultManager` 路径穿越拦截测试（`../../etc/passwd`、`..\windows\system32` 必须抛出 `VAULT_PATH_TRAVERSAL`）。
  7. `expectedSha256` 冲突检测测试（模拟 Obsidian 外部修改后保存触发 `MARKDOWN_CONFLICT`）。
- **配置合规校验**：仓库内不存在任何 `*.yml` / `*.yaml` 业务或打包配置文件。
