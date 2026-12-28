import { ArrowUpRight, CalendarClock, Clock3, Inbox, ListTodo, TriangleAlert } from 'lucide-react';
import { meetingOnDate, meetingRange } from '../lib/workdesk-events';
import type { WorkdeskEvent } from '@shared/types/workdesk';
import { tasks } from '../lib/roadmap';
import { filterWorkdeskTaskViews, workdeskTaskViews, type WorkdeskTodoFilter } from '../lib/workdesk-tasks';
import { useWorkdeskTaskState } from '../lib/workdesk-task-client';
import { api, useRead, useSpace } from './ui';
import '../styles/workdesk-tasks.css';

export function WorkdeskAttention({ roadmap, now }: { roadmap: string; now: number }) {
  const { day, vault, storageMode, version, openWorkdeskTodo, openMemo } = useSpace();
  const { meta, revision } = useWorkdeskTaskState();
  const records = useRead(() => api.workdesk?.listRecords({ state: 'inbox', limit: 100 }) ??
    Promise.resolve({ ok: true as const, data: [] }), [vault.vaultPath, storageMode, revision, version]);
  const events = useRead(() => api.workdesk?.listEvents ? api.workdesk.listEvents() : Promise.resolve({ ok:true as const, data: [] as WorkdeskEvent[] }), [vault.vaultPath, storageMode, revision, version]);
  const todayEvents = events?.filter(event => meetingOnDate(event, day)).sort((a,b) => a.startAt.localeCompare(b.startAt));
  if (!openWorkdeskTodo) return null;
  const rows = workdeskTaskViews(tasks(roadmap), meta, day, now);
  const metrics = [
    ['overdue', '逾期', TriangleAlert],
    ['today', '今天', ListTodo],
    ['follow_up', '待跟进', Clock3]
  ] as const;
  const next = rows.filter(row => row.bucket === 'overdue' || row.bucket === 'today' || row.followUpDue).slice(0, 3);
  const mayShowLocalTasks = storageMode !== 'feishu' && vault.exists;
  function go(filter: WorkdeskTodoFilter) { openWorkdeskTodo?.({ view: 'tasks', filter }); }
  return <section className="workdesk-attention" aria-label="今日需要关注">
    <div className="row"><h2 className="grow">今日需要关注</h2>
      {openMemo && <button type="button" onClick={openMemo}>＋ 快速记录</button>}
    </div>
    <div className="workdesk-attention-counts">
      {mayShowLocalTasks && metrics.map(([filter, label, Icon]) => <button type="button" key={filter} onClick={() => go(filter)}>
        <Icon size={16} aria-hidden="true" /> {label} <b>{filterWorkdeskTaskViews(rows, filter).length}</b>
      </button>)}
      {todayEvents && <button type="button" onClick={() => openWorkdeskTodo({view:'tasks',kind:'event',filter:'today'})}>
        <CalendarClock size={16} aria-hidden="true" /> 今日会议 <b>{todayEvents.length}</b>
      </button>}
      {!!records?.length && <button type="button" onClick={() => openWorkdeskTodo({ view: 'inbox' })}>
        <Inbox size={16} aria-hidden="true" /> 待整理 <b>{records.length}{records.length === 100 ? '+' : ''}</b>
      </button>}
    </div>
    {!!next.length && <ul className="workdesk-attention-list">
      {next.map(row => {
        const { task } = row;
        return <li key={task.planId ?? task.index}><button type="button" onClick={() =>
          openWorkdeskTodo({ view: 'tasks', ...(task.planId ? { planId: task.planId } : { index: task.index }) })}>
          <span>{task.displayName}</span><small className={row.deliveryOverdue ? 'late' : ''}>
            {row.deliveryOverdue ? '逾期 · ' : row.followUpDue ? '待跟进 · ' : ''}{row.actionLabel}
          </small>
        </button></li>;
      })}
    </ul>}
    {!!todayEvents?.length && <ul className="workdesk-attention-list">
      {todayEvents.slice(0, 3).map(event => <li key={event.id}><button type="button" onClick={() => openWorkdeskTodo({view:'tasks',kind:'event',eventId:event.id})}>
        <span>{event.title}</span><small className="workdesk-calendar-event">{meetingRange(event)} · 会议</small>
      </button></li>)}
    </ul>}
    {mayShowLocalTasks && !next.length && <small>没有已逾期、今天到期或需要立即跟进的任务。</small>}
    {mayShowLocalTasks && <div><button type="button" onClick={() => go('pending')}>查看全部待办 <ArrowUpRight /></button></div>}
  </section>;
}
