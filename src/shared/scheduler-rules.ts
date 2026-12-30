import { holidayOn } from './china-holidays';

export type ScheduleDayFilter = 'all' | 'workday' | 'non_workday';
export type ScheduleQuickMode =
  | 'daily'
  | 'workday'
  | 'non_workday'
  | 'weekly'
  | 'monthly_day'
  | 'monthly'
  | 'custom_dates';

export type ScheduleTaskKind =
  | 'daily_summary'
  | 'weekly_summary'
  | 'monthly_summary'
  | 'collect_only'
  | 'custom_prompt';

export interface ParsedScheduledJobDraft {
  name: string;
  description: string;
  kind: ScheduleTaskKind;
  scheduleMode: ScheduleQuickMode;
  time: string;
  weekday: number;
  monthDay: number;
  customDates: string[];
  customPrompt?: string;
  outputTarget?: 'quick_note' | 'vault_custom';
  explanation: string;
  usedAi: boolean;
}

export function isChinaWorkday(dateStr: string): boolean {
  const h = holidayOn(dateStr);
  if (h?.mark === '休') return false;
  if (h?.mark === '班') return true;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return true;
  const dow = new Date(y, m - 1, d).getDay();
  return dow >= 1 && dow <= 5;
}

export function normalizeCustomDates(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.sort();
}

export function readDayFilter(payload: Record<string, unknown> | undefined): ScheduleDayFilter {
  const raw = payload?.dayFilter;
  if (raw === 'workday' || raw === 'non_workday') return raw;
  return 'all';
}

export function evaluateScheduleGuard(
  payload: Record<string, unknown> | undefined,
  dateStr: string
): { allow: boolean; reason?: string } {
  const day = /^\d{4}-\d{2}-\d{2}/.test(dateStr) ? dateStr.slice(0, 10) : '';
  if (!day) return { allow: true };

  const customDates = normalizeCustomDates(payload?.customDates);
  if (customDates.length > 0 && !customDates.includes(day)) {
    return { allow: false, reason: `${day} 不在自定义执行日期中，已自动跳过` };
  }

  const dayFilter = readDayFilter(payload);
  if (dayFilter === 'workday' && !isChinaWorkday(day)) {
    return { allow: false, reason: `${day} 为非工作日（周末/法定节假日），已按规则跳过` };
  }
  if (dayFilter === 'non_workday' && isChinaWorkday(day)) {
    return { allow: false, reason: `${day} 为工作日，已按非工作日规则跳过` };
  }
  return { allow: true };
}

