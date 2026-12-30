import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, type JobExecutionContext, type JobRunRecord } from '@shared/types';
import {
  BUILTIN_DAILY_SUMMARY_JOB_ID,
  BUILTIN_MONTHLY_SUMMARY_JOB_ID,
  RunnerRegistry,
  SchedulerEngine
} from '@main/scheduler';
import { DailyPulseDatabase, SchedulerRepository } from '@main/storage';

let db: DailyPulseDatabase;
let repo: SchedulerRepository;
let registry: RunnerRegistry;
let engine: SchedulerEngine | null = null;

beforeEach(async () => {
  db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  repo = new SchedulerRepository(db);
  registry = new RunnerRegistry();
});

afterEach(async () => {
  vi.useRealTimers();
  if (engine) {
    await engine.stop();
    engine = null;
  }
  await db.close();
});

describe('SchedulerEngine & RunnerRegistry', () => {
  it('initializes builtin preset jobs idempotently, preserves user edits, and blocks deleting builtins', async () => {
    let clock = new Date('2026-12-27T02:00:00.000Z'); // 10:00+08:00
    engine = new SchedulerEngine(repo, registry, { now: () => clock });

    await engine.start();
    await engine.start();

    const jobs = await engine.listJobs();
    expect(jobs).toHaveLength(3);
    expect(jobs.map((j) => j.id)).toEqual([
      BUILTIN_DAILY_SUMMARY_JOB_ID,
      BUILTIN_MONTHLY_SUMMARY_JOB_ID,
      'builtin-weekly-summary'
    ]);
    expect(jobs[0].isBuiltin).toBe(true);
    expect(jobs[1].isBuiltin).toBe(true);
    expect(jobs[0].nextRunAt).not.toBeNull();

    // Update builtin cron expression and verify second start() preserves it.
    await engine.upsertJob({
      id: BUILTIN_DAILY_SUMMARY_JOB_ID,
      name: '每日总结（自定义）',
      jobType: 'daily_summary',
      cronExpr: '30 22 * * *',
      timezone: 'Asia/Shanghai',
      enabled: true,
      catchUpPolicy: 'run_latest',
      catchUpWindowHours: 36
    });
    await engine.start();

    const reloaded = (await engine.listJobs()).find((j) => j.id === BUILTIN_DAILY_SUMMARY_JOB_ID)!;
    expect(reloaded.name).toBe('每日总结（自定义）');
    expect(reloaded.cronExpr).toBe('30 22 * * *');
    expect(reloaded.isBuiltin).toBe(true);

    // Deleting builtin is forbidden.
    await expect(engine.deleteJob(BUILTIN_DAILY_SUMMARY_JOB_ID)).rejects.toMatchObject({
      code: ERROR_CODES.CANNOT_DELETE_BUILTIN_JOB
    });

    // Mutating builtin jobType is forbidden.
    await expect(
      engine.upsertJob({
        id: BUILTIN_DAILY_SUMMARY_JOB_ID,
        name: '每日总结',
        jobType: 'collect_only',
        cronExpr: '30 22 * * *'
      })
    ).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_INPUT
    });
  });

  it('supports custom job CRUD, rejects invalid cron without disturbing existing jobs, and supports toggle', async () => {
    const clock = new Date('2026-12-27T02:00:00.000Z');
    engine = new SchedulerEngine(repo, registry, { now: () => clock });
    await engine.start();

    const created = await engine.upsertJob({
      name: '午间采集',
      description: '仅采集上午数据',
      jobType: 'collect_only',
      cronExpr: '0 12 * * *',
      timezone: 'Asia/Shanghai',
      enabled: true,
      catchUpPolicy: 'skip',
      catchUpWindowHours: 12,
      payload: { source: 'local' }
    });
    expect(created.isBuiltin).toBe(false);
    expect(created.nextRunAt).toBe('2026-12-27T04:00:00.000Z');

    await expect(
      engine.upsertJob({
        name: '非法任务',
        jobType: 'collect_only',
        cronExpr: '99 99 * * *'
      })
    ).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_CRON_EXPRESSION
    });

    const jobsAfterBad = await engine.listJobs();
    expect(jobsAfterBad).toHaveLength(4);

    const toggled = await engine.toggleJob(created.id, false);
    expect(toggled.enabled).toBe(false);
    expect(toggled.nextRunAt).toBeNull();

    await engine.deleteJob(created.id);
    expect((await engine.listJobs()).find((j) => j.id === created.id)).toBeUndefined();
  });

  it('catches up missed daily summary using planned fireDate periodKey, avoids duplicates and failed retry storms', async () => {
    const executed: Array<{ jobId: string; periodKey: string; triggerType: string }> = [];
    registry.register('daily_summary', async (ctx) => {
      executed.push({
        jobId: ctx.job.id,
        periodKey: ctx.periodKey,
        triggerType: ctx.triggerType
      });
      return { summaryText: `ok:${ctx.periodKey}`, detail: { ok: true } };
    });

    // Seed builtin jobs created on 2026-12-20 in Asia/Shanghai
    await repo.ensurePresetJobs(
      [
        {
          id: BUILTIN_DAILY_SUMMARY_JOB_ID,
          name: '每日总结',
          description: '',
          jobType: 'daily_summary',
          cronExpr: '0 21 * * *',
          timezone: 'Asia/Shanghai',
          enabled: true,
          isBuiltin: true,
          catchUpPolicy: 'run_latest',
          catchUpWindowHours: 48,
          payload: {}
        }
      ],
      '2026-12-20T00:00:00.000Z'
    );

    // Powered back on at 2026-12-28 09:00+08:00 after missing 2026-12-23..2026-12-27
    const clock = new Date('2026-12-28T01:00:00.000Z');
    engine = new SchedulerEngine(repo, registry, { now: () => clock });
    await engine.start();

    expect(executed).toEqual([
      {
        jobId: BUILTIN_DAILY_SUMMARY_JOB_ID,
        periodKey: '2026-12-27',
        triggerType: 'catch_up'
      }
    ]);

    const jobAfter = (await engine.listJobs()).find((j) => j.id === BUILTIN_DAILY_SUMMARY_JOB_ID)!;
    expect(jobAfter.lastScheduledPeriod).toBe('2026-12-27');

    // Re-running catch-up must not duplicate the already completed period.
    const secondCatchUp = await engine.checkAndRunCatchUps();
    expect(secondCatchUp).toHaveLength(0);
    expect(executed).toHaveLength(1);
  });

  it('does not auto-catch-up a period that already failed once', async () => {
    let calls = 0;
    registry.register('daily_summary', async () => {
      calls += 1;
      throw new Error('upstream rate limit');
    });

    await repo.ensurePresetJobs(
      [
        {
          id: BUILTIN_DAILY_SUMMARY_JOB_ID,
          name: '每日总结',
          description: '',
          jobType: 'daily_summary',
          cronExpr: '0 21 * * *',
          timezone: 'Asia/Shanghai',
          enabled: true,
          isBuiltin: true,
          catchUpPolicy: 'run_latest',
          catchUpWindowHours: 36,
          payload: {}
        }
      ],
      '2026-12-20T00:00:00.000Z'
    );

    const clock = new Date('2026-12-28T01:00:00.000Z');
    engine = new SchedulerEngine(repo, registry, { now: () => clock });
    await engine.start();
    expect(calls).toBe(1);

    const retries = await engine.checkAndRunCatchUps();
    expect(retries).toHaveLength(0);
    expect(calls).toBe(1);
  });

  it('catches up previous month summary when month-end fire was missed', async () => {
    const receivedPeriods: string[] = [];
    registry.register('monthly_summary', {
      async execute(ctx: JobExecutionContext) {
        receivedPeriods.push(ctx.periodKey);
        return { summaryText: `month:${ctx.periodKey}`, detail: { source: 'executor' } };
      }
    });

    await repo.ensurePresetJobs(
      [
        {
          id: BUILTIN_MONTHLY_SUMMARY_JOB_ID,
          name: '每月成长大总结',
          description: '',
          jobType: 'monthly_summary',
          cronExpr: '30 21 L * *',
          timezone: 'Asia/Shanghai',
          enabled: true,
          isBuiltin: true,
          catchUpPolicy: 'run_latest',
          catchUpWindowHours: 120,
          payload: {}
        }
      ],
      '2026-12-01T00:00:00.000Z'
    );

    // 2027-01-01 10:00+08:00
    engine = new SchedulerEngine(repo, registry, {
      now: () => new Date('2027-01-01T02:00:00.000Z')
    });
    await engine.start();

    expect(receivedPeriods).toEqual(['2026-12']);
    const runs = await engine.listRuns({ jobId: BUILTIN_MONTHLY_SUMMARY_JOB_ID });
    expect(runs).toHaveLength(1);
    expect(runs[0].triggerType).toBe('catch_up');
    expect(runs[0].periodKey).toBe('2026-12');
    expect(runs[0].status).toBe('success');
  });

  it('records missing runner as failed without crashing and sanitizes sensitive errors', async () => {
    const updates: JobRunRecord[] = [];
    engine = new SchedulerEngine(repo, registry, {
      now: () => new Date('2026-12-27T02:00:00.000Z'),
      onRunUpdated: (run) => updates.push(run)
    });
    await engine.start();

    const missingRun = await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID, {
      periodKey: '2026-12-27'
    });
    expect(missingRun.status).toBe('failed');
    expect(missingRun.detail).toEqual({ errorCode: ERROR_CODES.RUNNER_NOT_REGISTERED });
    expect(updates.map((u) => u.status)).toEqual(['running', 'failed']);

    registry.register('daily_summary', async () => {
      throw new Error('Request failed with token=secret-value-123 and sk-1234567890abcdef');
    });
    const secretRun = await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID, {
      periodKey: '2026-12-27'
    });
    expect(secretRun.status).toBe('failed');
    expect(secretRun.errorMessage).not.toContain('secret-value-123');
    expect(secretRun.errorMessage).not.toContain('1234567890abcdef');
    expect(secretRun.errorMessage).toContain('[REDACTED]');
  });

  it('enforces per-job concurrency lock and blocks deletion while running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    registry.register('collect_only', async () => {
      await gate;
      return { summaryText: 'done', detail: {} };
    });

    engine = new SchedulerEngine(repo, registry, {
      now: () => new Date('2026-12-27T02:00:00.000Z')
    });
    await engine.start();

    const customJob = await engine.upsertJob({
      name: '并发测试',
      jobType: 'collect_only',
      cronExpr: '0 12 * * *',
      timezone: 'Asia/Shanghai',
      catchUpPolicy: 'skip'
    });

    const firstRunPromise = engine.runNow(customJob.id);

    await expect(engine.runNow(customJob.id)).rejects.toMatchObject({
      code: ERROR_CODES.JOB_ALREADY_RUNNING
    });
    await expect(engine.deleteJob(customJob.id)).rejects.toMatchObject({
      code: ERROR_CODES.JOB_ALREADY_RUNNING
    });

    release();
    const firstRun = await firstRunPromise;
    expect(firstRun.status).toBe('success');
  });

  it('retries failed run preserving original periodKey and retryOfRunId', async () => {
    let clockMs = Date.parse('2026-12-27T13:00:00.000Z');
    let shouldFail = true;
    registry.register('daily_summary', async (ctx) => {
      clockMs += 1500;
      if (shouldFail) {
        throw new Error('temporary failure');
      }
      return { summaryText: `retried:${ctx.periodKey}`, detail: { trigger: ctx.triggerType } };
    });

    engine = new SchedulerEngine(repo, registry, {
      now: () => new Date(clockMs)
    });
    await engine.start();

    const failedRun = await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID, {
      periodKey: '2026-12-26'
    });
    expect(failedRun.status).toBe('failed');
    expect(failedRun.durationMs).toBe(1500);

    // Advance clock to another month; retry must still inherit '2026-12-26'.
    clockMs = Date.parse('2027-01-05T08:00:00.000Z');
    shouldFail = false;

    const retry = await engine.retryRun(failedRun.id);
    expect(retry.status).toBe('success');
    expect(retry.triggerType).toBe('retry');
    expect(retry.periodKey).toBe('2026-12-26');
    expect(retry.retryOfRunId).toBe(failedRun.id);
    expect(retry.summaryText).toBe('retried:2026-12-26');

    await expect(engine.retryRun(retry.id)).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_INPUT
    });
  });

  it('recovers stale running zombie records on start()', async () => {
    const startClock = new Date('2026-12-27T02:00:00.000Z');
    await repo.ensurePresetJobs(
      [
        {
          id: BUILTIN_DAILY_SUMMARY_JOB_ID,
          name: '每日总结',
          description: '',
          jobType: 'daily_summary',
          cronExpr: '0 21 * * *',
          timezone: 'Asia/Shanghai',
          enabled: true,
          isBuiltin: true,
          catchUpPolicy: 'skip',
          catchUpWindowHours: 36,
          payload: {}
        }
      ],
      '2026-12-20T00:00:00.000Z'
    );

    const zombie = await repo.createRun({
      jobId: BUILTIN_DAILY_SUMMARY_JOB_ID,
      triggerType: 'manual',
      periodKey: '2026-12-26',
      startedAt: '2026-12-27T01:55:00.000Z'
    });
    await repo.updateJobRunState(BUILTIN_DAILY_SUMMARY_JOB_ID, {
      lastRunAt: '2026-12-27T01:55:00.000Z',
      lastStatus: 'running',
      updatedAt: '2026-12-27T01:55:00.000Z'
    });

    const updates: JobRunRecord[] = [];
    engine = new SchedulerEngine(repo, registry, {
      now: () => startClock,
      onRunUpdated: (run) => updates.push(run)
    });
    await engine.start();

    const recovered = await engine.getRunDetail(zombie.id);
    expect(recovered?.status).toBe('failed');
    expect(recovered?.errorMessage).toBe('应用异常退出，任务中断');
    expect(recovered?.durationMs).toBe(5 * 60_000);
    expect(updates.some((u) => u.id === zombie.id && u.status === 'failed')).toBe(true);

    const job = (await engine.listJobs()).find((j) => j.id === BUILTIN_DAILY_SUMMARY_JOB_ID)!;
    expect(job.lastStatus).toBe('failed');
  });

  it('exposes listRuns filtering and pagination in reverse chronological order', async () => {
    const spy = vi.fn(async () => ({ summaryText: 'ok', detail: {} }));
    registry.register('daily_summary', spy);

    let tick = Date.parse('2026-12-27T01:00:00.000Z');
    engine = new SchedulerEngine(repo, registry, { now: () => new Date(tick) });
    await engine.start();

    await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID, { periodKey: '2026-12-25' });
    tick += 1000;
    await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID, { periodKey: '2026-12-26' });
    // Same millisecond tie-breaker check
    await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID, { periodKey: '2026-12-27' });

    const page1 = await engine.listRuns({ jobId: BUILTIN_DAILY_SUMMARY_JOB_ID, limit: 2, offset: 0 });
    expect(page1.map((r) => r.periodKey)).toEqual(['2026-12-27', '2026-12-26']);

    const page2 = await engine.listRuns({ jobId: BUILTIN_DAILY_SUMMARY_JOB_ID, limit: 2, offset: 2 });
    expect(page2.map((r) => r.periodKey)).toEqual(['2026-12-25']);
  });

  it('does not let a 14:00 manual daily summary block the 21:00 scheduled run or next-morning catch-up', async () => {
    vi.useFakeTimers();
    const executed: Array<{ triggerType: string; periodKey: string; at: string }> = [];
    registry.register('daily_summary', async (ctx) => {
      executed.push({
        triggerType: ctx.triggerType,
        periodKey: ctx.periodKey,
        at: new Date().toISOString()
      });
      return { summaryText: `${ctx.triggerType}:${ctx.periodKey}`, detail: {} };
    });

    await repo.ensurePresetJobs(
      [
        {
          id: BUILTIN_DAILY_SUMMARY_JOB_ID,
          name: '每日总结',
          description: '',
          jobType: 'daily_summary',
          cronExpr: '0 21 * * *',
          timezone: 'Asia/Shanghai',
          enabled: true,
          isBuiltin: true,
          catchUpPolicy: 'run_latest',
          catchUpWindowHours: 48,
          payload: {}
        }
      ],
      '2026-12-20T00:00:00.000Z'
    );

    // 2026-12-27 14:00+08:00 (06:00Z): mark 2026-12-26 already done so start() won't catch up yesterday.
    await repo.updateJobRunState(BUILTIN_DAILY_SUMMARY_JOB_ID, {
      lastScheduledPeriod: '2026-12-26',
      updatedAt: '2026-12-26T13:00:00.000Z'
    });
    vi.setSystemTime(new Date('2026-12-27T06:00:00.000Z'));

    engine = new SchedulerEngine(repo, registry, { now: () => new Date() });
    await engine.start();

    const manualRun = await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID);
    expect(manualRun.triggerType).toBe('manual');
    expect(manualRun.periodKey).toBe('2026-12-27');

    const afterManual = (await engine.listJobs()).find(
      (j) => j.id === BUILTIN_DAILY_SUMMARY_JOB_ID
    )!;
    expect(afterManual.lastScheduledPeriod).toBe('2026-12-26');

    // Advance to 21:00+08:00 (13:00Z): scheduled run must still fire!
    await vi.advanceTimersByTimeAsync(7 * 3_600_000 + 100);
    expect(executed.map((e) => e.triggerType)).toEqual(['manual', 'scheduled']);
    expect(executed[1].periodKey).toBe('2026-12-27');

    // Verify next-morning catch-up still runs if only a 14:00 manual run existed (missed 21:00).
    await engine.stop();
    const db2 = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const repo2 = new SchedulerRepository(db2);
    const engine2 = new SchedulerEngine(repo2, registry, { now: () => new Date() });
    try {
      await repo2.ensurePresetJobs(
        [
          {
            id: BUILTIN_DAILY_SUMMARY_JOB_ID,
            name: '每日总结',
            description: '',
            jobType: 'daily_summary',
            cronExpr: '0 21 * * *',
            timezone: 'Asia/Shanghai',
            enabled: true,
            isBuiltin: true,
            catchUpPolicy: 'run_latest',
            catchUpWindowHours: 48,
            payload: {}
          }
        ],
        '2026-12-20T00:00:00.000Z'
      );
      await repo2.createRun({
        jobId: BUILTIN_DAILY_SUMMARY_JOB_ID,
        triggerType: 'manual',
        periodKey: '2026-12-27',
        startedAt: '2026-12-27T06:00:00.000Z'
      });
      await repo2.completeRun(
        repo2.listRuns({ jobId: BUILTIN_DAILY_SUMMARY_JOB_ID })[0].id,
        {
          status: 'success',
          finishedAt: '2026-12-27T06:01:00.000Z',
          durationMs: 60_000,
          summaryText: 'manual'
        }
      );

      executed.length = 0;
      vi.setSystemTime(new Date('2026-12-28T01:00:00.000Z')); // 2026-12-28 09:00+08:00
      await engine2.start();
      expect(executed).toEqual([
        {
          triggerType: 'catch_up',
          periodKey: '2026-12-27',
          at: '2026-12-28T01:00:00.000Z'
        }
      ]);
    } finally {
      await engine2.stop();
      await db2.close();
    }

    // Verify a post-21:00 manual success (22:00+08:00) skips next-morning catch-up.
    const db3 = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const repo3 = new SchedulerRepository(db3);
    const engine3 = new SchedulerEngine(repo3, registry, { now: () => new Date() });
    try {
      await repo3.ensurePresetJobs(
        [
          {
            id: BUILTIN_DAILY_SUMMARY_JOB_ID,
            name: '每日总结',
            description: '',
            jobType: 'daily_summary',
            cronExpr: '0 21 * * *',
            timezone: 'Asia/Shanghai',
            enabled: true,
            isBuiltin: true,
            catchUpPolicy: 'run_latest',
            catchUpWindowHours: 48,
            payload: {}
          }
        ],
        '2026-12-20T00:00:00.000Z'
      );
      const lateManual = await repo3.createRun({
        jobId: BUILTIN_DAILY_SUMMARY_JOB_ID,
        triggerType: 'manual',
        periodKey: '2026-12-27',
        startedAt: '2026-12-27T14:00:00.000Z'
      });
      await repo3.completeRun(lateManual.id, {
        status: 'success',
        finishedAt: '2026-12-27T14:01:00.000Z',
        durationMs: 60_000,
        summaryText: 'late manual'
      });

      executed.length = 0;
      vi.setSystemTime(new Date('2026-12-28T01:00:00.000Z'));
      await engine3.start();
      expect(executed).toHaveLength(0);
    } finally {
      await engine3.stop();
      await db3.close();
    }
  });

  it('allows collect_only to run multiple times per day and catch up an evening miss after morning runs', async () => {
    vi.useFakeTimers();
    const calls: Array<{ triggerType: string; periodKey: string; startedAt: string }> = [];
    registry.register('collect_only', async (ctx) => {
      calls.push({
        triggerType: ctx.triggerType,
        periodKey: ctx.periodKey,
        startedAt: new Date().toISOString()
      });
      return { summaryText: `collect:${ctx.periodKey}`, detail: {} };
    });

    const job = await repo.upsertJob({
      id: 'collect-multi',
      name: '高频采集',
      description: '',
      jobType: 'collect_only',
      cronExpr: '0 9,12,18 * * *',
      timezone: 'Asia/Shanghai',
      enabled: true,
      catchUpPolicy: 'run_latest',
      catchUpWindowHours: 24,
      payload: {},
      nowIso: '2026-12-27T00:00:00.000Z'
    });

    vi.setSystemTime(new Date('2026-12-27T00:59:00.000Z')); // 08:59+08:00
    engine = new SchedulerEngine(repo, registry, { now: () => new Date() });
    await engine.start();

    // 09:00+08:00
    await vi.advanceTimersByTimeAsync(60_000 + 50);
    // 12:00+08:00
    await vi.advanceTimersByTimeAsync(3 * 3_600_000);
    // 18:00+08:00
    await vi.advanceTimersByTimeAsync(6 * 3_600_000);

    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.triggerType === 'scheduled' && c.periodKey === '2026-12-27')).toBe(
      true
    );
    expect(repo.getJobById(job.id)?.lastScheduledPeriod).toBeNull();

    // Evening catch-up test: morning runs exist at 09:00 & 12:00, missed 18:00, wake at 20:00
    await engine.stop();
    const db2 = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const repo2 = new SchedulerRepository(db2);
    const engine2 = new SchedulerEngine(repo2, registry, { now: () => new Date() });
    try {
      const collectJob = await repo2.upsertJob({
        id: 'collect-catchup',
        name: '采集补跑',
        description: '',
        jobType: 'collect_only',
        cronExpr: '0 9,12,18 * * *',
        timezone: 'Asia/Shanghai',
        enabled: true,
        catchUpPolicy: 'run_latest',
        catchUpWindowHours: 24,
        payload: {},
        nowIso: '2026-12-26T00:00:00.000Z'
      });
      const morningRun = await repo2.createRun({
        jobId: collectJob.id,
        triggerType: 'scheduled',
        periodKey: '2026-12-27',
        startedAt: '2026-12-27T01:00:00.000Z'
      });
      await repo2.completeRun(morningRun.id, {
        status: 'success',
        finishedAt: '2026-12-27T01:00:05.000Z',
        durationMs: 5000,
        summaryText: 'morning'
      });

      calls.length = 0;
      vi.setSystemTime(new Date('2026-12-27T12:00:00.000Z')); // 20:00+08:00
      await engine2.start();
      expect(calls).toEqual([
        {
          triggerType: 'catch_up',
          periodKey: '2026-12-27',
          startedAt: '2026-12-27T12:00:00.000Z'
        }
      ]);

      // Repeating catch-up now skips because a run with started_at >= 10:00Z exists.
      expect(await engine2.checkAndRunCatchUps()).toHaveLength(0);
    } finally {
      await engine2.stop();
      await db2.close();
    }
  });

  it('guards start()/stop() lifecycle generation and rechecks latest job state per catch-up candidate', async () => {
    let releasePresets!: () => void;
    const presetGate = new Promise<void>((resolve) => {
      releasePresets = resolve;
    });
    const origEnsure = repo.ensurePresetJobs.bind(repo);
    vi.spyOn(repo, 'ensurePresetJobs').mockImplementationOnce(async (presets, nowIso) => {
      await presetGate;
      await origEnsure(presets, nowIso);
    });

    const ranJobs: string[] = [];
    registry.register('daily_summary', async (ctx) => {
      ranJobs.push(ctx.job.id);
      await repo.setJobEnabled('collect-second', false, '2026-12-28T01:00:00.000Z');
      return { summaryText: 'ok', detail: {} };
    });
    registry.register('collect_only', async (ctx) => {
      ranJobs.push(ctx.job.id);
      return { summaryText: 'ok', detail: {} };
    });

    engine = new SchedulerEngine(repo, registry, {
      now: () => new Date('2026-12-28T01:00:00.000Z')
    });

    const pendingStart = engine.start();
    await engine.stop();
    releasePresets();
    await pendingStart;

    // Aborted start() must not trigger catch-ups or register cron jobs.
    expect(ranJobs).toHaveLength(0);

    // Now test per-candidate recheck in checkAndRunCatchUps().
    // Move builtin daily summary created_at earlier so both jobs are missed-run candidates.
    db.run(
      'UPDATE scheduled_jobs SET created_at = ?, updated_at = ? WHERE id = ?',
      ['2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z', BUILTIN_DAILY_SUMMARY_JOB_ID]
    );
    await repo.upsertJob({
      id: 'collect-second',
      name: '第二采集任务',
      description: '',
      jobType: 'collect_only',
      cronExpr: '0 22 * * *',
      timezone: 'Asia/Shanghai',
      enabled: true,
      catchUpPolicy: 'run_latest',
      catchUpWindowHours: 48,
      payload: {},
      nowIso: '2026-12-20T00:00:00.000Z'
    });
    // Prevent monthly summary from participating in this assertion.
    await repo.setJobEnabled(BUILTIN_MONTHLY_SUMMARY_JOB_ID, false, '2026-12-20T00:00:00.000Z');

    await engine.start();
    expect(ranJobs).toEqual([BUILTIN_DAILY_SUMMARY_JOB_ID]);
  });

  it('validates runtime parameter types with AppError codes and sanitizes detail_json keys and circular refs', async () => {
    registry.register('daily_summary', async () => {
      const circular: Record<string, unknown> = {
        label: 'auth header Authorization: Basic dXNlcjpwYXNz',
        apiKey: 'plain-api-key',
        nested: {
          accessToken: 'abc',
          password: 'pwd',
          cookie: 'sid=123',
          safe: 'ntn_1234567890abcdef'
        }
      };
      circular.self = circular;
      return {
        summaryText: 'ok',
        detail: circular
      };
    });

    engine = new SchedulerEngine(repo, registry, {
      now: () => new Date('2026-12-27T02:00:00.000Z')
    });
    await engine.start();

    await expect(
      engine.upsertJob({
        name: 'bad-tz',
        jobType: 'collect_only',
        cronExpr: '0 12 * * *',
        timezone: 123 as unknown as string
      })
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_INPUT });

    await expect(
      engine.upsertJob({
        name: 'bad-enabled',
        jobType: 'collect_only',
        cronExpr: '0 12 * * *',
        enabled: 'true' as unknown as boolean
      })
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_INPUT });

    await expect(
      engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID, {
        periodKey: 20261227 as unknown as string
      })
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PERIOD_KEY });

    await expect(
      engine.listRuns({ jobId: 123 as unknown as string })
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_INPUT });

    await expect(engine.deleteJob(123 as unknown as string)).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_INPUT
    });
    await expect(
      engine.toggleJob(BUILTIN_DAILY_SUMMARY_JOB_ID, 'yes' as unknown as boolean)
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_INPUT });
    await expect(engine.getRunDetail(123 as unknown as string)).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_INPUT
    });
    await expect(engine.retryRun(123 as unknown as string)).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_INPUT
    });

    const run = await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID);
    expect(run.status).toBe('success');
    expect(run.detail).toEqual({
      label: 'auth header Authorization: Basic [REDACTED]',
      apiKey: '[REDACTED]',
      nested: {
        accessToken: '[REDACTED]',
        password: '[REDACTED]',
        cookie: '[REDACTED]',
        safe: 'ntn_[REDACTED]'
      },
      self: '[Circular]'
    });
  });
});

