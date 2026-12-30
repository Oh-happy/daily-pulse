import type { QuestionFilter, DecisionFilter, ClarifyRef, WorkdeskQuestion, WorkdeskQuestionDetail, WorkdeskQuestionNote, WorkdeskDecision, WorkdeskSaveQuestionInput, WorkdeskConfirmQuestionInput, WorkdeskConfirmQuestionResult, WorkdeskSaveDecisionInput } from '../types/workdesk';
import type { WikiPageMeta, WikiPageDocument, WikiPageInput, WikiIngestSource, WikiIngestPlan, WikiGraphData, WikiQueryResult, WikiLintReport } from '../wiki';
import type { ReadingItem } from '../reading';
import type { ParsedScheduledJobDraft } from '../scheduler-rules';
import type {
  KnowledgeNoteDocument,
  KnowledgeNoteMeta,
  SaveKnowledgeImageInput,
  SaveKnowledgeNoteInput
} from '../knowledge';
import type {
  WorkdeskCandidate, WorkdeskCandidateSource, WorkdeskCandidateAcceptance, WorkdeskCandidateResult, WorkdeskEvent, WorkdeskEventInput, WorkdeskEventRef,
  WorkdeskCaptureInput, WorkdeskChange, WorkdeskDeriveTaskInput, WorkdeskMaterialsInput,
  WorkdeskMaterialsPreview, WorkdeskOutcome, WorkdeskOutcomeDeleteInput, WorkdeskOutcomeFilter, WorkdeskOutcomeReviewInput,
  WorkdeskRecord, WorkdeskRecordFilter, WorkdeskRecordRef, WorkdeskReminderNotice, WorkdeskSaveOutcomeInput, WorkdeskStatus,
  WorkdeskTaskMeta, WorkdeskTaskRef, WorkdeskTaskResult, WorkdeskTaskUpdateInput,
  WorkdeskTrashItem, WorkdeskTrashRef
} from '../types/workdesk';
import type { FeishuBitableInitResult, FeishuDocListItem, FeishuDualZoneDoc, FeishuMilestoneRecord, FeishuPlanRecord, FeishuWorkspaceConfig, FeishuWorkspaceStatus, FeishuWorkspaceTestResult, ListFeishuMilestonesFilter, ListFeishuPlansFilter, UpsertFeishuPlanInput } from '../types/feishu-workspace';
import type {
  VaultGitSyncConfig,
  VaultSyncStatus,
  VaultSyncInitInput,
  VaultSyncResult,
  VaultSyncNowOptions,
  VaultSyncTestResult
} from '@shared/types';
import type {
  AiLocalPaths,
  CollectorId,
  CollectorResult,
  CollectorTestResult,
  CollectorCatalogItem
} from '../types/collector';
import type {
  AppUsageReport,
  DiscoveredApp,
  PreviewRedactionInput,
  TrackerPermission,
  TrackerStatus
} from '../types/app-tracker';
import type {
  AiModelOption,
  AiProviderKind,
  AiProviderTestResult,
  AppSettingsMap,
  AutoStartStatus,
  CcSwitchDetectResult,
  ChangeDataLocationInput,
  ChangeDataLocationResult,
  CreateQuickNoteInput,
  CronValidationResult,
  DailyPipelineRequest,
  DailyPipelineResult,
  DataLocationInfo,
  DeepLinkUiEvent,
  GrowthMilestone,
  ImportCcSwitchProfileInput,
  ImportCcSwitchProfileResult,
  IpcResult,
  JobRunRecord,
  ListJobRunsFilter,
  ListMilestonesFilter,
  ListQuickNotesFilter,
  ListSummariesFilter,
  ListWeChatImportsFilter,
  MagpieDetectResult,
  MarkdownDocKind,
  MarkdownDocumentListItem,
  MarkdownFileChangedEvent,
  WeeklyPipelineRequest, WeeklyPipelineResult, YearlyPipelineRequest, YearlyPipelineResult, QuarterlyPipelineRequest, QuarterlyPipelineResult, ReportMaterialOrganization,
  MonthlyPipelineRequest,
  MonthlyPipelineResult,
  NotesChangedEvent,
  ParsedDualZoneDocument,
  PipelineProgressEvent,
  PromptsConfig,
  PromptsUpdate,
  QuickNote,
  RawMarkdownFile,
  ResetDataLocationOptions,
  RunJobNowOptions,
  ScheduledJob,
  SelectDirectoryOptions,
  SelectFileOptions,
  SettingsSectionKey,
  QuickNotePastePayload,
  ShortcutRegistrationResult,
  SummaryRecord,
  SystemInfo,
  UpdateQuickNoteInput,
  UpsertScheduledJobInput,
  VaultStatus,
  WeChatImportInput,
  WeChatImportPreviewResult,
  WeChatImportRecord,
  WeChatImportSaveResult
} from '../types';

