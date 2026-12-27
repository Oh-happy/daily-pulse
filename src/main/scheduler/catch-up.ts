import { Cron, type CronOptions } from 'croner';
import {
  AppError,
  ERROR_CODES,
  type CronValidationResult,
  type ScheduledJob,
  type ScheduledJobType
} from '@shared/types';

export interface MissedRunCandidate {
  job: ScheduledJob;
  missedFireAt: Date;
  periodKey: string;
}

const MAX_CRON_LENGTH = 256;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const DAILY_PERIOD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHLY_PERIOD_RE = /^(\d{4})-(\d{2})$/;
const CATCH_UP_SAFETY_BUFFER_MS = 60_000;

export function isValidTimezone(timezone: string): boolean {
  if (!timezone || timezone === 'local') {
    return timezone === 'local';
  }
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

function buildCronOptions(timezone?: string): CronOptions {
  if (!timezone || timezone === 'local') {
    return { paused: true };
  }
  return { paused: true, timezone };
}

function extractDateParts(
  date: Date,
  timezone?: string
): { year: string; month: string; day: string } {
  if (timezone && timezone !== 'local' && isValidTimezone(timezone)) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(date);

    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    const day = parts.find((part) => part.type === 'day')?.value;

    if (year && month && day) {
      return { year, month, day };
    }
  }

  return {
    year: String(date.getFullYear()).padStart(4, '0'),
    month: String(date.getMonth() + 1).padStart(2, '0'),
    day: String(date.getDate()).padStart(2, '0')
  };
}

export function validateCronExpression(
  expr: string,
  timezone = 'local',
  fromDate?: Date
): CronValidationResult {
  if (typeof expr !== 'string') {
    return { valid: false, error: 'Cron 表达式必须为字符串。', nextRuns: [] };
  }

  if (CONTROL_CHAR_RE.test(expr)) {
    return { valid: false, error: 'Cron 表达式包含非法控制字符。', nextRuns: [] };
  }
  const trimmed = expr.trim();
  if (trimmed.length === 0) {
    return { valid: false, error: 'Cron 表达式不能为空。', nextRuns: [] };
  }
  if (trimmed.length > MAX_CRON_LENGTH) {
    return { valid: false, error: `Cron 表达式长度不能超过 ${MAX_CRON_LENGTH} 个字符。`, nextRuns: [] };
  }
  if (!isValidTimezone(timezone)) {
    return { valid: false, error: `无效的时区：${timezone}`, nextRuns: [] };
  }

  const staticCheck = Cron.validate(trimmed, timezone === 'local' ? {} : { timezone });
  if (!staticCheck.valid) {
    return { valid: false, error: staticCheck.message, nextRuns: [] };
  }

  let cron: Cron | null = null;
  try {
    cron = new Cron(trimmed, buildCronOptions(timezone));
    const runs = cron.nextRuns(3, fromDate);
    if (runs.length === 0) {
      return { valid: false, error: '该 Cron 表达式不会产生任何未来触发时间。', nextRuns: [] };
    }
    return {
      valid: true,
      nextRuns: runs.map((date) => date.toISOString())
    };
  } catch (error) {
    return {
      valid: false,
      error: error instanceof Error ? error.message : String(error),
      nextRuns: []
    };
  } finally {
    cron?.stop();
  }
}

export function getNextRunAt(
  cronExpr: string,
  timezone: string,
  fromDate: Date
): string | null {
  if (!isValidTimezone(timezone)) {
    return null;
  }
  let cron: Cron | null = null;
  try {
    cron = new Cron(cronExpr, buildCronOptions(timezone));
    const next = cron.nextRun(fromDate);
    return next ? next.toISOString() : null;
  } catch {
    return null;
  } finally {
    cron?.stop();
  }
}

export function computePeriodKey(
  jobType: ScheduledJobType,
  fireDate: Date,
  timezone = 'local'
): string {
  const { year, month, day } = extractDateParts(fireDate, timezone);
  if (jobType === 'monthly_summary') {
    return `${year}-${month}`;
  }
  return `${year}-${month}-${day}`;
}

