import { Cron, type CronOptions } from 'croner';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  sanitizeJsonValue,
  sanitizeSensitiveText,
  type CatchUpPolicy,
  type JobRunRecord,
  type JobRunTrigger,
  type ListJobRunsFilter,
  type RunJobNowOptions,
  type ScheduledJob,
  type ScheduledJobType,
  type UpsertScheduledJobInput
} from '@shared/types';
import type { SchedulerRepository } from '../storage';
import {
  computePeriodKey,
  evaluateMissedRuns,
  getNextRunAt,
  isValidTimezone,
  validateCronExpression,
  validatePeriodKey
} from './catch-up';
import { PRESET_SCHEDULED_JOBS } from './preset-jobs';
import type { RunnerRegistry } from './runner-registry';

const VALID_JOB_TYPES = new Set<ScheduledJobType>([
  'daily_summary',
  'monthly_summary',
  'collect_only'
]);
const VALID_CATCH_UP_POLICIES = new Set<CatchUpPolicy>(['run_latest', 'skip']);
const MIN_CATCH_UP_WINDOW_HOURS = 1;
const MAX_CATCH_UP_WINDOW_HOURS = 168;
const DEFAULT_CATCH_UP_WINDOW_HOURS = 48;
const STALE_RUN_ERROR_MESSAGE = '应用异常退出，任务中断';

export interface SchedulerEngineOptions {
  now?: () => Date;
  onRunUpdated?: (run: JobRunRecord) => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeDetailObject(detail: Record<string, unknown>): Record<string, unknown> {
  const sanitized = sanitizeJsonValue(detail);
  return isPlainObject(sanitized) ? sanitized : {};
}

function assertNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, `${fieldName} 必须为非空字符串。`);
  }
  return value.trim();
}

export class SchedulerEngine {
  private readonly repo: SchedulerRepository;
  private readonly registry: RunnerRegistry;
  private readonly now: () => Date;
  private readonly onRunUpdated?: (run: JobRunRecord) => void;
  private readonly activeCronJobs = new Map<string, Cron>();
  private readonly runningJobs = new Map<string, AbortController>();
  private started = false;
  private lifecycleGeneration = 0;
  private catchUpInFlight: Promise<JobRunRecord[]> | null = null;

  constructor(
    repo: SchedulerRepository,
    registry: RunnerRegistry,
    options?: SchedulerEngineOptions
  ) {
    this.repo = repo;
    this.registry = registry;
    this.now = options?.now ?? (() => new Date());
    this.onRunUpdated = options?.onRunUpdated;
  }

  /** 初始化预置任务、清理上次崩溃遗留的 running 僵尸记录、注册所有启用任务的 croner 实例并执行一次启动 Catch-up */
  async start(options?: { skipCatchUp?: boolean; skipCronTimers?: boolean }): Promise<void> {
    const generation = ++this.lifecycleGeneration;
    this.started = false;
    this.clearCronJobs();

    const nowIso = this.now().toISOString();
    await this.repo.ensurePresetJobs(PRESET_SCHEDULED_JOBS, nowIso);
    if (generation !== this.lifecycleGeneration) {
      return;
    }

    const recovered = await this.repo.recoverStaleRunningRuns(
      nowIso,
      STALE_RUN_ERROR_MESSAGE,
      new Set(this.runningJobs.keys())
    );
    if (generation !== this.lifecycleGeneration) {
      return;
    }
    for (const run of recovered) {
      this.emitRunUpdated(run);
    }

    this.started = true;
    if (!options?.skipCronTimers) {
      const jobs = this.repo.listJobs();
      for (const job of jobs) {
        if (job.enabled) {
          this.registerCronJob(job);
        }
      }
    }

    if (!options?.skipCatchUp) {
      await this.checkAndRunCatchUps();
    }
  }