import type { MobileBridgeStatus, MobileBridgeConfig, MobileDeviceRecord, MobilePairingPayload } from '../types/mobile';

import type { ArticleInput, ArticleResult, ChatInput, ChatResult, ApplyInput } from '../types/review-chat';

export interface DailyPulseApi {
  reading: { summarizeArticle(input: ArticleInput): Promise<IpcResult<ArticleResult>> };
  reviewChat: {
    onOpen(listener: (target: 'chat' | 'search') => void): () => void;
    send(input: ChatInput): Promise<IpcResult<ChatResult>>;
    cancel(): Promise<IpcResult<void>>;
    apply(input: ApplyInput): Promise<IpcResult<{ warning?: string }>>;
  };
  browser: {
    clearCache: () => Promise<IpcResult<void>>;
    getState: () => Promise<IpcResult<import('../types').BrowserState>>;
    openUrl: (
      url: string,
      options?: { newTab?: boolean }
    ) => Promise<IpcResult<import('../types').BrowserState>>;
    activateTab: (tabId: string) => Promise<IpcResult<import('../types').BrowserState>>;
    closeTab: (tabId: string) => Promise<IpcResult<import('../types').BrowserState>>;
    navigate: (tabId: string, url: string) => Promise<IpcResult<import('../types').BrowserState>>;
    goBack: (tabId: string) => Promise<IpcResult<import('../types').BrowserState>>;
    goForward: (tabId: string) => Promise<IpcResult<import('../types').BrowserState>>;
    reload: (tabId: string) => Promise<IpcResult<import('../types').BrowserState>>;
    stop: (tabId: string) => Promise<IpcResult<import('../types').BrowserState>>;
    capturePage: (
      tabId: string,
      maxChars?: number,
      options?: import('../types').BrowserCaptureOptions
    ) => Promise<IpcResult<import('../types').BrowserCapture>>;
    importDocument: () => Promise<IpcResult<import('../types').ImportedDocumentCapture | null>>;
    setBounds: (bounds: import('../types').BrowserBounds) => Promise<IpcResult<void>>;
    onStateChanged: (
      listener: (state: import('../types').BrowserState) => void
    ) => () => void;
  };
  mobileBridge: {
    getStatus: () => Promise<IpcResult<MobileBridgeStatus>>;
    start: (config: MobileBridgeConfig) => Promise<IpcResult<MobileBridgeStatus>>;
    stop: () => Promise<IpcResult<MobileBridgeStatus>>;
    createPairingCode: (url?: string) => Promise<IpcResult<MobilePairingPayload>>;
    listDevices: () => Promise<IpcResult<MobileDeviceRecord[]>>;
    revokeDevice: (id: string) => Promise<IpcResult<void>>;
    revokeAllDevices: () => Promise<IpcResult<void>>;
  };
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
      kind: 'daily' | 'weekly' | 'monthly',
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
  collectors: {
    detectAiLocalPaths: () => Promise<IpcResult<AiLocalPaths>>;
    getCatalog: () => Promise<IpcResult<CollectorCatalogItem[]>>;
    runOne: (id: CollectorId, date: string) => Promise<IpcResult<CollectorResult>>;
    runAll: (date: string) => Promise<IpcResult<CollectorResult[]>>;
    getSnapshots: (date: string) => Promise<IpcResult<CollectorResult[]>>;
    testConnection: (id: CollectorId) => Promise<IpcResult<CollectorTestResult>>;
  };
  appTracker: {
    getStatus: () => Promise<IpcResult<TrackerStatus>>;
    setEnabled: (enabled: boolean) => Promise<IpcResult<TrackerStatus>>;
    scanApps: () => Promise<IpcResult<DiscoveredApp[]>>;
    getDailyStats: (date: string) => Promise<IpcResult<AppUsageReport>>;
    getWeeklyStats: (week: string) => Promise<IpcResult<AppUsageReport>>;
    getMonthlyStats: (month: string) => Promise<IpcResult<AppUsageReport>>;
    checkPermission: () => Promise<IpcResult<TrackerPermission>>;
    previewRedaction: (input: PreviewRedactionInput) => Promise<IpcResult<string>>;
  };
  system: {
    getInfo: () => Promise<IpcResult<SystemInfo>>;
    selectDirectory: (options?: SelectDirectoryOptions) => Promise<IpcResult<string | null>>;
    selectFile: (options?: SelectFileOptions) => Promise<IpcResult<string | null>>;
    openExternal: (url: string) => Promise<IpcResult<void>>;
    openPath: (targetPath: string) => Promise<IpcResult<void>>;
    getAutoStart: () => Promise<IpcResult<AutoStartStatus>>;
    setAutoStart: (enabled: boolean) => Promise<IpcResult<AutoStartStatus>>;
    openQuickNoteWindow: () => Promise<IpcResult<void>>;
    hideQuickNoteWindow: () => Promise<IpcResult<void>>;
    getQuickNoteShortcutStatus: () => Promise<IpcResult<ShortcutRegistrationResult>>;
    setQuickNoteShortcut: (shortcut: string) => Promise<IpcResult<ShortcutRegistrationResult>>;
    getQuickNotePasteShortcutStatus: () => Promise<IpcResult<ShortcutRegistrationResult>>;
    setQuickNotePasteShortcut: (shortcut: string) => Promise<IpcResult<ShortcutRegistrationResult>>;
    onQuickNotePaste: (listener: () => void) => () => void;
    takeQuickNotePaste: () => Promise<IpcResult<QuickNotePastePayload | null>>;
    getDataLocation: () => Promise<IpcResult<DataLocationInfo>>;
    selectDataLocation: (options?: SelectDirectoryOptions) => Promise<IpcResult<string | null>>;
    changeDataLocation: (
      input: ChangeDataLocationInput
    ) => Promise<IpcResult<ChangeDataLocationResult>>;
    resetDataLocation: (
      options?: ResetDataLocationOptions
    ) => Promise<IpcResult<ChangeDataLocationResult>>;
    relaunchApp: () => Promise<IpcResult<void>>;
    consumePendingDeepLinks: () => Promise<IpcResult<DeepLinkUiEvent[]>>;
    onDeepLinkEvent: (listener: (event: DeepLinkUiEvent) => void) => () => void;
  };
  settings: {
    getAll: () => Promise<IpcResult<AppSettingsMap>>;
    updateSection: <K extends SettingsSectionKey>(
      key: K,
      value: AppSettingsMap[K]
    ) => Promise<IpcResult<AppSettingsMap[K]>>;
    setSecret: (key: string, value: string) => Promise<IpcResult<void>>;
    hasSecret: (key: string) => Promise<IpcResult<boolean>>;
    deleteSecret: (key: string) => Promise<IpcResult<void>>;
  };
  workdesk: {
    status: () => Promise<IpcResult<WorkdeskStatus>>;
    listQuestions: (filter?: QuestionFilter) => Promise<IpcResult<WorkdeskQuestion[]>>;
    getQuestion: (id: string) => Promise<IpcResult<WorkdeskQuestionDetail | null>>;
    saveQuestion: (input: WorkdeskSaveQuestionInput) => Promise<IpcResult<WorkdeskQuestion>>;
    deleteQuestion: (input: ClarifyRef) => Promise<IpcResult<void>>;
    addQuestionNote: (input: { requestId: string; questionId: string; content: string }) => Promise<IpcResult<WorkdeskQuestionNote>>;
    deleteQuestionNote: (input: { id: string; questionId: string }) => Promise<IpcResult<void>>;
    confirmQuestion: (input: WorkdeskConfirmQuestionInput) => Promise<IpcResult<WorkdeskConfirmQuestionResult>>;
    listDecisions: (filter?: DecisionFilter) => Promise<IpcResult<WorkdeskDecision[]>>;
    saveDecision: (input: WorkdeskSaveDecisionInput) => Promise<IpcResult<WorkdeskDecision>>;
    deleteDecision: (input: ClarifyRef) => Promise<IpcResult<void>>;
    listEvents: () => Promise<IpcResult<WorkdeskEvent[]>>;
    saveEvent: (input: WorkdeskEventInput) => Promise<IpcResult<WorkdeskEvent>>;
    cancelEvent: (ref: WorkdeskEventRef) => Promise<IpcResult<WorkdeskEvent>>;
    getCandidateSource: (ref: WorkdeskRecordRef) => Promise<IpcResult<WorkdeskCandidateSource>>;
    getSourceCandidate: (targetId: string) => Promise<IpcResult<WorkdeskCandidate | null>>;
    listCandidates: (date?: string) => Promise<IpcResult<WorkdeskCandidate[]>>;
    refreshCandidates: (date: string) => Promise<IpcResult<WorkdeskCandidate[]>>;
    dismissCandidate: (ref: WorkdeskRecordRef) => Promise<IpcResult<WorkdeskCandidate>>;
    acceptCandidate: (input: WorkdeskCandidateAcceptance) => Promise<IpcResult<WorkdeskCandidateResult>>;
    onOpenEvent: (listener: (eventId: string) => void) => () => void;
    capture: (input: WorkdeskCaptureInput) => Promise<IpcResult<WorkdeskRecord>>;
    listRecords: (filter?: WorkdeskRecordFilter) => Promise<IpcResult<WorkdeskRecord[]>>;
    getRecord: (id: string) => Promise<IpcResult<WorkdeskRecord | null>>;
    archiveRecord: (ref: WorkdeskRecordRef) => Promise<IpcResult<WorkdeskRecord>>;
    trashRecord: (ref: WorkdeskRecordRef) => Promise<IpcResult<WorkdeskRecord>>;
    deriveTask: (input: WorkdeskDeriveTaskInput) => Promise<IpcResult<WorkdeskTaskResult>>;
    listTaskMeta: () => Promise<IpcResult<WorkdeskTaskMeta[]>>;
    updateTask: (input: WorkdeskTaskUpdateInput) => Promise<IpcResult<WorkdeskTaskResult>>;
    trashTask: (input: WorkdeskTaskRef) => Promise<IpcResult<WorkdeskTaskResult>>;
    listTrash: () => Promise<IpcResult<WorkdeskTrashItem[]>>;
    restoreTrash: (ref: WorkdeskTrashRef) => Promise<IpcResult<WorkdeskRecord | WorkdeskTaskResult>>;
    purgeTrash: (ref: WorkdeskTrashRef) => Promise<IpcResult<void>>;
    saveOutcome: (input: WorkdeskSaveOutcomeInput) => Promise<IpcResult<WorkdeskOutcome>>;
    deleteOutcome: (input: WorkdeskOutcomeDeleteInput) => Promise<IpcResult<void>>;
    listOutcomes: (filter?: WorkdeskOutcomeFilter) => Promise<IpcResult<WorkdeskOutcome[]>>;
    reviewOutcome: (input: WorkdeskOutcomeReviewInput) => Promise<IpcResult<WorkdeskOutcome>>;
    getMaterialPolicy: () => Promise<IpcResult<import('../material-policy').MaterialPolicySnapshot>>;
    updateMaterialPolicy: (input: import('../material-policy').MaterialPolicyUpdateInput) => Promise<IpcResult<import('../material-policy').MaterialPolicySnapshot>>;
    resetMaterialPolicy: (input: import('../material-policy').MaterialPolicyResetInput) => Promise<IpcResult<import('../material-policy').MaterialPolicySnapshot>>;
    previewMaterials: (input: WorkdeskMaterialsInput) => Promise<IpcResult<WorkdeskMaterialsPreview>>;
    modelRoadmap: () => Promise<IpcResult<string | null>>;
    onChanged: (listener: (event: WorkdeskChange) => void) => () => void;
    onReminder: (listener: (notices: WorkdeskReminderNotice[]) => void) => () => void;
    onOpenTask: (listener: (planId: string) => void) => () => void;
  };
  notes: {
    list: (filter?: ListQuickNotesFilter) => Promise<IpcResult<QuickNote[]>>;
    create: (input: CreateQuickNoteInput) => Promise<IpcResult<QuickNote>>;
    update: (id: string, patch: UpdateQuickNoteInput) => Promise<IpcResult<QuickNote>>;
    delete: (id: string) => Promise<IpcResult<boolean>>;
    onChanged: (listener: (event: NotesChangedEvent) => void) => () => void;
  };
  wechat: {
    previewImport: (input: WeChatImportInput) => Promise<IpcResult<WeChatImportPreviewResult>>;
    importPasted: (input: WeChatImportInput) => Promise<IpcResult<WeChatImportSaveResult>>;
    listImports: (filter?: ListWeChatImportsFilter) => Promise<IpcResult<WeChatImportRecord[]>>;
    deleteImport: (id: string) => Promise<IpcResult<boolean>>;
  };
  markdown: {
    listFiles: (kind: 'daily' | 'weekly' | 'monthly') => Promise<IpcResult<MarkdownDocumentListItem[]>>;
    readDocument: (
      kind: MarkdownDocKind,
      periodKey?: string
    ) => Promise<IpcResult<ParsedDualZoneDocument | null>>;
    saveUserZone: (
      kind: 'daily' | 'weekly' | 'monthly',
      periodKey: string,
      userMarkdown: string,
      expectedSha256?: string | null
    ) => Promise<IpcResult<{ filePath: string; sha256: string }>>;
    readRawFile: (relativePath: string) => Promise<IpcResult<RawMarkdownFile | null>>;
    saveRawFile: (
      relativePath: string,
      content: string,
      expectedSha256?: string,
      options?: { exclusiveCreate?: boolean; expectedVaultPath?: string }
    ) => Promise<IpcResult<{ sha256: string; mtimeMs: number }>>;
    getVaultStatus: () => Promise<IpcResult<VaultStatus>>;
    onRoadmapSaved: (listener: (before: string, after: string) => void) => () => void;
    onFileChanged: (listener: (event: MarkdownFileChangedEvent) => void) => () => void;
  };
  wiki: {
    list: () => Promise<IpcResult<WikiPageMeta[]>>;
    read: (slug: string) => Promise<IpcResult<WikiPageDocument>>;
    save: (page: WikiPageInput) => Promise<IpcResult<WikiPageDocument>>;
    delete: (slug: string, revision: string) => Promise<IpcResult<void>>;
    readAsset: (path: string) => Promise<IpcResult<string | null>>;
    readIndex: () => Promise<IpcResult<string>>;
    readLog: () => Promise<IpcResult<string>>;
    readings: () => Promise<IpcResult<ReadingItem[]>>;
    getGraph: () => Promise<IpcResult<WikiGraphData>>;
    planIngest: (sources: WikiIngestSource[]) => Promise<IpcResult<WikiIngestPlan>>;
    applyIngest: (token: string) => Promise<IpcResult<string[]>>;
    query: (question: string) => Promise<IpcResult<WikiQueryResult>>;
    saveQueryAnswer: (question: string, result: WikiQueryResult) => Promise<IpcResult<WikiPageDocument>>;
    lint: (deep: boolean) => Promise<IpcResult<WikiLintReport>>;
  };
  knowledge: {
    list: () => Promise<IpcResult<KnowledgeNoteMeta[]>>;
    read: (fileName: string) => Promise<IpcResult<KnowledgeNoteDocument | null>>;
    save: (input: SaveKnowledgeNoteInput) => Promise<IpcResult<KnowledgeNoteDocument>>;
    delete: (fileName: string) => Promise<IpcResult<{ ok: true }>>;
    saveImage: (input: SaveKnowledgeImageInput) => Promise<IpcResult<{ relativePath: string }>>;
    readAsset: (relativePath: string) => Promise<IpcResult<string | null>>;
    importMarkdown: () => Promise<IpcResult<KnowledgeNoteDocument[]>>;
  };
  scheduler: {
    listJobs: () => Promise<IpcResult<ScheduledJob[]>>;
    upsertJob: (input: UpsertScheduledJobInput) => Promise<IpcResult<ScheduledJob>>;
    deleteJob: (jobId: string) => Promise<IpcResult<boolean>>;
    toggleJob: (jobId: string, enabled: boolean) => Promise<IpcResult<ScheduledJob>>;
    runNow: (jobId: string, options?: RunJobNowOptions) => Promise<IpcResult<JobRunRecord>>;
    listRuns: (filter?: ListJobRunsFilter) => Promise<IpcResult<JobRunRecord[]>>;
    deleteRun: (runId: string) => Promise<IpcResult<boolean>>;
    getRunDetail: (runId: string) => Promise<IpcResult<JobRunRecord | null>>;
    retryRun: (runId: string) => Promise<IpcResult<JobRunRecord>>;
    validateCron: (cronExpr: string, timezone?: string) => Promise<IpcResult<CronValidationResult>>;
    parseNaturalLanguage: (prompt: string, today: string) => Promise<IpcResult<ParsedScheduledJobDraft>>;
    onRunUpdated: (listener: (run: JobRunRecord) => void) => () => void;
  };
  vaultSync: {
    getStatus: () => Promise<IpcResult<VaultSyncStatus>>;
    initOrConnect: (input?: VaultSyncInitInput) => Promise<IpcResult<VaultSyncResult>>;
    syncNow: (options?: VaultSyncNowOptions) => Promise<IpcResult<VaultSyncResult>>;
    testConnection: (
      override?: Partial<VaultGitSyncConfig>
    ) => Promise<IpcResult<VaultSyncTestResult>>;
    onStatusChanged: (listener: (status: VaultSyncStatus) => void) => () => void;
  };
  ai: {
    splitCapture: (content: string, capturedAt: string, forceAi?: boolean) => Promise<IpcResult<{
      mode: 'ai' | 'local' | 'fallback';
      rows: import('../../renderer/lib/workdesk-manual-split').ManualCaptureRow[];
    }>>;
    detectMagpie: () => Promise<IpcResult<MagpieDetectResult>>;
    detectCcSwitch: (dbPath?: string) => Promise<IpcResult<CcSwitchDetectResult>>;
    importCcSwitchProfile: (
      input: ImportCcSwitchProfileInput
    ) => Promise<IpcResult<ImportCcSwitchProfileResult>>;
    testProfile: (profileId: string) => Promise<IpcResult<AiProviderTestResult>>;
    listClaudeModels: () => Promise<IpcResult<AiModelOption[]>>;
    listProfileModels: (profileId: string) => Promise<IpcResult<AiModelOption[]>>;
    listModels: (provider?: AiProviderKind) => Promise<IpcResult<AiModelOption[]>>;
    testProvider: (provider?: AiProviderKind) => Promise<IpcResult<AiProviderTestResult>>;
    getPrompts: () => Promise<IpcResult<PromptsConfig>>;
    savePrompts: (input: PromptsUpdate) => Promise<IpcResult<PromptsConfig>>;
    resetPrompts: () => Promise<IpcResult<PromptsConfig>>;
  };
  pipeline: {
    generateDaily: (request: DailyPipelineRequest) => Promise<IpcResult<DailyPipelineResult>>;
    generateWeekly: (request: WeeklyPipelineRequest) => Promise<IpcResult<WeeklyPipelineResult>>;
    generateQuarterly: (request: QuarterlyPipelineRequest) => Promise<IpcResult<QuarterlyPipelineResult>>;
    generateYearly: (request: YearlyPipelineRequest) => Promise<IpcResult<YearlyPipelineResult>>;
    organizeMaterials: (consent: import('../workdesk-consent').WorkdeskGenerationConsent) => Promise<IpcResult<ReportMaterialOrganization>>;
    generateMonthly: (request: MonthlyPipelineRequest) => Promise<IpcResult<MonthlyPipelineResult>>;
    listSummaries: (filter?: ListSummariesFilter) => Promise<IpcResult<SummaryRecord[]>>;
    listMilestones: (filter?: ListMilestonesFilter) => Promise<IpcResult<GrowthMilestone[]>>;
    adoptMilestone: (id: string) => Promise<IpcResult<GrowthMilestone & { feishuSyncWarning?: string }>>;
    dismissMilestone: (id: string) => Promise<IpcResult<GrowthMilestone>>;
    onProgress: (listener: (event: PipelineProgressEvent) => void) => () => void;
  };
}
