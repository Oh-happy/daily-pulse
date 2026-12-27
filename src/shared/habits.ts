export interface DailyHabitItem {
  id: string;
  title: string;
  createdAt: string;
  /** 已完成打卡的本地日期列表（YYYY-MM-DD，去重升序） */
  completedDates: string[];
}

export interface HabitsConfig {
  items: DailyHabitItem[];
}

export const DEFAULT_HABITS_CONFIG: HabitsConfig = {
  items: []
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
