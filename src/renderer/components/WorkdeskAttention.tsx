import { useRef, useState } from 'react';
import {
  ArrowUpRight,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Inbox,
  ListTodo,
  Plus,
  Trash2,
  TriangleAlert
} from 'lucide-react';
import { meetingOnDate, meetingRange } from '../lib/workdesk-events';
import type { CollectedItem } from '@shared/types';
import type { WorkdeskEvent, WorkdeskTaskState } from '@shared/types/workdesk';
import { editTask, tasks } from '../lib/roadmap';
import {
  filterWorkdeskTaskViews,
  localDateTimeValue,
  validLocalDateTime,
  workdeskTaskViews,
  type WorkdeskTaskView,
  type WorkdeskTodoFilter
} from '../lib/workdesk-tasks';
import {
  useWorkdeskTaskActions,
  useWorkdeskTaskState,
  workdeskEmptySha
} from '../lib/workdesk-task-client';
import { DetailDialog } from './DetailDialog';
import { WorkdeskMeetingForm } from './WorkdeskMeetingForm';
import { api, failure, ipc, notify, useRead, useSpace } from './ui';
import '../styles/workdesk-tasks.css';

function AttentionTaskModal({
  row,
  roadmap,
  roadmapSha,
  canWrite,
  close,
  onOpenInTodo
}: {
  row: WorkdeskTaskView;
  roadmap: string;
  roadmapSha?: string;
  canWrite: boolean;
  close: () => void;
  onOpenInTodo: () => void;
}) {
  const { refresh } = useSpace();
  const command = useWorkdeskTaskActions();
  const { task, meta } = row;
  const initialState: Exclude<WorkdeskTaskState, 'done'> =
    meta?.state && meta.state !== 'done' ? meta.state : 'pending';
  const initialType: 'task' | 'timed' = meta?.dueTime && task.dueDate ? 'timed' : 'task';
  const initialFollowUp = localDateTimeValue(meta?.followUpAt);
  const initialNoReminder = meta?.state === 'waiting' && !meta.followUpAt;

  const [title, setTitle] = useState(task.displayName);
  const [state, setState] = useState<Exclude<WorkdeskTaskState, 'done'>>(initialState);
  const [type, setType] = useState<'task' | 'timed'>(initialType);
  const [dueDate, setDueDate] = useState(task.dueDate ?? '');
  const [dueTime, setDueTime] = useState(meta?.dueTime ?? '');
  const [waitingFor, setWaitingFor] = useState(meta?.waitingFor ?? '');
  const [followUp, setFollowUp] = useState(initialFollowUp);
  const [noReminder, setNoReminder] = useState(initialNoReminder);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);

  const titleChanged = title.trim() !== task.displayName;
  const metaChanged =
    state !== initialState ||
    type !== initialType ||
    dueDate !== (task.dueDate ?? '') ||
    dueTime !== (meta?.dueTime ?? '') ||
    (state === 'waiting' &&
      (waitingFor.trim() !== (meta?.waitingFor ?? '') ||
        followUp !== initialFollowUp ||
        noReminder !== initialNoReminder));
  const dirty = titleChanged || metaChanged;
  const followValid = noReminder || validLocalDateTime(followUp);
  const valid =
    !!title.trim() &&
    (type !== 'timed' || (!!dueDate && !!dueTime)) &&
    (state !== 'waiting' || (!!waitingFor.trim() && followValid));

  function requestClose() {
    if (!saving.current && (!dirty || confirm('放弃未保存的任务修改？'))) close();
  }

  async function resolveSha(): Promise<{ content: string; sha: string }> {
    if (roadmapSha && roadmapSha.length === 64) return { content: roadmap, sha: roadmapSha };
    const latest = await ipc(api.markdown.readRawFile('Plans/roadmap.md'));
    return { content: latest?.content ?? roadmap, sha: latest?.sha256 ?? workdeskEmptySha };
  }

  async function submit() {
    if (saving.current || !valid) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      let { content, sha } = await resolveSha();
      if (titleChanged) {
        const suffix = task.dueDate ? task.name.slice(task.displayName.length) : '';
        const nextText = editTask(content, task.index, title.trim() + suffix);
        const saved = await ipc(api.markdown.saveRawFile('Plans/roadmap.md', nextText, sha));
        sha = saved.sha256;
        content = nextText;
      }
      if (canWrite && metaChanged) {
        await command.update(task, sha, meta?.revision, {
          state,
          dueDate: dueDate || null,
          dueTime: type === 'timed' && dueDate && dueTime ? dueTime : null,
          timezone:
            type === 'timed' && dueDate && dueTime
              ? (meta?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone) || null
              : null,
          waitingFor: state === 'waiting' ? waitingFor.trim() : null,
          followUpAt:
            state === 'waiting' && !noReminder && followUp ? new Date(followUp).toISOString() : null
        });
      } else {
        refresh();
      }
      notify('任务已更新');
      close();
    } catch (e) {
      setError(failure(e));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function markDone() {
    if (saving.current || !canWrite) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const { sha } = await resolveSha();
      await command.update(task, sha, meta?.revision, { state: 'done' });
      notify('已完成任务');
      close();
    } catch (e) {
      setError(failure(e));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function removeTask() {
    if (saving.current || !canWrite) return;
    if (!confirm(`将「${task.displayName}」移到回收站？`)) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const { sha } = await resolveSha();
      await command.trash(task, sha, meta?.revision);
      notify('已移到回收站');
      close();
    } catch (e) {
      setError(failure(e));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <DetailDialog
      title="快速编辑任务"
      close={requestClose}
      headingActions={
        <button
          type="button"
          className="workdesk-attention-all"
          disabled={busy}
          onClick={() => {
            if (!dirty || confirm('放弃未保存的修改并跳转到待办页？')) {
              close();
              onOpenInTodo();
            }
          }}
        >
          在待办页查看 <ArrowUpRight size={14} aria-hidden="true" />
        </button>
      }
    >
      <div className="workdesk-task-form" data-dirty={dirty}>
        <div className="row workdesk-attention-modal-bar">
          <small className="workdesk-task-muted grow">{task.group}</small>
          {canWrite && (
            <>
              <button
                type="button"
                className="workdesk-attention-quick"
                disabled={busy}
                onClick={() => void markDone()}
              >
                <Check size={14} aria-hidden="true" /> 标记已完成
              </button>
              <button
                type="button"
                title="移到回收站"
                aria-label="移到回收站"
                disabled={busy}
                onClick={() => void removeTask()}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </>
          )}
        </div>

        <fieldset disabled={busy} className="workdesk-task-form">
          <label>
            任务标题
            <input
              value={title}
              maxLength={240}
              required
              onChange={(event) => {
                setTitle(event.target.value);
                setError('');
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && valid) {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
          </label>

          {canWrite && (
            <>
              <div className="workdesk-task-fields">
                <div className="workdesk-seg-field">
                  <span className="workdesk-seg-label">任务状态</span>
                  <div className="editorial-seg workdesk-seg" role="group" aria-label="任务状态">
                    {([['pending', '待处理'], ['in_progress', '进行中'], ['waiting', '等待他人']] as const).map(([val, label]) => (
                      <button type="button" key={val} disabled={busy} aria-pressed={state === val}
                        onClick={() => setState(val)}>{label}</button>
                    ))}
                  </div>
                </div>
                <div className="workdesk-seg-field">
                  <span className="workdesk-seg-label">任务类型</span>
                  <div className="editorial-seg workdesk-seg" role="group" aria-label="任务类型">
                    <button type="button" disabled={busy} aria-pressed={type === 'task'}
                      onClick={() => { setType('task'); setDueTime(''); }}>普通待办</button>
                    <button type="button" disabled={busy} aria-pressed={type === 'timed'}
                      onClick={() => setType('timed')}>限时待办</button>
                  </div>
                </div>
              </div>

              <div className="workdesk-task-fields">
                <label>
                  截止日期
                  <input
                    type="date"
                    value={dueDate}
                    max="9999-12-31"
                    onChange={(event) => setDueDate(event.target.value)}
                  />
                </label>
                {type === 'timed' && (
                  <label>
                    截止时间
                    <input
                      type="time"
                      step={1}
                      required
                      value={dueTime}
                      disabled={!dueDate}
                      onChange={(event) => setDueTime(event.target.value)}
                    />
                  </label>
                )}
              </div>

              {state === 'waiting' && (
                <>
                  <label>
                    等待谁或哪个团队
                    <input
                      value={waitingFor}
                      maxLength={120}
                      required
                      onChange={(event) => setWaitingFor(event.target.value)}
                    />
                  </label>
                  <label className="workdesk-task-check">
                    <input
                      type="checkbox"
                      checked={noReminder}
                      onChange={(event) => setNoReminder(event.target.checked)}
                    />
                    暂不提醒
                  </label>
                  {!noReminder && (
                    <label>
                      下次跟进
                      <input
                        type="datetime-local"
                        step={1}
                        value={followUp}
                        required
                        onChange={(event) => setFollowUp(event.target.value)}
                      />
                    </label>
                  )}
                </>
              )}
            </>
          )}
        </fieldset>

        {error && (
          <p role="alert" className="notice warn">
            {error}
          </p>
        )}

        <div className="row workdesk-attention-modal-actions">
          <button type="button" disabled={busy} onClick={requestClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={!valid || !dirty || busy}
            onClick={() => void submit()}
          >
            {busy ? '正在保存…' : '保存修改'}
          </button>
        </div>
      </div>
    </DetailDialog>
  );
}

interface ExternalMeeting {
  id: string;
  title: string;
  summary: string;
  location: string;
  sourceLabel: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  timeLabel: string;
}

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function formatHm(ms: number) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function toExternalMeeting(item: CollectedItem): ExternalMeeting | null {
  if (!item.timestamp) return null;
  const startMs = Date.parse(item.timestamp);
  if (!Number.isFinite(startMs)) return null;
  const allDay = Number(item.metrics?.allDay ?? 0) === 1;
  const durationMin = Number(item.metrics?.durationMin ?? 0);
  const endMs = durationMin > 0 ? startMs + durationMin * 60_000 : startMs + 3_600_000;
  const timeLabel = allDay
    ? '全天'
    : durationMin > 0
      ? `${formatHm(startMs)}–${formatHm(endMs)}`
      : formatHm(startMs);
  return {
    id: item.id,
    title: item.title || '（无标题日程）',
    summary: item.summary || '',
    location: item.projectOrContext || '',
    sourceLabel: item.source === 'feishu' ? '飞书日历' : 'ICS 日历',
    startMs,
    endMs,
    allDay,
    timeLabel
  };
}

function ExternalMeetingModal({
  meeting,
  close,
  onImportLocal
}: {
  meeting: ExternalMeeting;
  close: () => void;
  onImportLocal: () => void;
}) {
  return (
    <DetailDialog title={meeting.title} close={close}>
      <div className="workdesk-task-form">
        <p className="workdesk-task-muted">
          {meeting.sourceLabel} · {meeting.timeLabel}
        </p>
        {meeting.location && <p>地点：{meeting.location}</p>}
        {meeting.summary && meeting.summary !== meeting.title && (
          <p style={{ whiteSpace: 'pre-wrap' }}>{meeting.summary}</p>
        )}
        <div className="row workdesk-attention-modal-actions">
          <button type="button" onClick={close}>
            关闭
          </button>
          <button type="button" className="primary" onClick={onImportLocal}>
            转为本地会议（可设提醒）
          </button>
        </div>
      </div>
    </DetailDialog>
  );
}

export function WorkdeskAttention({
  roadmap,
  roadmapSha,
  now
}: {
  roadmap: string;
  roadmapSha?: string;
  now: number;
}) {
  const { day, vault, storageMode, version, openWorkdeskTodo, openMemo } = useSpace();
  const { status, meta, revision } = useWorkdeskTaskState();
  const [editingTaskKey, setEditingTaskKey] = useState<string | null>(null);
  const [editingEvent, setEditingEvent] = useState<WorkdeskEvent | null>(null);
  const [viewingExternal, setViewingExternal] = useState<ExternalMeeting | null>(null);
  const [importingEvent, setImportingEvent] = useState<WorkdeskEvent | null>(null);
  const records = useRead(
    () =>
      api.workdesk?.listRecords({ state: 'inbox', limit: 100 }) ??
      Promise.resolve({ ok: true as const, data: [] }),
    [vault.vaultPath, storageMode, revision, version]
  );
  const events = useRead(
    () =>
      api.workdesk?.listEvents
        ? api.workdesk.listEvents()
        : Promise.resolve({ ok: true as const, data: [] as WorkdeskEvent[] }),
    [vault.vaultPath, storageMode, revision, version]
  );
  const snapshots = useRead(
    () =>
      api.collectors?.getSnapshots
        ? api.collectors.getSnapshots(day)
        : Promise.resolve({ ok: true as const, data: [] }),
    [day, vault.vaultPath, storageMode, revision, version]
  );
  const todayEvents = events
    ?.filter((event) => meetingOnDate(event, day))
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
  const localKeys = new Set(
    (todayEvents ?? []).map((e) => `${e.title.trim().toLowerCase()}|${meetingRange(e).slice(0, 5)}`)
  );
  const externalMeetings = (snapshots ?? [])
    .filter((snap) => snap.collectorId === 'feishu' || snap.collectorId === 'ics')
    .flatMap((snap) => snap.items)
    .filter((item) => item.category === 'meeting')
    .map(toExternalMeeting)
    .filter((item): item is ExternalMeeting => !!item)
    .filter((item) => !localKeys.has(`${item.title.trim().toLowerCase()}|${item.timeLabel.slice(0, 5)}`))
    .sort((a, b) => a.startMs - b.startMs);
  const totalTodayMeetings = (todayEvents?.length ?? 0) + externalMeetings.length;
  if (!openWorkdeskTodo) return null;
  const rows = workdeskTaskViews(tasks(roadmap), meta, day, now);
  const metrics = [
    ['overdue', '逾期', TriangleAlert],
    ['today', '今天', ListTodo],
    ['follow_up', '待跟进', Clock3]
  ] as const;
  const next = rows
    .filter((row) => row.bucket === 'overdue' || row.bucket === 'today' || row.followUpDue)
    .slice(0, 3);
  const mayShowLocalTasks = storageMode !== 'feishu' && vault.exists;
  const canWrite = status?.canWriteTasks === true;
  const taskKey = (row: WorkdeskTaskView) => row.task.planId ?? `idx:${row.task.index}`;
  const editingRow = editingTaskKey ? rows.find((row) => taskKey(row) === editingTaskKey) : undefined;

  function go(filter: WorkdeskTodoFilter) {
    openWorkdeskTodo?.({ view: 'tasks', filter });
  }

  return (
    <section className="workdesk-attention" aria-label="今日需要关注">
      <div className="row workdesk-attention-head">
        <div className="workdesk-attention-title grow">
          <h2>今日需要关注</h2>
        </div>
        <div className="workdesk-attention-head-actions">
          {mayShowLocalTasks && (
            <button
              type="button"
              className="workdesk-attention-all"
              onClick={() => go('pending')}
            >
              查看全部待办 <ArrowUpRight size={14} aria-hidden="true" />
            </button>
          )}
          {openMemo && (
            <button type="button" className="workdesk-attention-quick" onClick={openMemo}>
              <Plus size={14} aria-hidden="true" /> 快速记录
            </button>
          )}
        </div>
      </div>

      <div className="workdesk-attention-counts">
        {mayShowLocalTasks &&
          metrics.map(([filter, label, Icon]) => {
            const count = filterWorkdeskTaskViews(rows, filter).length;
            return (
              <button
                type="button"
                key={filter}
                className="workdesk-attention-stat"
                data-tone={filter}
                data-active={count > 0}
                onClick={() => go(filter)}
              >
                <span className="workdesk-attention-stat-label">
                  <Icon size={15} aria-hidden="true" />
                  <span>{label}</span>
                </span>
                <b>{count}</b>
              </button>
            );
          })}
        {(todayEvents || externalMeetings.length > 0) && (
          <button
            type="button"
            className="workdesk-attention-stat"
            data-tone="event"
            data-active={totalTodayMeetings > 0}
            onClick={() => openWorkdeskTodo({ view: 'tasks', kind: 'event', filter: 'today' })}
          >
            <span className="workdesk-attention-stat-label">
              <CalendarClock size={15} aria-hidden="true" />
              <span>今日会议</span>
            </span>
            <b>{totalTodayMeetings}</b>
          </button>
        )}
        {!!records?.length && (
          <button
            type="button"
            className="workdesk-attention-stat"
            data-tone="inbox"
            data-active="true"
            onClick={() => openWorkdeskTodo({ view: 'inbox' })}
          >
            <span className="workdesk-attention-stat-label">
              <Inbox size={15} aria-hidden="true" />
              <span>待整理</span>
            </span>
            <b>
              {records.length}
              {records.length === 100 ? '+' : ''}
            </b>
          </button>
        )}
      </div>

      {!!next.length && (
        <ul className="workdesk-attention-list">
          {next.map((row) => {
            const { task } = row;
            const tone = row.deliveryOverdue
              ? 'overdue'
              : row.followUpDue
                ? 'follow_up'
                : 'today';
            return (
              <li key={taskKey(row)}>
                <button
                  type="button"
                  className="workdesk-attention-item"
                  data-tone={tone}
                  onClick={() => setEditingTaskKey(taskKey(row))}
                >
                  <span className="workdesk-attention-item-title">{task.displayName}</span>
                  <span className="workdesk-attention-item-meta">
                    <small className={row.deliveryOverdue ? 'late' : ''}>
                      {row.deliveryOverdue
                        ? '逾期 · '
                        : row.followUpDue
                          ? '待跟进 · '
                          : ''}
                      {row.actionLabel}
                    </small>
                    <ChevronRight size={14} className="workdesk-attention-arrow" aria-hidden="true" />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {(!!todayEvents?.length || !!externalMeetings.length) && (
        <ul className="workdesk-attention-list">
          {(todayEvents ?? []).slice(0, 3).map((event) => (
            <li key={event.id}>
              <button
                type="button"
                className="workdesk-attention-item"
                data-tone="event"
                onClick={() => setEditingEvent(event)}
              >
                <span className="workdesk-attention-item-title">{event.title}</span>
                <span className="workdesk-attention-item-meta">
                  <small className="workdesk-calendar-event">{meetingRange(event)} · 会议</small>
                  <ChevronRight size={14} className="workdesk-attention-arrow" aria-hidden="true" />
                </span>
              </button>
            </li>
          ))}
          {externalMeetings.slice(0, 5).map((meeting) => (
            <li key={meeting.id}>
              <button
                type="button"
                className="workdesk-attention-item"
                data-tone="event"
                onClick={() => setViewingExternal(meeting)}
              >
                <span className="workdesk-attention-item-title">{meeting.title}</span>
                <span className="workdesk-attention-item-meta">
                  <small className="workdesk-calendar-event">
                    {meeting.timeLabel} · {meeting.sourceLabel}
                  </small>
                  <ChevronRight size={14} className="workdesk-attention-arrow" aria-hidden="true" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {mayShowLocalTasks && !next.length && totalTodayMeetings === 0 && (
        <div className="workdesk-attention-empty">
          <CheckCircle2 size={15} aria-hidden="true" />
          <small>没有已逾期、今天到期或需要立即跟进的任务。</small>
        </div>
      )}

      {editingRow && (
        <AttentionTaskModal
          key={taskKey(editingRow) + ':' + (editingRow.meta?.revision ?? 0)}
          row={editingRow}
          roadmap={roadmap}
          roadmapSha={roadmapSha}
          canWrite={canWrite}
          close={() => setEditingTaskKey(null)}
          onOpenInTodo={() =>
            openWorkdeskTodo({
              view: 'tasks',
              ...(editingRow.task.planId
                ? { planId: editingRow.task.planId }
                : { index: editingRow.task.index })
            })
          }
        />
      )}

      {editingEvent && (
        <WorkdeskMeetingForm
          key={editingEvent.id}
          initial={editingEvent}
          date={day}
          close={() => setEditingEvent(null)}
        />
      )}

      {viewingExternal && (
        <ExternalMeetingModal
          meeting={viewingExternal}
          close={() => setViewingExternal(null)}
          onImportLocal={() => {
            const m = viewingExternal;
            const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
            setViewingExternal(null);
            setImportingEvent({
              id: '',
              title: m.title,
              startAt: new Date(m.startMs).toISOString(),
              endAt: new Date(m.endMs).toISOString(),
              timezone: tz,
              location: m.location || undefined,
              state: 'scheduled',
              reminderMinutes: 10,
              revision: 0,
              createdAt: '',
              updatedAt: ''
            });
          }}
        />
      )}

      {importingEvent && (
        <WorkdeskMeetingForm
          key={'import:' + importingEvent.title + importingEvent.startAt}
          initial={importingEvent}
          date={day}
          close={() => setImportingEvent(null)}
        />
      )}
    </section>
  );
}
