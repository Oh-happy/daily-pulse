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
  wikiParentNodeToken?: string | null;
  lastRevisionId: number;
  lastAiSha256: string | null;
  lastUserSha256: string | null;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export type FeishuPlanStatus = '待开始' | '进行中' | '已完成';
export type FeishuPlanPriority = '高' | '中' | '低';
export type FeishuMilestoneCategoryLabel =
  '技术突破' | '项目交付' | '能力跃迁' | '方法沉淀' | '其他';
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

export interface FeishuWriteResult {
  documentId: string;
  documentUrl: string;
  revisionId: number;
  created: boolean;
}
export function isSecureLink(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https:\/\/[^/?#]/i.test(value) || /[\s\\]/.test(value))
    return false;
  try {
    const u = new URL(value);
    return !u.username && !u.password && u.protocol === 'https:';
  } catch {
    return false;
  }
}
