import { describe, expect, it } from 'vitest';
import {
  computeHabitStreak,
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
