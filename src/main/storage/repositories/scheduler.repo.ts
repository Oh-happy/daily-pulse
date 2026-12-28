import crypto from 'node:crypto';
import type {
  CatchUpPolicy,
  JobRunRecord,
  JobRunStatus,
  JobRunTrigger,
  ListJobRunsFilter,
  ScheduledJob,
  ScheduledJobLastStatus,
  ScheduledJobType
} from '@shared/types';
import type { DailyPulseDatabase } from '../database';

interface ScheduledJobRow {
  id: string;
  name: string;
  description: string;
  job_type: string;
  cron_expr: string;
  timezone: string;
  enabled: number;
  is_builtin: number;
  catch_up_policy: string;
  catch_up_window_hours: number;
  payload_json: string;
  last_scheduled_period: string | null;
  last_run_at: string | null;
  last_status: string | null;
  created_at: string;
  updated_at: string;
}

interface JobRunRow {
  id: string;
  job_id: string;
  job_name?: string | null;
  trigger_type: string;
  period_key: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  summary_text: string | null;
  detail_json: string;
  error_message: string | null;
  error_stack: string | null;
  retry_of_run_id: string | null;
}

export interface PresetJobSeed {
  id: string;
  name: string;
  description: string;
  jobType: ScheduledJobType;
  cronExpr: string;
  timezone: string;
  enabled: boolean;
  isBuiltin: true;
  catchUpPolicy: CatchUpPolicy;
  catchUpWindowHours: number;
  payload: Record<string, unknown>;
}

export interface PersistJobInput {
  id?: string;
  name: string;
  description: string;
  jobType: ScheduledJobType;
  cronExpr: string;
  timezone: string;
  enabled: boolean;
  catchUpPolicy: CatchUpPolicy;
  catchUpWindowHours: number;
  payload: Record<string, unknown>;
  nowIso: string;
}

export interface CreateJobRunInput {
  id?: string;
  jobId: string;
  triggerType: JobRunTrigger;
  periodKey: string;
  startedAt: string;
  detail?: Record<string, unknown>;
  retryOfRunId?: string | null;
}

export interface CompleteJobRunPatch {
  status: Exclude<JobRunStatus, 'running'>;
  finishedAt: string;
  durationMs: number;
  summaryText?: string | null;
  detail?: Record<string, unknown>;
  errorMessage?: string | null;
  errorStack?: string | null;
}

export interface UpdateJobRunStatePatch {
  lastRunAt?: string | null;
  lastStatus?: ScheduledJobLastStatus;
  lastScheduledPeriod?: string | null;
  updatedAt: string;
}