  async stop(): Promise<void> {
    this.lifecycleGeneration += 1;
    this.started = false;
    this.clearCronJobs();
    for (const controller of this.runningJobs.values()) {
      controller.abort();
    }
  }

  async listJobs(): Promise<ScheduledJob[]> {
    const referenceDate = this.now();
    return this.repo.listJobs().map((job) => this.hydrateJob(job, referenceDate));
  }

  async upsertJob(input: UpsertScheduledJobInput): Promise<ScheduledJob> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '任务配置不能为空且必须为对象。');
    }

    if (typeof input.name !== 'string' || input.name.trim().length === 0) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '任务名称不能为空。');
    }
    const name = input.name.trim();

    if (input.description !== undefined && typeof input.description !== 'string') {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '任务描述必须为字符串。');
    }
    const description = (input.description ?? '').trim();

    if (!VALID_JOB_TYPES.has(input.jobType)) {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        `不支持的任务类型：${String(input.jobType)}`
      );
    }

    if (input.timezone !== undefined && typeof input.timezone !== 'string') {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '时区 timezone 必须为字符串。');
    }
    const timezone = (input.timezone ?? 'local').trim() || 'local';
    if (!isValidTimezone(timezone)) {
      throw new AppError(ERROR_CODES.INVALID_CRON_EXPRESSION, `无效的时区：${timezone}`);
    }

    const cronValidation = validateCronExpression(input.cronExpr, timezone, this.now());
    if (!cronValidation.valid) {
      throw new AppError(
        ERROR_CODES.INVALID_CRON_EXPRESSION,
        `非法 Cron 表达式：${cronValidation.error ?? input.cronExpr}`,
        { cronExpr: input.cronExpr, timezone }
      );
    }
    const cronExpr = input.cronExpr.trim();

    const catchUpPolicy: CatchUpPolicy = input.catchUpPolicy ?? 'run_latest';
    if (!VALID_CATCH_UP_POLICIES.has(catchUpPolicy)) {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        `不支持的补跑策略：${String(catchUpPolicy)}`
      );
    }

    const catchUpWindowHours =
      input.catchUpWindowHours ?? DEFAULT_CATCH_UP_WINDOW_HOURS;
    if (
      typeof catchUpWindowHours !== 'number' ||
      !Number.isInteger(catchUpWindowHours) ||
      catchUpWindowHours < MIN_CATCH_UP_WINDOW_HOURS ||
      catchUpWindowHours > MAX_CATCH_UP_WINDOW_HOURS
    ) {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        `补跑窗口必须为 ${MIN_CATCH_UP_WINDOW_HOURS}..${MAX_CATCH_UP_WINDOW_HOURS} 之间的整数小时。`
      );
    }

    let payload: Record<string, unknown> = {};
    if (input.payload !== undefined) {
      if (!isPlainObject(input.payload)) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '任务 payload 必须为普通对象。');
      }
      payload = input.payload;
    }

    let normalizedId: string | undefined;
    if (input.id !== undefined) {
      if (typeof input.id !== 'string' || input.id.trim().length === 0) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '任务 ID 不能为空白字符串。');
      }
      normalizedId = input.id.trim();
      const existing = this.repo.getJobById(normalizedId);
      if (existing?.isBuiltin && existing.jobType !== input.jobType) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          '内置定时任务不允许修改任务类型。',
          { jobId: existing.id, currentJobType: existing.jobType, nextJobType: input.jobType }
        );
      }
    }

    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'enabled 必须为布尔值。');
    }
    const enabled = input.enabled ?? true;
    const saved = await this.repo.upsertJob({
      id: normalizedId,
      name,
      description,
      jobType: input.jobType,
      cronExpr,
      timezone,
      enabled,
      catchUpPolicy,
      catchUpWindowHours,
      payload,
      nowIso: this.now().toISOString()
    });

    if (this.started) {
      this.syncCronJob(saved);
    }

    return this.hydrateJob(saved, this.now());
  }

  async deleteJob(jobId: string): Promise<void> {
    const normalizedJobId = assertNonEmptyString(jobId, 'jobId');
    const job = this.repo.getJobById(normalizedJobId);
    if (!job) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到定时任务：${normalizedJobId}`);
    }
    if (job.isBuiltin) {
      throw new AppError(
        ERROR_CODES.CANNOT_DELETE_BUILTIN_JOB,
        `内置定时任务 "${job.name}" 不允许删除，您可以选择禁用它。`,
        { jobId: normalizedJobId }
      );
    }
    if (this.runningJobs.has(normalizedJobId)) {
      throw new AppError(
        ERROR_CODES.JOB_ALREADY_RUNNING,
        `定时任务 "${job.name}" 正在执行中，无法删除。`,
        { jobId: normalizedJobId }
      );
    }

    this.stopCronJob(normalizedJobId);
    await this.repo.deleteJob(normalizedJobId);
  }

  async toggleJob(jobId: string, enabled: boolean): Promise<ScheduledJob> {
    const normalizedJobId = assertNonEmptyString(jobId, 'jobId');
    if (typeof enabled !== 'boolean') {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'enabled 必须为布尔值。');
    }
    const job = this.repo.getJobById(normalizedJobId);
    if (!job) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到定时任务：${normalizedJobId}`);
    }
    const updated = await this.repo.setJobEnabled(
      normalizedJobId,
      enabled,
      this.now().toISOString()
    );
    if (!updated) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到定时任务：${normalizedJobId}`);
    }
    if (this.started) {
      this.syncCronJob(updated);
    }
    return this.hydrateJob(updated, this.now());
  }

  /** 一键立即执行（手动触发，可传自定义 periodKey 覆盖默认当天/当月） */
  async runNow(jobId: string, options?: RunJobNowOptions): Promise<JobRunRecord> {
    const normalizedJobId = assertNonEmptyString(jobId, 'jobId');
    if (
      options !== undefined &&
      (typeof options !== 'object' || options === null || Array.isArray(options))
    ) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'options 必须为对象。');
    }
    if (options?.periodKey !== undefined && typeof options.periodKey !== 'string') {
      throw new AppError(ERROR_CODES.INVALID_PERIOD_KEY, 'periodKey 必须为字符串。');
    }

    const job = this.repo.getJobById(normalizedJobId);
    if (!job) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到定时任务：${normalizedJobId}`);
    }

    const periodKey =
      options?.periodKey !== undefined
        ? options.periodKey.trim()
        : computePeriodKey(job.jobType, this.now(), job.timezone);
    if (options?.periodKey !== undefined) {
      validatePeriodKey(job.jobType, periodKey);
    }

    const run = await this.executeJob(job, 'manual', periodKey, null);
    if (!run) {
      throw new AppError(
        ERROR_CODES.JOB_ALREADY_RUNNING,
        `定时任务 "${job.name}" 正在执行中，请勿重复触发。`,
        { jobId: normalizedJobId }
      );
    }
    return run;
  }

  /** 对失败的历史运行发起重试，继承其 jobId 与 periodKey 并记录 retryOfRunId */
  async retryRun(runId: string): Promise<JobRunRecord> {
    const normalizedRunId = assertNonEmptyString(runId, 'runId');
    const previousRun = this.repo.getRunDetail(normalizedRunId);
    if (!previousRun) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到运行记录：${normalizedRunId}`);
    }
    if (previousRun.status === 'running') {
      throw new AppError(
        ERROR_CODES.JOB_ALREADY_RUNNING,
        `运行记录 "${normalizedRunId}" 仍在执行中，无法重试。`,
        { runId: normalizedRunId, jobId: previousRun.jobId }
      );
    }
    if (previousRun.status === 'success') {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        `运行记录 "${normalizedRunId}" 已成功完成，无需重试。`,
        { runId: normalizedRunId }
      );
    }

    const job = this.repo.getJobById(previousRun.jobId);
    if (!job) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到对应的定时任务：${previousRun.jobId}`);
    }

    const run = await this.executeJob(job, 'retry', previousRun.periodKey, previousRun.id);
    if (!run) {
      throw new AppError(
        ERROR_CODES.JOB_ALREADY_RUNNING,
        `定时任务 "${job.name}" 正在执行中，无法立即重试。`,
        { jobId: job.id, runId: normalizedRunId }
      );
    }
    return run;
  }

  /** 供 powerMonitor 唤醒事件调用 */
  async checkAndRunCatchUps(): Promise<JobRunRecord[]> {
    if (!this.started) {
      return [];
    }
    if (this.catchUpInFlight) {
      return this.catchUpInFlight;
    }

    const generation = this.lifecycleGeneration;
    const task = (async () => {
      const executed: JobRunRecord[] = [];
      const candidates = evaluateMissedRuns(this.repo.listJobs(), this.now());

      for (const candidate of candidates) {
        if (!this.started || generation !== this.lifecycleGeneration) {
          break;
        }
        const latestJob = this.repo.getJobById(candidate.job.id);
        if (!latestJob || !latestJob.enabled || latestJob.catchUpPolicy !== 'run_latest') {
          continue;
        }

        const missedFireAtIso = candidate.missedFireAt.toISOString();
        if (latestJob.jobType === 'collect_only') {
          if (
            this.repo.hasRunForPeriod(latestJob.id, candidate.periodKey, {
              startedAtGte: missedFireAtIso
            })
          ) {
            continue;
          }
        } else {
          // Summary jobs skip catch-up when already attempted by scheduled/catch_up in the same period,
          // or when a manual/retry run succeeded after the missed fire time.
          if (
            latestJob.lastScheduledPeriod === candidate.periodKey ||
            this.repo.hasRunForPeriod(latestJob.id, candidate.periodKey, {
              triggerTypes: ['scheduled', 'catch_up']
            }) ||
            this.repo.hasRunForPeriod(latestJob.id, candidate.periodKey, {
              statuses: ['success'],
              startedAtGte: missedFireAtIso
            })
          ) {
            continue;
          }
        }

        const run = await this.executeJob(latestJob, 'catch_up', candidate.periodKey, null);
        if (run) {
          executed.push(run);
        }
      }

      return executed;
    })();

    this.catchUpInFlight = task;
    try {
      return await task;
    } finally {
      if (this.catchUpInFlight === task) {
        this.catchUpInFlight = null;
      }
    }
  }

  listRuns(filter?: ListJobRunsFilter): Promise<JobRunRecord[]> {
    if (
      filter !== undefined &&
      (typeof filter !== 'object' || filter === null || Array.isArray(filter))
    ) {
      return Promise.reject(new AppError(ERROR_CODES.INVALID_INPUT, 'filter 必须为对象。'));
    }

    let normalizedFilter: ListJobRunsFilter | undefined;
    if (filter !== undefined) {
      if (filter.jobId !== undefined && typeof filter.jobId !== 'string') {
        return Promise.reject(
          new AppError(ERROR_CODES.INVALID_INPUT, 'filter.jobId 必须为字符串。')
        );
      }
      if (
        filter.limit !== undefined &&
        (typeof filter.limit !== 'number' || !Number.isFinite(filter.limit))
      ) {
        return Promise.reject(
          new AppError(ERROR_CODES.INVALID_INPUT, 'filter.limit 必须为有效数字。')
        );
      }
      if (
        filter.offset !== undefined &&
        (typeof filter.offset !== 'number' || !Number.isFinite(filter.offset))
      ) {
        return Promise.reject(
          new AppError(ERROR_CODES.INVALID_INPUT, 'filter.offset 必须为有效数字。')
        );
      }
      const trimmedJobId = filter.jobId !== undefined ? filter.jobId.trim() : undefined;
      normalizedFilter = {
        ...filter,
        jobId: trimmedJobId && trimmedJobId.length > 0 ? trimmedJobId : undefined
      };
    }

    return Promise.resolve(this.repo.listRuns(normalizedFilter));
  }

  async deleteRun(runId: string): Promise<boolean> {
    if (typeof runId !== 'string' || !runId.trim()) throw new AppError(ERROR_CODES.INVALID_INPUT, '请选择运行记录');
    return this.repo.deleteRun(runId.trim());
  }

  getRunDetail(runId: string): Promise<JobRunRecord | null> {
    if (typeof runId !== 'string' || runId.trim().length === 0) {
      return Promise.reject(new AppError(ERROR_CODES.INVALID_INPUT, 'runId 必须为非空字符串。'));
    }
    return Promise.resolve(this.repo.getRunDetail(runId.trim()));
  }

  private async executeJob(
    job: ScheduledJob,
    triggerType: JobRunTrigger,
    periodKey: string,
    retryOfRunId: string | null
  ): Promise<JobRunRecord | null> {
    // Acquire per-job mutex synchronously BEFORE any await to prevent concurrent double runs.
    if (this.runningJobs.has(job.id)) {
      if (triggerType === 'manual' || triggerType === 'retry') {
        throw new AppError(
          ERROR_CODES.JOB_ALREADY_RUNNING,
          `定时任务 "${job.name}" 正在执行中。`,
          { jobId: job.id }
        );
      }
      return null;
    }

    const abortController = new AbortController();
    this.runningJobs.set(job.id, abortController);

    const startedAtDate = this.now();
    const startedAt = startedAtDate.toISOString();
    let createdRun: JobRunRecord | null = null;

    try {
      createdRun = await this.repo.createRun({
        jobId: job.id,
        triggerType,
        periodKey,
        startedAt,
        detail: {},
        retryOfRunId
      });

      await this.repo.updateJobRunState(job.id, {
        lastRunAt: startedAt,
        lastStatus: 'running',
        updatedAt: startedAt
      });

      this.emitRunUpdated(createdRun);

      const hydratedJob = this.hydrateJob(job, startedAtDate);
      const result = await this.registry.execute({
        job: hydratedJob,
        runId: createdRun.id,
        triggerType,
        periodKey,
        signal: abortController.signal
      });

      const finishedAtDate = this.now();
      const finishedAt = finishedAtDate.toISOString();
      const durationMs = Math.max(0, finishedAtDate.getTime() - startedAtDate.getTime());
      const sanitizedSummary = sanitizeSensitiveText(result.summaryText ?? '');
      const sanitizedDetail = sanitizeDetailObject(result.detail ?? {});

      const completedRun = await this.repo.completeRun(createdRun.id, {
        status: 'success',
        finishedAt,
        durationMs,
        summaryText: sanitizedSummary,
        detail: sanitizedDetail,
        errorMessage: null,
        errorStack: null
      });

      const statePatch: Parameters<SchedulerRepository['updateJobRunState']>[1] = {
        lastRunAt: finishedAt,
        lastStatus: 'success',
        updatedAt: finishedAt
      };
      if (
        (triggerType === 'scheduled' || triggerType === 'catch_up') &&
        job.jobType !== 'collect_only'
      ) {
        statePatch.lastScheduledPeriod = periodKey;
      }
      await this.repo.updateJobRunState(job.id, statePatch);

      const finalRun = completedRun ?? {
        ...createdRun,
        status: 'success' as const,
        finishedAt,
        durationMs,
        summaryText: sanitizedSummary,
        detail: sanitizedDetail,
        errorMessage: null,
        errorStack: null
      };
      this.emitRunUpdated(finalRun);
      return finalRun;
    } catch (error) {
      const finishedAtDate = this.now();
      const finishedAt = finishedAtDate.toISOString();
      const durationMs = Math.max(0, finishedAtDate.getTime() - startedAtDate.getTime());

      const isCancelled = abortController.signal.aborted;
      const status = isCancelled ? 'cancelled' : 'failed';
      const errorMessage = sanitizeSensitiveText(
        error instanceof Error ? error.message : String(error)
      );
      const errorStack =
        error instanceof Error && error.stack ? sanitizeSensitiveText(error.stack) : null;
      const errorCode =
        error instanceof AppError
          ? error.code
          : error instanceof Error && typeof (error as Error & { code?: unknown }).code === 'string'
            ? (error as Error & { code: string }).code
            : undefined;
      const detail: Record<string, unknown> = errorCode ? { errorCode } : {};

      if (createdRun) {
        const failedRun = await this.repo.completeRun(createdRun.id, {
          status,
          finishedAt,
          durationMs,
          summaryText: null,
          detail,
          errorMessage,
          errorStack
        });

        await this.repo.updateJobRunState(job.id, {
          lastRunAt: finishedAt,
          lastStatus: isCancelled ? 'skipped' : 'failed',
          updatedAt: finishedAt
        });

        const finalRun = failedRun ?? {
          ...createdRun,
          status,
          finishedAt,
          durationMs,
          summaryText: null,
          detail,
          errorMessage,
          errorStack
        };
        this.emitRunUpdated(finalRun);
        return finalRun;
      }

      throw error;
    } finally {
      if (this.runningJobs.get(job.id) === abortController) {
        this.runningJobs.delete(job.id);
      }
    }
  }

  private hydrateJob(job: ScheduledJob, referenceDate: Date): ScheduledJob {
    return {
      ...job,
      nextRunAt: job.enabled ? getNextRunAt(job.cronExpr, job.timezone, referenceDate) : null
    };
  }

  private syncCronJob(job: ScheduledJob): void {
    this.stopCronJob(job.id);
    if (job.enabled) {
      this.registerCronJob(job);
    }
  }

  private registerCronJob(job: ScheduledJob): void {
    this.stopCronJob(job.id);
    const options: CronOptions = {
      protect: true,
      catch: (err) => {
        console.error(
          `[SchedulerEngine] Uncaught cron callback error for job "${job.id}":`,
          formatSafeError(err)
        );
      }
    };
    if (job.timezone && job.timezone !== 'local') {
      options.timezone = job.timezone;
    }

    const cron = new Cron(job.cronExpr, options, async (self) => {
      if (!this.started) {
        return;
      }
      const latestJob = this.repo.getJobById(job.id);
      if (!latestJob || !latestJob.enabled) {
        return;
      }
      const plannedFire = self.currentRun() ?? this.now();
      const periodKey = computePeriodKey(latestJob.jobType, plannedFire, latestJob.timezone);
      if (
        latestJob.jobType !== 'collect_only' &&
        (latestJob.lastScheduledPeriod === periodKey ||
          this.repo.hasRunForPeriod(latestJob.id, periodKey, {
            statuses: ['running', 'success'],
            triggerTypes: ['scheduled', 'catch_up']
          }))
      ) {
        return;
      }
      await this.executeJob(latestJob, 'scheduled', periodKey, null);
    });

    this.activeCronJobs.set(job.id, cron);
  }

  private stopCronJob(jobId: string): void {
    const existing = this.activeCronJobs.get(jobId);
    if (existing) {
      existing.stop();
      this.activeCronJobs.delete(jobId);
    }
  }

  private clearCronJobs(): void {
    for (const cron of this.activeCronJobs.values()) {
      cron.stop();
    }
    this.activeCronJobs.clear();
  }

  private emitRunUpdated(run: JobRunRecord): void {
    if (!this.onRunUpdated) {
      return;
    }
    try {
      this.onRunUpdated(run);
    } catch (error) {
      console.error('[SchedulerEngine] onRunUpdated listener threw:', formatSafeError(error));
    }
  }
}
