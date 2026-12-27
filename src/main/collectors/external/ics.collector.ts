import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatSafeError,
  type CollectDateRange,
  type CollectedItem,
  type CollectorPlugin,
  type CollectorResult,
  type CollectorTestResult,
  type IcsCollectorConfig,
  type IcsFeedItem
} from '@shared/types';
import { result } from '../registry';
import { safeFetchText, type DnsLookupFn, type FetchLike } from './http-safety';

const MAX_ICS_BYTES = 5 * 1024 * 1024;
const MAX_RRULE_ITERATIONS = 10_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const WINDOWS_TZ_MAP: Record<string, string> = {
  'China Standard Time': 'Asia/Shanghai',
  'Taipei Standard Time': 'Asia/Taipei',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Korea Standard Time': 'Asia/Seoul',
  'Singapore Standard Time': 'Asia/Singapore',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Mountain Standard Time': 'America/Denver',
  'Central Standard Time': 'America/Chicago',
  'Eastern Standard Time': 'America/New_York',
  'GMT Standard Time': 'Europe/London',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'India Standard Time': 'Asia/Kolkata',
  'UTC': 'UTC',
  'Greenwich Standard Time': 'UTC'
};

const WEEKDAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6
};

export interface IcsDateValue {
  epochMs: number;
  allDay: boolean;
  tzid?: string;
}

export interface ParsedIcsEvent {
  uid: string;
  summary: string;
  description: string;
  location: string;
  status: string;
  dtstart: IcsDateValue;
  durationMs: number;
  rrule: Record<string, string> | null;
  exdates: number[];
}

export interface IcsCollectorDeps {
  fetch?: FetchLike;
  dnsLookup?: DnsLookupFn;
}

function unfoldIcsLines(rawText: string): string[] {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const unfolded = normalized.replace(/\n[ \t]/g, '');
  return unfolded.split('\n').filter((line) => line.length > 0);
}

function unescapeIcsText(value: string): string {
  return value
    .replace(/\\\\/g, '\u0000')
    .replace(/\\n|\\N/g, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\u0000/g, '\\');
}

function splitPropertyLine(
  line: string
): { name: string; params: Record<string, string>; value: string } | null {
  let inQuotes = false;
  let colonIdx = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ':' && !inQuotes) {
      colonIdx = i;
      break;
    }
  }
  if (colonIdx === -1) return null;

  const head = line.slice(0, colonIdx);
  const value = line.slice(colonIdx + 1);
  const parts: string[] = [];
  let buf = '';
  inQuotes = false;
  for (let i = 0; i < head.length; i++) {
    const ch = head[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ';' && !inQuotes) {
      parts.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  parts.push(buf);

  const name = parts[0].trim().toUpperCase();
  const params: Record<string, string> = {};
  for (let i = 1; i < parts.length; i++) {
    const eqIdx = parts[i].indexOf('=');
    if (eqIdx === -1) continue;
    const key = parts[i].slice(0, eqIdx).trim().toUpperCase();
    const val = parts[i].slice(eqIdx + 1).trim().replace(/^"(.*)"$/, '$1');
    params[key] = val;
  }

  return { name, params, value };
}

function resolveTimeZone(tzid: string): string {
  const cleaned = tzid.trim().replace(/^"(.*)"$/, '$1');
  return WINDOWS_TZ_MAP[cleaned] ?? cleaned;
}

function zonedPartsToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string
): number {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  } catch {
    // Fallback to local time if TZID is unrecognized by runtime ICU.
    return new Date(year, month - 1, day, hour, minute, second).getTime();
  }

  const getOffsetMs = (ms: number): number => {
    const parts = formatter.formatToParts(new Date(ms));
    const map: Record<string, number> = {};
    for (const part of parts) {
      if (part.type !== 'literal') {
        map[part.type] = Number(part.value);
      }
    }
    const h = map.hour === 24 ? 0 : map.hour;
    const asUtc = Date.UTC(map.year, map.month - 1, map.day, h, map.minute, map.second);
    return asUtc - ms;
  };

  const firstOffset = getOffsetMs(utcGuess);
  const adjusted = utcGuess - firstOffset;
  const secondOffset = getOffsetMs(adjusted);
  return utcGuess - secondOffset;
}

