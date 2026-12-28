import { useEffect, useMemo, useRef, useState } from 'react';
import { Link2, Plus } from 'lucide-react';
import type { RawMarkdownFile } from '@shared/types';
import { DetailDialog } from './DetailDialog';
import { Action, api, ipc } from './ui';
import { eventPlanLink, taskPlanLink } from '../lib/goal-task-links';
import { GOAL_HORIZON_HEADINGS, parseGoalsMarkdown, type GoalItem } from '../lib/goals';
import type { TodoPlanDestination } from '../lib/todo-plan-write';
import { todoGoalsPath } from '../lib/todo-plan-write';

interface GoalDirectory {
  scope: string;
  snapshot: RawMarkdownFile | null;
  goals: GoalItem[];
}
export function useTodoGoalDirectory(scope: string, enabled: boolean, version: number) {
  const [directory, setDirectory] = useState<GoalDirectory>();
  useEffect(() => {
    if (!enabled) {
      setDirectory(undefined);
      return;
    }
    let active = true;
    let request = 0;
    const load = async () => {
      const current = ++request;
      try {
        const snapshot = await ipc(api.markdown.readRawFile(todoGoalsPath));
        if (active && current === request) {
          setDirectory({ scope, snapshot, goals: parseGoalsMarkdown(snapshot?.content ?? '') });
        }
      } catch {
        if (active && current === request) setDirectory(undefined);
      }
    };
    void load();
    const off = api.markdown.onFileChanged?.(event => {
      if (event.relativePath.replaceAll('\\', '/') === todoGoalsPath) void load();
    });
    return () => { active = false; off?.(); };
  }, [scope, enabled, version]);
  return enabled && directory?.scope === scope ? directory : undefined;
}

export function TodoPlanTag({ taskId, eventId, taskTitle, goals, disabled, open }: {
  taskId?: string;
  eventId?: string;
  taskTitle: string;
  goals: readonly GoalItem[];
  disabled?: boolean;
  open: () => void;
}) {
  const link = eventId ? eventPlanLink(goals, eventId) : taskId ? taskPlanLink(goals, taskId) : undefined;
  const goal = goals.find(row => row.id === link?.goalId);
  const plan = goal?.plans?.find(row => row.id === link?.planId);
  return <button type="button" className="todo-plan-tag" data-linked={!!plan} data-horizon={goal?.horizon}
    title={plan && goal ? goal.title + ' → ' + plan.title : eventId ? '为此会议选择目标和计划' : '为此待办选择目标和计划'}
    aria-label={plan ? '更改 ' + taskTitle + ' 的关联计划：' + plan.title : taskTitle + '：关联计划'}
    disabled={disabled} onClick={open}>
    {plan ? <Link2 aria-hidden /> : <Plus aria-hidden />}
    <span>{plan?.title ?? '关联计划'}</span>
  </button>;
}

export function TodoPlanPicker({ taskId, eventId, canAssociate = true, title, goals, close, save, openGoals }: {
  taskId?: string;
  eventId?: string;
  canAssociate?: boolean;
  title: string;
  goals: readonly GoalItem[];
  close: () => void;
  save: (target: TodoPlanDestination) => Promise<void>;
  openGoals?: () => void;
}) {
  const link = eventId ? eventPlanLink(goals, eventId) : taskId ? taskPlanLink(goals, taskId) : undefined;
  const choices = useMemo(() => goals.filter(goal => goal.plans?.length), [goals]);
  const [goalId, setGoal] = useState(link?.goalId ?? '');
  const [planId, setPlan] = useState(link?.planId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  const current = choices.find(goal => goal.id === goalId);
  const canSave = canAssociate && !!current?.plans?.some(plan => plan.id === planId) &&
    (link?.goalId !== goalId || link?.planId !== planId);

  async function submit(destination: TodoPlanDestination) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError('');
    try {
      await save(destination);
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '未保存关联，请重试。');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <DetailDialog title="关联到计划" close={() => { if (!active.current) close(); }}>
    <div className="todo-plan-picker">
      <p><b>{title}</b></p>
      <small>{eventId ? '每场会议最多归属一个计划；会议始终不计入任务完成率。'
        : '每条待办最多归属一个计划；完成或重新打开待办时，计划和所属目标的进度随之更新。'}</small>
      {!canAssociate ? <div className="notice">已取消的会议不可新建关联；可以解除已有的关联。</div> : choices.length ? <div className="todo-plan-fields">
        <label>1. 选择目标
          <select value={goalId} disabled={busy} onChange={event => { setGoal(event.target.value); setPlan(''); }}>
            <option value="">选择目标</option>
            {choices.map(goal => <option key={goal.id} value={goal.id}>{goal.title} · {GOAL_HORIZON_HEADINGS[goal.horizon]}</option>)}
          </select>
        </label>
        <label>2. 选择计划
          <select value={planId} disabled={!current || busy} onChange={event => setPlan(event.target.value)}>
            <option value="">{current ? '选择该目标下的计划' : '请先选择目标'}</option>
            {current?.plans?.map(plan => <option key={plan.id} value={plan.id}>{plan.title}</option>)}
          </select>
        </label>
      </div> : <div className="notice">还没有可关联的计划。先在「目标与计划」下添加一个计划，原事项会保留。</div>}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="row todo-plan-dialog-actions">
        {link && <Action disabled={busy} run={() => submit(null)}>解除关联</Action>}
        <div className="grow" />
        <button type="button" disabled={busy} onClick={close}>取消</button>
        {!canAssociate ? null : choices.length ? <Action className="primary" disabled={busy || !canSave}
          run={() => submit({ goalId, planId })}>保存关联</Action> : openGoals && (
          <button type="button" className="primary" disabled={busy} onClick={() => { close(); openGoals(); }}>前往目标与计划</button>
        )}
      </div>
    </div>
  </DetailDialog>;
}
