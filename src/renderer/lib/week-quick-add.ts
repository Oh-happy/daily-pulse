import { addTask, validDate } from './roadmap';

export function sundayOfWeek(day: string): string {
  if (!validDate(day)) return day;
  const date = new Date(day + 'T00:00:00Z');
  const weekday = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() + (weekday === 0 ? 0 : 7 - weekday));
  return date.toISOString().slice(0, 10);
}

export function isoWeekKey(day: string): string {
  if (!validDate(day)) return day.slice(0, 7);
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return date.getUTCFullYear() + '-W' + String(week).padStart(2, '0');
}

export function appendWeeklyPlan(roadmap: string, title: string, dueDate: string): string | null {
  if (!title.trim() || /[\r\n]/.test(title) || !validDate(dueDate)) return null;
  const next = addTask(roadmap, '本周待办', title, dueDate);
  return next === roadmap ? null : next;
}

export interface WeeklyGoalInput {
  title: string;
  targetDate: string;
}

export function weeklyGoalValues(day: string, title: string): WeeklyGoalInput | null {
  if (!title.trim() || /[\r\n]/.test(title)) return null;
  return { title: title.trim(), targetDate: isoWeekKey(day) };
}