export function parseIcsDateValue(
  rawValue: string,
  params: Record<string, string> = {}
): IcsDateValue | null {
  const val = rawValue.trim();
  const isDateOnly =
    params.VALUE?.toUpperCase() === 'DATE' || /^\d{8}$/.test(val);

  if (isDateOnly) {
    const match = val.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!match) return null;
    const [, y, m, d] = match;
    // Interpret all-day event midnight in local timezone.
    const epochMs = new Date(Number(y), Number(m) - 1, Number(d), 0, 0, 0, 0).getTime();
    return Number.isFinite(epochMs) ? { epochMs, allDay: true } : null;
  }

  const match = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!match) return null;
  const [, yStr, mStr, dStr, hStr, minStr, sStr, zFlag] = match;
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const hour = Number(hStr);
  const minute = Number(minStr);
  const second = Number(sStr);

  if (zFlag === 'Z') {
    const epochMs = Date.UTC(year, month - 1, day, hour, minute, second);
    return { epochMs, allDay: false, tzid: 'UTC' };
  }

  if (params.TZID) {
    const tzid = resolveTimeZone(params.TZID);
    const epochMs = zonedPartsToUtcMs(year, month, day, hour, minute, second, tzid);
    return { epochMs, allDay: false, tzid };
  }

  const epochMs = new Date(year, month - 1, day, hour, minute, second).getTime();
  return { epochMs, allDay: false };
}

function parseIsoDurationMs(raw: string): number | null {
  const match = raw.trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!match) return null;
  const [, sign, w, d, h, m, s] = match;
  const totalMs =
    (Number(w ?? 0) * 7 + Number(d ?? 0)) * DAY_MS +
    Number(h ?? 0) * 3_600_000 +
    Number(m ?? 0) * 60_000 +
    Number(s ?? 0) * 1_000;
  return sign === '-' ? -totalMs : totalMs;
}

function parseRrule(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    out[part.slice(0, eqIdx).trim().toUpperCase()] = part.slice(eqIdx + 1).trim();
  }
  return out;
}

export function parseIcsEvents(icsText: string): ParsedIcsEvent[] {
  const lines = unfoldIcsLines(icsText);
  const events: ParsedIcsEvent[] = [];

  let inEvent = false;
  let subComponentDepth = 0;
  let current: {
    uid: string;
    summary: string;
    description: string;
    location: string;
    status: string;
    dtstart: IcsDateValue | null;
    dtend: IcsDateValue | null;
    durationMs: number | null;
    rrule: Record<string, string> | null;
    exdates: number[];
  } | null = null;

  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      inEvent = true;
      subComponentDepth = 0;
      current = {
        uid: '',
        summary: '',
        description: '',
        location: '',
        status: '',
        dtstart: null,
        dtend: null,
        durationMs: null,
        rrule: null,
        exdates: []
      };
      continue;
    }

    if (upper === 'END:VEVENT') {
      if (inEvent && current && current.dtstart && current.status !== 'CANCELLED') {
        const defaultDuration = current.dtstart.allDay ? DAY_MS : 3_600_000;
        const durationMs =
          current.dtend !== null
            ? Math.max(0, current.dtend.epochMs - current.dtstart.epochMs)
            : current.durationMs !== null
              ? Math.max(0, current.durationMs)
              : defaultDuration;

        events.push({
          uid: current.uid || `${current.summary}-${current.dtstart.epochMs}`,
          summary: current.summary || '（无标题日程）',
          description: current.description,
          location: current.location,
          status: current.status,
          dtstart: current.dtstart,
          durationMs,
          rrule: current.rrule,
          exdates: current.exdates
        });
      }
      inEvent = false;
      subComponentDepth = 0;
      current = null;
      continue;
    }

    if (!inEvent || !current) {
      continue;
    }

    // Skip nested sub-components such as VALARM so their SUMMARY/DESCRIPTION do not overwrite VEVENT fields.
    if (upper.startsWith('BEGIN:')) {
      subComponentDepth += 1;
      continue;
    }
    if (upper.startsWith('END:')) {
      subComponentDepth = Math.max(0, subComponentDepth - 1);
      continue;
    }
    if (subComponentDepth > 0) {
      continue;
    }

    const prop = splitPropertyLine(line);
    if (!prop) continue;

    switch (prop.name) {
      case 'UID':
        current.uid = prop.value.trim();
        break;
      case 'SUMMARY':
        current.summary = unescapeIcsText(prop.value.trim());
        break;
      case 'DESCRIPTION':
        current.description = unescapeIcsText(prop.value.trim());
        break;
      case 'LOCATION':
        current.location = unescapeIcsText(prop.value.trim());
        break;
      case 'STATUS':
        current.status = prop.value.trim().toUpperCase();
        break;
      case 'DTSTART':
        current.dtstart = parseIcsDateValue(prop.value, prop.params);
        break;
      case 'DTEND':
        current.dtend = parseIcsDateValue(prop.value, prop.params);
        break;
      case 'DURATION':
        current.durationMs = parseIsoDurationMs(prop.value);
        break;
      case 'RRULE':
        current.rrule = parseRrule(prop.value);
        break;
      case 'EXDATE':
        for (const token of prop.value.split(',')) {
          const parsed = parseIcsDateValue(token.trim(), prop.params);
          if (parsed) {
            current.exdates.push(parsed.epochMs);
          }
        }
        break;
    }
  }

  return events;
}

