import type { StorageBackendMode, FeishuWriteResult } from './feishu-workspace';
import type { VaultSyncResult } from './vault-sync';
import type { AiProviderKind, AiRouting, PipelineAiProgress } from './ai';
import type { CollectorId, ExternalPushResult } from './collector';
import type { LocalDateString, LocalMonthString } from './common';
import type { GrowthMilestoneStatus } from './growth';

export type SummaryKind = 'daily' | 'monthly';

export type ReportKind = SummaryKind | 'weekly';
export interface WeeklyPipelineRequest {
  targetWeek: string;
  reportMode?: ReportMode;
}
export type WeeklyPipelineResult = Pick<MonthlyPipelineResult,
  'filePath' | 'relativePath' | 'dailyCountIncluded' | 'providerUsed' | 'modelUsed' |
  'generatedAt' | 'externalPushResults' | 'feishuSyncWarning'> & { targetWeek: string };

export type ReportMode = 'personal_review' | 'work_report';

export type PipelineStage =
  | 'collecting'
  | 'building_context'
  | 'generating'
  | 'writing'
  | 'pushing'
  | 'completed'
  | 'failed';

export interface PipelineProgressEvent {
  kind: ReportKind;
  periodKey: string;
  stage: PipelineStage;
  message: string;
  progress: number; // 0..100
  timestamp: string;
  detail?: string;
  failedStage?: PipelineStage;
  collectors?: { id: string; label: string; status: string; itemCount: number }[];
  ai?: PipelineAiProgress;
}

export interface DailyPipelineOptions {
  targetDate: LocalDateString;
  reportMode?: ReportMode;
  skipCollect?: boolean;
  collectorIds?: CollectorId[];
  pushExternal?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: PipelineProgressEvent) => void;
}

export interface DailyPipelineRequest {
  targetDate: LocalDateString;
  reportMode?: ReportMode;
  skipCollect?: boolean;
  collectorIds?: CollectorId[];
  pushExternal?: boolean;
}

export interface DailyPipelineResult extends AiRouting {
  storageMode?: StorageBackendMode;
  feishuDoc?: FeishuWriteResult;
  feishuSyncWarning?: string;
  vaultSyncResult?: Pick<VaultSyncResult, 'ok' | 'message' | 'outcome'>;
  targetDate: LocalDateString;
  filePath: string;
  relativePath: string;
  providerUsed: AiProviderKind;
  modelUsed: string;
  collectorStats: Record<string, { status: string; itemCount: number }>;
  externalPushResults: ExternalPushResult[];
  generatedAt: string;
}

export interface MonthlyPipelineOptions {
  targetMonth: LocalMonthString;
  reportMode?: ReportMode;
  signal?: AbortSignal;
  onProgress?: (event: PipelineProgressEvent) => void;
}

export interface MonthlyPipelineRequest {
  targetMonth: LocalMonthString;
  reportMode?: ReportMode;
}

export interface MonthlyPipelineResult extends AiRouting {
  storageMode?: StorageBackendMode;
  feishuDoc?: FeishuWriteResult;
  feishuSyncWarning?: string;
  vaultSyncResult?: Pick<VaultSyncResult, 'ok' | 'message' | 'outcome'>;
  targetMonth: LocalMonthString;
  filePath: string;
  relativePath: string;
  dailyCountIncluded: number;
  hasPreviousMonthComparison: boolean;
  candidateMilestonesCount: number;
  providerUsed: AiProviderKind;
  modelUsed: string;
  externalPushResults?: ExternalPushResult[];
  generatedAt: string;
}

export interface SummaryRecord extends AiRouting {
  id: string;
  kind: SummaryKind;
  periodKey: string;
  filePath: string;
  providerUsed: AiProviderKind;
  modelUsed: string;
  tokenUsage: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  } | null;
  sourceStats: Record<string, unknown>;
  generatedAt: string;
}

export interface ListSummariesFilter {
  kind?: SummaryKind;
  limit?: number;
}

export interface ListMilestonesFilter {
  periodKey?: LocalMonthString;
  status?: GrowthMilestoneStatus;
}
