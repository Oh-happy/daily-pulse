import { AppError, ERROR_CODES, sanitizeSensitiveText } from '@shared/types';
import type { WorkdeskTaskMeta } from '@shared/types/workdesk';
import { addTask, editTask, tasks, type RoadmapTask } from '../../renderer/lib/roadmap';
import { isValidDailyPeriodKey } from '../markdown/vault-manager';

export const ROADMAP = 'Plans/roadmap.md';
export const PLAN_ID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const SHA_RE = /^[a-f0-9]{64}$/;
const HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const dayMs = 86_400_000;
const internalNetwork = /(?:\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|localhost)\b|https?:\/\/[^/\s]*(?:\.localhost|\.internal|\.local|\.corp|\.intranet|\.lan)(?=[:/\s?#]|$))/i;
const personalIdentifier = /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:^|\D)(?:\+?86[- ]?)?1[3-9]\d{9}(?=\D|$)|(?:^|\D)\d{17}[0-9X](?=\D|$))/i;

export function inputError(message: string): never {
  throw new AppError(ERROR_CODES.INVALID_INPUT, message);
}

export function conflict(message = '路线图已修改，请刷新后重试。'): never {
  throw new AppError(ERROR_CODES.MARKDOWN_CONFLICT, message);
}

export function assertPublicPlanText(value: string, label: string, max: number) {
  if (!value.trim() || value.length > max || /[\r\n\u0000-\u001f\u007f]|<!--|-->/.test(value)) {
    inputError(`${label}必须为单行，最多 ${max} 字符，不能包含 Markdown 控制标记。`);
  }
  if (sanitizeSensitiveText(value) !== value || internalNetwork.test(value) || personalIdentifier.test(value)) {
    inputError(`${label}可能含凭证、内部地址或个人标识，请脱敏后再写入路线图。`);
  }
}

export function requireDate(value: string | null | undefined) {
  if (value != null && !isValidDailyPeriodKey(value)) inputError('截止日期格式无效。');
  return value ?? null;
}

export function requireTime(value: string | null | undefined) {
  if (value != null && !HHMM_RE.test(value)) inputError('截止时间格式无效。');
  return value ?? null;
}

export function requireInstant(value: string | null | undefined) {
  if (value != null && (!ISO_RE.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString() !== value)) inputError('跟进时间格式无效。');
  return value ?? null;
}

export function requireTimezone(value: string | null | undefined) {
  if (value == null) return null;
  if (value.length > 80) inputError('时区格式无效。');
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return inputError('时区无效。');
  }
}

export function uniqueRow(text: string, planId: string): RoadmapTask | undefined {
  const matches = tasks(text).filter((item) => item.planId?.toLowerCase() === planId.toLowerCase());
  if (matches.length > 1) conflict('路线图存在重复任务标识，请先修复重复 ID，未写入任何内容。');
  return matches[0];
}

export function resolveRow(text: string, planId?: string, index?: number): RoadmapTask {
  if (planId && !PLAN_ID_RE.test(planId)) inputError('任务标识无效。');
  const row = planId
    ? uniqueRow(text, planId)
    : tasks(text).find((item) => Number.isSafeInteger(index) && item.index === index);
  if (!row) throw new AppError(ERROR_CODES.NOT_FOUND, '未找到该待办，可能已被移除。');
  if (row.planId && !planId) uniqueRow(text, row.planId);
  return row;
}

export function assignRoadmapId(text: string, row: RoadmapTask, planId: string): string {
  if (row.planId) return text;
  if (uniqueRow(text, planId)) conflict('任务标识碰撞，未写入。');
  const lines = text.split(/(?<=\n)/);
  const raw = lines[row.index];
  const eol = raw.match(/\r?\n$/)?.[0] ?? '';
  lines[row.index] = raw.trimEnd() + ' <!-- plan-id:' + planId + ' -->' + eol;
  return lines.join('');
}

export function addRoadmapTask(text: string, group: string, title: string, dueDate: string | null, planId: string, done = false) {
  assertPublicPlanText(title, '任务标题', 500);
  assertPublicPlanText(group, '任务分组', 120);
  if (/(?:^|\s)(?:📅 |@)\d{4}-\d{2}-\d{2}\s*$/.test(title)) inputError('请把截止日期填写在日期字段，而不是任务标题中。');
  if (uniqueRow(text, planId)) conflict('任务标识已存在，未重复写入。');
  const next = addTask(text, group, title + (dueDate ? ' 📅 ' + dueDate : '') + ' <!-- plan-id:' + planId + ' -->');
  const row = uniqueRow(next, planId);
  if (next === text || !row) inputError('无法安全插入任务，请检查路线图代码围栏或分组格式。');
  return done ? editTask(next, row.index, true) : next;
}

const parts = (format: Intl.DateTimeFormat, millis: number) => {
  const values = Object.fromEntries(format.formatToParts(millis).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second);
};

/** Calendar-date deadlines without times expire at the next local midnight. */
export function deadlineInstant(
  dueDate: string | undefined,
  dueTime: string | null,
  timezone: string | null
): string | null {
  if (!dueDate || !isValidDailyPeriodKey(dueDate) || (dueTime !== null && !HHMM_RE.test(dueTime))) return null;
  const wall = new Date(Date.parse(dueDate + 'T00:00:00.000Z') + (dueTime ? 0 : dayMs));
  const [hours, minutes, seconds = 0] = (dueTime ?? '00:00').split(':').map(Number);
  wall.setUTCHours(hours, minutes, seconds);
  if (!timezone) {
    return new Date(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), hours, minutes, seconds).toISOString();
  }
  // Check both sides of DST transitions. For repeated wall times use the earlier instant;
  // for skipped wall times move forward by the gap (same policy as Date constructor).
  try {
    const format = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23'
    });
    const target = wall.getTime();
    const offsets = new Set([-dayMs, 0, dayMs].map((delta) => {
      const ts = target + delta;
      return parts(format, ts) - ts;
    }));
    const candidates = [...offsets].map((offset) => target - offset).sort((a, b) => a - b);
    const exact = candidates.find((ts) => parts(format, ts) === target);
    const skipped = candidates.find((ts) => parts(format, ts) > target);
    return new Date(exact ?? skipped ?? candidates[0]).toISOString();
  } catch {
    return null;
  }
}

export type ReminderKind = 'follow_up' | 'due';

export function reminderCandidates(
  row: RoadmapTask,
  meta: WorkdeskTaskMeta,
  now: string
): { kind: ReminderKind; triggerAt: string }[] {
  if (row.done || meta.state === 'done') return [];
  const result: { kind: ReminderKind; triggerAt: string }[] = [];
  const due = meta.dueReminderPaused ? null : deadlineInstant(row.dueDate, meta.dueTime, meta.timezone);
  if (due && due <= now) result.push({ kind: 'due', triggerAt: due });
  if (meta.state === 'waiting' && meta.followUpAt && meta.followUpAt <= now) {
    result.push({ kind: 'follow_up', triggerAt: meta.followUpAt });
  }
  return result;
}