export interface HasRunForPeriodOptions {
  statuses?: JobRunStatus[];
  triggerTypes?: JobRunTrigger[];
  startedAtGte?: string;
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function toScheduledJob(row: ScheduledJobRow): ScheduledJob {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    jobType: row.job_type as ScheduledJobType,
    cronExpr: row.cron_expr,
    timezone: row.timezone,
    enabled: row.enabled === 1,
    isBuiltin: row.is_builtin === 1,
    catchUpPolicy: row.catch_up_policy as CatchUpPolicy,
    catchUpWindowHours: row.catch_up_window_hours,
    payload: parseJsonObject(row.payload_json),
    lastScheduledPeriod: row.last_scheduled_period,
    lastRunAt: row.last_run_at,
    lastStatus: (row.last_status ?? 'idle') as ScheduledJobLastStatus,
    nextRunAt: null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function toJobRunRecord(row: JobRunRow): JobRunRecord {
  const record: JobRunRecord = {
    id: row.id,
    jobId: row.job_id,
    triggerType: row.trigger_type as JobRunTrigger,
    periodKey: row.period_key,
    status: row.status as JobRunStatus,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    summaryText: row.summary_text,
    detail: parseJsonObject(row.detail_json),
    errorMessage: row.error_message,
    errorStack: row.error_stack,
    retryOfRunId: row.retry_of_run_id
  };
  if (typeof row.job_name === 'string') {
    record.jobName = row.job_name;
  }
  return record;
}

const JOB_SELECT_SQL = `
  SELECT
    id, name, description, job_type, cron_expr, timezone, enabled, is_builtin,
    catch_up_policy, catch_up_window_hours, payload_json, last_scheduled_period,
    last_run_at, last_status, created_at, updated_at
  FROM scheduled_jobs
`;

const RUN_SELECT_SQL = `
  SELECT
    r.id, r.job_id, j.name AS job_name, r.trigger_type, r.period_key, r.status,
    r.started_at, r.finished_at, r.duration_ms, r.summary_text, r.detail_json,
    r.error_message, r.error_stack, r.retry_of_run_id
  FROM job_runs r
  LEFT JOIN scheduled_jobs j ON j.id = r.job_id
`;

export class SchedulerRepository {
  private readonly db: DailyPulseDatabase;

  constructor(db: DailyPulseDatabase) {
    this.db = db;
  }

  listJobs(): ScheduledJob[] {
    const rows = this.db.all<ScheduledJobRow>(
      `${JOB_SELECT_SQL} ORDER BY is_builtin DESC, created_at ASC, id ASC`
    );
    return rows.map(toScheduledJob);
  }

  getJobById(id: string): ScheduledJob | null {
    const row = this.db.get<ScheduledJobRow>(`${JOB_SELECT_SQL} WHERE id = ?`, [id]);
    return row ? toScheduledJob(row) : null;
  }

  async ensurePresetJobs(presets: readonly PresetJobSeed[], nowIso: string): Promise<void> {
    this.db.transaction(() => {
      for (const preset of presets) {
        this.db.run(
          `INSERT OR IGNORE INTO scheduled_jobs (
            id, name, description, job_type, cron_expr, timezone, enabled, is_builtin,
            catch_up_policy, catch_up_window_hours, payload_json, last_scheduled_period,
            last_run_at, last_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'idle', ?, ?)`,
          [
            preset.id,
            preset.name,
            preset.description,
            preset.jobType,
            preset.cronExpr,
            preset.timezone,
            preset.enabled ? 1 : 0,
            1,
            preset.catchUpPolicy,
            preset.catchUpWindowHours,
            JSON.stringify(preset.payload),
            nowIso,
            nowIso
          ]
        );
      }
    });
    await this.db.persist();
  }

  async upsertJob(input: PersistJobInput): Promise<ScheduledJob> {
    const existing = input.id ? this.getJobById(input.id) : null;
    if (existing) {
      this.db.run(
        `UPDATE scheduled_jobs
         SET name = ?, description = ?, job_type = ?, cron_expr = ?, timezone = ?,
             enabled = ?, catch_up_policy = ?, catch_up_window_hours = ?,
             payload_json = ?, updated_at = ?
         WHERE id = ?`,
        [
          input.name,
          input.description,
          input.jobType,
          input.cronExpr,
          input.timezone,
          input.enabled ? 1 : 0,
          input.catchUpPolicy,
          input.catchUpWindowHours,
          JSON.stringify(input.payload),
          input.nowIso,
          existing.id
        ]
      );
      await this.db.persist();
      return this.getJobById(existing.id)!;
    }

    const id = input.id ?? crypto.randomUUID();
    this.db.run(
      `INSERT INTO scheduled_jobs (
        id, name, description, job_type, cron_expr, timezone, enabled, is_builtin,
        catch_up_policy, catch_up_window_hours, payload_json, last_scheduled_period,
        last_run_at, last_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, NULL, 'idle', ?, ?)`,
      [
        id,
        input.name,
        input.description,
        input.jobType,
        input.cronExpr,
        input.timezone,
        input.enabled ? 1 : 0,
        input.catchUpPolicy,
        input.catchUpWindowHours,
        JSON.stringify(input.payload),
        input.nowIso,
        input.nowIso
      ]
    );
    await this.db.persist();
    return this.getJobById(id)!;
  }

  async deleteJob(id: string): Promise<boolean> {
    const existing = this.getJobById(id);
    if (!existing) {
      return false;
    }
    this.db.run('DELETE FROM scheduled_jobs WHERE id = ?', [id]);
    await this.db.persist();
    return true;
  }

  async setJobEnabled(id: string, enabled: boolean, updatedAt: string): Promise<ScheduledJob | null> {
    const existing = this.getJobById(id);
    if (!existing) {
      return null;
    }
    this.db.run('UPDATE scheduled_jobs SET enabled = ?, updated_at = ? WHERE id = ?', [
      enabled ? 1 : 0,
      updatedAt,
      id
    ]);
    await this.db.persist();
    return this.getJobById(id);
  }

  async updateJobRunState(id: string, patch: UpdateJobRunStatePatch): Promise<void> {
    const assignments: string[] = ['updated_at = ?'];
    const params: unknown[] = [patch.updatedAt];

    if ('lastRunAt' in patch) {
      assignments.push('last_run_at = ?');
      params.push(patch.lastRunAt ?? null);
    }
    if ('lastStatus' in patch && patch.lastStatus !== undefined) {
      assignments.push('last_status = ?');
      params.push(patch.lastStatus);
    }
    if ('lastScheduledPeriod' in patch) {
      assignments.push('last_scheduled_period = ?');
      params.push(patch.lastScheduledPeriod ?? null);
    }

    params.push(id);
    this.db.run(`UPDATE scheduled_jobs SET ${assignments.join(', ')} WHERE id = ?`, params);
    await this.db.persist();
  }

  async createRun(input: CreateJobRunInput): Promise<JobRunRecord> {
    const id = input.id ?? crypto.randomUUID();
    this.db.run(
      `INSERT INTO job_runs (
        id, job_id, trigger_type, period_key, status, started_at,
        finished_at, duration_ms, summary_text, detail_json,
        error_message, error_stack, retry_of_run_id
      ) VALUES (?, ?, ?, ?, 'running', ?, NULL, NULL, NULL, ?, NULL, NULL, ?)`,
      [
        id,
        input.jobId,
        input.triggerType,
        input.periodKey,
        input.startedAt,
        JSON.stringify(input.detail ?? {}),
        input.retryOfRunId ?? null
      ]
    );
    await this.db.persist();
    return this.getRunDetail(id)!;
  }

  async completeRun(runId: string, patch: CompleteJobRunPatch): Promise<JobRunRecord | null> {
    const existing = this.getRunDetail(runId);
    if (!existing) {
      return null;
    }
    this.db.run(
      `UPDATE job_runs
       SET status = ?, finished_at = ?, duration_ms = ?, summary_text = ?,
           detail_json = ?, error_message = ?, error_stack = ?
       WHERE id = ?`,
      [
        patch.status,
        patch.finishedAt,
        patch.durationMs,
        patch.summaryText ?? null,
        JSON.stringify(patch.detail ?? existing.detail),
        patch.errorMessage ?? null,
        patch.errorStack ?? null,
        runId
      ]
    );
    await this.db.persist();
    return this.getRunDetail(runId);
  }

  // detail_json normally holds an object. JSON null marks an erased run.
  // Leave the scheduling key for hasRunForPeriod, including across restarts.
  async deleteRun(id: string): Promise<boolean> {
    const changed = this.db.transaction(() => {
      this.db.run(`UPDATE job_runs SET detail_json='null', summary_text=NULL, error_message=NULL,
        error_stack=NULL, retry_of_run_id=NULL, finished_at=NULL, duration_ms=NULL
        WHERE id=? AND status <> 'running' AND detail_json <> 'null'`, [id]);
      return this.db.get<{ n: number }>('SELECT changes() AS n')?.n === 1;
    });
    if (changed) await this.db.persist();
    return changed;
  }

  listRuns(filter?: ListJobRunsFilter): JobRunRecord[] {
    const clauses: string[] = ["r.detail_json <> 'null'"];
    const params: unknown[] = [];

    if (filter?.jobId) {
      clauses.push('r.job_id = ?');
      params.push(filter.jobId);
    }

    const rawLimit = typeof filter?.limit === 'number' && Number.isFinite(filter.limit)
      ? Math.trunc(filter.limit)
      : 50;
    const limit = Math.min(500, Math.max(1, rawLimit));

    const rawOffset = typeof filter?.offset === 'number' && Number.isFinite(filter.offset)
      ? Math.trunc(filter.offset)
      : 0;
    const offset = Math.max(0, rawOffset);

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit, offset);

    const rows = this.db.all<JobRunRow>(
      `${RUN_SELECT_SQL} ${whereSql} ORDER BY r.started_at DESC, r.rowid DESC LIMIT ? OFFSET ?`,
      params
    );
    return rows.map(toJobRunRecord);
  }

  getRunDetail(runId: string): JobRunRecord | null {
    const row = this.db.get<JobRunRow>(`${RUN_SELECT_SQL} WHERE r.id = ? AND r.detail_json <> 'null'`, [runId]);
    return row ? toJobRunRecord(row) : null;
  }

  hasRunForPeriod(
    jobId: string,
    periodKey: string,
    statusesOrOptions?: JobRunStatus[] | HasRunForPeriodOptions
  ): boolean {
    const options: HasRunForPeriodOptions = Array.isArray(statusesOrOptions)
      ? { statuses: statusesOrOptions }
      : (statusesOrOptions ?? {});

    const clauses: string[] = ['job_id = ?', 'period_key = ?'];
    const params: unknown[] = [jobId, periodKey];

    if (options.statuses && options.statuses.length > 0) {
      const placeholders = options.statuses.map(() => '?').join(', ');
      clauses.push(`status IN (${placeholders})`);
      params.push(...options.statuses);
    }

    if (options.triggerTypes && options.triggerTypes.length > 0) {
      const placeholders = options.triggerTypes.map(() => '?').join(', ');
      clauses.push(`trigger_type IN (${placeholders})`);
      params.push(...options.triggerTypes);
    }

    if (options.startedAtGte !== undefined) {
      clauses.push('started_at >= ?');
      params.push(options.startedAtGte);
    }

    const row = this.db.get<{ found: number }>(
      `SELECT 1 AS found FROM job_runs
       WHERE ${clauses.join(' AND ')}
       LIMIT 1`,
      params
    );
    return Boolean(row);
  }

  async recoverStaleRunningRuns(
    nowIso: string,
    errorMessage: string,
    excludeJobIds?: ReadonlySet<string>
  ): Promise<JobRunRecord[]> {
    const nowMs = Date.parse(nowIso);
    const staleRows = this.db
      .all<JobRunRow>(`${RUN_SELECT_SQL} WHERE r.status = 'running'`)
      .filter((row) => !excludeJobIds?.has(row.job_id));

    const excludedList = excludeJobIds ? Array.from(excludeJobIds) : [];
    const runningJobsRows = this.db
      .all<{ id: string }>(`SELECT id FROM scheduled_jobs WHERE last_status = 'running'`)
      .filter((row) => !excludeJobIds?.has(row.id));

    if (staleRows.length === 0 && runningJobsRows.length === 0) {
      return [];
    }

    const recoveredIds: string[] = [];
    this.db.transaction(() => {
      for (const row of staleRows) {
        const startedMs = Date.parse(row.started_at);
        const durationMs =
          Number.isFinite(nowMs) && Number.isFinite(startedMs)
            ? Math.max(0, nowMs - startedMs)
            : 0;
        this.db.run(
          `UPDATE job_runs
           SET status = 'failed', finished_at = ?, duration_ms = ?, error_message = ?
           WHERE id = ? AND status = 'running'`,
          [nowIso, durationMs, errorMessage, row.id]
        );
        recoveredIds.push(row.id);
      }

      if (excludedList.length > 0) {
        const placeholders = excludedList.map(() => '?').join(', ');
        this.db.run(
          `UPDATE scheduled_jobs
           SET last_status = 'failed', updated_at = ?
           WHERE last_status = 'running' AND id NOT IN (${placeholders})`,
          [nowIso, ...excludedList]
        );
      } else {
        this.db.run(
          `UPDATE scheduled_jobs
           SET last_status = 'failed', updated_at = ?
           WHERE last_status = 'running'`,
          [nowIso]
        );
      }
    });
    await this.db.persist();

    return recoveredIds
      .map((id) => this.getRunDetail(id))
      .filter((record): record is JobRunRecord => record !== null);
  }
}
