import { isDailyScore } from '@shared/habits';
import { validWeek, weekStart } from '@shared/iso-week';
export { weekDates } from '@shared/iso-week';
import { inScope, type Scope } from './overview';
import { validDate } from './roadmap';

export type ReviewScope = Scope | 'year';

export function inPeriod(date: string, day: string, scope: ReviewScope) {
  return scope === 'year' ? validDate(date) && date.startsWith(day.slice(0, 4) + '-') : inScope(date, day, scope);
}

export function periodDays(day: string, scope: ReviewScope) {
  const year = Number(day.slice(0, 4));
  if (scope === 'year') return new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1 ? 366 : 365;
  if (scope === 'month') return new Date(Date.UTC(year, Number(day.slice(5, 7)), 0)).getUTCDate();
  return scope === 'week' ? 7 : 1;
}

export function scoreSummary(scores: Record<string, number> = {}, day: string, scope: ReviewScope) {
  const entries = Object.entries(scores).filter(([date, score]) => isDailyScore(date, score) && inPeriod(date, day, scope));
  const count = entries.length;
  return { count, average: count ? (entries.reduce((sum, [,score]) => sum + score, 0) / count).toFixed(1) : '—' };
}

export function growthTab(section?: string) {
  if (section === 'archive') return 1;
  if (section === 'roadmap' || section === 'goals') return 2;
  if (section === 'reading' || section?.startsWith('reading:')) return 3;
  if (section === 'reflections') return 4;
  return 0;
}

export function reviewTarget(period: string | undefined, today: string) {
  if (period && validWeek(period)) return { scope: 'week' as const, day: weekStart(period) };
  if (period && validDate(period)) return { scope: 'day' as const, day: period };
  if (period && validDate(period + '-01')) {
    return { scope: 'month' as const, day: today.startsWith(period + '-') ? today : period + '-01' };
  }
  return { scope: 'day' as const, day: today };
}
