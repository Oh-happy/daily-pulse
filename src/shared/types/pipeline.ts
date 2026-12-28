import type { StorageBackendMode, FeishuWriteResult } from './feishu-workspace';
import type { VaultSyncResult } from './vault-sync';
import type { AiGenerateResponse, AiProviderKind, AiRouting, PipelineAiProgress } from './ai';
import type { CollectorId, ExternalPushResult } from './collector';
import type { LocalDateString, LocalMonthString } from './common';
import type { GrowthMilestoneStatus } from './growth';
import type { WorkdeskGenerationConsent } from '../workdesk-consent';

export type SummaryKind = 'daily' | 'monthly';

export type ReportKind = SummaryKind | 'weekly' | 'yearly' | 'quarterly';
export type ReportTokenUsage = NonNullable<AiGenerateResponse['usage']> | null;

export interface YearlyPipelineRequest {
  targetYear: string;
  reportMode?: 'work_report';
  workdeskConsent: WorkdeskGenerationConsent;
}

export interface YearlyPipelineResult extends AiRouting {
  targetYear: string;
  filePath: string;
  relativePath: string;
  providerUsed: AiProviderKind;
  modelUsed: string;
  generatedAt: string;
  tokenUsage: ReportTokenUsage;
  externalPushResults: [];
}

export interface QuarterlyPipelineRequest {
  targetQuarter: string;
  reportMode?: 'work_report';
  workdeskConsent: WorkdeskGenerationConsent;
}

export type QuarterlyPipelineResult = Omit<YearlyPipelineResult, 'targetYear'> & { targetQuarter: string };

export interface ReportMaterialOrganization {
  suggestions: Array<{ ids: string[]; title: string; description?: string; category?: string; fromCache?: true }>;
  cachedCount?: number;
  providerUsed: AiProviderKind;
  modelUsed: string;
  tokenUsage: ReportTokenUsage;
}

export interface WeeklyPipelineRequest {
  targetWeek: string;
  reportMode?: ReportMode;
  workdeskConsent?: WorkdeskGenerationConsent;
}
export type WeeklyPipelineResult = Pick<MonthlyPipelineResult,
  'filePath' | 'relativePath' | 'dailyCountIncluded' | 'providerUsed' | 'modelUsed' |
  'generatedAt' | 'externalPushResults' | 'feishuSyncWarning' | 'tokenUsage'> & { targetWeek: string };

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
  workdeskConsent?: WorkdeskGenerationConsent;
  skipCollect?: boolean;
  collectorIds?: CollectorId[];
  pushExternal?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: PipelineProgressEvent) => void;
}

export interface DailyPipelineRequest {
  targetDate: LocalDateString;
  reportMode?: ReportMode;
  workdeskConsent?: WorkdeskGenerationConsent;
  skipCollect?: boolean;
  collectorIds?: CollectorId[];
  pushExternal?: boolean;
}

export interface DailyPipelineResult extends AiRouting {
  tokenUsage?: ReportTokenUsage;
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
  workdeskConsent?: WorkdeskGenerationConsent;
  signal?: AbortSignal;
  onProgress?: (event: PipelineProgressEvent) => void;
}

export interface MonthlyPipelineRequest {
  targetMonth: LocalMonthString;
  reportMode?: ReportMode;
  workdeskConsent?: WorkdeskGenerationConsent;
}

export interface MonthlyPipelineResult extends AiRouting {
  tokenUsage?: ReportTokenUsage;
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
