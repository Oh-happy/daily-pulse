import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ClipboardCheck, Target, Trash2 } from 'lucide-react';
import type { WorkdeskOutcome, WorkdeskSaveOutcomeInput, WorkdeskVisibility } from '@shared/types/workdesk';
import { parseGoalsMarkdown } from '../lib/goals';
import { taskPlanLink } from '../lib/goal-task-links';
import { tasks } from '../lib/roadmap';
import { useWorkdeskRequestIds, useWorkdeskRevision } from '../lib/workdesk-task-client';
import { workdeskLocalDate } from '../lib/workdesk-tasks';
import { DetailDialog } from './DetailDialog';
import { Action, api, ipc, notify, useRead, useSpace } from './ui';
import '../styles/workdesk-tasks.css';
import '../styles/workdesk-outcomes.css';

const visibilityLabels: Record<WorkdeskVisibility, string> = {
  local: '仅本地',
  personal: '可用于个人复盘',
  work: '可用于个人复盘和工作汇报'
};
const detailFields = [
  ['background', '背景'], ['difficulty', '难点'], ['approach', '方案'],
  ['artifact', '沉淀'], ['evidence', '证据']
] as const;
const PAGE_SIZE = 40;

export interface WorkdeskOutcomeDraft {
  title?: string;
  contribution?: string;
  result?: string;
  date?: string;
  occurredAt?: string | null;
  planId?: string;
  taskTitle?: string;
}

function outcomeDate(value?: string | null): string {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isFinite(+date) ? workdeskLocalDate(date) : '';
}

function isoDate(value: string) {
  const dt = new Date(value + 'T12:00:00');
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(+dt) && workdeskLocalDate(dt) === value;
}

function outcomeScope(space: ReturnType<typeof useSpace>): string {
  const config = space?.settings?.['vault.config'];
  const base = config?.feishuBase;
  return JSON.stringify([space?.storageMode, space?.vault?.vaultPath, config?.gitSync?.enabled ?? false,
    base?.bitableAppToken, base?.plansTableId, base?.wikiSpaceId, base?.folderToken]);
}

function currentGoalLink(initial?: WorkdeskOutcome) {
  return initial ? { goalId: initial.goalId ?? '', linkedPlanId: initial.linkedPlanId ?? '' } : undefined;
}

export function WorkdeskOutcomeForm({ draft, initial, close, onSaved }: {
  draft?: WorkdeskOutcomeDraft;
  initial?: WorkdeskOutcome;
  close: () => void;
  onSaved?: (saved: WorkdeskOutcome) => void;
}) {
  const space = useSpace();
  const scope = outcomeScope(space);
  const openedIn = useRef(scope);
  useEffect(() => { if (scope !== openedIn.current) close(); }, [scope, close]);
  if (scope !== openedIn.current) return null;
  return <OutcomeForm key={scope + ':' + (initial?.id ?? 'new') + ':' + (initial?.revision ?? 0)}
    draft={draft} initial={initial} close={close} onSaved={onSaved} />;
}

