export const IPC_CHANNELS = {
  COLLECTORS_GET_CATALOG: 'collectors:getCatalog',
  COLLECTORS_RUN_ONE: 'collectors:runOne',
  COLLECTORS_RUN_ALL: 'collectors:runAll',
  COLLECTORS_GET_SNAPSHOTS: 'collectors:getSnapshots',
  COLLECTORS_TEST_CONNECTION: 'collectors:testConnection',
  APP_TRACKER_GET_STATUS: 'appTracker:getStatus',
  APP_TRACKER_SET_ENABLED: 'appTracker:setEnabled',
  APP_TRACKER_SCAN_APPS: 'appTracker:scanApps',
  APP_TRACKER_GET_DAILY_STATS: 'appTracker:getDailyStats',
  APP_TRACKER_GET_MONTHLY_STATS: 'appTracker:getMonthlyStats',
  APP_TRACKER_CHECK_PERMISSION: 'appTracker:checkPermission',
  APP_TRACKER_PREVIEW_REDACTION: 'appTracker:previewRedaction',

  // System
  SYSTEM_GET_INFO: 'system:getInfo',
  SYSTEM_SELECT_DIRECTORY: 'system:selectDirectory',
  SYSTEM_SELECT_FILE: 'system:selectFile',
  SYSTEM_OPEN_EXTERNAL: 'system:openExternal',
  SYSTEM_OPEN_PATH: 'system:openPath',
  SYSTEM_GET_AUTO_START: 'system:getAutoStart',
  SYSTEM_SET_AUTO_START: 'system:setAutoStart',
  SYSTEM_OPEN_QUICK_NOTE_WINDOW: 'system:openQuickNoteWindow',
  SYSTEM_HIDE_QUICK_NOTE_WINDOW: 'system:hideQuickNoteWindow',
  SYSTEM_GET_QUICK_NOTE_SHORTCUT_STATUS: 'system:getQuickNoteShortcutStatus',
  SYSTEM_SET_QUICK_NOTE_SHORTCUT: 'system:setQuickNoteShortcut',
  SYSTEM_GET_DATA_LOCATION: 'system:getDataLocation',
  SYSTEM_SELECT_DATA_LOCATION: 'system:selectDataLocation',
  SYSTEM_CHANGE_DATA_LOCATION: 'system:changeDataLocation',
  SYSTEM_RESET_DATA_LOCATION: 'system:resetDataLocation',
  SYSTEM_RELAUNCH_APP: 'system:relaunchApp',

  // Settings & Secrets
  SETTINGS_GET_ALL: 'settings:getAll',
  SETTINGS_UPDATE_SECTION: 'settings:updateSection',
  SETTINGS_SET_SECRET: 'settings:setSecret',
  SETTINGS_HAS_SECRET: 'settings:hasSecret',
  SETTINGS_DELETE_SECRET: 'settings:deleteSecret',

  // Quick Notes
  NOTES_LIST: 'notes:list',
  NOTES_CREATE: 'notes:create',
  NOTES_UPDATE: 'notes:update',
  NOTES_DELETE: 'notes:delete',
  NOTES_CHANGED: 'notes:changed',

  // WeChat Quick Import (v1.2)
  WECHAT_PREVIEW_IMPORT: 'wechat:previewImport',
  WECHAT_IMPORT_PASTED: 'wechat:importPasted',
  WECHAT_LIST_IMPORTS: 'wechat:listImports',
  WECHAT_DELETE_IMPORT: 'wechat:deleteImport',

  // Markdown Vault
  MARKDOWN_LIST_FILES: 'markdown:listFiles',
  MARKDOWN_READ_DOCUMENT: 'markdown:readDocument',
  MARKDOWN_SAVE_USER_ZONE: 'markdown:saveUserZone',
  MARKDOWN_READ_RAW_FILE: 'markdown:readRawFile',
  MARKDOWN_SAVE_RAW_FILE: 'markdown:saveRawFile',
  MARKDOWN_GET_VAULT_STATUS: 'markdown:getVaultStatus',
  MARKDOWN_FILE_CHANGED: 'markdown:fileChanged',

  // Scheduler
  SCHEDULER_LIST_JOBS: 'scheduler:listJobs',
  SCHEDULER_UPSERT_JOB: 'scheduler:upsertJob',
  SCHEDULER_DELETE_JOB: 'scheduler:deleteJob',
  SCHEDULER_TOGGLE_JOB: 'scheduler:toggleJob',
  SCHEDULER_RUN_NOW: 'scheduler:runNow',
  SCHEDULER_LIST_RUNS: 'scheduler:listRuns',
  SCHEDULER_GET_RUN_DETAIL: 'scheduler:getRunDetail',
  SCHEDULER_RETRY_RUN: 'scheduler:retryRun',
  SCHEDULER_VALIDATE_CRON: 'scheduler:validateCron',
  SCHEDULER_RUN_UPDATED: 'scheduler:runUpdated',

  // AI Engine
  // Vault Git Sync
  VAULT_SYNC_GET_STATUS: 'vaultSync:getStatus',
  VAULT_SYNC_INIT_OR_CONNECT: 'vaultSync:initOrConnect',
  VAULT_SYNC_SYNC_NOW: 'vaultSync:syncNow',
  VAULT_SYNC_TEST_CONNECTION: 'vaultSync:testConnection',
  VAULT_SYNC_STATUS_CHANGED: 'vaultSync:statusChanged',
  AI_DETECT_MAGPIE: 'ai:detectMagpie',
  AI_DETECT_CC_SWITCH: 'ai:detectCcSwitch',
  AI_IMPORT_CC_SWITCH_PROFILE: 'ai:importCcSwitchProfile',
  AI_TEST_PROFILE: 'ai:testProfile',
  AI_LIST_PROFILE_MODELS: 'ai:listProfileModels',
  AI_LIST_MODELS: 'ai:listModels',
  AI_TEST_PROVIDER: 'ai:testProvider',
  AI_GET_PROMPTS: 'ai:getPrompts',
  AI_SAVE_PROMPTS: 'ai:savePrompts',
  AI_RESET_PROMPTS: 'ai:resetPrompts',

  // Summary & Growth Pipeline
  PIPELINE_GENERATE_DAILY: 'pipeline:generateDaily',
  PIPELINE_GENERATE_MONTHLY: 'pipeline:generateMonthly',
  PIPELINE_LIST_SUMMARIES: 'pipeline:listSummaries',
  PIPELINE_LIST_MILESTONES: 'pipeline:listMilestones',
  PIPELINE_ADOPT_MILESTONE: 'pipeline:adoptMilestone',
  PIPELINE_DISMISS_MILESTONE: 'pipeline:dismissMilestone',
  PIPELINE_PROGRESS: 'pipeline:progress'
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];
