export type ScheduledJobType = 'daily_summary' | 'monthly_summary' | 'collect_only';
export type CatchUpPolicy = 'run_latest' | 'skip';
export type JobRunTrigger = 'scheduled' | 'catch_up' | 'manual' | 'retry';
export type JobRunStatus = 'running' | 'success' | 'failed' | 'cancelled';
export type ScheduledJobLastStatus = 'idle' | 'running' | 'success' | 'failed' | 'skipped';

export interface ScheduledJob {
  id: string;
  name: string;
  description: string;
  jobType: ScheduledJobType;
  cronExpr: string;
  timezone: string; // 'local' 或 IANA 时区名如 'Asia/Shanghai'
  enabled: boolean;
  isBuiltin: boolean;
  catchUpPolicy: CatchUpPolicy;
  catchUpWindowHours: number; // 默认 48，限制范围 1..168
  payload: Record<string, unknown>;
  lastScheduledPeriod: string | null;
  lastRunAt: string | null;
  lastStatus: ScheduledJobLastStatus;
  nextRunAt: string | null; // 动态由 croner 计算，供 UI 展示
  createdAt: string;
  updatedAt: string;
}

export interface UpsertScheduledJobInput {
  id?: string;
  name: string;
  description?: string;
  jobType: ScheduledJobType;
  cronExpr: string;
  timezone?: string;
  enabled?: boolean;
  catchUpPolicy?: CatchUpPolicy;
  catchUpWindowHours?: number;
  payload?: Record<string, unknown>;
}

export interface JobRunRecord {
  id: string;
  jobId: string;
  jobName?: string;
  triggerType: JobRunTrigger;
  periodKey: string; // daily/collect -> 'YYYY-MM-DD', monthly -> 'YYYY-MM'
  status: JobRunStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  summaryText: string | null;
  detail: Record<string, unknown>;
  errorMessage: string | null;
  errorStack: string | null;
  retryOfRunId: string | null;
}

export interface JobExecutionContext {
  job: ScheduledJob;
  runId: string;
  triggerType: JobRunTrigger;
  periodKey: string;
  signal: AbortSignal;
}

export interface JobExecutionResult {
  summaryText: string;
  detail: Record<string, unknown>;
}

export type JobRunnerHandler = (ctx: JobExecutionContext) => Promise<JobExecutionResult>;

export interface JobExecutor {
  execute(ctx: JobExecutionContext): Promise<JobExecutionResult>;
}

export interface RunJobNowOptions {
  periodKey?: string;
}

export interface ListJobRunsFilter {
  jobId?: string;
  limit?: number;
  offset?: number;
}

export interface CronValidationResult {
  valid: boolean;
  error?: string;
  nextRuns: string[];
}