function OutcomeForm({ draft, initial, close, onSaved }: {
  draft?: WorkdeskOutcomeDraft;
  initial?: WorkdeskOutcome;
  close: () => void;
  onSaved?: (saved: WorkdeskOutcome) => void;
}) {
  const { refresh, vault, storageMode, version } = useSpace();
  const submitRequest = useWorkdeskRequestIds();
  const status = useRead(() => api.workdesk.status(), []);
  const goalsFile = useRead(() => vault.exists && storageMode !== 'feishu'
    ? api.markdown.readRawFile('Plans/goals.md') : Promise.resolve({ ok: true as const, data: null }),
  [vault.exists, vault.vaultPath, storageMode, version]);
  const roadmapFile = useRead(() => status?.canWriteTasks
    ? api.markdown.readRawFile('Plans/roadmap.md') : Promise.resolve({ ok: true as const, data: null }),
  [status?.canWriteTasks, version]);
  const goals = useMemo(() => parseGoalsMarkdown(goalsFile?.content ?? ''), [goalsFile]);
  const completed = useMemo(() => {
    const all = tasks(roadmapFile?.content ?? '');
    const counts = new Map<string, number>();
    for (const task of all) if (task.planId) counts.set(task.planId, (counts.get(task.planId) ?? 0) + 1);
    return all.filter(task => !!task.planId && task.done && counts.get(task.planId) === 1);
  }, [roadmapFile]);

  const initialTask = initial?.planId ?? draft?.planId ?? '';
  const initialTitle = initial?.title ?? draft?.title ?? '';
  const initialContribution = initial?.contribution ?? draft?.contribution ?? '';
  const initialResult = initial?.result ?? draft?.result ?? '';
  const initialOccurred = initial ? initial.occurredAt : draft?.occurredAt ?? draft?.date;
  const initialDate = outcomeDate(initialOccurred);
  const [planId, setTask] = useState(initialTask);
  const [link, setLink] = useState(currentGoalLink(initial));
  const [title, setTitle] = useState(initialTitle);
  const [contribution, setContribution] = useState(initialContribution);
  const [result, setResult] = useState(initialResult);
  const [occurred, setOccurred] = useState(initialDate);
  const [visibility, setVisibility] = useState<WorkdeskVisibility>(initial?.visibility ?? 'local');
  const [highlight, setHighlight] = useState(initial?.highlight ?? false);
  const [detail, setDetail] = useState({
    background: initial?.background ?? '', difficulty: initial?.difficulty ?? '', approach: initial?.approach ?? '',
    artifact: initial?.artifact ?? '', evidence: initial?.evidence ?? ''
  });
  const [before, setBefore] = useState(initial?.metric ? String(initial.metric.before) : '');
  const [after, setAfter] = useState(initial?.metric ? String(initial.metric.after) : '');
  const [unit, setUnit] = useState(initial?.metric?.unit ?? '');
  const [basis, setBasis] = useState(initial?.metric?.basis ?? '');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const formId = useId();
  const inheritedLink = !link && planId ? taskPlanLink(goals, planId) : undefined;
  const goalId = link?.goalId ?? inheritedLink?.goalId ?? '';
  const linkedPlanId = link?.linkedPlanId ?? inheritedLink?.planId ?? '';
  const goal = goals.find(candidate => candidate.id === goalId);
  const missingTask = planId && !completed.some(task => task.planId === planId);
  const metricUsed = !!(before.trim() || after.trim() || unit.trim() || basis.trim());
  const metricValid = !metricUsed || [before, after, unit].every(value => value.trim().length > 0) &&
    Number.isFinite(Number(before)) && Number.isFinite(Number(after));
  const dirty = title !== initialTitle || contribution !== initialContribution || result !== initialResult ||
    planId !== initialTask || occurred !== initialDate ||
    (link?.goalId ?? '') !== (initial?.goalId ?? '') ||
    (link?.linkedPlanId ?? '') !== (initial?.linkedPlanId ?? '') ||
    visibility !== (initial?.visibility ?? 'local') || highlight !== (initial?.highlight ?? false) ||
    Object.entries(detail).some(([key, value]) => value !== (initial?.[key as keyof typeof detail] ?? '')) ||
    before !== (initial?.metric ? String(initial.metric.before) : '') || after !== (initial?.metric ? String(initial.metric.after) : '') ||
    unit !== (initial?.metric?.unit ?? '') || basis !== (initial?.metric?.basis ?? '');
  const valid = !!status?.workspaceId && !!title.trim() && !!contribution.trim() && metricValid &&
    (occurred ? isoDate(occurred) : !!planId);
  function requestClose() {
    if (!saving.current && (!dirty || confirm('放弃未保存的成果？'))) close();
  }
  async function submit() {
    if (!valid || saving.current || !status?.workspaceId) return;
    const preserveInstant = initialOccurred && occurred === initialDate && initialOccurred.includes('T');
    const payload: Omit<WorkdeskSaveOutcomeInput, 'requestId'> = {
      expectedWorkspaceId: status.workspaceId, planId: planId || null,
      goalId: goalId || null, linkedPlanId: linkedPlanId || null,
      title: title.trim(), contribution: contribution.trim(), result: result.trim(),
      // A newly chosen task can supply its confirmed date even when the UI has no timestamp.
      ...(occurred ? { occurredAt: preserveInstant ? initialOccurred : occurred } : initial && initialDate ? { occurredAt: null } : {}),
      visibility, highlight,
      ...Object.fromEntries(Object.entries(detail).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()])),
      ...(initial ? { id: initial.id, revision: initial.revision } : {}),
      ...(metricUsed ? { metric: { before: Number(before), after: Number(after), unit: unit.trim(), basis: basis.trim() || undefined } } : {})
    };
    saving.current = true;
    setBusy(true);
    try {
      const saved = await submitRequest(JSON.stringify(payload), requestId =>
        ipc(api.workdesk.saveOutcome({ ...payload, requestId })));
      notify(highlight ? '成果已保存，可在成长档案审核亮点' : '成果已保存');
      refresh();
      onSaved?.(saved);
      close();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return <DetailDialog title={initial ? '编辑成果' : '记录工作成果'} close={requestClose}>
    <div className="workdesk-task-form workdesk-outcome-form" data-dirty={dirty}>
      <fieldset disabled={busy} className="workdesk-task-form">
        <label>成果名称<input maxLength={500} value={title} onChange={event => setTitle(event.target.value)} /></label>
        <label>我做了什么<textarea required rows={2} maxLength={4000} value={contribution} onChange={event => setContribution(event.target.value)} /></label>
        <label>取得了什么效果（选填）<textarea rows={2} maxLength={4000} value={result} onChange={event => setResult(event.target.value)} /></label>
        <label>完成日期{planId ? '（可补录）' : ''}<input type="date" value={occurred} max="9999-12-31" onChange={event => setOccurred(event.target.value)} /></label>
        {!occurred && !!planId && <small>留空使用已确认的任务完成时间；没有记录时不会归入今天。</small>}
        <details open={Boolean(planId || goalId) || undefined}>
          <summary>可选关联：待办、目标与计划</summary>
          <div className="workdesk-task-form">
            {(status?.canWriteTasks || planId) && <label>关联已完成的待办
              <select value={planId} onChange={event => {
                const next = event.target.value;
                setTask(next);
                if (next && !title.trim()) setTitle(completed.find(task => task.planId === next)?.displayName ?? '');
              }}>
                <option value="">不关联待办</option>
                {missingTask && <option value={planId}>{draft?.taskTitle ?? '原关联待办（当前不可用）'}</option>}
                {completed.map(task => <option key={task.planId!} value={task.planId}>{task.displayName}</option>)}
              </select>
            </label>}
            <label>关联目标
              <select value={goalId} onChange={event => setLink({ goalId: event.target.value, linkedPlanId: '' })}>
                <option value="">不关联目标</option>
                {goalId && !goal && <option value={goalId}>原关联目标（当前不可用）</option>}
                {goals.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
              </select>
            </label>
            {!!goalId && <label>关联计划
              <select value={linkedPlanId} onChange={event => setLink({ goalId, linkedPlanId: event.target.value })}>
                <option value="">不关联计划</option>
                {linkedPlanId && !goal?.plans?.some(plan => plan.id === linkedPlanId) && <option value={linkedPlanId}>原关联计划（当前不可用）</option>}
                {(goal?.plans ?? []).map(plan => <option key={plan.id} value={plan.id}>{plan.title}</option>)}
              </select>
            </label>}
            {inheritedLink && <small>已根据任务预填关联，保存成果不会修改目标或待办。</small>}
          </div>
        </details>
        <label>素材可见性
          <select value={visibility} aria-describedby={formId} onChange={event => setVisibility(event.target.value as WorkdeskVisibility)}>
            {(Object.entries(visibilityLabels) as [WorkdeskVisibility, string][]).map(([value, label]) =>
              <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <small id={formId}>默认为仅本地。开放可见性不等于允许自动发送；汇报仍须选中并确认，不包含关联的原始记录。</small>
        <label className="workdesk-task-check"><input type="checkbox" checked={highlight}
          onChange={event => setHighlight(event.target.checked)} /> 标记为工作亮点候选</label>
        <details>
          <summary>补充背景、方案、证据与量化结果</summary>
          <div className="workdesk-task-form">
            {detailFields.map(([key, name]) => <label key={key}>{name}
              <textarea rows={2} maxLength={4000} value={detail[key]} onChange={event => setDetail({ ...detail, [key]: event.target.value })} />
            </label>)}
            <div className="workdesk-task-fields">
              <label>前值<input type="number" step="any" value={before} onChange={event => setBefore(event.target.value)} /></label>
              <label>后值<input type="number" step="any" value={after} onChange={event => setAfter(event.target.value)} /></label>
            </div>
            <div className="workdesk-task-fields">
              <label>单位<input maxLength={40} value={unit} onChange={event => setUnit(event.target.value)} /></label>
              <label>统计口径<input maxLength={300} value={basis} onChange={event => setBasis(event.target.value)} /></label>
            </div>
            {!metricValid && <small>量化前值、后值与单位需要一起填写；没有可靠数字时可以留空。</small>}
          </div>
        </details>
      </fieldset>
      <div className="row">
        <Action className="primary" run={submit} disabled={busy || !valid}>保存成果</Action>
        <button type="button" onClick={requestClose} disabled={busy}>{dirty || initial ? '取消' : '跳过'}</button>
      </div>
    </div>
  </DetailDialog>;
}

export function WorkdeskOutcomeDraftButton({ label = '记录工作成果', disabled, className, onSaved, ...draft }:
  WorkdeskOutcomeDraft & {
    label?: string; disabled?: boolean; className?: string; onSaved?: (saved: WorkdeskOutcome) => void;
  }) {
  const [open, setOpen] = useState<WorkdeskOutcomeDraft>();
  if (!api.workdesk) return null;
  return <>
    <button type="button" className={className} disabled={disabled} onClick={() => setOpen(draft)}>{label}</button>
    {open && <WorkdeskOutcomeForm draft={open} close={() => setOpen(undefined)} onSaved={onSaved} />}
  </>;
}

export function WorkdeskOutcomeManagerButton() {
  const space = useSpace();
  const [open, setOpen] = useState(false);
  if (!api.workdesk) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)}><ClipboardCheck size={16} /> 工作成果管理</button>
    {open && <OutcomeManager key={outcomeScope(space)} close={() => setOpen(false)} />}
  </>;
}

function OutcomeManager({ close }: { close: () => void }) {
  const { day, version, refresh, openWorkdeskTodo, openGoals, vault, storageMode } = useSpace();
  const revision = useWorkdeskRevision();
  const [page, setPage] = useState(0);
  const [range, setRange] = useState({ fromDate: '', toDate: '' });
  const [edit, setEdit] = useState<WorkdeskOutcome>();
  const [remove, setRemove] = useState<WorkdeskOutcome>();
  const [busy, setBusy] = useState(false);
  const mutation = useRef(false);
  const [list, setList] = useState<{ rows: WorkdeskOutcome[]; workspaceId?: string }>();
  const rangeValid = (!range.fromDate || isoDate(range.fromDate)) && (!range.toDate || isoDate(range.toDate)) &&
    (!range.fromDate || !range.toDate || range.fromDate <= range.toDate);
  const goalsFile = useRead(() => vault.exists && storageMode !== 'feishu'
    ? api.markdown.readRawFile('Plans/goals.md') : Promise.resolve({ ok: true as const, data: null }),
    [vault.exists, vault.vaultPath, storageMode, version]);
  const goals = useMemo(() => parseGoalsMarkdown(goalsFile?.content ?? ''), [goalsFile]);
  const readKey = JSON.stringify([page, range, revision, version]);
  const [loadedKey, setLoadedKey] = useState('');
  const [readError, setReadError] = useState<string>();
  const [retry, retryRead] = useState(0);
  useEffect(() => {
    let alive = true;
    setReadError(undefined);
    if (rangeValid) void Promise.all([
      ipc(api.workdesk.listOutcomes({ fromDate: range.fromDate || undefined, toDate: range.toDate || undefined,
        limit: PAGE_SIZE + 1, offset: page * PAGE_SIZE })),
      ipc(api.workdesk.status())
    ]).then(([rows, status]) => {
      if (alive) { setList({ rows, workspaceId: status.workspaceId }); setLoadedKey(readKey); }
    }).catch(error => { if (alive) setReadError(error instanceof Error ? error.message : String(error)); });
    return () => { alive = false; };
  }, [readKey, retry, rangeValid]);
  const data = loadedKey === readKey ? list : undefined;
  const available = data?.rows.slice(0, PAGE_SIZE) ?? [];
  function navigateTask(planId: string) { close(); openWorkdeskTodo?.({ view: 'tasks', planId }); }
  function navigateGoal(goalId: string) { close(); openGoals?.(goalId); }
  function changeRange(key: 'fromDate' | 'toDate', value: string) {
    setPage(0); setRange(previous => ({ ...previous, [key]: value }));
  }
  async function deleteSelected() {
    if (!remove || !list?.workspaceId || mutation.current) return;
    mutation.current = true;
    setBusy(true);
    try {
      await ipc(api.workdesk.deleteOutcome({ id: remove.id, revision: remove.revision, expectedWorkspaceId: list.workspaceId }));
      notify('成果已删除，原始记录与待办保留');
      if (available.length <= 1) setPage(n => Math.max(0, n - 1));
      refresh(); setRemove(undefined);
      retryRead(n => n + 1);
    } finally { mutation.current = false; setBusy(false); }
  }
  return <DetailDialog title="工作成果管理" close={close}>
    <div className="outcome-manager">
      <p className="workdesk-task-muted">记录或补录成果，也可以在完成待办后直接记录。可见性只影响素材使用，不会修改原始记录。</p>
      <div className="row outcome-manager-actions">
        <WorkdeskOutcomeDraftButton label="新增成果" className="primary" date={day} onSaved={() => retryRead(n => n + 1)} />
        <label>开始日期<input type="date" value={range.fromDate} onChange={event => changeRange('fromDate', event.target.value)} /></label>
        <label>结束日期<input type="date" value={range.toDate} onChange={event => changeRange('toDate', event.target.value)} /></label>
        {(range.fromDate || range.toDate) && <button type="button" onClick={() => {
          setPage(0); setRange({ fromDate: '', toDate: '' });
        }}>清除筛选</button>}
      </div>
      {!rangeValid && <p role="status">请填写有效日期，结束日期不能早于开始日期。</p>}
      {rangeValid && readError && <div role="alert" className="row">
        <small>{readError}</small><button type="button" onClick={() => retryRead(n => n + 1)}>重试</button>
      </div>}
      {rangeValid && !readError && !data && <small role="status">正在读取工作成果…</small>}
      {rangeValid && data && available.length === 0 && <p role="status">此范围内没有成果。点击「新增成果」可直接补录，不必关联待办。</p>}
      {rangeValid && available.length > 0 && <ul className="outcome-manager-list">
        {available.map(item => {
          const goal = goals.find(candidate => candidate.id === item.goalId);
          const phase = goal?.plans?.find(plan => plan.id === item.linkedPlanId);
          return <li key={item.id} className="entry">
            <b>{item.title}</b>
            <small>{outcomeDate(item.occurredAt) || '完成日期未知'} · {visibilityLabels[item.visibility]}
              {item.highlight ? ' · 工作亮点候选' : ''}</small>
            {item.contribution && <p>{item.contribution}</p>}
            {item.result && <p>效果：{item.result}</p>}
            <div className="row">
              {item.planId && openWorkdeskTodo && <button type="button" onClick={() => navigateTask(item.planId!)}>查看关联待办</button>}
              {goal && openGoals && <button type="button" onClick={() => navigateGoal(goal.id)}>
                <Target size={14} /> {goal.title}{phase ? ` / ${phase.title}` : ''}
              </button>}
              {item.goalId && !goal && <small>原关联目标当前不可用</small>}
              <button type="button" onClick={() => setEdit(item)}>编辑成果</button>
              <button type="button" onClick={() => setRemove(item)} aria-label={`删除成果：${item.title}`}><Trash2 size={14} /> 删除</button>
            </div>
          </li>;
        })}
      </ul>}
      {rangeValid && (page > 0 || (data?.rows.length ?? 0) > PAGE_SIZE) && <div className="row outcome-pager">
        <button type="button" disabled={!page || !data} onClick={() => setPage(n => n - 1)}>上一页</button>
        <small>第 {page + 1} 页</small>
        <button type="button" disabled={(data?.rows.length ?? 0) <= PAGE_SIZE} onClick={() => setPage(n => n + 1)}>下一页</button>
      </div>}
      {edit && <WorkdeskOutcomeForm initial={edit} close={() => setEdit(undefined)} onSaved={() => retryRead(n => n + 1)} />}
      {remove && <DetailDialog title="删除工作成果？" close={() => { if (!mutation.current) setRemove(undefined); }}>
        <p>仅删除「{remove.title}」这条成果。关联的待办、目标、计划和原始记录都会保留。</p>
        <div className="row">
          <Action run={deleteSelected} disabled={busy || !list?.workspaceId}>确认删除</Action>
          <button type="button" disabled={busy} onClick={() => setRemove(undefined)}>取消</button>
        </div>
      </DetailDialog>}
    </div>
  </DetailDialog>;
}
