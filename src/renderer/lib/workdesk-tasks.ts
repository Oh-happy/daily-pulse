import type { WorkdeskTaskMeta, WorkdeskTaskState } from '@shared/types/workdesk';
import type { RoadmapTask } from './roadmap';
import type { WorkdeskKindFilter } from './workdesk-events';

export type WorkdeskTaskBucket = 'overdue' | 'today' | 'upcoming' | 'later' | 'undated' | 'done';
export type WorkdeskTodoFilter = 'pending' | 'all' | 'waiting' | 'follow_up' | 'date' | WorkdeskTaskBucket;
export interface WorkdeskTodoTarget {
  view?: 'inbox' | 'tasks' | 'all' | 'trash';
  filter?: WorkdeskTodoFilter;
  planId?: string;
  eventId?: string;
  kind?: WorkdeskKindFilter;
  recordId?: string;
  /** For a legacy task without a persisted planId; used only for navigation. */
  index?: number;
}

export const workdeskTaskStateLabel: Record<WorkdeskTaskState, string> = {
  pending: '待处理',
  in_progress: '进行中',
  waiting: '等待他人',
  done: '已完成'
};

export function workdeskLocalDate(value: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

export function localDateTimeValue(iso?: string | null): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (!Number.isFinite(dt.getTime())) return '';
  return workdeskLocalDate(dt) + 'T' + String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0') + (dt.getSeconds() ? ':' + String(dt.getSeconds()).padStart(2, '0') : '');
}

export function validLocalDateTime(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && localDateTimeValue(parsed.toISOString()) === value.replace(/T(\d{2}:\d{2}):00$/, 'T$1');
}

export function formatWorkdeskDateTime(iso?: string | null): string {
  return localDateTimeValue(iso).replace('T', ' ');
}

function calendarShift(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : date;
}

function wallClockInZone(now: number, timezone?: string | null): string {
  if (timezone) {
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
        minute: '2-digit', second: '2-digit', hourCycle: 'h23'
      }).formatToParts(new Date(now)).map(part => [part.type, part.value]));
      return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
    } catch {
      // Legacy metadata without a recognized zone falls back to the local calendar.
    }
  }
  const wall = localDateTimeValue(new Date(now).toISOString());
  return wall.length === 16 ? wall + ':00' : wall;
}

export interface WorkdeskTaskView {
  task: RoadmapTask;
  meta?: WorkdeskTaskMeta;
  state: WorkdeskTaskState;
  bucket: WorkdeskTaskBucket;
  deliveryOverdue: boolean;
  followUpDue: boolean;
  actionLabel?: string;
  actionSort?: string;
}

/** Roadmap owns title/date/completion; metadata may describe but never override these. */
export function workdeskTaskView(task: RoadmapTask, meta: WorkdeskTaskMeta | undefined, day: string, now = Date.now()): WorkdeskTaskView {
  const state = task.done ? 'done' : meta?.state === 'done' ? 'pending' : meta?.state ?? 'pending';
  if (task.done) return { task, meta, state, bucket: 'done', deliveryOverdue: false, followUpDue: false };
  const due = task.dueDate;
  const dueTime = due ? meta?.dueTime : null;
  const deliveryOverdue = !!due && (
    dueTime
      ? wallClockInZone(now, meta?.timezone) >= (due + 'T' + (dueTime.length === 5 ? dueTime + ':00' : dueTime))
      : due < day
  );
  const followUpAt = state === 'waiting' ? meta?.followUpAt : null;
  const followUpLocal = localDateTimeValue(followUpAt);
  const followUpDue = !!followUpLocal && Date.parse(followUpAt!) <= now;
  const dueAction = due ? due + 'T' + (dueTime || '23:59') : undefined;
  const earliest = [dueAction, followUpLocal || undefined].filter((value): value is string => !!value).sort()[0];
  const actionSort = deliveryOverdue ? dueAction : earliest;
  const isFollowUp = !deliveryOverdue && !!followUpLocal && followUpLocal === actionSort;
  const actionLabel = actionSort
    ? (isFollowUp ? '跟进 ' + followUpLocal.replace('T', ' ') : '截止 ' + due + (dueTime ? ' ' + dueTime : ''))
    : undefined;
  const date = actionSort?.slice(0, 10);
  const bucket: WorkdeskTaskBucket = deliveryOverdue || followUpDue && !!date && date < day ? 'overdue'
    : !date ? 'undated' : date <= day ? 'today' : date <= calendarShift(day, 7) ? 'upcoming' : 'later';
  return { task, meta, state, bucket, deliveryOverdue, followUpDue, actionLabel, actionSort };
}

const bucketOrder: Record<WorkdeskTaskBucket, number> = { overdue: 0, today: 1, upcoming: 2, later: 3, undated: 4, done: 5 };
export const workdeskBucketLabels: Record<WorkdeskTaskBucket, string> = {
  overdue: '已逾期', today: '今天', upcoming: '未来 7 天', later: '更晚', undated: '无日期', done: '已完成'
};
export const workdeskBuckets = Object.keys(bucketOrder) as WorkdeskTaskBucket[];

export function workdeskTaskViews(tasks: RoadmapTask[], meta: readonly WorkdeskTaskMeta[], day: string, now?: number) {
  const byId = new Map(meta.map(item => [item.planId, item]));
  return tasks.map(task => workdeskTaskView(task, task.planId ? byId.get(task.planId) : undefined, day, now))
    .sort((a, b) => bucketOrder[a.bucket] - bucketOrder[b.bucket]
      || Number(b.deliveryOverdue) - Number(a.deliveryOverdue)
      || (a.actionSort ?? '').localeCompare(b.actionSort ?? '')
      || a.task.index - b.task.index);
}

export function filterWorkdeskTaskViews(items: WorkdeskTaskView[], filter: WorkdeskTodoFilter, date?: string) {
  return items.filter(item => {
    if (filter === 'all') return true;
    if (filter === 'pending') return !item.task.done;
    if (filter === 'waiting') return item.state === 'waiting';
    if (filter === 'follow_up') return item.followUpDue;
    if (filter === 'date') return !!date && item.task.dueDate === date;
    return item.bucket === filter;
  });
}

export function workdeskItemKind(view: WorkdeskTaskView): 'task' | 'timed' { return view.task.dueDate && view.meta?.dueTime ? 'timed' : 'task'; }

export function followUpQuestions(
  questions: readonly import('@shared/types/workdesk').WorkdeskQuestion[],
  status?: 'open' | 'waiting'
) {
  return questions
    .filter((q) => (status ? q.status === status : q.status === 'open' || q.status === 'waiting'))
    .sort((a, b) => (a.followUpAt ?? 'z').localeCompare(b.followUpAt ?? 'z'));
}