it.each(['native','wasm'] as const)('erases history but preserves catch-up checks with %s', async (driver) => {
  const store = await DailyPulseDatabase.open({filePath:':memory:',engine:driver});
  const runs = new SchedulerRepository(store);
  const scheduler = new SchedulerEngine(runs,registry);
  try {
    await scheduler.start({skipCronTimers:true,skipCatchUp:true});
    const jobId=BUILTIN_DAILY_SUMMARY_JOB_ID;
    const periodKey='2026-12-28';
    const {id}=await runs.createRun({jobId,periodKey,triggerType:'scheduled',startedAt:'2026-12-28T13:00:00Z'});
    expect(await scheduler.deleteRun(id)).toBe(false);
    await runs.completeRun(id,{status:'success',finishedAt:'2026-12-28T13:01:00Z',durationMs:60000,summaryText:'test',detail:{extra:'private'}});
    expect(await scheduler.deleteRun(id)).toBe(true);
    expect(await scheduler.deleteRun(id)).toBe(false);
    expect(await scheduler.listRuns({jobId})).toEqual([]);
    expect(await scheduler.getRunDetail(id)).toBeNull();
    expect(runs.hasRunForPeriod(jobId,periodKey,{statuses:['success'],triggerTypes:['scheduled']})).toBe(true);
    expect(store.get('select summary_text,detail_json from job_runs where id=?',[id])).toEqual({summary_text:null,detail_json:'null'});
    expect((await scheduler.listJobs()).some(job=>job.id===jobId)).toBe(true);
  } finally {await scheduler.stop();await store.close();}
});
