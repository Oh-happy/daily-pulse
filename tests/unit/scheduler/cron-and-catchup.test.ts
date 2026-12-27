import { describe, expect, it } from 'vitest';
import type { ScheduledJob } from '@shared/types';
import {
  computePeriodKey,
  evaluateMissedRuns,
  findLatestMissedFire,
  getNextRunAt,
  validateCronExpression,
  validatePeriodKey
} from '@main/scheduler';

function makeJob(overrides: Partial<ScheduledJob> = {}): ScheduledJob {
  return {
    id: 'job-1',
    name: '测试任务',
    description: '',
    jobType: 'daily_summary',
    cronExpr: '0 21 * * *',
    timezone: 'Asia/Shanghai',
    enabled: true,
    isBuiltin: false,
    catchUpPolicy: 'run_latest',
    catchUpWindowHours: 48,
    payload: {},
    lastScheduledPeriod: null,
    lastRunAt: null,
    lastStatus: 'idle',
    nextRunAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

describe('Cron validation, month-end L syntax, and Catch-up detection', () => {
  it('validates 30 21 L * * accurately for 28/29/30/31-day months in Asia/Shanghai', () => {
    // 2025 non-leap February -> 2025-02-28 21:30+08:00 (13:30Z)
    const feb2025 = getNextRunAt(
      '30 21 L * *',
      'Asia/Shanghai',
      new Date('2025-02-01T00:00:00.000Z')
    );
    expect(feb2025).toBe('2025-02-28T13:30:00.000Z');

    // 2024 leap February -> 2024-02-29 21:30+08:00 (13:30Z)
    const feb2024 = getNextRunAt(
      '30 21 L * *',
      'Asia/Shanghai',
      new Date('2024-02-01T00:00:00.000Z')
    );
    expect(feb2024).toBe('2024-02-29T13:30:00.000Z');

    // 2026 April -> 2026-04-30 21:30+08:00 (13:30Z)
    const apr2026 = getNextRunAt(
      '30 21 L * *',
      'Asia/Shanghai',
      new Date('2026-04-01T00:00:00.000Z')
    );
    expect(apr2026).toBe('2026-04-30T13:30:00.000Z');

    // 2026 December -> 2026-12-31 21:30+08:00 (13:30Z)
    const dec2026 = getNextRunAt(
      '30 21 L * *',
      'Asia/Shanghai',
      new Date('2026-12-01T00:00:00.000Z')
    );
    expect(dec2026).toBe('2026-12-31T13:30:00.000Z');

    const validation = validateCronExpression(
      '30 21 L * *',
      'Asia/Shanghai',
      new Date('2026-01-01T00:00:00.000Z')
    );
    expect(validation.valid).toBe(true);
    expect(validation.nextRuns).toHaveLength(3);
    expect(validation.nextRuns[0]).toBe('2026-01-31T13:30:00.000Z');
  });

  it('rejects invalid cron expressions and timezones', () => {
    expect(validateCronExpression('')).toMatchObject({ valid: false });
    expect(validateCronExpression('   ')).toMatchObject({ valid: false });
    expect(validateCronExpression('not-a-cron')).toMatchObject({ valid: false });
    expect(validateCronExpression('0 25 * * *')).toMatchObject({ valid: false });
    expect(validateCronExpression('0 21 * *')).toMatchObject({ valid: false });
    expect(validateCronExpression('0 0 31 2 *')).toMatchObject({ valid: false });
    expect(validateCronExpression('0 21 * * *', 'Invalid/Zone')).toMatchObject({ valid: false });
    expect(validateCronExpression('0 21 * * *\n')).toMatchObject({ valid: false });
    expect(validateCronExpression('0 21 * * *'.repeat(40))).toMatchObject({ valid: false });
  });

  it('computes periodKey strictly from the planned fireDate and timezone', () => {
    // 2026-12-27 21:00+08:00 == 2026-12-27T13:00:00Z
    expect(
      computePeriodKey('daily_summary', new Date('2026-12-27T13:00:00.000Z'), 'Asia/Shanghai')
    ).toBe('2026-12-27');

    // Cross-midnight in UTC vs Asia/Shanghai: 2026-12-31T16:15:00Z is 2027-01-01 00:15 in Shanghai
    expect(
      computePeriodKey('daily_summary', new Date('2026-12-31T16:15:00.000Z'), 'Asia/Shanghai')
    ).toBe('2027-01-01');
    expect(computePeriodKey('daily_summary', new Date('2026-12-31T16:15:00.000Z'), 'UTC')).toBe(
      '2026-12-31'
    );

    // Monthly period key
    expect(
      computePeriodKey('monthly_summary', new Date('2026-12-31T13:30:00.000Z'), 'Asia/Shanghai')
    ).toBe('2026-12');
    expect(
      computePeriodKey('collect_only', new Date('2026-12-31T13:30:00.000Z'), 'Asia/Shanghai')
    ).toBe('2026-12-31');

    // Period key validator rejects invalid calendar dates
    expect(() => validatePeriodKey('daily_summary', '2026-12-27')).not.toThrow();
    expect(() => validatePeriodKey('monthly_summary', '2026-12')).not.toThrow();
    expect(() => validatePeriodKey('daily_summary', '2026-02-30')).toThrow();
    expect(() => validatePeriodKey('monthly_summary', '2026-13')).toThrow();
  });

  it('finds yesterday daily summary when missed at 21:00 and restarted next morning', () => {
    const job = makeJob();
    // 2026-12-28 09:00+08:00
    const now = new Date('2026-12-28T01:00:00.000Z');
    const candidate = findLatestMissedFire(job, now);
    expect(candidate).not.toBeNull();
    expect(candidate?.periodKey).toBe('2026-12-27');
    expect(candidate?.missedFireAt.toISOString()).toBe('2026-12-27T13:00:00.000Z');
  });

  it('handles cross-year catch-up accurately on Jan 1 morning', () => {
    const job = makeJob();
    // 2027-01-01 09:00+08:00
    const now = new Date('2027-01-01T01:00:00.000Z');
    const candidate = findLatestMissedFire(job, now);
    expect(candidate).not.toBeNull();
    expect(candidate?.periodKey).toBe('2026-12-31');
  });

  it('returns only the latest missed cycle after 5 days powered off (48h window)', () => {
    const job = makeJob({ catchUpWindowHours: 48 });
    // Powered back on 2026-12-28 09:00+08:00 after being off since 2026-12-23
    const now = new Date('2026-12-28T01:00:00.000Z');
    const candidates = evaluateMissedRuns([job], now);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].periodKey).toBe('2026-12-27');
  });

  it('catches up previous month summary on the 1st morning', () => {
    const job = makeJob({
      id: 'builtin-monthly-summary',
      jobType: 'monthly_summary',
      cronExpr: '30 21 L * *',
      catchUpWindowHours: 120
    });
    // 2027-01-01 10:00+08:00
    const now = new Date('2027-01-01T02:00:00.000Z');
    const candidate = findLatestMissedFire(job, now);
    expect(candidate).not.toBeNull();
    expect(candidate?.periodKey).toBe('2026-12');
    expect(candidate?.missedFireAt.toISOString()).toBe('2026-12-31T13:30:00.000Z');
  });

  it('skips catch-up when already executed, disabled, skip policy, inside 60s buffer, or created later', () => {
    const now = new Date('2026-12-28T01:00:00.000Z'); // 2026-12-28 09:00+08:00

    expect(findLatestMissedFire(makeJob({ lastScheduledPeriod: '2026-12-27' }), now)).toBeNull();
    expect(findLatestMissedFire(makeJob({ enabled: false }), now)).toBeNull();
    expect(findLatestMissedFire(makeJob({ catchUpPolicy: 'skip' }), now)).toBeNull();

    // Created after yesterday's 21:00 fire
    expect(
      findLatestMissedFire(makeJob({ createdAt: '2026-12-27T14:00:00.000Z' }), now)
    ).toBeNull();

    // Safety buffer: 30s after 21:00 fire must not catch up yet (assuming yesterday already ran)
    expect(
      findLatestMissedFire(
        makeJob({ lastScheduledPeriod: '2026-12-26' }),
        new Date('2026-12-27T13:00:30.000Z')
      )
    ).toBeNull();
    // 61s after 21:00 fire becomes eligible
    expect(
      findLatestMissedFire(
        makeJob({ lastScheduledPeriod: '2026-12-26' }),
        new Date('2026-12-27T13:01:01.000Z')
      )?.periodKey
    ).toBe('2026-12-27');
  });

  it('resolves high-frequency cron expressions efficiently over large windows', () => {
    const job = makeJob({
      cronExpr: '* * * * *',
      catchUpWindowHours: 48
    });
    const now = new Date('2026-12-28T01:00:30.000Z'); // 09:00:30+08:00
    const start = Date.now();
    const candidate = findLatestMissedFire(job, now);
    const elapsed = Date.now() - start;

    expect(candidate).not.toBeNull();
    expect(candidate?.missedFireAt.toISOString()).toBe('2026-12-28T00:59:00.000Z');
    expect(elapsed).toBeLessThan(1000);
  });

  it('resolves 6-field sparse high-frequency cron across a 168h window in milliseconds via binary search', () => {
    // Runs every second only on Monday in Asia/Shanghai.
    // 2026-12-21 is Monday -> last fire is 2026-12-21 23:59:59+08:00 == 2026-12-21T15:59:59.000Z.
    const job = makeJob({
      jobType: 'collect_only',
      cronExpr: '* * * * * 1',
      catchUpWindowHours: 168,
      lastScheduledPeriod: '2026-12-21'
    });
    const now = new Date('2026-12-26T12:01:00.000Z'); // Saturday 20:01+08:00 (windowEnd 12:00:00Z)
    const start = performance.now();
    const candidate = findLatestMissedFire(job, now);
    const elapsedMs = performance.now() - start;

    expect(candidate).not.toBeNull();
    expect(candidate?.periodKey).toBe('2026-12-21');
    expect(candidate?.missedFireAt.toISOString()).toBe('2026-12-21T15:59:59.000Z');
    expect(elapsedMs).toBeLessThan(200);
  });

  it('matches exact windowStart and windowEnd boundaries and does not skip collect_only by lastScheduledPeriod', () => {
    // Exact windowEnd hit: fire at 13:00:00Z, now at 13:01:00Z -> windowEnd = 13:00:00Z
    const endHit = findLatestMissedFire(
      makeJob({ createdAt: '2026-12-26T00:00:00.000Z' }),
      new Date('2026-12-27T13:01:00.000Z')
    );
    expect(endHit?.missedFireAt.toISOString()).toBe('2026-12-27T13:00:00.000Z');

    // Exact windowStart hit: createdAt == fire time 13:00:00Z
    const startHit = findLatestMissedFire(
      makeJob({ createdAt: '2026-12-27T13:00:00.000Z' }),
      new Date('2026-12-28T01:00:00.000Z')
    );
    expect(startHit?.missedFireAt.toISOString()).toBe('2026-12-27T13:00:00.000Z');

    // collect_only must still return a candidate even if lastScheduledPeriod matches today
    const collectCandidate = findLatestMissedFire(
      makeJob({
        jobType: 'collect_only',
        cronExpr: '0 9,18 * * *',
        lastScheduledPeriod: '2026-12-27',
        createdAt: '2026-12-26T00:00:00.000Z'
      }),
      new Date('2026-12-27T12:00:00.000Z') // 20:00+08:00
    );
    expect(collectCandidate?.periodKey).toBe('2026-12-27');
    expect(collectCandidate?.missedFireAt.toISOString()).toBe('2026-12-27T10:00:00.000Z');
  });
});
