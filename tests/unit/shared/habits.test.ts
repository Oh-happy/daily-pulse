import { describe, expect, it } from 'vitest';
import {
  computeHabitStreak,
  normalizeDailyScores,
  formatDailyScoreContext,
  formatMonthlyScoresContext,
  formatHabitsContext,
  normalizeCompletedDates,
  toggleHabitDate,
  type DailyHabitItem
} from '@shared/habits';

describe('daily habits helpers', () => {
  it('computes active streaks across consecutive days and preserves yesterday streak before today check-in', () => {
    expect(computeHabitStreak([], '2026-12-28')).toBe(0);
    expect(computeHabitStreak(['2026-12-28'], '2026-12-28')).toBe(1);
    expect(computeHabitStreak(['2026-12-26', '2026-12-27', '2026-12-28'], '2026-12-28')).toBe(3);
    // Today not checked in yet, yesterday + day before checked in -> streak 2
    expect(computeHabitStreak(['2026-12-26', '2026-12-27'], '2026-12-28')).toBe(2);
    // Gap yesterday -> streak resets to 0
    expect(computeHabitStreak(['2026-12-25', '2026-12-26'], '2026-12-28')).toBe(0);
    // Ignores future dates
    expect(computeHabitStreak(['2026-12-28', '2026-12-29'], '2026-12-28')).toBe(1);
  });

  it('toggles habit completion idempotently and formats daily AI context', () => {
    const base: DailyHabitItem = {
      id: 'h1',
      title: '阅读 30 分钟',
      createdAt: '2026-12-20T00:00:00.000Z',
      completedDates: ['2026-12-27']
    };
    const checked = toggleHabitDate(base, '2026-12-28');
    expect(checked.completedDates).toEqual(['2026-12-27', '2026-12-28']);
    const unchecked = toggleHabitDate(checked, '2026-12-28');
    expect(unchecked.completedDates).toEqual(['2026-12-27']);

    expect(normalizeCompletedDates(['2026-12-28', 'bad', '2026-12-27', '2026-12-28'])).toEqual([
      '2026-12-27',
      '2026-12-28'
    ]);

    const ctx = formatHabitsContext([checked], '2026-12-28');
    expect(ctx).toContain('今日完成 1/1');
    expect(ctx).toContain('- [x] 阅读 30 分钟（连续 2 天）');
    expect(formatHabitsContext([], '2026-12-28')).toBe('');
  });
});

describe('daily scores', () => {
  const scores = { '2024-02-29': 10, '2024-02-01': 1, '2024-03-01': 6, '2024-02-30': 8 };
  it('keeps real dates and integral scores in order, including both endpoints', () => {
    const normalized = normalizeDailyScores({ ...scores, bad: 5, '2023-02-29': 2, '2024-02-02': '5' });
    expect(Object.entries(normalized)).toEqual([
      ['2024-02-01', 1], ['2024-02-29', 10], ['2024-03-01', 6]
    ]);
    expect(formatDailyScoreContext(scores, '2024-02-29')).toContain('10/10（极佳');
    expect(formatDailyScoreContext(scores, '2024-02-01')).toContain('1/10（偏累');
    expect(formatMonthlyScoresContext(scores, '2024-02')).toContain('已记录 2 天，平均状态分：5.5/10（01日:1、29日:10）');
  });

  it('omits missing and invalid values from both contexts', () => {
    expect(normalizeDailyScores(undefined)).toEqual({});
    expect(formatDailyScoreContext(undefined, '2024-02-01')).toBe('');
    expect(formatMonthlyScoresContext(undefined, '2024-02')).toBe('');
    expect(formatMonthlyScoresContext(scores, '2024-01')).toBe('');
    for (const value of [0, 11, -1, 1.5, NaN, Infinity]) {
      const invalid = { '2024-02-01': value };
      expect(normalizeDailyScores(invalid)).toEqual({});
      expect(formatDailyScoreContext(invalid, '2024-02-01')).toBe('');
      expect(formatMonthlyScoresContext(invalid, '2024-02')).toBe('');
    }
  });

  it('retains the most recent 1000 valid dates', () => {
    const entries = Array.from({ length: 1001 }, (_, i) => [new Date(i * 86400000).toISOString().slice(0, 10), 5]);
    const result = normalizeDailyScores(Object.fromEntries(entries.reverse()));
    expect(Object.keys(result)).toHaveLength(1000);
    expect(Object.keys(result)[0]).toBe('1970-01-02');
  });
});
