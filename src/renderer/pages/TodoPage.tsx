import type {WorkdeskQuestion} from '@shared/types/workdesk';
import {GoalQuestionDetailDialog} from '../components/GoalQuestionDetailDialog';
import {TodoQuestionRow} from '../components/TodoQuestionRow';
import {useWorkdeskRevision} from '../lib/workdesk-task-client';
import {followUpQuestions,workdeskLocalDate} from '../lib/workdesk-tasks';
import {readTodoView,saveTodoView} from '../lib/todo-view';
import { holidayOn, holidaySummary } from '@shared/china-holidays';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Trash2, CalendarClock, Ellipsis, SlidersHorizontal, ChevronDown, Plus } from 'lucide-react';
import { MarkdownDualEditor } from '../components/Markdown';
import { Action, api, HeaderSlot, ipc, notify, useRead, useSpace, useTick } from '../components/ui';
import { WorkdeskInbox } from '../components/WorkdeskInbox';
import { WorkdeskTrash } from '../components/WorkdeskTrash';
import { WorkdeskOutcomeEditor, WorkdeskTaskDetail, type WorkdeskTaskPatch } from '../components/WorkdeskTaskDetails';
import { useWorkdeskRequestIds, useWorkdeskTaskActions, useWorkdeskTaskState } from '../lib/workdesk-task-client';
import { workspaceKey } from '../lib/review-context';
import { WorkdeskCandidateSourceDialog } from '../components/WorkdeskCandidateSource';
import { WorkdeskMeetingForm } from '../components/WorkdeskMeetingForm';
import { TodoPlanPicker, TodoPlanTag, useTodoGoalDirectory } from '../components/TodoPlanPicker';
import { saveMeetingPlanLink, saveTodoPlanLink, todoGoalsPath, type TodoPlanDestination } from '../lib/todo-plan-write';
import { eventPlanLink } from '../lib/goal-task-links';
import { itemKinds, meetingRange, meetingOnDate, type WorkdeskKindFilter } from '../lib/workdesk-events';
import type { WorkdeskTaskMeta, WorkdeskEvent, WorkdeskCandidate } from '@shared/types/workdesk';
import {
  addTask, editTask, editTaskDueDate, groups, setTasksDone, tasks, validDate,
  type RoadmapTask
} from '../lib/roadmap';
import { monthGrid, shiftMonth } from '../lib/todo-calendar';
import {
  filterWorkdeskTaskViews, formatWorkdeskDateTime, workdeskBucketLabels, workdeskBuckets,
  workdeskTaskStateLabel, workdeskTaskViews, workdeskItemKind, type WorkdeskTaskView, type WorkdeskTodoFilter,
  type WorkdeskTodoTarget
} from '../lib/workdesk-tasks';
import '../styles/workdesk-tasks.css';

type Save = (text: string) => Promise<boolean>;
const filters: [WorkdeskTodoFilter, string][] = [
  ['all', '全部'], ['pending', '未完成'], ['today', '今天'], ['upcoming', '未来 7 天'], ['overdue', '已逾期'],
  ['waiting', '等待他人'], ['follow_up', '待跟进'], ['later', '更晚'], ['undated', '无日期'],
  ['done', '已完成']
];
type TodoView = NonNullable<WorkdeskTodoTarget['view']>;
type PlanPicker = {
  source: NonNullable<ReturnType<typeof useTodoGoalDirectory>>;
  vaultPath: string;
  workspace: string;
} & ({ task: RoadmapTask; roadmapSha?: string; event?: never } | { event: WorkdeskEvent; task?: never });
type TodoDraft = { month?: string; date?: string; filter?: WorkdeskTodoFilter; group?: string; title?: string; due?: string; dueTime?: string; timed?: boolean };
const viewByWorkspace = new Map<string, TodoView>();
const draftByWorkspace = new Map<string, TodoDraft>();
const scrollByWorkspace = new Map<string, Map<TodoView, number>>();

function TodoMenu({ label, trigger, children, primary }: {
  label: string; trigger: ReactNode; children: ReactNode; primary?: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  return <details ref={ref} className="todo-menu" onToggle={e => {
    const el = e.currentTarget;
    if (!el.open) return;
    document.querySelectorAll<HTMLDetailsElement>('.todo-menu[open]').forEach(other => {
      if (other !== el) other.open = false;
    });
    el.querySelector('summary')?.focus();
    el.dataset.align = el.getBoundingClientRect().right < 215 ? 'left' : 'right';
  }} onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
  }} onKeyDown={e => {
    if (e.key === 'Escape') {
      e.currentTarget.open = false;
      e.currentTarget.querySelector('summary')?.focus();
    }
  }}>
    <summary aria-label={label} title={label} data-primary={primary}>{trigger}</summary>
    <div className="todo-menu-panel" onClick={e => {
      if ((e.target as HTMLElement).closest('button') && ref.current) ref.current.open = false;
    }}>{children}</div>
  </details>;
}

