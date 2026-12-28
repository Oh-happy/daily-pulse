import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  AppError,
  ERROR_CODES,
  type CronValidationResult,
  type JobRunRecord,
  type ListJobRunsFilter,
  type RunJobNowOptions,
  type ScheduledJob,
  type UpsertScheduledJobInput
} from '@shared/types';
import { validateCronExpression } from '../scheduler';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

function requireSchedulerEngine(deps: IpcDependencies) {
  if (!deps.schedulerEngine) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, '定时任务引擎尚未初始化。');
  }
  return deps.schedulerEngine;
}

function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, `${fieldName} 必须为非空字符串。`);
  }
  return value.trim();
}

export function registerSchedulerIpcHandlers(deps: IpcDependencies): void {
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_LIST_JOBS),
    async (): Promise<ScheduledJob[]> => {
      return requireSchedulerEngine(deps).listJobs();
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_UPSERT_JOB),
    async (_event, input: UpsertScheduledJobInput): Promise<ScheduledJob> => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '任务配置必须为对象。');
      }
      return requireSchedulerEngine(deps).upsertJob(input);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_DELETE_JOB),
    async (_event, jobId: string): Promise<boolean> => {
      const normalizedId = requireNonEmptyString(jobId, 'jobId');
      await requireSchedulerEngine(deps).deleteJob(normalizedId);
      return true;
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_TOGGLE_JOB),
    async (_event, jobId: string, enabled: boolean): Promise<ScheduledJob> => {
      const normalizedId = requireNonEmptyString(jobId, 'jobId');
      if (typeof enabled !== 'boolean') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'enabled 必须为布尔值。');
      }
      return requireSchedulerEngine(deps).toggleJob(normalizedId, enabled);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_RUN_NOW),
    async (_event, jobId: string, options?: RunJobNowOptions): Promise<JobRunRecord> => {
      const normalizedId = requireNonEmptyString(jobId, 'jobId');
      if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'options 必须为对象。');
      }
      if (options?.periodKey !== undefined && typeof options.periodKey !== 'string') {
        throw new AppError(ERROR_CODES.INVALID_PERIOD_KEY, 'periodKey 必须为字符串。');
      }
      return requireSchedulerEngine(deps).runNow(normalizedId, options);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_LIST_RUNS),
    async (_event, filter?: ListJobRunsFilter): Promise<JobRunRecord[]> => {
      if (filter !== undefined && (typeof filter !== 'object' || filter === null || Array.isArray(filter))) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'filter 必须为对象。');
      }
      if (filter?.jobId !== undefined && typeof filter.jobId !== 'string') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'filter.jobId 必须为字符串。');
      }
      return requireSchedulerEngine(deps).listRuns(filter);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_DELETE_RUN),
    (_event, runId: string) => requireSchedulerEngine(deps).deleteRun(requireNonEmptyString(runId, 'runId'))
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_GET_RUN_DETAIL),
    async (_event, runId: string): Promise<JobRunRecord | null> => {
      const normalizedId = requireNonEmptyString(runId, 'runId');
      return requireSchedulerEngine(deps).getRunDetail(normalizedId);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_RETRY_RUN),
    async (_event, runId: string): Promise<JobRunRecord> => {
      const normalizedId = requireNonEmptyString(runId, 'runId');
      return requireSchedulerEngine(deps).retryRun(normalizedId);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_VALIDATE_CRON),
    (_event, cronExpr: string, timezone?: string): CronValidationResult => {
      if (typeof cronExpr !== 'string') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'cronExpr 必须为字符串。');
      }
      if (timezone !== undefined && typeof timezone !== 'string') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'timezone 必须为字符串。');
      }
      const normalizedTimezone = (timezone ?? 'local').trim() || 'local';
      return validateCronExpression(cronExpr, normalizedTimezone);
    }
  );
}
