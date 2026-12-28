import { validDate, type RoadmapTask } from './roadmap';
import { weekDates } from '@shared/iso-week';

const DAY = 86400000;
export function dayNumber(day: string) {
  return Date.parse(day + 'T00:00:00Z') / DAY;
}

export function timePeriods(now: Date) {
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const monday = d - (now.getDay() + 6) % 7;
  return [
    { title: '今日', start: new Date(y,m,d), end: new Date(y,m,d+1), color: '#059669' },
    { title: '本周', start: new Date(y,m,monday), end: new Date(y,m,monday+7), color: '#337ddd' },
    { title: '本月', start: new Date(y,m,1), end: new Date(y,m+1,1), color: '#9060cf' },
    { title: '本年', start: new Date(y,0,1), end: new Date(y+1,0,1), color: '#d98b25' }
  ].map(({title, start, end, color}, i) => {
    const left = +end - +now;
    const fraction = 1 - left / (+end - +start);
    const days = (Date.UTC(end.getFullYear(),end.getMonth(),end.getDate()) - Date.UTC(y,m,d)) / DAY;
    return { title, color, fraction, remaining: i ? days + ' 天' : (left / 3600000).toFixed(1) + ' 小时' };
  });
}

export type Scope = 'day' | 'week' | 'month';
export function inScope(date: string, day: string, scope: Scope) {
  if (!validDate(date)) return false;
  if (scope === 'day') return date === day;
  if (scope === 'month') return date.slice(0,7) === day.slice(0,7);
  const monday = dayNumber(day) - (new Date(day).getUTCDay() + 6) % 7;
  return dayNumber(date) >= monday && dayNumber(date) < monday + 7;
}

// Monday-based weeks clipped to the calendar year. A leap year's last partial
// week is folded into W53 when Jan 1 falls on Sunday.
export function yearWeeks(day: string, reviews: string[]) {
  const year = day.slice(0,4);
  const first = year + '-01-01';
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const index = (date: string) => Math.min(52, Math.floor((dayNumber(date) - dayNumber(first) + offset) / 7));
  const cells = Array.from({ length: 53 }, (_, i) => ({ week: i+1, current: i === index(day), count: 0 }));
  for (const date of new Set(reviews)) {
    if (date.startsWith(year + '-') && validDate(date)) cells[index(date)].count++;
  }
  return cells;
}

export function reviewWeekDays(day: string, reviews: string[]) {
  const dates = weekDates(day);
  const reviewed = new Set(reviews.filter(validDate));
  return dates.map((date, index) => ({
    date,
    weekday: '一二三四五六日'[index],
    reviewed: reviewed.has(date),
    current: date === day
  }));
}

export function yearMonths(day: string, reviews: string[], monthlyReports: string[]) {
  const year = day.slice(0, 4);
  const reviewDays = new Set(reviews.filter(validDate));
  const reports = new Set(monthlyReports);
  return Array.from({ length: 12 }, (_, index) => {
    const key = year + '-' + String(index + 1).padStart(2, '0');
    return {
      key,
      month: index + 1,
      current: key === day.slice(0, 7),
      hasReport: reports.has(key),
      reviewDays: [...reviewDays].filter(date => date.startsWith(key + '-')).length
    };
  });
}

export function taskStats(items: RoadmapTask[], day: string, scope: Scope) {
  const due = items.filter(t => t.dueDate && inScope(t.dueDate, day, scope));
  const completed = due.filter(t => t.done).length;
  const overdue = items.filter(t => !t.done && t.dueDate && t.dueDate < day);
  const pending = items.filter(t => !t.done);
  const quadrants: RoadmapTask[][] = [[], [], [], []];
  for (const task of pending) {
    const important = /重要|重点|关键|高优|[!！⭐]|\bP[01]\b/i.test(task.group + ' ' + task.displayName);
    const urgent = !!task.dueDate && dayNumber(task.dueDate) <= dayNumber(day) + 3;
    quadrants[(important ? 0 : 2) + (urgent ? 0 : 1)].push(task);
  }
  return { due, completed, pending, overdue, quadrants, rate: due.length ? Math.round(completed * 100 / due.length) : 0 };
}

export function taskCards(items: RoadmapTask[], day: string, scope: Scope, dashboard: boolean) {
  const names = { day: '今日', week: '本周', month: '本月' };
  const stats = taskStats(items,day,scope);
  const periods: Scope[] = dashboard ? [scope] : ['day','week','month'];
  return [
    { id: 'pending', title: '全部待办', items: stats.pending },
    ...periods.map(key => {
      const { due, completed, rate } = taskStats(items,day,key);
      return { id: key, title: names[key] + '截止', items: due,
        detail: '完成 ' + completed + ' · 待办 ' + (due.length-completed) + ' · 完成率 ' + rate + '%' };
    }),
    { id: 'done', title: names[scope] + '已完成', items: stats.due.filter(item => item.done) },
    { id: 'open', title: names[scope] + '待办', items: stats.due.filter(item => !item.done) },
    { id: 'overdue', title: '逾期积压', items: stats.overdue }
  ];
}