function getDatePartsInTz(
  epochMs: number,
  allDay: boolean,
  tzid?: string
): { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number } {
  if (!allDay && tzid) {
    try {
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: tzid,
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        weekday: 'short'
      });
      const parts = formatter.formatToParts(new Date(epochMs));
      const map: Record<string, string> = {};
      for (const part of parts) {
        if (part.type !== 'literal') map[part.type] = part.value;
      }
      const weekdayMap: Record<string, number> = {
        Sun: 0,
        Mon: 1,
        Tue: 2,
        Wed: 3,
        Thu: 4,
        Fri: 5,
        Sat: 6
      };
      const hour = Number(map.hour);
      return {
        year: Number(map.year),
        month: Number(map.month),
        day: Number(map.day),
        hour: hour === 24 ? 0 : hour,
        minute: Number(map.minute),
        second: Number(map.second),
        weekday: weekdayMap[map.weekday] ?? 0
      };
    } catch {
      // Fallback to local.
    }
  }

  const d = new Date(epochMs);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    minute: d.getMinutes(),
    second: d.getSeconds(),
    weekday: d.getDay()
  };
}

function partsToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  allDay: boolean,
  tzid?: string
): number {
  if (!allDay && tzid) {
    if (tzid === 'UTC') {
      return Date.UTC(year, month - 1, day, hour, minute, second);
    }
    return zonedPartsToUtcMs(year, month, day, hour, minute, second, tzid);
  }
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function isExcluded(epochMs: number, allDay: boolean, exdateSet: Set<number>, exdateKeys: Set<string>): boolean {
  if (exdateSet.has(epochMs)) return true;
  if (allDay) {
    const d = new Date(epochMs);
    const key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    return exdateKeys.has(key);
  }
  return false;
}

function parseUntilMs(untilRaw: string | undefined, tzid?: string): number | null {
  if (!untilRaw) return null;
  const parsed = parseIcsDateValue(untilRaw, untilRaw.endsWith('Z') ? {} : tzid ? { TZID: tzid } : {});
  if (!parsed) return null;
  if (parsed.allDay) {
    return parsed.epochMs + DAY_MS - 1;
  }
  return parsed.epochMs;
}

function overlapsRange(startMs: number, durationMs: number, rangeStartMs: number, rangeEndMs: number): boolean {
  const effectiveEnd = durationMs > 0 ? startMs + durationMs - 1 : startMs;
  return startMs <= rangeEndMs && effectiveEnd >= rangeStartMs;
}

export interface ExpandedIcsOccurrence {
  uid: string;
  summary: string;
  description: string;
  location: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
}

export function expandEventsForRange(
  events: ParsedIcsEvent[],
  rangeStartMs: number,
  rangeEndMs: number
): ExpandedIcsOccurrence[] {
  const occurrences: ExpandedIcsOccurrence[] = [];

  for (const event of events) {
    const exdateSet = new Set(event.exdates);
    const exdateKeys = new Set(
      event.exdates.map((ms) => {
        const d = new Date(ms);
        return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      })
    );

    const pushIfInRange = (occStartMs: number) => {
      if (isExcluded(occStartMs, event.dtstart.allDay, exdateSet, exdateKeys)) {
        return;
      }
      if (overlapsRange(occStartMs, event.durationMs, rangeStartMs, rangeEndMs)) {
        occurrences.push({
          uid: event.uid,
          summary: event.summary,
          description: event.description,
          location: event.location,
          startMs: occStartMs,
          endMs: occStartMs + event.durationMs,
          allDay: event.dtstart.allDay
        });
      }
    };

    if (!event.rrule) {
      pushIfInRange(event.dtstart.epochMs);
      continue;
    }

    const freq = event.rrule.FREQ?.toUpperCase();
    const interval = Math.max(1, Number.parseInt(event.rrule.INTERVAL ?? '1', 10) || 1);
    const maxCount = event.rrule.COUNT ? Math.max(0, Number.parseInt(event.rrule.COUNT, 10) || 0) : null;
    const untilMs = parseUntilMs(event.rrule.UNTIL, event.dtstart.tzid);
    const tzid = event.dtstart.tzid;
    const allDay = event.dtstart.allDay;
    const baseParts = getDatePartsInTz(event.dtstart.epochMs, allDay, tzid);

    const stopMs = untilMs !== null ? Math.min(untilMs, rangeEndMs) : rangeEndMs;
    if (event.dtstart.epochMs > stopMs) {
      continue;
    }

    let emittedCount = 0;
    let iterations = 0;

    if (freq === 'DAILY') {
      let step = 0;
      // Fast-forward old recurring series when COUNT is not specified.
      if (maxCount === null && event.dtstart.epochMs < rangeStartMs - event.durationMs) {
        const approxDays = Math.floor((rangeStartMs - event.durationMs - event.dtstart.epochMs) / DAY_MS);
        step = Math.max(0, Math.floor(approxDays / interval) - 2);
      }

      while (iterations < MAX_RRULE_ITERATIONS) {
        iterations += 1;
        const d = new Date(Date.UTC(baseParts.year, baseParts.month - 1, baseParts.day + step * interval));
        const occMs = partsToEpochMs(
          d.getUTCFullYear(),
          d.getUTCMonth() + 1,
          d.getUTCDate(),
          baseParts.hour,
          baseParts.minute,
          baseParts.second,
          allDay,
          tzid
        );
        step += 1;
        if (occMs > stopMs) break;
        if (maxCount !== null && emittedCount >= maxCount) break;
        emittedCount += 1;
        pushIfInRange(occMs);
      }
      continue;
    }

    if (freq === 'WEEKLY') {
      const byDayTokens = event.rrule.BYDAY
        ? event.rrule.BYDAY.split(',').map((token) => token.trim().toUpperCase())
        : [];
      const targetWeekdays =
        byDayTokens.length > 0
          ? [...new Set(byDayTokens.map((t) => WEEKDAY_MAP[t.slice(-2)]).filter((w): w is number => w !== undefined))].sort((a, b) => a - b)
          : [baseParts.weekday];

      // Start from Sunday of the event's initial week (UTC calendar arithmetic).
      const startDayOffset = baseParts.day - baseParts.weekday;
      let weekIndex = 0;
      if (maxCount === null && event.dtstart.epochMs < rangeStartMs - event.durationMs) {
        const approxWeeks = Math.floor((rangeStartMs - event.durationMs - event.dtstart.epochMs) / (7 * DAY_MS));
        weekIndex = Math.max(0, Math.floor(approxWeeks / interval) - 2);
      }

      outerWeekly: while (iterations < MAX_RRULE_ITERATIONS) {
        iterations += 1;
        for (const weekday of targetWeekdays) {
          const dayNum = startDayOffset + weekIndex * interval * 7 + weekday;
          const d = new Date(Date.UTC(baseParts.year, baseParts.month - 1, dayNum));
          const occMs = partsToEpochMs(
            d.getUTCFullYear(),
            d.getUTCMonth() + 1,
            d.getUTCDate(),
            baseParts.hour,
            baseParts.minute,
            baseParts.second,
            allDay,
            tzid
          );
          if (occMs < event.dtstart.epochMs) continue;
          if (occMs > stopMs) break outerWeekly;
          if (maxCount !== null && emittedCount >= maxCount) break outerWeekly;
          emittedCount += 1;
          pushIfInRange(occMs);
        }
        weekIndex += 1;
      }
      continue;
    }

    if (freq === 'MONTHLY') {
      const byMonthDays = event.rrule.BYMONTHDAY
        ? event.rrule.BYMONTHDAY.split(',')
            .map((token) => Number.parseInt(token.trim(), 10))
            .filter((n) => Number.isInteger(n) && n !== 0 && Math.abs(n) <= 31)
        : [baseParts.day];

      let monthIndex = 0;
      if (maxCount === null && event.dtstart.epochMs < rangeStartMs - event.durationMs) {
        const rangeStartParts = getDatePartsInTz(rangeStartMs, allDay, tzid);
        const monthDiff =
          (rangeStartParts.year - baseParts.year) * 12 + (rangeStartParts.month - baseParts.month);
        monthIndex = Math.max(0, Math.floor(monthDiff / interval) - 2);
      }

      outerMonthly: while (iterations < MAX_RRULE_ITERATIONS) {
        iterations += 1;
        const totalMonths = baseParts.year * 12 + (baseParts.month - 1) + monthIndex * interval;
        const year = Math.floor(totalMonths / 12);
        const month = (totalMonths % 12) + 1;
        const dim = daysInMonth(year, month);
        const resolvedDays = [...new Set(
          byMonthDays
            .map((d) => (d > 0 ? d : dim + d + 1))
            .filter((d) => d >= 1 && d <= dim)
        )].sort((a, b) => a - b);

        for (const day of resolvedDays) {
          const occMs = partsToEpochMs(
            year,
            month,
            day,
            baseParts.hour,
            baseParts.minute,
            baseParts.second,
            allDay,
            tzid
          );
          if (occMs < event.dtstart.epochMs) continue;
          if (occMs > stopMs) break outerMonthly;
          if (maxCount !== null && emittedCount >= maxCount) break outerMonthly;
          emittedCount += 1;
          pushIfInRange(occMs);
        }
        monthIndex += 1;
      }
      continue;
    }

    if (freq === 'YEARLY') {
      let yearIndex = 0;
      while (iterations < MAX_RRULE_ITERATIONS) {
        iterations += 1;
        const year = baseParts.year + yearIndex * interval;
        yearIndex += 1;
        const dim = daysInMonth(year, baseParts.month);
        if (baseParts.day > dim) continue;
        const occMs = partsToEpochMs(
          year,
          baseParts.month,
          baseParts.day,
          baseParts.hour,
          baseParts.minute,
          baseParts.second,
          allDay,
          tzid
        );
        if (occMs > stopMs) break;
        if (maxCount !== null && emittedCount >= maxCount) break;
        emittedCount += 1;
        pushIfInRange(occMs);
      }
      continue;
    }

    // Unsupported FREQ: fall back to checking the base event occurrence.
    pushIfInRange(event.dtstart.epochMs);
  }

  return occurrences.sort((a, b) => a.startMs - b.startMs);
}

export class IcsCollector implements CollectorPlugin<IcsCollectorConfig> {
  readonly id = 'ics' as const;
  readonly displayName = 'ICS 日历订阅';
  readonly description = '支持多个远程 .ics 或本地 file:// 日历订阅（含时区与基础 RRULE 展开）';
  readonly category = 'external' as const;

  private readonly fetchImpl?: FetchLike;
  private readonly dnsLookup?: DnsLookupFn;

  constructor(deps: IcsCollectorDeps = {}) {
    this.fetchImpl = deps.fetch;
    this.dnsLookup = deps.dnsLookup;
  }

  isEnabled(config: IcsCollectorConfig): boolean {
    return Boolean(config?.enabled);
  }

  private async readFeedText(
    feed: IcsFeedItem,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<string> {
    const webcal = /^webcal:\/\//i;
    const rawUrl = feed.url.trim().replace(webcal, 'https://');
    const parsed = new URL(rawUrl);

    if (parsed.protocol === 'file:') {
      const filePath = fileURLToPath(parsed);
      const realPath = await fs.promises.realpath(filePath);
      if (path.extname(realPath).toLowerCase() !== '.ics') {
        throw new Error(`本地文件必须为 .ics 扩展名：${path.basename(realPath)}`);
      }
      const stat = await fs.promises.stat(realPath);
      if (!stat.isFile()) {
        throw new Error(`本地 ICS 路径不是普通文件`);
      }
      if (stat.size > MAX_ICS_BYTES) {
        throw new Error(`本地 ICS 文件超过大小限制（最大 ${MAX_ICS_BYTES} 字节）`);
      }
      return fs.promises.readFile(realPath, 'utf8');
    }

    const res = await safeFetchText(rawUrl, {
      method: 'GET',
      fetchImpl: this.fetchImpl,
      dnsLookup: this.dnsLookup,
      timeoutMs,
      maxBytes: MAX_ICS_BYTES,
      allowHttp: !webcal.test(feed.url.trim()),
      signal
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return res.text;
  }

  async collect(
    range: CollectDateRange,
    config: IcsCollectorConfig,
    signal: AbortSignal
  ): Promise<CollectorResult> {
    const feeds = (config.feeds ?? []).filter((f) => f && f.enabled && f.url?.trim());
    if (feeds.length === 0) {
      return result(this.id, range, [], { feedCount: 0, count: 0 });
    }

    const timeoutMs = config.timeoutMs > 0 ? config.timeoutMs : DEFAULT_TIMEOUT_MS;
    const rangeStartMs = Date.parse(range.startIso);
    const rangeEndMs = Date.parse(range.endIso);
    const items: CollectedItem[] = [];
    const warnings: string[] = [];
    let successFeeds = 0;

    for (const feed of feeds) {
      try {
        const icsText = await this.readFeedText(feed, timeoutMs, signal);
        const events = parseIcsEvents(icsText);
        const occurrences = expandEventsForRange(events, rangeStartMs, rangeEndMs);
        successFeeds += 1;

        for (const occ of occurrences) {
          const details: string[] = [];
          if (occ.description) details.push(occ.description);
          if (occ.location) details.push(`地点: ${occ.location}`);
          items.push({
            id: `ics-${feed.id}-${occ.uid}-${occ.startMs}`,
            source: 'ics',
            category: 'meeting',
            title: occ.summary,
            summary: details.join(' | ') || occ.summary,
            timestamp: new Date(occ.startMs).toISOString(),
            projectOrContext: feed.name || feed.id,
            metrics: {
              allDay: occ.allDay ? 1 : 0,
              durationMin: Math.round((occ.endMs - occ.startMs) / 60_000)
            }
          });
        }
      } catch (error) {
        signal.throwIfAborted();
        warnings.push(`订阅源「${feed.name || feed.id}」读取失败：${formatSafeError(error)}`);
      }
    }

    items.sort((a, b) => Date.parse(a.timestamp ?? '') - Date.parse(b.timestamp ?? ''));
    return result(
      this.id,
      range,
      items,
      { feedCount: feeds.length, successFeeds, count: items.length },
      warnings
    );
  }

  async testConnection(config: IcsCollectorConfig): Promise<CollectorTestResult> {
    const feeds = (config.feeds ?? []).filter((f) => f && f.enabled && f.url?.trim());
    if (feeds.length === 0) {
      return { ok: false, message: '未配置任何启用的 ICS 日历订阅源' };
    }

    const timeoutMs = config.timeoutMs > 0 ? config.timeoutMs : DEFAULT_TIMEOUT_MS;
    const errors: string[] = [];
    let okCount = 0;
    let totalEvents = 0;

    for (const feed of feeds) {
      try {
        const text = await this.readFeedText(feed, timeoutMs);
        if (!text.toUpperCase().includes('BEGIN:VCALENDAR')) {
          throw new Error('内容不是有效的 ICS 日历（缺少 BEGIN:VCALENDAR）');
        }
        const events = parseIcsEvents(text);
        okCount += 1;
        totalEvents += events.length;
      } catch (error) {
        errors.push(`${feed.name || feed.id}: ${formatSafeError(error)}`);
      }
    }

    return {
      ok: okCount > 0,
      message:
        okCount > 0
          ? `ICS 验证完成：${okCount}/${feeds.length} 个订阅源可用，共解析 ${totalEvents} 条事件`
          : `所有 ICS 订阅源验证失败：${errors.join('；')}`,
      details: { okCount, totalFeeds: feeds.length, totalEvents, errors }
    };
  }
}