function TodoRow({ compact, view, text, save, canWrite, disabled, focused, change, onDetails, onTrash, onOutcome, onOpenSource, planTag }: {
  compact:boolean; view: WorkdeskTaskView; text: string; save: Save; canWrite: boolean; disabled: boolean;
  focused: boolean; change: (patch: WorkdeskTaskPatch) => Promise<unknown>; onDetails: () => void;
  onTrash: () => Promise<unknown>; onOutcome: () => Promise<unknown>; onOpenSource: (id: string) => void; planTag?: ReactNode;
}) {
  const item = view.task;
  const [editing, edit] = useState(false);
  const [title, rename] = useState(item.displayName);
  const { index, displayName, dueDate, done } = item;
  async function update() {
    if (!title.trim()) return;
    const suffix = dueDate ? item.name.slice(displayName.length) : '';
    if (await save(editTask(text, index, title.trim() + suffix))) edit(false);
  }
  const meta = view.meta;
  const follow = view.state === 'waiting' ? formatWorkdeskDateTime(meta?.followUpAt) : '';
  const actions = <>        {canWrite && <button type="button" disabled={disabled} onClick={onDetails}>{done ? '任务详情' : '状态与跟进'}</button>}
        {canWrite && done && <Action disabled={disabled} run={onOutcome}>记成果</Action>}
        {canWrite && view.followUpDue && <>
          <Action disabled={disabled} run={() => change({ state: 'in_progress', followUpAt: null, waitingFor: null })}>已跟进</Action>
          <Action disabled={disabled} run={() => change({ followUpAt: new Date(Date.now() + 15 * 60_000).toISOString() })}>15 分钟后</Action>
        </>}
        {meta?.sourceRecordId && <button type="button" onClick={() => onOpenSource(meta.sourceRecordId!)}>查看原文</button>}
        <button type="button" disabled={disabled} onClick={() => { rename(displayName); edit(true); }}>编辑标题</button>
        <Action disabled={disabled} title={canWrite ? '移到回收站' : '删除待办'} run={onTrash}><Trash2 /></Action>
    {compact&&!canWrite&&!done&&<label>截止日期<input type="date" value={dueDate??''} disabled={disabled} onChange={e=>void save(editTaskDueDate(text,index,e.target.value||null))}/></label>}
  </>;
  if(compact&&!editing)return <article className="compact-task" data-todo-index={index} data-workdesk-plan={item.planId} data-focused={focused}>
    <input type="checkbox" aria-label={'切换完成状态 '+displayName} checked={done} disabled={disabled}
      onChange={()=>void change({state:done?'pending':'done'}).catch(()=>{})}/>
    <button type="button" className="compact-title" title={displayName} disabled={disabled}
      onClick={canWrite?onDetails:()=>{rename(displayName);edit(true)}}>{done?<s>{displayName}</s>:displayName}</button>
    <small className="compact-state">{workdeskTaskStateLabel[view.state]}</small>
    {dueDate&&<small className={view.deliveryOverdue?'late':''}>{dueDate.slice(5)} {meta?.dueTime}</small>}
    {canWrite&&<button className="compact-hover" type="button" disabled={disabled} onClick={onDetails}>状态与跟进</button>}
    <TodoMenu label="待办操作" trigger={<Ellipsis/>}>{planTag}{actions}</TodoMenu>
  </article>;
  return (
    <article data-kind={workdeskItemKind(view)} data-todo-index={index} data-workdesk-plan={item.planId} data-focused={focused}
      className="entry todo-item workdesk-task-row" data-dirty={editing && title !== displayName}>
      <div className="workdesk-task-row-main">
        <input type="checkbox" aria-label={'切换完成状态 ' + displayName} checked={done} disabled={disabled}
          onChange={() => { void change({ state: done ? 'pending' : 'done' }).catch(() => {}); }} />
        {editing ? (
          <input autoFocus aria-label="修改标题" value={title} onChange={event => rename(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') void update();
              if (event.key === 'Escape') edit(false);
            }} />
        ) : <span>{done ? <s>{displayName}</s> : displayName}</span>}
      </div>
      <div className="workdesk-task-chips">
        <small className="workdesk-kind-chip" data-kind={workdeskItemKind(view)}>{itemKinds[workdeskItemKind(view)]}</small><small className="workdesk-task-chip">{item.group}</small>
        <small className={view.deliveryOverdue ? 'late workdesk-task-chip' : 'workdesk-task-chip'}>
          {view.deliveryOverdue && '逾期 · '}{dueDate ? '截止 ' + dueDate + (meta?.dueTime ? ' ' + meta.dueTime : '') : '无截止'}
        </small>
        {planTag}
        {view.state !== 'pending' && <small className="workdesk-task-chip">{workdeskTaskStateLabel[view.state]}</small>}
        {view.state === 'waiting' && <small className={view.followUpDue ? 'late workdesk-task-chip' : 'workdesk-task-chip'}>
          {meta?.waitingFor ? '等 ' + meta.waitingFor + ' · ' : ''}{follow ? (view.followUpDue ? '待跟进 ' : '跟进 ') + follow : '暂不提醒'}
        </small>}
      </div>
      {editing ? <div className="workdesk-todo-actions">
        <Action disabled={!title.trim() || disabled} run={update}>保存</Action>
        <button type="button" onClick={() => edit(false)}>取消</button>
      </div> : <div className="workdesk-todo-actions">
        {actions}
      </div>}
      {!canWrite && !done && <div className="workdesk-todo-actions">
        <label>截止日期<input type="date" aria-label={'修改截止日期 ' + displayName} value={dueDate ?? ''} disabled={disabled || editing}
          onChange={event => void save(editTaskDueDate(text, index, event.target.value || null))} /></label>
      </div>}
    </article>
  );
}