function addDays(base: string, delta: number): string {
  const [y, m, d] = base.split('-').map(Number);
  if (!y || !m || !d) return base;
  const dt = new Date(y, m - 1, d + delta);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/** Deterministic local fallback parser for Chinese/English natural-language scheduling requests. */
export function parseScheduleNaturalLanguageLocal(
  prompt: string,
  today: string
): ParsedScheduledJobDraft {
  const text = prompt.trim();
  const lower = text.toLowerCase();

  // 1. Parse time (e.g., 20:30, 晚上8点半, 下午5点, 上午9点15)
  let hour = 21;
  let minute = 0;
  const hmMatch = /(\d{1,2})[:：](\d{2})/.exec(text);
  const cnMatch = /(凌晨|早上|早晨|上午|中午|下午|晚上|傍晚)?\s*(\d{1,2})\s*[点时](半|(\d{1,2})分?)?/.exec(text);
  if (hmMatch) {
    hour = Math.min(23, Math.max(0, Number(hmMatch[1])));
    minute = Math.min(59, Math.max(0, Number(hmMatch[2])));
  } else if (cnMatch) {
    const period = cnMatch[1] ?? '';
    let h = Number(cnMatch[2]);
    if ((period === '下午' || period === '晚上' || period === '傍晚') && h >= 1 && h <= 11) {
      h += 12;
    } else if (period === '中午' && h >= 1 && h <= 5) {
      h += 12;
    }
    hour = Math.min(23, Math.max(0, h));
    minute = cnMatch[3] === '半' ? 30 : cnMatch[4] ? Math.min(59, Number(cnMatch[4])) : 0;
  }
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

  // 2. Parse schedule mode & dates
  let scheduleMode: ScheduleQuickMode = 'daily';
  let weekday = 0;
  let monthDay = 1;
  const customDates: string[] = [];

  const explicitDates = text.match(/\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/g) ?? [];
  for (const rawDate of explicitDates) {
    const nums = rawDate.match(/\d+/g);
    if (nums && nums.length === 3) {
      customDates.push(`${nums[0]}-${nums[1].padStart(2, '0')}-${nums[2].padStart(2, '0')}`);
    }
  }
  const mdDates = text.match(/(?<!\d)(\d{1,2})月(\d{1,2})[日号]/g) ?? [];
  if (customDates.length === 0 && mdDates.length > 0) {
    const year = today.slice(0, 4);
    for (const raw of mdDates) {
      const m = /(\d{1,2})月(\d{1,2})/.exec(raw);
      if (m) customDates.push(`${year}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`);
    }
  }
  if (customDates.length === 0 && /明天/.test(text)) customDates.push(addDays(today, 1));
  if (customDates.length === 0 && /后天/.test(text)) customDates.push(addDays(today, 2));

  const weekdayMap: Record<string, number> = {
    日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6
  };
  const wkMatch = /(?:每?周|每?星期)([日天一二三四五六])/.exec(text);
  const monthDayMatch = /每月\s*(\d{1,2})\s*[日号]/.exec(text);

  if (customDates.length > 0) {
    scheduleMode = 'custom_dates';
  } else if (/非工作日|节假日|周末|休息日/.test(text)) {
    scheduleMode = 'non_workday';
  } else if (/工作日/.test(text)) {
    scheduleMode = 'workday';
  } else if (/每月最后一天|月底/.test(text)) {
    scheduleMode = 'monthly';
  } else if (monthDayMatch) {
    scheduleMode = 'monthly_day';
    monthDay = Math.min(31, Math.max(1, Number(monthDayMatch[1])));
  } else if (wkMatch) {
    scheduleMode = 'weekly';
    weekday = weekdayMap[wkMatch[1]] ?? 0;
  } else if (/每周|周报|周总结/.test(text)) {
    scheduleMode = 'weekly';
    weekday = 0;
  }

  // 3. Parse task kind
  let kind: ScheduleTaskKind = 'custom_prompt';
  if (/采集|同步数据|拉取数据/.test(text) && !/总结|复盘|汇报|提醒/.test(text)) {
    kind = 'collect_only';
  } else if (/月报|月度|每月.*总结/.test(text)) {
    kind = 'monthly_summary';
  } else if (/周报|周总结|每周.*复盘|每周.*总结/.test(text)) {
    kind = 'weekly_summary';
  } else if (/日报|每日总结|每天.*复盘/.test(text) && text.length <= 28) {
    kind = 'daily_summary';
  } else if (lower.includes('collect')) {
    kind = 'collect_only';
  }

  const defaultName =
    kind === 'collect_only'
      ? '定时数据采集'
      : kind === 'weekly_summary'
        ? '每周复盘总结'
        : kind === 'monthly_summary'
          ? '月度成长大总结'
          : kind === 'daily_summary'
            ? '每日复盘总结'
            : text.replace(/^(每个?|在|帮我|请)+/, '').slice(0, 22) || '自定义定时任务';

  const modeLabel: Record<ScheduleQuickMode, string> = {
    daily: '每天',
    workday: '每个工作日（含法定调休）',
    non_workday: '每个非工作日（周末/节假日）',
    weekly: `每周${'日一二三四五六'[weekday]}`,
    monthly_day: `每月 ${monthDay} 日`,
    monthly: '每月最后一天',
    custom_dates: `指定日期（${customDates.join('、')}）`
  };

  return {
    name: defaultName,
    description: text.slice(0, 120),
    kind,
    scheduleMode,
    time,
    weekday,
    monthDay,
    customDates: normalizeCustomDates(customDates),
    customPrompt: kind === 'custom_prompt' ? text : undefined,
    outputTarget: 'quick_note',
    explanation: `已按规则解析：${modeLabel[scheduleMode]} ${time} 执行「${defaultName}」，确认无误后点击「保存任务」即可创建。`,
    usedAi: false
  };
}