export function validatePeriodKey(jobType: ScheduledJobType, periodKey: string): void {
  if (typeof periodKey !== 'string' || periodKey.trim().length === 0) {
    throw new AppError(ERROR_CODES.INVALID_PERIOD_KEY, '周期键不能为空。');
  }

  if (jobType === 'monthly_summary') {
    const match = MONTHLY_PERIOD_RE.exec(periodKey);
    if (!match) {
      throw new AppError(
        ERROR_CODES.INVALID_PERIOD_KEY,
        `月度任务周期键格式必须为 YYYY-MM，当前值：${periodKey}`
      );
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (year < 1970 || year > 2999 || month < 1 || month > 12) {
      throw new AppError(
        ERROR_CODES.INVALID_PERIOD_KEY,
        `月度任务周期键不是有效月份：${periodKey}`
      );
    }
    return;
  }

  const match = DAILY_PERIOD_RE.exec(periodKey);
  if (!match) {
    throw new AppError(
      ERROR_CODES.INVALID_PERIOD_KEY,
      `周期键格式必须为 YYYY-MM-DD，当前值：${periodKey}`
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1970 ||
    year > 2999 ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new AppError(
      ERROR_CODES.INVALID_PERIOD_KEY,
      `周期键不是有效日期：${periodKey}`
    );
  }
}

function findLatestFireInRange(
  cron: Cron,
  rangeStartMs: number,
  rangeEndMs: number
): Date | null {
  if (rangeStartMs > rangeEndMs) {
    return null;
  }

  // cron.nextRun(cursor) returns strictly after cursor, so start 1ms before rangeStartMs
  // to include a fire occurring exactly at rangeStartMs.
  const firstFire = cron.nextRun(new Date(rangeStartMs - 1));
  if (!firstFire || firstFire.getTime() > rangeEndMs) {
    return null;
  }

  let best: Date = firstFire;
  let lo = firstFire.getTime();
  let hi = rangeEndMs;

  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo + 1) / 2);
    const candidate = cron.nextRun(new Date(mid - 1));
    if (candidate && candidate.getTime() >= mid && candidate.getTime() <= hi) {
      best = candidate;
      lo = candidate.getTime();
    } else {
      hi = mid - 1;
    }
  }

  return best;
}

export function findLatestMissedFire(job: ScheduledJob, now: Date): MissedRunCandidate | null {
  if (!job.enabled || job.catchUpPolicy !== 'run_latest') {
    return null;
  }
  if (!isValidTimezone(job.timezone)) {
    return null;
  }

  const nowMs = now.getTime();
  const windowEndMs = nowMs - CATCH_UP_SAFETY_BUFFER_MS;
  const windowFloorMs = nowMs - job.catchUpWindowHours * 3_600_000;
  const createdMs = Date.parse(job.createdAt);
  const windowStartMs = Number.isFinite(createdMs)
    ? Math.max(createdMs, windowFloorMs)
    : windowFloorMs;

  if (windowStartMs > windowEndMs) {
    return null;
  }

  let cron: Cron | null = null;
  let latestMissed: Date | null = null;
  try {
    cron = new Cron(job.cronExpr, buildCronOptions(job.timezone));
    latestMissed = findLatestFireInRange(cron, windowStartMs, windowEndMs);
  } catch {
    return null;
  } finally {
    cron?.stop();
  }

  if (!latestMissed) {
    return null;
  }

  const periodKey = computePeriodKey(job.jobType, latestMissed, job.timezone);
  if (job.jobType !== 'collect_only' && job.lastScheduledPeriod === periodKey) {
    return null;
  }

  return {
    job,
    missedFireAt: latestMissed,
    periodKey
  };
}

export function evaluateMissedRuns(jobs: ScheduledJob[], now: Date): MissedRunCandidate[] {
  const candidates: MissedRunCandidate[] = [];
  for (const job of jobs) {
    const candidate = findLatestMissedFire(job, now);
    if (candidate) {
      candidates.push(candidate);
    }
  }
  return candidates;
}
