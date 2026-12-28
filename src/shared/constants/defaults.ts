import type { FeishuWorkspaceConfig } from '../types/feishu-workspace';
import type { AppSettingsMap } from '../types/settings';
import { DEFAULT_HABITS_CONFIG } from '../habits';
import type { AppTrackerConfig } from '../types/app-tracker';
import type {
  AiSessionsCollectorConfig,
  FeishuCollectorConfig,
  GitCollectorConfig,
  IcsCollectorConfig,
  NotionCollectorConfig,
  TodoCollectorConfig,
  WeChatCollectorConfig,
  WeComCollectorConfig
} from '../types/collector';
import { MILESTONES_BLOCK_END, MILESTONES_BLOCK_START } from './markers';
import { AI_SESSION_LOCAL_SOURCES } from './ai-local-sources';

export const PRIVATE_WINDOW_PATTERN = 'InPrivate|Incognito|无痕|私密浏览';

export const DEFAULT_APP_TRACKER_CONFIG = {
  enabled: false, samplingIntervalSec: 15, idleThresholdSec: 180,
  trackingMode: 'all_except_blacklist', trackedApps: [],
  ignoredApps: ['1password', 'com.1password.1password', 'bitwarden', 'com.apple.keychainaccess',
    'keepassxc', 'com.apple.loginwindow', 'lockapp', 'screensaverengine'],
  windowTitleMode: 'redacted',
  redactionRules: [
    { id: 'private', name: '隐私窗口', pattern: PRIVATE_WINDOW_PATTERN, replacement: '[PRIVATE_WINDOW]', enabled: true },
    { id: 'url', name: '敏感参数', pattern: '([?&](?:token|key|secret|password|auth|code)=)[^&\\s]+', replacement: '$1[REDACTED]', enabled: true },
    { id: 'email', name: '邮箱', pattern: '[\\w.+-]+@[\\w.-]+\\.[a-z]{2,}', replacement: '[REDACTED]', enabled: true },
    { id: 'long', name: '长数字或密钥', pattern: '\\b(?:\\d{12,}|[a-z0-9_-]{28,})\\b', replacement: '[REDACTED]', enabled: false }
  ]
} satisfies AppTrackerConfig;

export const DEFAULT_GIT_CONFIG = {
  enabled: false, repoPaths: [], scanRootPaths: [], maxScanDepth: 2,
  authorFilters: [], includeMergeCommits: false
} satisfies GitCollectorConfig;

export const DEFAULT_AI_SESSIONS_CONFIG = {
  enabled: false, useMagpie: true, fetchTranscriptSnippets: true, maxSnippetSessions: 10,
  maxSnippetChars: 1200, enableLocalLogFallback: true,
  localSources: { ...AI_SESSION_LOCAL_SOURCES },
  ccSwitchUsageEnabled: false
} satisfies AiSessionsCollectorConfig;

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

export const DEFAULT_FEISHU_CONFIG = {
  enabled: false,
  baseUrl: 'https://open.feishu.cn',
  authMode: 'app_credentials',
  caldavEnabled: false,
  caldavServerUrl: 'https://caldav.feishu.cn',
  caldavUsername: '',
  caldavPasswordRef: 'feishu.caldavPassword',
  localExportDirs: [],
  extraWebhookUrls: [],
  appId: '',
  appSecretRef: 'feishu.appSecret',
  userTokenRef: 'feishu.userToken',
  collectCalendar: true,
  collectTasks: true,
  collectDocs: true,
  calendarId: 'primary',
  webhookUrl: '',
  webhookSecretRef: 'feishu.webhookSecret',
  pushDailyDigest: false
} satisfies FeishuCollectorConfig;

export const DEFAULT_NOTION_CONFIG = {
  enabled: false,
  tokenRef: 'notion.token',
  databaseIds: [],
  syncDailyToDatabaseId: '',
  syncDailySummary: false
} satisfies NotionCollectorConfig;

export const DEFAULT_ICS_CONFIG = {
  enabled: false,
  feeds: [],
  timeoutMs: 15_000
} satisfies IcsCollectorConfig;

export const DEFAULT_TODO_CONFIG = {
  enabled: false,
  markdownFiles: [],
  todoistEnabled: false,
  todoistTokenRef: 'todo.todoistToken',
  webhookEnabled: false,
  webhookUrl: '',
  webhookAuthHeaderRef: 'todo.webhookAuthHeader'
} satisfies TodoCollectorConfig;

export const DEFAULT_DAILY_PROMPT_TEMPLATE = `你是一名注重事实与成长复盘的个人工作总结助手。请基于以下采集数据，为 {{date}}（{{weekday}}）生成一份结构清晰、克制务实的中文每日工作总结。

### 输出要求
1. **不要**重复输出最外层日期 H1 标题（如 \`# {{date}} 每日总结\`），直接从二级标题开始。
2. **严禁**输出任何 \`<!-- DAILYPULSE:... -->\` 注释标记。
3. 严格依据提供的数据撰写，不得编造不存在的提交、会议或指标；如当天无自动采集记录，请如实说明并温和引导用户在手写区补充。
4. 建议包含以下小节：
   - \`## 今日核心成果\`（按项目/主题归并关键产出与推进）
   - \`## 开发与 AI 协作亮点\`（提炼代码改动、AI 会话与问题解决思路）
   - \`## 时间精力分布点评\`（基于电脑 App 使用时长与会议/日程分析专注情况）
   - \`## 今日踩坑与随手记归类\`（整理随手记、待办与文档中的关键经验与风险）
   - \`## 明日建议行动项\`（结合现有计划路线图给出 3-5 条可执行 Checklist）

### 采集上下文
{{collected_context}}

### 用户当日随手记
{{user_notes}}

### 当前计划路线图参考
{{existing_roadmap}}`;

