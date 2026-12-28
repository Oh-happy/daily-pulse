import { isDailyScore } from '@shared/habits';
import { dayNumber, inScope, type Scope } from './overview';
import { validDate } from './roadmap';

export type ReviewScope = Scope | 'year';

export function inPeriod(date: string, day: string, scope: ReviewScope) {
  return scope === 'year' ? validDate(date) && date.startsWith(day.slice(0, 4) + '-') : inScope(date, day, scope);
}

export function weekDates(day: string) {
  const start = dayNumber(day) - (new Date(day).getUTCDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, i) => new Date((start + i) * 86400000).toISOString().slice(0, 10));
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
  if (period && validDate(period)) return { scope: 'day' as const, day: period };
  if (period && validDate(period + '-01')) {
    return { scope: 'month' as const, day: today.startsWith(period + '-') ? today : period + '-01' };
  }
  return { scope: 'day' as const, day: today };
}
