import {
  normalizeCustomDates,
  readDayFilter,
  type ScheduleQuickMode
} from '@shared/scheduler-rules';

export type Quick = {
  mode: ScheduleQuickMode;
  time: string;
  weekday: number;
  monthDay: number;
  customDates: string[];
};

export function buildCron({ mode, time, weekday, monthDay }: Quick) {
  if (
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
    !Number.isInteger(weekday) ||
    weekday < 0 ||
    weekday > 6
  )
    return '';
  const [hour, minute] = time.split(':').map(Number);
  if (mode === 'monthly') return `${minute} ${hour} L * *`;
  if (mode === 'monthly_day') {
    const day = Math.min(31, Math.max(1, Math.round(monthDay || 1)));
    return `${minute} ${hour} ${day} * *`;
  }
  if (mode === 'weekly') return `${minute} ${hour} * * ${weekday}`;
  // daily, workday, non_workday, custom_dates all trigger at HH:MM daily and are guarded by payload rules
  return `${minute} ${hour} * * *`;
}

export function parseCron(s: string, payload?: Record<string, unknown>): Quick | null {
  const m = s.trim().match(/^([0-5]?\d)\s+([01]?\d|2[0-3])\s+([*L]|[1-9]|[12]\d|3[01])\s+\*\s+([*0-6])$/);
  if (!m) return null;
  if (m[3] !== '*' && m[4] !== '*') return null;
  const time = m[2].padStart(2, '0') + ':' + m[1].padStart(2, '0');
  const customDates = normalizeCustomDates(payload?.customDates);
  const dayFilter = readDayFilter(payload);

  if (m[3] === 'L') {
    return { mode: 'monthly', time, weekday: 1, monthDay: 1, customDates: [] };
  }
  if (m[3] !== '*') {
    return { mode: 'monthly_day', time, weekday: 1, monthDay: Number(m[3]), customDates: [] };
  }
  if (m[4] !== '*') {
    return { mode: 'weekly', time, weekday: Number(m[4]), monthDay: 1, customDates: [] };
  }
  if (customDates.length > 0) {
    return { mode: 'custom_dates', time, weekday: 1, monthDay: 1, customDates };
  }
  if (dayFilter === 'workday') {
    return { mode: 'workday', time, weekday: 1, monthDay: 1, customDates: [] };
  }
  if (dayFilter === 'non_workday') {
    return { mode: 'non_workday', time, weekday: 1, monthDay: 1, customDates: [] };
  }
  return { mode: 'daily', time, weekday: 1, monthDay: 1, customDates: [] };
}

export function describe(s: string, payload?: Record<string, unknown>) {
  const q = parseCron(s, payload);
  if (!q) return '自定义时间';
  const prefix: Record<ScheduleQuickMode, string> = {
    daily: '每天',
    workday: '每个工作日',
    non_workday: '每个非工作日',
    weekly: '每周' + '日一二三四五六'[q.weekday],
    monthly_day: `每月 ${q.monthDay} 日`,
    monthly: '每月最后一天',
    custom_dates:
      q.customDates.length === 1
        ? `${q.customDates[0]}`
        : `自定义 ${q.customDates.length} 个日期`
  };
  return `${prefix[q.mode]} ${q.time}`;
}
