export interface DailyHabitItem {
  id: string;
  title: string;
  createdAt: string;
  /** 已完成打卡的本地日期列表（YYYY-MM-DD，去重升序） */
  completedDates: string[];
}

export interface HabitsConfig {
  items: DailyHabitItem[];
  /** 每日状态分（YYYY-MM-DD -> 1..10） */
  scores?: Record<string, number>;
  moods?: Record<string, string>;
}

export const DEFAULT_HABITS_CONFIG: HabitsConfig = {
  items: [],
  scores: {}
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function prevDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function normalizeCompletedDates(dates: string[]): string[] {
  const valid = dates.filter((d) => DATE_RE.test(d));
  return [...new Set(valid)].sort().slice(-1000);
}

/**
 * 计算截至 today 的连续打卡天数：
 * - 若今天已打卡，从今天起向前连续计数；
 * - 若今天尚未打卡但昨天已打卡，从昨天起向前连续计数（保留进行中的连续天数）；
 * - 否则为 0。
 */
export function computeHabitStreak(completedDates: string[], today: string): number {
  if (!DATE_RE.test(today) || completedDates.length === 0) return 0;
  const set = new Set(completedDates.filter((d) => DATE_RE.test(d) && d <= today));
  let cursor = set.has(today) ? today : prevDate(today);
  if (!set.has(cursor)) return 0;
  let streak = 0;
  while (set.has(cursor) && streak < 1000) {
    streak += 1;
    cursor = prevDate(cursor);
  }
  return streak;
}

export function toggleHabitDate(habit: DailyHabitItem, date: string): DailyHabitItem {
  if (!DATE_RE.test(date)) return habit;
  const exists = habit.completedDates.includes(date);
  const nextDates = exists
    ? habit.completedDates.filter((d) => d !== date)
    : normalizeCompletedDates([...habit.completedDates, date]);
  return { ...habit, completedDates: nextDates };
}

function validDay(date: string) {
  if (!DATE_RE.test(date)) return false;
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}

export function isDailyScore(date: string, value: unknown): value is number {
  return validDay(date) && typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10;
}

export const MOODS = ['舒服', '忙碌', '燃尽', '坐牢'] as const;

export function isDailyMood(date: string, value: unknown): value is string {
  return validDay(date) && MOODS.some(mood => mood === value);
}

export function formatMoodContext(moods: HabitsConfig['moods'], day: string) {
  const mood = moods?.[day];
  return isDailyMood(day, mood) ? '今日自评情绪：' + mood : '';
}

export function normalizeDailyScores(
  scores: Record<string, unknown> | undefined
): Record<string, number> {
  if (!scores || typeof scores !== 'object' || Array.isArray(scores)) return {};
  const entries = Object.entries(scores)
    .filter(([k, v]) => isDailyScore(k, v))
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-1000);
  return Object.fromEntries(entries) as Record<string, number>;
}

export function formatDailyScoreContext(
  scores: Record<string, number> | undefined,
  date: string
): string {
  const value = scores?.[date];
  if (!isDailyScore(date, value)) return '';
  const desc =
    value >= 9 ? '极佳 / 心流巅峰' : value >= 7 ? '高效平稳' : value >= 5 ? '一般 / 略有波动' : '偏累 / 低谷';
  return `### 今日主观状态分\n- 状态评分：${value}/10（${desc}）`;
}

export function formatMonthlyScoresContext(
  scores: Record<string, number> | undefined,
  month: string
): string {
  if (!scores) return '';
  const monthScores = Object.entries(scores)
    .filter(([d, score]) => isDailyScore(d, score) && d.startsWith(`${month}-`))
    .sort(([a], [b]) => a.localeCompare(b));
  if (!monthScores.length) return '';
  const avg = (monthScores.reduce((sum, [, s]) => sum + s, 0) / monthScores.length).toFixed(1);
  return `### 本月主观状态分趋势\n- 已记录 ${monthScores.length} 天，平均状态分：${avg}/10（${monthScores.map(([d, s]) => `${d.slice(8)}日:${s}`).join('、')}）`;
}

export function formatHabitsContext(habits: DailyHabitItem[], today: string): string {
  if (!habits.length) return '';
  const doneCount = habits.filter((h) => h.completedDates.includes(today)).length;
  const lines = [`### 每日固定打卡（今日完成 ${doneCount}/${habits.length}）`];
  for (const habit of habits) {
    const done = habit.completedDates.includes(today);
    const streak = computeHabitStreak(habit.completedDates, today);
    const streakText = streak > 0 ? `（连续 ${streak} 天）` : '';
    lines.push(`- [${done ? 'x' : ' '}] ${habit.title}${streakText}`);
  }
  return lines.join('\n');
}
