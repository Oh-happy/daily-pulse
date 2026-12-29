import { expect, it } from 'vitest';
const path = '../../../src/renderer/lib/review-periods';
const { growthTab, reviewTarget, scoreSummary, weekDates, inPeriod } = await import(path);

it('opens day and month reports in their matching periods and falls back on invalid dates', () => {
  const today = '2026-12-28';
  expect(reviewTarget(undefined, today)).toEqual({ scope: 'day', day: today });
  expect(reviewTarget('2024-02-29', today)).toEqual({ scope: 'day', day: '2024-02-29' });
  expect(reviewTarget('2026-12', today)).toEqual({ scope: 'month', day: today });
  expect(reviewTarget('2025-02', today)).toEqual({ scope: 'month', day: '2025-02-01' });
  expect(reviewTarget('2025-13', today)).toEqual({ scope: 'day', day: today });
});

it('routes archive, roadmap, milestone and reading deep links to separate sections', () => {
  expect(growthTab('milestone:m1')).toBe(0);
  expect(growthTab('archive')).toBe(1);
  expect(growthTab('roadmap')).toBe(2);
  expect(growthTab('reading:read-1')).toBe(3);
  expect(growthTab('reflections')).toBe(4);
});

it('uses a Monday through Sunday week even across calendar years', () => {
  expect(weekDates('2027-01-03')).toEqual([
    '2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03'
  ]);
  expect(inPeriod('2026-12-31', '2027-01-01', 'week')).toBe(true);
  expect(inPeriod('2026-12-31', '2027-01-01', 'year')).toBe(false);
  expect(inPeriod('2027-02-29', '2027-01-01', 'year')).toBe(false);
});

it('averages valid recorded scores only and distinguishes empty periods', () => {
  const scores = { '2026-12-31': 1, '2027-01-01': 10, '2027-01-02': 0, '2027-01-03': 11, '2027-02-01': 4 };
  expect(scoreSummary(scores, '2027-01-01', 'week')).toEqual({ count: 2, average: '5.5' });
  expect(scoreSummary(scores, '2027-01-01', 'month')).toEqual({ count: 1, average: '10.0' });
  expect(scoreSummary(scores, '2027-01-01', 'year')).toEqual({ count: 2, average: '7.0' });
  expect(scoreSummary(undefined, '2027-01-01', 'day')).toEqual({ count: 0, average: '—' });
});

it('opens archived weeks on ISO Monday and uses correct calendar coverage denominators', async () => {
  const { periodDays } = await import(path);
  expect(reviewTarget('2026-W53', '2027-01-05')).toEqual({ scope: 'week', day: '2026-12-28' });
  expect(periodDays('2027-01-01', 'week')).toBe(7);
  expect(periodDays('2024-02-29', 'month')).toBe(29);
  expect(periodDays('2024-02-29', 'year')).toBe(366);
  expect(periodDays('2027-01-01', 'year')).toBe(365);
});
