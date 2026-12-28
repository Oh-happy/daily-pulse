export type CollectorId =
  | 'git'
  | 'ai_sessions'
  | 'app_tracker'
  | 'quick_notes'
  | 'wechat'
  | 'wecom'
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
  /** Active material workspace at capture; older snapshots may be unscoped. */
  materialWorkspaceId?: string;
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
export interface GitCollectorConfig {
  enabled: boolean;
  repoPaths: string[];          // 明确指定的本地 Git 仓库路径
  scanRootPaths: string[];      // 父目录，自动发现其下 1..2 层含 .git 的仓库
  maxScanDepth: number;         // 默认 2，最大 3
  authorFilters: string[];      // 作者姓名或邮箱子串；为空时自动尝试 `git config user.email`
  includeMergeCommits: boolean; // 默认 false
}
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
    antigravity: boolean;
    cursor: boolean;
    workbuddy: boolean;
    trae: boolean;
    windsurf: boolean;
    qwenCode: boolean;
    geminiCli: boolean;
    opencode: boolean;
    doubao: boolean;
    qianwen: boolean;
    chatgpt: boolean;
    claudeDesktop: boolean;
  };
  customLogPaths?: Partial<Record<AiLocalSourceKey, string>>;
  /** 可选：是否只读采集 ~/.cc-switch/cc-switch.db 的 usage_daily_rollups 当日用量，默认 false */
  ccSwitchUsageEnabled?: boolean;
  /** 可选：自定义 cc-switch.db 或 .cc-switch 目录路径，留空使用默认路径 */
  ccSwitchDbPath?: string;
}

export type AiLocalSourceKey = keyof AiSessionsCollectorConfig['localSources'];
export type AiLocalPaths = Record<AiLocalSourceKey, {
  detectedPath: string | null;
  defaultPaths: string[];
}>;

export interface QuickNotesCollectorConfig {
  enabled: boolean;
}

export interface FeishuCollectorConfig {
  enabled: boolean;
  baseUrl: string;
  authMode: 'app_credentials' | 'user_token' | 'webhook_only' | 'no_app';
  caldavEnabled?: boolean;
  caldavServerUrl?: string;
  caldavUsername?: string;
  caldavPasswordRef?: string;
  localExportDirs?: string[];
  extraWebhookUrls?: string[];
  appId?: string;
  appSecretRef: string;
  userTokenRef: string;
  collectCalendar: boolean;
  collectTasks: boolean;
  collectDocs: boolean;
  calendarId?: string;
  webhookUrl?: string;
  webhookSecretRef?: string;
  pushDailyDigest: boolean;
}

export interface NotionCollectorConfig {
  enabled: boolean;
  tokenRef: string;
  databaseIds: string[];
  syncDailyToDatabaseId?: string;
  syncDailySummary: boolean;
}

export interface IcsFeedItem {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
}

export interface IcsCollectorConfig {
  enabled: boolean;
  feeds: IcsFeedItem[];
  timeoutMs: number;
}

export interface TodoCollectorConfig {
  enabled: boolean;
  markdownFiles: string[];
  todoistEnabled: boolean;
  todoistTokenRef: string;
  webhookEnabled: boolean;
  webhookUrl?: string;
  webhookAuthHeaderRef?: string;
}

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

export interface ExternalPushResult {
  target: 'feishu' | 'notion' | 'wecom';
  ok: boolean;
  message: string;
}

export type CollectorCatalogItem = Pick<CollectorPlugin, 'id' | 'category' | 'displayName' | 'description'> & {
  enabled: boolean;
};
