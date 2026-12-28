import { segmentNoteText } from '@shared/types/browser';
import { validDate } from './roadmap';

interface Candidate<T extends string> { value: T; label: string; uncertain?: boolean }
export interface CaptureCandidates {
  dates: Candidate<string>[];
  times: Candidate<string>[];
  urls: string[];
  contact?: string;
  ambiguous: boolean;
}

function ymd(year: number, month: number, day: number) {
  return [String(year).padStart(4, '0'), month, day].map(n => String(n).padStart(2, '0')).join('-');
}

function localDate(date: Date) {
  return ymd(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

function plusDays(date: Date, amount: number) {
  const next = new Date(date);
  next.setHours(12, 0, 0, 0);
  next.setDate(next.getDate() + amount);
  return localDate(next);
}

function stripCode(input: string) {
  let fence: string | null = null;
  return input.split(/\r?\n/).map(line => {
    const mark = /^\s*(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
      return '';
    }
    if (mark) {
      fence = mark;
      return '';
    }
    return line.replace(/\x60+[^\x60]*\x60+/g, ' ').replace(/^[ \t]{4,}.*$/, '');
  }).join('\n');
}

const weekdays: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const relatives: Record<string, number> = { 昨天: -1, 今天: 0, 今日: 0, 明天: 1, 明日: 1, 后天: 2, 大后天: 3 };
function add(out: Candidate<string>[], value: string, label: string, uncertain = false) {
  if (!out.some(item => item.value === value)) out.push({ value, label, ...(uncertain ? { uncertain } : {}) });
}

/** Suggestions are never written automatically. Relative dates are anchored to local capture time. */
export function detectCaptureCandidates(input: string, reference = new Date()): CaptureCandidates {
  const sections = segmentNoteText(stripCode(input.slice(0, 20000)));
  const urls = [...new Set(sections.flatMap(part => part.type === 'url' ? [part.url] : []))].slice(0, 12);
  const text = sections.map(part => part.type === 'url' ? ' ' : part.text).join('')
    .normalize('NFKC')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ' ');
  const dates: Candidate<string>[] = [];
  const times: Candidate<string>[] = [];
  let invalidDate = false;
  let explicitDates = 0;

  const datePattern = /(?<![\d.])(?:(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?![\d/])|(?:(\d{4})年\s*)?(\d{1,2})月\s*(\d{1,2})[日号])/g;
  const withoutExplicitDate = text.replace(datePattern, (label, y1, m1, d1, y2, m2, d2) => {
    const y = y1 || y2;
    const date = ymd(Number(y || reference.getFullYear()), Number(m1 || m2), Number(d1 || d2));
    explicitDates++;
    if (validDate(date)) add(dates, date, label, !y);
    else invalidDate = true;
    return ' ';
  });
  const relativeMatches = [...withoutExplicitDate.matchAll(/大后天|昨天|今天|今日|明天|明日|后天/g)];
  for (const [label] of relativeMatches) add(dates, plusDays(reference, relatives[label]), label);
  const weekdayMatches = [...withoutExplicitDate.matchAll(/(本|这|下)?(?:周|星期|礼拜)([一二三四五六日天])/g)];
  for (const [label, qualifier, weekday] of weekdayMatches) {
    const mondayBased = (reference.getDay() + 6) % 7;
    const target = (weekdays[weekday] + 6) % 7;
    let shift = target - mondayBased;
    if (qualifier === '下') shift += 7;
    else if (!qualifier && shift < 0) shift += 7;
    add(dates, plusDays(reference, shift), label, !qualifier);
  }

  const timePattern = /(?<![\d:])(?:(上午|下午|中午|早上|晚上|凌晨)\s*)?(\d{1,2})(?:\s*:\s*(\d{2})(?::\d{2})?(?![:\d])|\s*[点时](?:\s*(半|[0-5]?\d(?:分)?)(?!\d))?)/g;
  let invalidTime = false;
  let timeMatches = 0;
  for (const [label, period, hourText, clockMinute, namedMinute] of withoutExplicitDate.matchAll(timePattern)) {
    let hour = Number(hourText);
    const minute = clockMinute === undefined ? namedMinute === '半' ? 30 : parseInt(namedMinute || '0', 10) : Number(clockMinute);
    timeMatches++;
    if (period && hour > 12 && (period === '上午' || period === '早上' || period === '凌晨')) {
      invalidTime = true;
      continue;
    }
    if ((period === '下午' || period === '晚上' || period === '中午') && hour >= 1 && hour < 12) hour += 12;
    if ((period === '凌晨' || period === '早上' || period === '上午') && hour === 12) hour = 0;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      invalidTime = true;
      continue;
    }
    const uncertain = !period && clockMinute === undefined && hour < 13;
    add(times, String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0'), label, uncertain);
  }
  const contact = /(?:等(?:待)?|请)\s*([\p{L}]{1,10}?)\s*(?:回复|答复|确认|反馈)/u.exec(text)?.[1];
  return {
    dates: dates.slice(0, 8),
    times: times.slice(0, 8),
    urls,
    ...(contact ? { contact } : {}),
    ambiguous: invalidDate || invalidTime || explicitDates + relativeMatches.length + weekdayMatches.length > 1 ||
      timeMatches > 1 || dates.some(item => item.uncertain) || times.some(item => item.uncertain) ||
      (times.length > 0 && dates.length === 0)
  };
}

export function localDateTimeToIso(value: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value) || !validDate(value.slice(0, 10))) return;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return;
  const localTime = [parsed.getHours(), parsed.getMinutes(), ...(value.length === 19 ? [parsed.getSeconds()] : [])].map(n => String(n).padStart(2, '0')).join(':');
  if (localDate(parsed) + 'T' + localTime !== value) return;
  return parsed.toISOString();
}

export function compactRecordPreview(value: string): string {
  return value.trim().replace(/\r\n/g, '\n');
}