function TodoBoard({ text, save, sha, locked, initialDate, focusIndex, focusToken, target, workspace, canWrite, meta, onOpenSource, events, meetingOnly = false }: {
  text: string; save: Save; sha?: string; locked: boolean;
  initialDate?: string; focusIndex?: number; focusToken?: number; target?: WorkdeskTodoTarget;
  workspace: string; canWrite: boolean; meta: WorkdeskTaskMeta[]; events: WorkdeskEvent[] | undefined; meetingOnly?: boolean; onOpenSource: (id: string) => void;
}) {
  const { day, refresh, version, vault, openGoals, storageMode } = useSpace();
  const vaultPath = vault?.vaultPath;
  const linkEnabled = canWrite && !meetingOnly && storageMode === 'local' && !!vaultPath;
  const goalDirectory = useTodoGoalDirectory(workspace, linkEnabled, version);
  const revision=useWorkdeskRevision();
  const questions=useRead(()=>linkEnabled&&api.workdesk.listQuestions?api.workdesk.listQuestions({statuses:['open','waiting']}):Promise.resolve({ok:true as const,data:[] as WorkdeskQuestion[]}),[workspace,revision,version,linkEnabled]);
  const [question,setQuestion]=useState<WorkdeskQuestion>();
  const [questionFilter,setQuestionFilter]=useState<'open'|'waiting'>();
  const goal=goalDirectory?.goals.find(item=>item.id===question?.goalId);
  const plan=goal?.plans?.find(item=>item.id===question?.planId);
  const [planPicker, setPlanPicker] = useState<PlanPicker>();
  const linkScope = useRef({ workspace, vaultPath, linkEnabled });
  linkScope.current = { workspace, vaultPath, linkEnabled };
  const tick = useTick(30_000);
  const request = useWorkdeskRequestIds();
  const command = useWorkdeskTaskActions();
  const validInitial = initialDate && validDate(initialDate) ? initialDate : '';
  const cached = draftByWorkspace.get(workspace);
  const [month, setMonth] = useState(() => validInitial ? validInitial.slice(0, 7) : cached?.month ?? day.slice(0, 7));
  const [date, select] = useState(() => validInitial || cached?.date || '');
  const [filter, setFilter] = useState<WorkdeskTodoFilter>(() => target?.filter ?? (validInitial ? 'date' : 'all'));
  const [kind, setKind] = useState<WorkdeskKindFilter>(meetingOnly || target?.eventId ? 'event' : target?.kind ?? 'all');
  const [allTimed, setAllTimed] = useState(cached?.timed ?? false);
  const timed = kind === 'timed' || (kind === 'all' && canWrite && allTimed);
  const [layout,setLayout]=useState(readTodoView);
  function switchLayout(next:typeof layout){setLayout(next);saveTodoView(next)}
  const [expanded, setExpanded] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const [dueTime, setDueTime] = useState(cached?.dueTime ?? '');
  const [sourceCandidate, setSourceCandidate] = useState<WorkdeskCandidate>();
  const [meeting, setMeeting] = useState<{ initial?: WorkdeskEvent; date?: string } | null>(null);
  const [group, setGroup] = useState(cached?.group ?? '今日待办');
  const [title, setTitle] = useState(cached?.title ?? '');
  const [due, setDue] = useState(() => validInitial || cached?.due || '');
  const [focusing, setFocusing] = useState<WorkdeskTodoTarget>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offer, setOffer] = useState<{ item: RoadmapTask; meta: WorkdeskTaskMeta } | null>(null);
  const [detail, setDetail] = useState<{ item: RoadmapTask; meta?: WorkdeskTaskMeta; sha: string } | null>(null);
  const [outcome, setOutcome] = useState<{ item: RoadmapTask; planId: string; meta?: WorkdeskTaskMeta } | null>(null);
  const active = useRef(false);
  const appliedToken = useRef<number>();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    draftByWorkspace.set(workspace, { month, date, filter, group, title, due, timed: allTimed, dueTime });
  }, [workspace, month, date, filter, group, title, due, allTimed, dueTime]);

  useEffect(() => {
    if (focusToken === undefined || focusToken === appliedToken.current) return;
    appliedToken.current = focusToken;
    setQuestionFilter(undefined);
    if (target) {
      setFocusing(target);
      setKind(meetingOnly || target.eventId ? 'event' : target.kind ?? 'all');
      if (target.filter) setFilter(target.filter);
      else if (target.planId || target.eventId || target.index !== undefined) setFilter('all');
    } else if (initialDate && validDate(initialDate)) {
      setMonth(initialDate.slice(0, 7));
      select(initialDate);
      setDue(initialDate);
      setFilter('date');
      setFocusing(focusIndex !== undefined ? { index: focusIndex } : undefined);
    } else if (focusIndex !== undefined) {
      setFocusing({ index: focusIndex });
      setFilter('all');
    }
  }, [initialDate, focusToken, focusIndex, target, meetingOnly]);

  const items = tasks(text);
  const views = workdeskTaskViews(items, meta, day, tick);
  const typedViews = views.filter(row => kind === 'all' || workdeskItemKind(row) === kind);
  const following=linkEnabled?followUpQuestions(questions??[]):[];
  const forFilter=(value:WorkdeskTodoFilter)=>kind!=='all'?[]:following.filter(q=>{
    const at=q.followUpAt?workdeskLocalDate(new Date(q.followUpAt)):undefined;
    return value==='all'||(value==='today'&&at===day)||(value==='date'&&at===date);
  });
  const shownQuestions=questionFilter?followUpQuestions(following,questionFilter):forFilter(filter);
  const visible = questionFilter?[]:filterWorkdeskTaskViews(typedViews, filter, date);
  function eventsFor(filter: WorkdeskTodoFilter) { return kind === 'task' || kind === 'timed' ? [] : (events ?? []).filter(event =>
    filter === 'all' || (filter === 'date' || filter === 'today') && meetingOnDate(event, filter === 'date' ? date : day)
    || filter === 'upcoming' && event.state === 'scheduled' && Date.parse(event.endAt) > tick && Date.parse(event.startAt) < tick + 7*86400000
    || filter === 'later' && event.state === 'scheduled' && Date.parse(event.startAt) >= tick + 7*86400000
  ).sort((a,b) => Number(a.state === 'cancelled') - Number(b.state === 'cancelled') || a.startAt.localeCompare(b.startAt)); }
  const visibleEvents = questionFilter?[]:eventsFor(filter);
  const todayTasks = filter === 'today' ? typedViews.filter(row => row.task.dueDate === day) : [];
  const doneToday = todayTasks.filter(row => row.task.done).length;
  const focusedIndex = visible.find(({ task }) => focusing?.planId
    ? task.planId === focusing.planId : focusing?.index === task.index)?.task.index;
  useEffect(() => {
    if (focusedIndex !== undefined) root.current?.querySelector('[data-todo-index="' + focusedIndex + '"]')?.scrollIntoView({ block: 'center' });
  }, [focusedIndex, focusToken]);
  useEffect(() => {
    if (focusing?.eventId) Array.from(root.current?.querySelectorAll<HTMLElement>('[data-workdesk-event]') ?? [])
      .find(element => element.dataset.workdeskEvent === focusing.eventId)?.scrollIntoView({ block:'center' });
  }, [focusing?.eventId, events]);
  const options = [...new Set(['今日待办', '本周待办', '本月重点', ...groups(text)])];
  const selectedGroup = options.includes(group) ? group : options[0];
  function chooseDate(value: string) {
    setQuestionFilter(undefined);
    select(value);
    setMonth(value.slice(0, 7));
    setDue(value);
    setFilter('date');
  }
  async function perform<T>(run: () => Promise<T>): Promise<T> {
    if (active.current || locked) throw new Error('正在保存另一项任务，请稍候');
    active.current = true;
    setBusy(true);
    setError('');
    try { return await run(); }
    catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请稍后重试。');
      throw e;
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  async function add() {
    if (!title.trim() || active.current || (canWrite && timed && (!due || !dueTime))) return;
    if (canWrite) {
      const input = { group: selectedGroup, title: title.trim(), dueDate: due || null, ...(timed ? { dueTime, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {}), ...(sha ? { expectedSha256: sha } : {}) };
      await perform(async () => {
        await request('derive:' + JSON.stringify(input), requestId => ipc(api.workdesk.deriveTask({ ...input, requestId })));
        setTitle('');
        setExpanded(false);
        setDueTime('');

        refresh();
        notify('已添加待办');
        if (filter !== 'all' && filter !== 'pending') setFilter('all');
      });
    } else {
      const next = addTask(text, selectedGroup, title, due);
      if (next === text) return notify('未添加，请检查原文中的代码围栏和标题');
      if (await save(next)) {
        setTitle('');
        setExpanded(false);
        if (filterWorkdeskTaskViews(workdeskTaskViews(tasks(next), meta, day, tick), filter, date).length === visible.length) setFilter('all');
      }
    }
  }
  async function change(item: RoadmapTask, taskMeta: WorkdeskTaskMeta | undefined, patch: WorkdeskTaskPatch, expected = sha, showOffer = true) {
    if (!canWrite) {
      if (patch.state === 'done' || patch.state === 'pending') return save(editTask(text, item.index, patch.state === 'done'));
      throw new Error('当前存储模式不支持任务扩展操作');
    }
    return perform(async () => {
      const result = await command.update(item, expected ?? '', taskMeta?.revision, patch);
      if (!item.done && patch.state === 'done' && showOffer) {
        setOffer({ item: { ...item, planId: result.planId, done: true }, meta: result.meta });
      }
      if (patch.state === 'pending' && offer?.meta.planId === result.planId) setOffer(null);
      return result;
    });
  }
  async function remove(item: RoadmapTask, taskMeta?: WorkdeskTaskMeta) {
    if (!confirm(canWrite ? '将任务移到回收站？未发出的提醒会停止。' : '删除此待办？')) return;
    if (!canWrite) return save(editTask(text, item.index, null));
    return perform(async () => {
      await command.trash(item, sha ?? '', taskMeta?.revision);
      notify('任务已移到回收站');
    });
  }
  async function openCandidateSource(targetId: string) {
    if (!api.workdesk?.getSourceCandidate) { notify('当前版本暂不支持自动发现来源'); return; }
    const candidate = await ipc(api.workdesk.getSourceCandidate(targetId));
    if (!candidate || candidate.acceptedId !== targetId) { notify('此事项没有自动发现的来源记录'); return; }
    setDetail(null);
    setSourceCandidate(candidate);
  }
  async function undoOffer() {
    if (!offer) return;
    await perform(async () => {
      const [file, taskMeta] = await Promise.all([
        ipc(api.markdown.readRawFile('Plans/roadmap.md')), ipc(api.workdesk.listTaskMeta())
      ]);
      const matching = tasks(file?.content ?? '').filter(item => item.planId === offer.meta.planId);
      if (matching.length !== 1 || !file?.sha256) throw new Error('原任务已移动或删除，无法安全撤销完成');
      const latest = matching[0];
      if (latest.done) {
        await command.update(latest, file.sha256, taskMeta.find(row => row.planId === latest.planId)?.revision, { state: 'pending' });
      }
      setOffer(null);
      notify('已撤销完成，提醒需要重新确认');
    });
  }
  async function recordOutcome(item: RoadmapTask, taskMeta?: WorkdeskTaskMeta) {
    let planId = item.planId;
    if (!planId) {
      const res = await perform(() => command.update(item, sha ?? '', undefined, {}));
      planId = res.planId;
      taskMeta = res.meta;
    }
    setDetail(null);
    if (offer?.meta.planId === planId) setOffer(null);
    setOutcome({ item, planId, meta: taskMeta });
  }
  async function batch(done: boolean) {
    const changed = visible.filter(({ task }) => task.done !== done);
    if (!canWrite) {
      await save(setTasksDone(text, changed.map(({ task }) => task.index), done));
      return;
    }
    await perform(async () => {
      let current = sha ?? '';
      let saved = 0;
      try {
        for (const { task, meta: rowMeta } of changed) {
          const result = await command.update(task, current, rowMeta?.revision, { state: done ? 'done' : 'pending' });
          current = result.sha256;
          saved++;
        }
      } catch (e) {
        if (saved) notify('已保存 ' + saved + ' 项，其余任务未改动；请刷新后重试。');
        throw e;
      }
      if (saved) notify('已更新 ' + saved + ' 项待办');
    });
  }
  function savePlan(picker: PlanPicker, destination: TodoPlanDestination) {
    return perform(async () => {
      if (!picker.source.snapshot) throw new Error('还没有目标或计划可关联。');
      const assertScope = async () => {
        const current = linkScope.current;
        if (!current.linkEnabled || current.workspace !== picker.workspace || current.vaultPath !== picker.vaultPath) {
          throw new Error('知识库已切换，未保存关联。');
        }
        const [status, taskStatus] = await Promise.all([
          ipc(api.markdown.getVaultStatus()), ipc(api.workdesk.status())
        ]);
        if (!status.exists || status.vaultPath !== picker.vaultPath ||
            (status.storageMode && status.storageMode !== 'local') || !taskStatus.canWriteTasks) {
          throw new Error('知识库已切换，未保存关联。');
        }
      };
      const payload = { goalSnapshot: picker.source.snapshot, destination, vaultPath: picker.vaultPath };
      const ports = {
        assertScope,
        read: (path: string) => ipc(api.markdown.readRawFile(path)),
        save: (content: string, expectedSha256: string, expectedVaultPath: string) =>
          ipc(api.markdown.saveRawFile(todoGoalsPath, content, expectedSha256, { expectedVaultPath }))
      };
      if (picker.event) {
        await saveMeetingPlanLink({ ...payload, event: picker.event }, {
          ...ports, readEvents: () => ipc(api.workdesk.listEvents())
        });
      } else {
        await saveTodoPlanLink({ ...payload, task: picker.task, roadmapSha: picker.roadmapSha }, {
          ...ports,
          identify: async (index, expectedSha256, expectedVaultPath) => {
            const input = { index, expectedSha256, expectedVaultPath };
            const result = await request('identify:' + JSON.stringify(input),
              requestId => ipc(api.workdesk.updateTask({ ...input, requestId })));
            refresh();
            return result.planId;
          }
        });
      }
      refresh();
      notify(destination ? '已保存计划关联' : '已解除计划关联');
    });
  }
  const disabled = locked || busy;
  const common = new Set(['all','pending','today','upcoming','overdue']);
  const available = kind === 'event' ? filters.filter(([v]) => ['all','today','upcoming','later'].includes(v)) : filters;
  function filterButton([value, label]: typeof filters[number]) {
    const count = filterWorkdeskTaskViews(typedViews, value).length + eventsFor(value).length+forFilter(value).length;
    return <button type="button" key={value} aria-pressed={!questionFilter&&value === filter}
      data-overdue={value === 'overdue' && count > 0}
      onClick={() => { setQuestionFilter(undefined);setFilter(value); setFocusing(undefined); }}>{label} <b>{count}</b></button>;
  }
  function renderRow(view: WorkdeskTaskView) {
    const { task, meta: rowMeta } = view;
    return <TodoRow compact={layout.compact} key={task.planId ?? task.index} view={view} text={text} save={save} canWrite={canWrite} disabled={disabled}
      focused={task.index === focusedIndex} change={patch => change(task, rowMeta, patch)}
      onDetails={() => setDetail({ item: task, meta: rowMeta, sha: sha ?? '' })}
      onTrash={() => remove(task, rowMeta)} onOutcome={() => recordOutcome(task, rowMeta)} onOpenSource={onOpenSource}
      planTag={linkEnabled && vaultPath && goalDirectory &&
        <TodoPlanTag taskId={task.planId} taskTitle={task.displayName} goals={goalDirectory.goals} disabled={disabled}
          open={() => setPlanPicker({ task, roadmapSha: sha, source: goalDirectory, vaultPath, workspace })} />} />;
  }
  return (
    <div className="stack" data-dirty={!!title.trim()} ref={root}>
      <div className="row todo-filters">
        {available.filter(([value]) => common.has(value) || value === filter).map(filterButton)}
        {linkEnabled&&(['open','waiting'] as const).map(status=><button key={status} type="button" aria-pressed={questionFilter===status} onClick={()=>{setQuestionFilter(status);setKind('all');setFilter('all');setFocusing(undefined)}}>
          {status==='open'?'待确认':'等待回复'} <b>{followUpQuestions(following,status).length}</b>
        </button>)}
        <TodoMenu label="更多筛选" trigger={<><SlidersHorizontal />更多筛选</>}>
          {available.filter(([value]) => !common.has(value)).map(filterButton)}
          <button type="button" onClick={() => { setQuestionFilter(undefined);setKind(meetingOnly ? 'event' : 'all'); setFilter('all'); setFocusing(undefined); }}>重置筛选</button>
        </TodoMenu>
        {filter === 'date' && (
          <>
            <b>
              正在查看 {date} {holidayOn(date)?.label} · {visible.length + visibleEvents.length + shownQuestions.length}
            </b>
            <button type="button" onClick={() => setFilter('all')}>
              返回全部
            </button>
          </>
        )}
      </div>
      <div className="todo-layout" style={layout.calendar?undefined:{gridTemplateColumns:'minmax(0,1fr)'}}>
        <section style={layout.calendar?undefined:{display:'none'}}>
          <div className="row">
            <h2 className="grow">{month}{kind !== 'all' && <small> · {itemKinds[kind]}</small>}</h2>
            <button type="button" aria-label="上月" onClick={() => setMonth(shiftMonth(month, -1))}>
              <ChevronLeft />
            </button>
            <button type="button" onClick={() => chooseDate(day)}>
              今天
            </button>
            <button type="button" aria-label="下月" onClick={() => setMonth(shiftMonth(month, 1))}>
              <ChevronRight />
            </button>
          </div>
          {holidaySummary(month) && <small className="holiday-summary">{holidaySummary(month)}</small>}
          <div className="todo-grid">
            {Array.from('一二三四五六日', (d) => (
              <small key={d}>{d}</small>
            ))}
            {monthGrid(month, day, typedViews.map(view => view.task)).map((cell) => {
              const meetingCount = kind === 'task' || kind === 'timed' ? 0 : (events ?? []).filter(event => meetingOnDate(event, cell.date)).length;
              const rows = typedViews.filter(row => row.task.dueDate === cell.date);
              const timedOverdue = rows.filter(row => row.deliveryOverdue).length;
              const timedCount = rows.filter(row => workdeskItemKind(row) === 'timed').length;
              const counts = { task: rows.length - timedCount, timed: timedCount, event: meetingCount };
              const holiday = holidayOn(cell.date);
              const hint =
                cell.date + (holiday ? ' ' + holiday.label : '') +
                ' 共 ' +
                cell.total +
                ' 项待办，未完成 ' +
                cell.pending +
                '，逾期 ' +
                timedOverdue +
                '，完成 ' +
                cell.done + '，普通待办 ' + counts.task + '，限时待办 ' + timedCount + '，会议 ' + meetingCount;
              return (
                <button
                  type="button"
                  key={cell.date}
                  title={hint}
                  aria-label={hint}
                  aria-current={cell.isToday ? 'date' : undefined}
                  aria-pressed={filter === 'date' && date === cell.date}
                  data-outside={!cell.inMonth}
                  onClick={() => chooseDate(cell.date)}
                >
                  <span className="todo-day-number">{Number(cell.date.slice(-2))}
                    {holiday && <b aria-hidden="true" data-holiday={holiday.mark}>{holiday.mark}</b>}
                  </span>
                  <span className="kind-marks" aria-hidden="true">
                    {(['task','timed','event'] as const).map(k => counts[k] > 0 &&
                      <i key={k} data-kind={k} />)}
                  </span>
                  <span className="day-status" aria-hidden="true">
                    {cell.pending > 0 && <b className={timedOverdue ? 'late' : 'open'}>{timedOverdue ? '!' : '•'}{cell.pending}</b>}
                    {cell.done > 0 && <b>✓{cell.done}</b>}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="row todo-legend">
            {(['task','timed','event'] as const).map(k => (kind === 'all' || kind === k) &&
              <span key={k} data-kind={k}><i />{itemKinds[k]}</span>)}
            {kind !== 'event' && <><span className="open">• 未完成</span><span className="late">! 含逾期</span><span>✓ 已完成</span></>}
          </div>
        </section>
        <section>
          <div className="row todo-list-heading">
            <h2 className="grow">事项清单 · {visible.length + visibleEvents.length + shownQuestions.length}</h2>
            <div role="group" className="row compact-switch" aria-label="清单视图">
              {[true,false].map(compact=><button type="button" key={String(compact)} aria-pressed={layout.compact===compact} onClick={()=>switchLayout({...layout,compact})}>{compact?'≡ 列表':'▦ 卡片'}</button>)}
            </div>
            <button type="button" onClick={()=>switchLayout({...layout,calendar:!layout.calendar})}>{layout.calendar?'隐藏日历':'显示日历'}</button>
            <TodoMenu primary label="新建事项" trigger={<><Plus />新建<ChevronDown /></>}>
              {(['task','timed','event'] as const).map(k => (!meetingOnly || k === 'event') &&
                <button type="button" key={k} disabled={disabled || (k === 'event' ? events === undefined : k === 'timed' && !canWrite)}
                  onClick={() => {
                    setQuestionFilter(undefined);
                    if (k === 'event') return setMeeting({ date: date || day });
                    if (kind !== 'all' && kind !== k) setKind(k);
                    setAllTimed(k === 'timed');
                    setExpanded(true);
                    requestAnimationFrame(() => titleInput.current?.focus());
                  }}>新建{itemKinds[k]}</button>)}
            </TodoMenu>
            {kind !== 'event' && <TodoMenu label="批量操作" trigger={<Ellipsis />}>
            <button
              type="button"
              disabled={disabled || !visible.some(({ task }) => !task.done)}
              onClick={() => void batch(true).catch(() => {})}
            >
              待办全部标为完成
            </button>
            <button
              type="button"
              disabled={disabled || !visible.some(({ task }) => task.done)}
              onClick={() => void batch(false).catch(() => {})}
            >
              待办全部取消勾选
            </button>
            </TodoMenu>}
          </div>
          <div role="group" aria-label="事项类型" className="row workdesk-kind-filters">
        {(meetingOnly ? ['event'] as const : ['all','task','timed','event'] as const).map(value => <button key={value} type="button" aria-pressed={kind === value}
          onClick={() => {
            setQuestionFilter(undefined);
            setKind(value);
            if (value === 'event' && !['all','date','today','upcoming','later'].includes(filter)) setFilter('all');
            setFocusing(undefined);
          }}
          data-kind={value}>{value === 'all' ? '全部' : itemKinds[value]}</button>)}
      </div>
          {(kind === 'all' || kind === 'event') && events === undefined && <small>会议数据尚未读取，不能确认会议列表。</small>}
          {!canWrite && (kind === 'all' || kind === 'timed') && <small>当前存储模式不支持新增限时待办。</small>}
          {!questionFilter&&kind !== 'event' && <>
          {(canWrite || !timed) && <>
          <div className="todo-quick">
          <div className="row">
            <input
              className="grow"
              ref={titleInput}
              aria-label="新待办名称"

              placeholder={timed ? '添加限时待办' : '添加普通待办'}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void add().catch(() => {});
              }}
            />
            <button type="button" aria-label="日期与分组" aria-expanded={expanded||timed} onClick={()=>setExpanded(!expanded)}><SlidersHorizontal/></button>
            {!expanded && !title && !timed && due && <small>{due === day ? '今天' : due}</small>}
            <button
              type="button"
              className="primary"
              disabled={!title.trim() || disabled || (canWrite && timed && (!due || !dueTime))}
              onClick={() => void add().catch(() => {})}
            >
              新增
            </button>
          </div>
          {(expanded || timed) && <>
          <div className="row">
            {kind === 'all' && canWrite && <select aria-label="新待办类型" value={timed ? 'timed' : 'task'}
              onChange={e => setAllTimed(e.target.value === 'timed')}>
              <option value="task">普通待办</option><option value="timed">限时待办</option>
            </select>}
            <select
              aria-label="分组"
              value={selectedGroup}
              onChange={(e) => setGroup(e.target.value)}
            >
              {options.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <input
              type="date"
              aria-label="新待办截止日期"
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
            {canWrite && timed && <input type="time" step={1} aria-label="新待办截止时间" required value={dueTime} disabled={!due} onChange={e => setDueTime(e.target.value)} />}
          </div>
          </>}
          </div>
          </>}
          </>}
          {todayTasks.length > 0 && <div className="row todo-progress">
            今日到期待办 <progress aria-label="今日到期待办完成进度" value={doneToday} max={todayTasks.length} />
            {doneToday} / {todayTasks.length}
          </div>}
          {error && <div className="notice warn row" role="alert">
            <span className="grow">{error}</span><button type="button" onClick={() => { setError(''); refresh(); }}>刷新任务</button>
          </div>}
          {offer && <div className="notice row" role="status">
            <span className="grow">已完成：{offer.item.displayName}</span>
            <Action disabled={disabled} run={() => recordOutcome(offer.item, offer.meta)}>记录成果</Action>
            <Action disabled={disabled} run={undoOffer}>撤销完成</Action>
            <button type="button" aria-label="完成，不记录成果" onClick={() => setOffer(null)}>跳过记录</button>
          </div>}
          {focusing?.planId && focusedIndex === undefined && <small>原任务不在当前列表或知识库，未按标题匹配其他任务。</small>}
          {shownQuestions.length>0&&<div><h3 className="workdesk-task-section-heading">问题跟进 · {shownQuestions.length}</h3>
            {shownQuestions.map(item=><TodoQuestionRow key={item.id} question={item} open={()=>setQuestion(item)}/>)}
          </div>}
          {!shownQuestions.length&&!visible.length && !visibleEvents.length && <small>当前筛选下没有事项</small>}
          {!!visibleEvents.length && <div><h3 className="workdesk-task-section-heading">会议 · {visibleEvents.length}</h3>
          {visibleEvents.map(event => {
            const isExternal = event.id.startsWith('ext:');
            const meetingCard=<article key={event.id} data-kind="event" data-workdesk-event={event.id} data-focused={focusing?.eventId === event.id} className="entry workdesk-task-row">
            <div className="workdesk-meeting-title"><CalendarClock size={18} aria-hidden="true" /><span>{event.title}</span></div>
            <div className="workdesk-task-chips"><small className="workdesk-kind-chip" data-kind="event">会议</small>
              {isExternal && <small className="workdesk-task-chip">{event.id.startsWith('ext:feishu:') ? '飞书日历' : 'ICS 日历'}</small>}
              <small>{meetingRange(event)} · {event.timezone}</small>
              <small>{event.state === 'cancelled' ? '已取消' : Date.parse(event.endAt) <= tick ? '已结束' : Date.parse(event.startAt) <= tick ? '进行中' : '未开始'}</small>
              {event.reminderMinutes !== null && event.state !== 'cancelled' && <small>{event.reminderMinutes === 0 ? '开始时提醒' : '提前 ' + event.reminderMinutes + ' 分钟提醒'}</small>}
              {!isExternal && linkEnabled && vaultPath && goalDirectory &&
                (event.state === 'scheduled' || eventPlanLink(goalDirectory.goals, event.id)) &&
                <TodoPlanTag eventId={event.id} taskTitle={event.title} goals={goalDirectory.goals} disabled={disabled}
                  open={() => setPlanPicker({ event, source: goalDirectory, vaultPath, workspace })} />}
            </div>
            {event.location && <span className="workdesk-meeting-info">地点：{event.location}</span>}
            <div className="workdesk-todo-actions">
              {!isExternal && (event.sourceRecordId
                ? <button type="button" onClick={() => onOpenSource(event.sourceRecordId!)}>查看原文</button>
                : <Action disabled={disabled} run={() => openCandidateSource(event.id)}>查看来源</Action>)}
              {event.link && /^https?:\/\//i.test(event.link) && <Action run={() => ipc(api.system.openExternal(event.link!))}>打开会议链接</Action>}
              {isExternal && <button type="button" disabled={disabled} onClick={() => setMeeting({ initial: { ...event, id: '', reminderMinutes: 10 } })}>转为本地会议（可设提醒）</button>}
              {!isExternal && event.state === 'scheduled' && <><button type="button" disabled={disabled} onClick={() => setMeeting({initial: event})}>编辑会议</button>
                <Action disabled={disabled} run={async () => {
                  if (!confirm('取消该会议并停止提醒？')) return;
                  await perform(async () => {
                    await request('cancel-event:' + event.id + ':' + event.revision, requestId => ipc(api.workdesk.cancelEvent({id:event.id,revision:event.revision,requestId})));
                    refresh(); notify('会议已取消');
                  });
                }}>取消会议</Action></>}
            </div>
          </article>;
            return layout.compact?<details key={event.id} className="compact-meeting" data-workdesk-event={event.id}>
              <summary><span>◇</span><span className="compact-title" title={event.title}>{event.title}</span><small>{meetingRange(event)}</small></summary>
              {meetingCard}</details>:meetingCard;})}</div>}
          {(filter === 'pending' || filter === 'all') ? workdeskBuckets.map(bucket => {
            const groupRows = visible.filter(({ bucket: rowBucket }) => rowBucket === bucket);
            return groupRows.length ? <div key={bucket}><h3 className="workdesk-task-section-heading">{workdeskBucketLabels[bucket]} · {groupRows.length}</h3>
              {groupRows.map(renderRow)}</div> : null;
          }) : visible.map(renderRow)}
        </section>
      </div>
      {question&&linkEnabled&&<GoalQuestionDetailDialog initial={question} plan={question} breadcrumb={(goal?.title??'原目标不可用')+' / '+(plan?.title??'原计划不可用')} close={()=>setQuestion(undefined)}/>}
      {planPicker?.workspace === workspace && planPicker.vaultPath === vaultPath && linkEnabled &&
        <TodoPlanPicker taskId={planPicker.task?.planId} eventId={planPicker.event?.id}
          canAssociate={!planPicker.event || planPicker.event.state === 'scheduled'}
          title={planPicker.event?.title ?? planPicker.task?.displayName ?? ''} goals={planPicker.source.goals}
          close={() => setPlanPicker(undefined)} save={destination => savePlan(planPicker, destination)}
          openGoals={openGoals ? () => openGoals() : undefined} />}
      {meeting && <WorkdeskMeetingForm {...meeting} close={() => setMeeting(null)} onSaved={() => {setFilter('all');setFocusing(undefined);}} />}
      {detail && <WorkdeskTaskDetail item={detail.item} meta={detail.meta} close={() => setDetail(null)}
        save={patch => change(detail.item, detail.meta, patch, detail.sha, false)}
        onOpenSource={id => { setDetail(null); onOpenSource(id); }}
        onCandidateSource={detail.item.planId ? () => openCandidateSource(detail.item.planId!) : undefined}
        onOutcome={() => { void recordOutcome(detail.item, detail.meta).catch(() => {}); }} />}
      {sourceCandidate && <WorkdeskCandidateSourceDialog candidate={sourceCandidate} close={() => setSourceCandidate(undefined)} />}
      {outcome && <WorkdeskOutcomeEditor {...outcome} close={() => setOutcome(null)} />}
    </div>
  );
}

export default function TodoPage({ initialDate, focusIndex, focusToken, target, remoteTasks }: {
  initialDate?: string; focusIndex?: number; focusToken?: number; target?: WorkdeskTodoTarget; remoteTasks?: ReactNode;
} = {}) {
  const { day, vault, settings, storageMode, choose, version, refresh } = useSpace();
  // localStorage is not used: drafts and navigation preferences live only for this window.
  const key = settings?.['vault.config'] ? workspaceKey(vault.vaultPath ?? null, settings['vault.config']) : JSON.stringify([vault.vaultPath, storageMode]);
  const [view, setView] = useState<TodoView>(() => target?.view ?? (focusToken !== undefined ? 'tasks' : viewByWorkspace.get(key) ?? 'tasks'));
  const [record, setRecord] = useState(target?.recordId);
  const [derived, setDerived] = useState<{ target: WorkdeskTodoTarget; token: number }>();
  const [changed, bump] = useState(0);
  const token = useRef(0);
  const { status, meta, revision } = useWorkdeskTaskState();
  const localEvents = useRead(() => api.workdesk?.listEvents ? api.workdesk.listEvents() : Promise.resolve({ ok: true as const, data: [] as WorkdeskEvent[] }), [key, version, revision, changed]);
  const snapshots = useRead(() => api.collectors?.getSnapshots ? api.collectors.getSnapshots(day) : Promise.resolve({ ok: true as const, data: [] }), [day, key, version, revision, changed]);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  const localKeys = new Set((localEvents ?? []).map(e => `${e.title.trim().toLowerCase()}|${meetingRange(e).slice(0, 16)}`));
  const externalEvents: WorkdeskEvent[] = (snapshots ?? [])
    .filter(snap => snap.collectorId === 'feishu' || snap.collectorId === 'ics')
    .flatMap(snap => snap.items)
    .filter(item => item.category === 'meeting' && !!item.timestamp && Number.isFinite(Date.parse(item.timestamp)))
    .map(item => {
      const startMs = Date.parse(item.timestamp!);
      const durationMin = Number(item.metrics?.durationMin ?? 0);
      const endMs = durationMin > 0 ? startMs + durationMin * 60_000 : startMs + 3_600_000;
      const linkMatch = item.summary?.match(/https?:\/\/[^\s|）)]+/i);
      return {
        id: `ext:${item.source}:${item.id}`,
        title: item.title || '（无标题日程）',
        startAt: new Date(startMs).toISOString(),
        endAt: new Date(endMs).toISOString(),
        timezone: tz,
        location: item.projectOrContext || undefined,
        link: linkMatch?.[0],
        reminderMinutes: null,
        state: 'scheduled' as const,
        revision: 0,
        createdAt: item.timestamp!,
        updatedAt: item.timestamp!
      };
    })
    .filter(e => !localKeys.has(`${e.title.trim().toLowerCase()}|${meetingRange(e).slice(0, 16)}`));
  const events = localEvents || externalEvents.length ? [...(localEvents ?? []), ...externalEvents] : localEvents;
  const inboxCount = useRead(() => api.workdesk?.listRecords({ state: 'inbox', limit: 100 }) ??
    Promise.resolve({ ok: true as const, data: [] }), [key, version, revision, changed]);
  useEffect(() => {
    if (focusToken === undefined) return;
    setDerived(undefined);
    setView(target?.view ?? 'tasks');
    setRecord(target?.recordId);
  }, [focusToken, target]);
  useEffect(() => { viewByWorkspace.set(key, view); }, [key, view]);
  function selectView(next: TodoView) {
    const scroller = document.querySelector('main');
    let scroll = scrollByWorkspace.get(key);
    if (!scroll) scrollByWorkspace.set(key, scroll = new Map());
    if (scroller) scroll.set(view, scroller.scrollTop);
    setView(next);
    requestAnimationFrame(() => scroller?.scrollTo(0, scroll.get(next) ?? 0));
  }
  function onChanged() { bump(n => n + 1); refresh(); }
  function openTask(planId: string) {
    if (storageMode === 'feishu') {
      notify('此任务保存在原本地知识库，请切回该知识库查看。');
      return;
    }
    setDerived({ target: { planId }, token: --token.current });
    selectView('tasks');
  }
  function openSource(id: string) {
    setRecord(id);
    selectView('all');
  }
  const canWrite = status?.canWriteTasks === true;
  const todoTarget = derived?.target ?? target;
  const todoFocusToken = derived?.token ?? focusToken;
  const [roadmapMenu, setRoadmapMenu] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    function closeMenus(e: PointerEvent) {
      document.querySelectorAll<HTMLDetailsElement>('.todo-menu[open]').forEach(menu => {
        if (!menu.contains(e.target as Node)) menu.open = false;
      });
    }
    document.addEventListener('pointerdown', closeMenus);
    return () => document.removeEventListener('pointerdown', closeMenus);
  }, []);
  const nav = [
    ['inbox', '收集箱' + (inboxCount?.length ? ' · ' + inboxCount.length + (inboxCount.length === 100 ? '+' : '') : '')],
    ['tasks', '待办与跟进'],
    ['all', '全部记录']
  ] as const;
  const inbox = (mode: 'inbox' | 'all') => <WorkdeskInbox view={mode}
    focusRecordId={mode === 'all' ? record : undefined} onDerived={onChanged} onOpenTask={openTask} onChanged={onChanged} />;
  // Keep the task editor mounted while switching tabs, including unfinished add/rename drafts.
  return <div className="stack">
    <HeaderSlot>
      <div className="tabs todo-mode-tabs header-tabs" role="group" aria-label="待办事项视图">
        {nav.map(([id, label]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => selectView(id)}>{label}</button>)}
      </div>
      <TodoMenu label="更多操作" trigger={<Ellipsis />}><div ref={setRoadmapMenu} /><button type="button" aria-pressed={view === 'trash'} onClick={event => {
        event.currentTarget.closest('details')?.removeAttribute('open'); selectView('trash');
      }}>回收站</button></TodoMenu>
    </HeaderSlot>
    <div className="workdesk-tab-panel" hidden={view !== 'tasks'}>
      {(remoteTasks || !vault.exists) ? <>{remoteTasks ?? <section>
        连接本地知识库后可管理 Plans/roadmap.md；原始记录仍可离线保存在收集箱。
        <Action run={choose}>选择知识库</Action>
      </section>}
      <TodoBoard text="" save={async () => false} locked={false} initialDate={initialDate} focusToken={todoFocusToken}
        target={todoTarget} workspace={key + ':meetings'} canWrite={false} meta={[]} events={events} onOpenSource={openSource} meetingOnly />
      </> : <>
        {status && !canWrite && <p className="notice">当前知识库使用同步或远端存储，保留现有待办管理；本地跟进、回收、成果与计划关联暂不可用。</p>}
        <MarkdownDualEditor kind="roadmap" roadmapMenu={roadmapMenu} confirmedTasksOnly renderTasks={(text, save, locked, sha) => (
          <TodoBoard text={text} save={save} locked={locked || !status} sha={sha} initialDate={initialDate} focusIndex={focusIndex}
            focusToken={todoFocusToken} target={todoTarget} workspace={key} canWrite={canWrite} meta={meta} events={events} onOpenSource={openSource} />
        )} />
      </>}
    </div>
    <div className="workdesk-tab-panel" hidden={view !== 'inbox'}>{inbox('inbox')}</div>
    <div className="workdesk-tab-panel" hidden={view !== 'all'}>{inbox('all')}</div>
    {view === 'trash' && <WorkdeskTrash canWriteTasks={canWrite} onChanged={onChanged} />}
  </div>;
}
