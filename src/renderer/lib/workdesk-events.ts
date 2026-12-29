import type { WorkdeskEvent, WorkdeskEventInput } from '@shared/types/workdesk';
import { validDate } from './roadmap';

export type WorkdeskItemKind = 'task' | 'timed' | 'event';
export type WorkdeskKindFilter = WorkdeskItemKind | 'all';
export const itemKinds: Record<WorkdeskItemKind, string> = { task: '普通待办', timed: '限时待办', event: '会议' };
export interface MeetingFields {
  title: string;
  start: string;
  end: string;
  location: string;
  link: string;
  reminderMinutes: string;
  timezone: string;
}

export function zonedWallTime(value: string | Date, timezone: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(date).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}${parts.second === '00' ? '' : ':' + parts.second}`;
  } catch { return ''; }
}

/** Interpret a confirmed wall-clock value in the displayed zone, not the machine's UTC zone. */
export function meetingWallToIso(value: string, timezone: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value) || !validDate(value.slice(0, 10))) return undefined;
  const requested = value.length === 16 ? value + ':00' : value;
  const target = Date.parse(requested + 'Z');
  if (!Number.isFinite(target)) return undefined;
  let candidate = target;
  for (let n = 0; n < 4; n++) {
    const local = zonedWallTime(new Date(candidate), timezone);
    if (!local) return undefined;
    const comparable = local.length === 16 ? local + ':00' : local;
    if (comparable === requested) return new Date(candidate).toISOString();
    candidate += target - Date.parse(comparable + 'Z');
    if (!Number.isFinite(candidate)) return undefined;
  }
  return undefined;
}
export function meetingFields(initial?: WorkdeskEvent, date?: string): MeetingFields {
  const timezone = initial?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    title: initial?.title ?? '', start: initial ? zonedWallTime(initial.startAt, timezone) : date ? date + 'T09:00' : '',
    end: initial ? zonedWallTime(initial.endAt, timezone) : date ? date + 'T10:00' : '',
    timezone, location: initial?.location ?? '', link: initial?.link ?? '',
    reminderMinutes: initial ? String(initial.reminderMinutes ?? '') : '10'
  };
}
export function meetingInput(fields: MeetingFields, initial?: WorkdeskEvent): Omit<WorkdeskEventInput, 'requestId'> {
  const title = fields.title.trim();
  if (!title || title.length > 240 || /[\r\n]/.test(title)) throw new Error('请填写会议名称（最多 240 字）');
  const unchanged = initial && initial.timezone === fields.timezone ? meetingFields(initial) : undefined;
  const startAt = unchanged?.start === fields.start ? initial!.startAt : meetingWallToIso(fields.start, fields.timezone);
  const endAt = unchanged?.end === fields.end ? initial!.endAt : meetingWallToIso(fields.end, fields.timezone);
  if (!startAt || !endAt || Date.parse(endAt) <= Date.parse(startAt)) throw new Error('请选择有效的开始及结束时间，结束必须晚于开始');
  const reminderMinutes = fields.reminderMinutes === '' ? null : Number(fields.reminderMinutes);
  if (reminderMinutes !== null && (!Number.isInteger(reminderMinutes) || reminderMinutes < 0 || reminderMinutes > 10080)) {
    throw new Error('提醒时间须为 0 至 10080 分钟，留空表示不提醒');
  }
  const link = fields.link.trim();
  if (link) {
    try { if (!['http:', 'https:'].includes(new URL(link).protocol)) throw new Error(); }
    catch { throw new Error('会议链接须为有效的 HTTP 或 HTTPS 地址'); }
  }
  return { title, startAt, endAt, timezone: fields.timezone, reminderMinutes,
    location: fields.location.trim(), link, ...(initial?.id ? { id: initial.id, revision: initial.revision } : {}) };
}
export function meetingRange(event: WorkdeskEvent): string {
  const start = zonedWallTime(event.startAt, event.timezone).replace('T', ' ');
  const end = zonedWallTime(event.endAt, event.timezone).replace('T', ' ');
  return start + ' – ' + (start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end);
}
export function meetingOnDate(event: WorkdeskEvent, date: string): boolean {
  if (event.state !== 'scheduled') return false;
  // Shared calendar uses the viewer's local calendar. Inclusive start, exclusive end.
  const start = new Date(date + 'T00:00:00');
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return Date.parse(event.startAt) < end.getTime() && Date.parse(event.endAt) > start.getTime();
}