export const DEFAULT_MONTHLY_PROMPT_TEMPLATE = `你是一名长期陪伴用户复盘进化的个人成长教练。请基于 {{month}} 整月记录，生成一份有洞察、有数据对比、能体现个人能力跃迁轨迹的中文月度成长大总结。

### 输出要求
1. **不要**重复输出最外层月份 H1 标题（如 \`# {{month}} 月度成长大总结\`），正文直接从二级标题开始。
2. **严禁**在正文中输出 \`<!-- DAILYPULSE:AI:... -->\` 或 \`<!-- DAILYPULSE:USER:... -->\` 标记。
3. 严格基于真实数据总结；若缺少上月对比或部分日期缺失，请如实注明。
4. 正文建议包含以下小节：
   - \`## 本月核心成果总览\`（提炼最重要的交付与阶段突破）
   - \`## 时间与精力分布分析\`（总结月度 App 分布与投入重心，如提供上月数据则进行环比变化分析）
   - \`## 难题突破与能力成长轨迹\`（识别本月跨过的瓶颈、沉淀的方法论与技能跃迁）
   - \`## 用户反思提炼\`（从手写反思中提炼高频主题、情绪信号与认知升级）
   - \`## 计划达成度复盘\`（对照路线图评估完成情况与偏差原因）
   - \`## 下月重点行动建议\`（给出 3-5 条聚焦且可衡量的下月关键动作）
5. 在回答**最末尾**，请附带一段标准 JSON 数组，列出 3-6 条值得归档的候选个人成长里程碑，并严格包裹在 \`${MILESTONES_BLOCK_START}\` 与 \`${MILESTONES_BLOCK_END}\` 之间（若无足够证据可返回 \`[]\`）。每项包含：
   - \`title\`: 简短里程碑标题
   - \`category\`: 仅限 \`skill\` | \`delivery\` | \`breakthrough\` | \`habit\` | \`leadership\`
   - \`description\`: 成长价值描述
   - \`evidence\`: 对应证据（日期/项目/交付物）

### 本月每日 AI 摘要汇总
{{daily_summaries}}

### 本月用户手写反思汇总
{{user_reflections}}

### 上月月度总结参考（环比对比）
{{previous_month_summary}}

### 本月电脑 App 精力分布
{{monthly_app_stats}}

### 当前计划路线图
{{roadmap}}

### 已有个人成长里程碑
{{existing_milestones}}`;

import type { VaultGitSyncConfig } from '@shared/types';
export const DEFAULT_VAULT_GIT_SYNC_CONFIG: VaultGitSyncConfig = {
  enabled: false,
  remoteUrl: '',
  branch: 'main',
  authMode: 'system',
  tokenSecretRef: 'vault.gitSync.token',
  autoPullOnStart: false,
  autoPushAfterSummary: false,
  commitAuthorName: 'DailyPulse',
  commitAuthorEmail: 'dailypulse@local'
};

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

export const DEFAULT_APP_SETTINGS: AppSettingsMap = {
  'vault.config': {
    storageMode: 'local',
    feishuBase: DEFAULT_FEISHU_WORKSPACE_CONFIG,
    gitSync: DEFAULT_VAULT_GIT_SYNC_CONFIG,
    vaultPath: null,
    autoWatch: true,
    backupBeforeRepair: true
  },
  'mobileBridge.config': { enabled: false, port: 38420, bindMode: 'loopback' },
  'habits.config': DEFAULT_HABITS_CONFIG,
  'system.config': {
    minimizeToTray: true,
    autoStart: false,
    quickNoteShortcut: 'CommandOrControl+Shift+N',
    quickNotePasteShortcut: '',
    theme: 'system',
    language: 'zh-CN'
  },
  'ai.config': {
    fallback: {
      enabled: false,
      mode: 'magpie_model',
      magpieModel: '',
      provider: 'api',
      providerModelOverride: ''
    },
    activeProvider: 'magpie',
    magpie: {
      selectedModel: ''
    },
    ccSwitch: {
      appType: '',
      providerId: '',
      model: '',
      useLocalProxy: false
    },
    api: {
      vendor: 'openai',
      baseUrl: 'https://api.openai.com',
      model: 'gpt-4o-mini',
      secretRef: 'ai.apiKey'
    },
    cli: {
      tool: 'claude',
      timeoutMs: 180_000
    },
    profiles: [],
    activeProfileId: null,
    fallbackProfileId: null
  },
  'prompts.config': {
    dailyTemplate: DEFAULT_DAILY_PROMPT_TEMPLATE,
    monthlyTemplate: DEFAULT_MONTHLY_PROMPT_TEMPLATE,
    overrides: {}
  },
  'collectors.config': {
    git: DEFAULT_GIT_CONFIG,
    aiSessions: DEFAULT_AI_SESSIONS_CONFIG,
    appTracker: DEFAULT_APP_TRACKER_CONFIG,
    quickNotes: { enabled: true },
    wechat: DEFAULT_WECHAT_CONFIG,
    wecom: DEFAULT_WECOM_CONFIG,
    feishu: DEFAULT_FEISHU_CONFIG,
    notion: DEFAULT_NOTION_CONFIG,
    ics: DEFAULT_ICS_CONFIG,
    todo: DEFAULT_TODO_CONFIG
  }
};
