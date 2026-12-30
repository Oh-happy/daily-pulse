import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import type { DailyPulseApi } from '@shared/ipc/contract';
import type {
  AiProviderKind,
  AppSettingsMap,
  ChangeDataLocationInput,
  CreateQuickNoteInput,
  DailyPipelineRequest,
  DeepLinkUiEvent,
  ImportCcSwitchProfileInput,
  JobRunRecord,
  ListJobRunsFilter,
  ListMilestonesFilter,
  ListQuickNotesFilter,
  ListSummariesFilter,
  ListWeChatImportsFilter,
  MarkdownDocKind,
  MarkdownFileChangedEvent,
  MonthlyPipelineRequest,
  NotesChangedEvent,
  PipelineProgressEvent,
  PreviewRedactionInput,
  PromptsUpdate,
  ResetDataLocationOptions,
  RunJobNowOptions,
  SelectDirectoryOptions,
  SelectFileOptions,
  SettingsSectionKey,
  UpdateQuickNoteInput,
  UpsertScheduledJobInput,
  WeChatImportInput
} from '@shared/types';

const roadmapListeners = new Set<(before: string, after: string) => void>();
const api: DailyPulseApi = {
  reading: {
    summarizeArticle: input => ipcRenderer.invoke(IPC_CHANNELS.READING_SUMMARIZE_ARTICLE, input)
  },
  reviewChat: {
    onOpen: listener => {
      const open = (_event: IpcRendererEvent, target: 'chat' | 'search') => listener(target);
      ipcRenderer.on(IPC_CHANNELS.REVIEW_CHAT_OPEN, open);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.REVIEW_CHAT_OPEN, open);
    },
    send: input => ipcRenderer.invoke(IPC_CHANNELS.REVIEW_CHAT_SEND, input),
    cancel: () => ipcRenderer.invoke(IPC_CHANNELS.REVIEW_CHAT_CANCEL),
    apply: input => ipcRenderer.invoke(IPC_CHANNELS.REVIEW_CHAT_APPLY, input)
  },
  browser: {
    clearCache: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CLEAR_CACHE),
    getState: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_GET_STATE),
    openUrl: (url, options) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_OPEN_URL, url, options),
    activateTab: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_ACTIVATE_TAB, tabId),
    closeTab: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CLOSE_TAB, tabId),
    navigate: (tabId, url) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_NAVIGATE, tabId, url),
    goBack: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_GO_BACK, tabId),
    goForward: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_GO_FORWARD, tabId),
    reload: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_RELOAD, tabId),
    stop: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_STOP, tabId),
    capturePage: (tabId, maxChars, options) =>
      ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CAPTURE_PAGE, tabId, maxChars, options),
    importDocument: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_IMPORT_DOCUMENT),
    setBounds: (bounds) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_SET_BOUNDS, bounds),
    onStateChanged: (listener) => {
      const wrapped = (_event: IpcRendererEvent, state: import('@shared/types').BrowserState) => listener(state);
      ipcRenderer.on(IPC_CHANNELS.BROWSER_STATE_CHANGED, wrapped);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.BROWSER_STATE_CHANGED, wrapped);
    }
  },
  mobileBridge: {
    getStatus: (...args) => ipcRenderer.invoke(IPC_CHANNELS.MOBILE_BRIDGE_GET_STATUS, ...args),
    start: (...args) => ipcRenderer.invoke(IPC_CHANNELS.MOBILE_BRIDGE_START, ...args),
    stop: (...args) => ipcRenderer.invoke(IPC_CHANNELS.MOBILE_BRIDGE_STOP, ...args),
    createPairingCode: (...args) => ipcRenderer.invoke(IPC_CHANNELS.MOBILE_BRIDGE_CREATE_PAIRING_CODE, ...args),
    listDevices: (...args) => ipcRenderer.invoke(IPC_CHANNELS.MOBILE_BRIDGE_LIST_DEVICES, ...args),
    revokeDevice: (...args) => ipcRenderer.invoke(IPC_CHANNELS.MOBILE_BRIDGE_REVOKE_DEVICE, ...args),
    revokeAllDevices: (...args) => ipcRenderer.invoke(IPC_CHANNELS.MOBILE_BRIDGE_REVOKE_ALL_DEVICES, ...args),
  },
  feishuWorkspace: {
    getStatus: (...args) => ipcRenderer.invoke(IPC_CHANNELS.FEISHU_WORKSPACE_GET_STATUS, ...args),
    testConnection: (...args) => ipcRenderer.invoke(IPC_CHANNELS.FEISHU_WORKSPACE_TEST_CONNECTION, ...args),
    initBitableTables: (...args) => ipcRenderer.invoke(IPC_CHANNELS.FEISHU_WORKSPACE_INIT_BITABLE_TABLES, ...args),
    listDocs: (...args) => ipcRenderer.invoke(IPC_CHANNELS.FEISHU_WORKSPACE_LIST_DOCS, ...args),
    readDoc: (...args) => ipcRenderer.invoke(IPC_CHANNELS.FEISHU_WORKSPACE_READ_DOC, ...args),
    saveUserZone: (...args) => ipcRenderer.invoke(IPC_CHANNELS.FEISHU_WORKSPACE_SAVE_USER_ZONE, ...args),
    listPlans: (...args) => ipcRenderer.invoke(IPC_CHANNELS.FEISHU_WORKSPACE_LIST_PLANS, ...args),
    upsertPlan: (...args) => ipcRenderer.invoke(IPC_CHANNELS.FEISHU_WORKSPACE_UPSERT_PLAN, ...args),
    deletePlan: (...args) => ipcRenderer.invoke(IPC_CHANNELS.FEISHU_WORKSPACE_DELETE_PLAN, ...args),
    listMilestones: (...args) => ipcRenderer.invoke(IPC_CHANNELS.FEISHU_WORKSPACE_LIST_MILESTONES, ...args),
  },
  collectors: {
    detectAiLocalPaths: () => ipcRenderer.invoke(IPC_CHANNELS.COLLECTORS_DETECT_AI_LOCAL_PATHS),
    getCatalog: (...args) => ipcRenderer.invoke(IPC_CHANNELS.COLLECTORS_GET_CATALOG, ...args),
    runOne: (...args) => ipcRenderer.invoke(IPC_CHANNELS.COLLECTORS_RUN_ONE, ...args),
    runAll: (...args) => ipcRenderer.invoke(IPC_CHANNELS.COLLECTORS_RUN_ALL, ...args),
    getSnapshots: (...args) => ipcRenderer.invoke(IPC_CHANNELS.COLLECTORS_GET_SNAPSHOTS, ...args),
    testConnection: (...args) =>
      ipcRenderer.invoke(IPC_CHANNELS.COLLECTORS_TEST_CONNECTION, ...args)
  },
  appTracker: {
    getStatus: (...args) => ipcRenderer.invoke(IPC_CHANNELS.APP_TRACKER_GET_STATUS, ...args),
    setEnabled: (...args) => ipcRenderer.invoke(IPC_CHANNELS.APP_TRACKER_SET_ENABLED, ...args),
    scanApps: (...args) => ipcRenderer.invoke(IPC_CHANNELS.APP_TRACKER_SCAN_APPS, ...args),
    getDailyStats: (...args) =>
      ipcRenderer.invoke(IPC_CHANNELS.APP_TRACKER_GET_DAILY_STATS, ...args),
    getWeeklyStats: week => ipcRenderer.invoke(IPC_CHANNELS.APP_TRACKER_GET_WEEKLY_STATS, week),
    getMonthlyStats: (...args) =>
      ipcRenderer.invoke(IPC_CHANNELS.APP_TRACKER_GET_MONTHLY_STATS, ...args),
    checkPermission: (...args) =>
      ipcRenderer.invoke(IPC_CHANNELS.APP_TRACKER_CHECK_PERMISSION, ...args),
    previewRedaction: (input: PreviewRedactionInput) =>
      ipcRenderer.invoke(IPC_CHANNELS.APP_TRACKER_PREVIEW_REDACTION, input)
  },
  system: {
    getInfo: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_GET_INFO),
    selectDirectory: (options?: SelectDirectoryOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_SELECT_DIRECTORY, options),
    selectFile: (options?: SelectFileOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_SELECT_FILE, options),
    openExternal: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_OPEN_EXTERNAL, url),
    openPath: (targetPath: string) => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_OPEN_PATH, targetPath),
    getAutoStart: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_GET_AUTO_START),
    setAutoStart: (enabled: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_SET_AUTO_START, enabled),
    openQuickNoteWindow: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_OPEN_QUICK_NOTE_WINDOW),
    hideQuickNoteWindow: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_HIDE_QUICK_NOTE_WINDOW),
    getQuickNoteShortcutStatus: () =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_GET_QUICK_NOTE_SHORTCUT_STATUS),
    setQuickNoteShortcut: (shortcut: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_SET_QUICK_NOTE_SHORTCUT, shortcut),
    getQuickNotePasteShortcutStatus: () =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_GET_QUICK_NOTE_PASTE_SHORTCUT_STATUS),
    setQuickNotePasteShortcut: (shortcut: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_SET_QUICK_NOTE_PASTE_SHORTCUT, shortcut),
    onQuickNotePaste: (listener: () => void) => {
      const wrapped = () => listener();
      ipcRenderer.on(IPC_CHANNELS.SYSTEM_QUICK_NOTE_PASTE_AVAILABLE, wrapped);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.SYSTEM_QUICK_NOTE_PASTE_AVAILABLE, wrapped);
    },
    takeQuickNotePaste: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_TAKE_QUICK_NOTE_PASTE),
    getDataLocation: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_GET_DATA_LOCATION),
    selectDataLocation: (options?: SelectDirectoryOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_SELECT_DATA_LOCATION, options),
    changeDataLocation: (input: ChangeDataLocationInput) =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_CHANGE_DATA_LOCATION, input),
    resetDataLocation: (options?: ResetDataLocationOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_RESET_DATA_LOCATION, options),
    relaunchApp: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_RELAUNCH_APP),
    consumePendingDeepLinks: () =>
      ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_CONSUME_PENDING_DEEP_LINKS),
    onDeepLinkEvent: (listener: (event: DeepLinkUiEvent) => void) => {
      const wrapped = (_ipcEvent: IpcRendererEvent, payload: DeepLinkUiEvent) => {
        listener(payload);
      };
      ipcRenderer.on(IPC_CHANNELS.SYSTEM_DEEP_LINK_EVENT, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.SYSTEM_DEEP_LINK_EVENT, wrapped);
      };
    }
  },
  settings: {
    getAll: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_ALL),
    updateSection: <K extends SettingsSectionKey>(key: K, value: AppSettingsMap[K]) =>
      ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE_SECTION, key, value),
    setSecret: (key: string, value: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET_SECRET, key, value),
    hasSecret: (key: string) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_HAS_SECRET, key),
    deleteSecret: (key: string) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_DELETE_SECRET, key)
  },
  workdesk: {
    status: () => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_STATUS),
    listQuestions: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_LIST_QUESTIONS, input),
    getQuestion: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_GET_QUESTION, input),
    saveQuestion: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_SAVE_QUESTION, input),
    deleteQuestion: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_DELETE_QUESTION, input),
    addQuestionNote: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_ADD_QUESTION_NOTE, input),
    deleteQuestionNote: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_DELETE_QUESTION_NOTE, input),
    confirmQuestion: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_CONFIRM_QUESTION, input),
    listDecisions: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_LIST_DECISIONS, input),
    saveDecision: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_SAVE_DECISION, input),
    deleteDecision: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_DELETE_DECISION, input),
    listEvents: () => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_LIST_EVENTS),
    saveEvent: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_SAVE_EVENT,input),
    cancelEvent: ref => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_CANCEL_EVENT,ref),
    getCandidateSource: ref => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_GET_CANDIDATE_SOURCE,ref),
    getSourceCandidate: targetId => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_GET_SOURCE_CANDIDATE,targetId),
    listCandidates: date => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_LIST_CANDIDATES,date),
    refreshCandidates: date => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_REFRESH_CANDIDATES,date),
    dismissCandidate: ref => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_DISMISS_CANDIDATE,ref),
    acceptCandidate: input => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,input),
    onOpenEvent: listener => {
      const wrapped = (_event: IpcRendererEvent, eventId: string) => listener(eventId);
      ipcRenderer.on(IPC_CHANNELS.WORKDESK_OPEN_EVENT,wrapped);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.WORKDESK_OPEN_EVENT,wrapped);
    },
    capture: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_CAPTURE, input),
    listRecords: (filter) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_LIST_RECORDS, filter),
    getRecord: (id) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_GET_RECORD, id),
    archiveRecord: (ref) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_ARCHIVE_RECORD, ref),
    trashRecord: (ref) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_TRASH_RECORD, ref),
    deriveTask: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_DERIVE_TASK, input),
    listTaskMeta: () => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_LIST_TASK_META),
    updateTask: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_UPDATE_TASK, input),
    trashTask: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_TRASH_TASK, input),
    listTrash: () => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_LIST_TRASH),
    restoreTrash: (ref) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_RESTORE_TRASH, ref),
    purgeTrash: (ref) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_PURGE_TRASH, ref),
    saveOutcome: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_SAVE_OUTCOME, input),
    deleteOutcome: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_DELETE_OUTCOME, input),
    listOutcomes: (filter) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_LIST_OUTCOMES, filter),
    reviewOutcome: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_REVIEW_OUTCOME, input),
    getMaterialPolicy: () => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_GET_MATERIAL_POLICY),
    updateMaterialPolicy: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_UPDATE_MATERIAL_POLICY, input),
    resetMaterialPolicy: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_RESET_MATERIAL_POLICY, input),
    previewMaterials: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_PREVIEW_MATERIALS, input),
    modelRoadmap: () => ipcRenderer.invoke(IPC_CHANNELS.WORKDESK_MODEL_ROADMAP),
    onReminder: listener => {
      const wrapped = (_event: IpcRendererEvent, notices: import('@shared/types').WorkdeskReminderNotice[]) => listener(notices);
      ipcRenderer.on(IPC_CHANNELS.WORKDESK_REMINDER, wrapped);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.WORKDESK_REMINDER, wrapped);
    },
    onOpenTask: listener => {
      const wrapped = (_event: IpcRendererEvent, planId: string) => listener(planId);
      ipcRenderer.on(IPC_CHANNELS.WORKDESK_OPEN_TASK, wrapped);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.WORKDESK_OPEN_TASK, wrapped);
    },
    onChanged: listener => {
      const wrapped = (_event: IpcRendererEvent, change: import('@shared/types').WorkdeskChange) => listener(change);
      ipcRenderer.on(IPC_CHANNELS.WORKDESK_CHANGED, wrapped);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.WORKDESK_CHANGED, wrapped);
    }
  },
  notes: {
    list: (filter?: ListQuickNotesFilter) => ipcRenderer.invoke(IPC_CHANNELS.NOTES_LIST, filter),
    create: (input: CreateQuickNoteInput) => ipcRenderer.invoke(IPC_CHANNELS.NOTES_CREATE, input),
    update: (id: string, patch: UpdateQuickNoteInput) =>
      ipcRenderer.invoke(IPC_CHANNELS.NOTES_UPDATE, id, patch),
    delete: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.NOTES_DELETE, id),
    onChanged: (listener: (event: NotesChangedEvent) => void) => {
      const wrapped = (_ipcEvent: IpcRendererEvent, payload: NotesChangedEvent) => {
        listener(payload);
      };
      ipcRenderer.on(IPC_CHANNELS.NOTES_CHANGED, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.NOTES_CHANGED, wrapped);
      };
    }
  },
  wechat: {
    previewImport: (input: WeChatImportInput) =>
      ipcRenderer.invoke(IPC_CHANNELS.WECHAT_PREVIEW_IMPORT, input),
    importPasted: (input: WeChatImportInput) =>
      ipcRenderer.invoke(IPC_CHANNELS.WECHAT_IMPORT_PASTED, input),
    listImports: (filter?: ListWeChatImportsFilter) =>
      ipcRenderer.invoke(IPC_CHANNELS.WECHAT_LIST_IMPORTS, filter),
    deleteImport: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.WECHAT_DELETE_IMPORT, id)
  },
  markdown: {
    listFiles: (kind: 'daily' | 'weekly' | 'monthly') =>
      ipcRenderer.invoke(IPC_CHANNELS.MARKDOWN_LIST_FILES, kind),
    readDocument: (kind: MarkdownDocKind, periodKey?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.MARKDOWN_READ_DOCUMENT, kind, periodKey),
    saveUserZone: (
      kind: 'daily' | 'weekly' | 'monthly',
      periodKey: string,
      userMarkdown: string,
      expectedSha256?: string | null
    ) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.MARKDOWN_SAVE_USER_ZONE,
        kind,
        periodKey,
        userMarkdown,
        expectedSha256
      ),
    readRawFile: (relativePath: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.MARKDOWN_READ_RAW_FILE, relativePath),
    saveRawFile: (relativePath: string, content: string, expectedSha256?: string, options?: { exclusiveCreate?: boolean; expectedVaultPath?: string }) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.MARKDOWN_SAVE_RAW_FILE,
        relativePath,
        content,
        expectedSha256,
        options
      ).then(result => {
        if (result.ok && typeof result.data.previous === 'string') {
          for (const listener of roadmapListeners) {
            try { listener(result.data.previous, content); } catch { /* Local save already succeeded. */ }
          }
          delete result.data.previous;
        }
        return result;
      }),
    onRoadmapSaved: listener => {
      roadmapListeners.add(listener);
      return () => { roadmapListeners.delete(listener); };
    },
    getVaultStatus: () => ipcRenderer.invoke(IPC_CHANNELS.MARKDOWN_GET_VAULT_STATUS),
    onFileChanged: (listener: (event: MarkdownFileChangedEvent) => void) => {
      const wrapped = (_ipcEvent: IpcRendererEvent, payload: MarkdownFileChangedEvent) => {
        listener(payload);
      };
      ipcRenderer.on(IPC_CHANNELS.MARKDOWN_FILE_CHANGED, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.MARKDOWN_FILE_CHANGED, wrapped);
      };
    }
  },
  scheduler: {
    listJobs: () => ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_LIST_JOBS),
    upsertJob: (input: UpsertScheduledJobInput) =>
      ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_UPSERT_JOB, input),
    deleteJob: (jobId: string) => ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_DELETE_JOB, jobId),
    toggleJob: (jobId: string, enabled: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_TOGGLE_JOB, jobId, enabled),
    runNow: (jobId: string, options?: RunJobNowOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_RUN_NOW, jobId, options),
    listRuns: (filter?: ListJobRunsFilter) =>
      ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_LIST_RUNS, filter),
    deleteRun: (runId: string) => ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_DELETE_RUN, runId),
    getRunDetail: (runId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_GET_RUN_DETAIL, runId),
    retryRun: (runId: string) => ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_RETRY_RUN, runId),
    validateCron: (cronExpr: string, timezone?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_VALIDATE_CRON, cronExpr, timezone),
    parseNaturalLanguage: (prompt: string, today: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_PARSE_NL, prompt, today),
    onRunUpdated: (listener: (run: JobRunRecord) => void) => {
      const wrapped = (_ipcEvent: IpcRendererEvent, payload: JobRunRecord) => {
        listener(payload);
      };
      ipcRenderer.on(IPC_CHANNELS.SCHEDULER_RUN_UPDATED, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.SCHEDULER_RUN_UPDATED, wrapped);
      };
    }
  },
  vaultSync: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.VAULT_SYNC_GET_STATUS),
    initOrConnect: (input) => ipcRenderer.invoke(IPC_CHANNELS.VAULT_SYNC_INIT_OR_CONNECT, input),
    syncNow: (options) => ipcRenderer.invoke(IPC_CHANNELS.VAULT_SYNC_SYNC_NOW, options),
    testConnection: (override) =>
      ipcRenderer.invoke(IPC_CHANNELS.VAULT_SYNC_TEST_CONNECTION, override),
    onStatusChanged(listener) {
      const channel = IPC_CHANNELS.VAULT_SYNC_STATUS_CHANGED;
      const handle = (_: IpcRendererEvent, status: import('@shared/types').VaultSyncStatus) =>
        listener(status);
      ipcRenderer.on(channel, handle);
      return () => {
        ipcRenderer.removeListener(channel, handle);
      };
    }
  },
  ai: {
    splitCapture: (content, at, forceAi) => ipcRenderer.invoke(IPC_CHANNELS.AI_SPLIT_CAPTURE, content, at, forceAi),
    detectMagpie: () => ipcRenderer.invoke(IPC_CHANNELS.AI_DETECT_MAGPIE),
    detectCcSwitch: (dbPath?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_DETECT_CC_SWITCH, dbPath),
    importCcSwitchProfile: (input: ImportCcSwitchProfileInput) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_IMPORT_CC_SWITCH_PROFILE, input),
    testProfile: (profileId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_TEST_PROFILE, profileId),
    listClaudeModels: () => ipcRenderer.invoke(IPC_CHANNELS.AI_LIST_CLAUDE_MODELS),
    listProfileModels: (profileId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_LIST_PROFILE_MODELS, profileId),
    listModels: (provider?: AiProviderKind) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_LIST_MODELS, provider),
    testProvider: (provider?: AiProviderKind) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_TEST_PROVIDER, provider),
    getPrompts: () => ipcRenderer.invoke(IPC_CHANNELS.AI_GET_PROMPTS),
    savePrompts: (input: PromptsUpdate) => ipcRenderer.invoke(IPC_CHANNELS.AI_SAVE_PROMPTS, input),
    resetPrompts: () => ipcRenderer.invoke(IPC_CHANNELS.AI_RESET_PROMPTS)
  },
  pipeline: {
    generateDaily: (request: DailyPipelineRequest) =>
      ipcRenderer.invoke(IPC_CHANNELS.PIPELINE_GENERATE_DAILY, request),
    generateWeekly: request => ipcRenderer.invoke(IPC_CHANNELS.PIPELINE_GENERATE_WEEKLY, request),
    generateQuarterly: request => ipcRenderer.invoke(IPC_CHANNELS.PIPELINE_GENERATE_QUARTERLY, request),
    generateYearly: request => ipcRenderer.invoke(IPC_CHANNELS.PIPELINE_GENERATE_YEARLY, request),
    organizeMaterials: consent => ipcRenderer.invoke(IPC_CHANNELS.PIPELINE_ORGANIZE_MATERIALS, consent),
    generateMonthly: (request: MonthlyPipelineRequest) =>
      ipcRenderer.invoke(IPC_CHANNELS.PIPELINE_GENERATE_MONTHLY, request),
    listSummaries: (filter?: ListSummariesFilter) =>
      ipcRenderer.invoke(IPC_CHANNELS.PIPELINE_LIST_SUMMARIES, filter),
    listMilestones: (filter?: ListMilestonesFilter) =>
      ipcRenderer.invoke(IPC_CHANNELS.PIPELINE_LIST_MILESTONES, filter),
    adoptMilestone: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.PIPELINE_ADOPT_MILESTONE, id),
    dismissMilestone: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.PIPELINE_DISMISS_MILESTONE, id),
    onProgress: (listener: (event: PipelineProgressEvent) => void) => {
      const wrapped = (_ipcEvent: IpcRendererEvent, payload: PipelineProgressEvent) => {
        listener(payload);
      };
      ipcRenderer.on(IPC_CHANNELS.PIPELINE_PROGRESS, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.PIPELINE_PROGRESS, wrapped);
      };
    }
  },
  wiki: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.WIKI_LIST),
    read: (slug) => ipcRenderer.invoke(IPC_CHANNELS.WIKI_READ, slug),
    save: (page) => ipcRenderer.invoke(IPC_CHANNELS.WIKI_SAVE, page),
    delete: (slug, revision) => ipcRenderer.invoke(IPC_CHANNELS.WIKI_DELETE, slug, revision),
    readAsset: (path) => ipcRenderer.invoke(IPC_CHANNELS.WIKI_READ_ASSET, path),
    readIndex: () => ipcRenderer.invoke(IPC_CHANNELS.WIKI_READ_INDEX),
    readLog: () => ipcRenderer.invoke(IPC_CHANNELS.WIKI_READ_LOG),
    readings: () => ipcRenderer.invoke(IPC_CHANNELS.WIKI_READINGS),
    getGraph: () => ipcRenderer.invoke(IPC_CHANNELS.WIKI_GET_GRAPH),
    planIngest: (sources) => ipcRenderer.invoke(IPC_CHANNELS.WIKI_PLAN_INGEST, sources),
    applyIngest: (token) => ipcRenderer.invoke(IPC_CHANNELS.WIKI_APPLY_INGEST, token),
    query: (question) => ipcRenderer.invoke(IPC_CHANNELS.WIKI_QUERY, question),
    saveQueryAnswer: (question, result) => ipcRenderer.invoke(IPC_CHANNELS.WIKI_SAVE_QUERY_ANSWER, question, result),
    lint: (deep) => ipcRenderer.invoke(IPC_CHANNELS.WIKI_LINT, deep),
  },
  knowledge: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_LIST),
    read: (fileName) => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_READ, fileName),
    save: (input) => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_SAVE, input),
    delete: (fileName) => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_DELETE, fileName),
    saveImage: (input) => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_SAVE_IMAGE, input),
    readAsset: (relativePath) => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_READ_ASSET, relativePath),
    importMarkdown: () => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_IMPORT_MARKDOWN)
  }
};

contextBridge.exposeInMainWorld('dailyPulse', api);
