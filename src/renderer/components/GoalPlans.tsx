import { Check, Circle, ClipboardList, Pencil, Plus, Trash2 } from 'lucide-react';
import type { GoalPlan } from '../lib/goals';
import { createGoalTaskProgress, linkedPlanEvents, type GoalTaskProgress } from '../lib/goal-task-links';
import type { WorkdeskEvent } from '@shared/types/workdesk';
import { meetingRange } from '../lib/workdesk-events';
import type { RoadmapTask } from '../lib/roadmap';
import { acceptPlaceholderOnTab } from '../lib/placeholder-tab';
import '../styles/goal-plans.css';

export interface GoalPlanDraft {
  planId?: string;
  title: string;
}

export function GoalPlans({ plans, tasks, tasksReady, events, progressOf, disabled, draft, onAdd, onEdit, onDelete,
  onChangeDraft, onSaveDraft, onCancelDraft, onOpenTask, onOpenEvent, onAddTask }: {
  plans: readonly GoalPlan[];
  tasks: readonly RoadmapTask[];
  tasksReady: boolean;
  events?: readonly WorkdeskEvent[];
  progressOf?: (plan: GoalPlan) => GoalTaskProgress & { linked: RoadmapTask[] };
  disabled: boolean;
  draft?: GoalPlanDraft;
  onAdd: () => void;
  onEdit: (plan: GoalPlan) => void;
  onDelete: (plan: GoalPlan) => void;
  onChangeDraft: (title: string) => void;
  onSaveDraft: () => void;
  onCancelDraft: () => void;
  onOpenTask?: (taskId: string) => void;
  onOpenEvent?: (eventId: string) => void;
  onAddTask?: (plan: GoalPlan) => void;
}) {
  const planProgress = progressOf ?? createGoalTaskProgress(tasks).plan;
  function editForm() {
    if (!draft) return null;
    return <form className="goal-plan-form" onSubmit={event => { event.preventDefault(); if (!disabled && draft.title.trim()) onSaveDraft(); }}>
      <input type="text" autoFocus value={draft.title} maxLength={180} disabled={disabled}
        aria-label={draft.planId ? '修改计划名称' : '新计划名称'}
        placeholder="例如：完成幻觉检测系统建设"
        onChange={event => onChangeDraft(event.target.value)}
        onKeyDown={event => {
          if (acceptPlaceholderOnTab(event, draft.title, onChangeDraft)) return;
          if (event.nativeEvent.isComposing && event.key === 'Enter') event.preventDefault();
          if (!event.nativeEvent.isComposing && event.key === 'Escape') { event.preventDefault(); onCancelDraft(); }
        }} />
      <button type="submit" className="primary" disabled={disabled || !draft.title.trim()}>{draft.planId ? '保存计划' : '添加计划'}</button>
      <button type="button" onClick={onCancelDraft}>取消</button>
    </form>;
  }

  return <div className="goal-plans" aria-label="目标下的计划">
    <div className="goal-plan-heading">
      <h3><ClipboardList aria-hidden="true" />阶段计划 <small>{plans.length} 项</small></h3>
      <button type="button" disabled={disabled || !!draft} onClick={onAdd}><Plus aria-hidden="true" />新建计划</button>
    </div>
    {draft && !draft.planId && editForm()}
    {plans.length === 0 && !draft && <small>先为目标新建一个阶段计划，再到待办事项关联具体任务。</small>}
    {plans.length > 0 && <ul className="goal-plan-list">
      {plans.map(plan => {
        const stats = tasksReady ? planProgress(plan) : undefined;
        const linked = stats?.linked ?? [];
        const hasTaskRefs = plan.taskIds.length > 0;
        const meetings = events ? linkedPlanEvents(plan, events) : [];
        const eventRefs = plan.eventIds?.length ?? 0;
        const progressUnavailable = hasTaskRefs && !tasksReady;
        const editing = draft?.planId === plan.id;
        return <li key={plan.id} className="goal-plan-item">
          <div className="goal-plan-head">
            <h4>{plan.title}</h4>
            <div className="goal-plan-actions">
              {onAddTask && (
                <button type="button" className="goal-plan-add-todo-btn" disabled={disabled || !!draft} onClick={() => onAddTask(plan)} aria-label={'添加待办到 ' + plan.title}>
                  <Plus aria-hidden="true" />
                  添加待办
                </button>
              )}
              <button type="button" disabled={disabled || !!draft} onClick={() => onEdit(plan)} aria-label={'编辑计划 ' + plan.title}><Pencil aria-hidden="true" /></button>
              <button type="button" disabled={disabled || !!draft} onClick={() => onDelete(plan)} aria-label={'删除计划 ' + plan.title}><Trash2 aria-hidden="true" /></button>
            </div>
          </div>
          {editing && editForm()}
          <div className="goal-plan-progress">
            <small>{progressUnavailable ? '关联待办进度暂不可用' : stats?.total
              ? `已完成 ${stats.completed} / ${stats.total} 条有效待办`
              : '尚未拆解 · 无有效关联待办'}</small>
            {stats?.percent !== undefined && <b>{stats.percent}%</b>}
          </div>
          {stats?.percent !== undefined && <progress max={100} value={stats.percent} aria-label={plan.title + '的进度'} />}
          {plan.done && <small>保留历史手动完成标记，不计入任务完成率。</small>}
          {linked.length > 0 && <ul className="goal-plan-task-list" aria-label={plan.title + '关联待办'}>
            {linked.map(task => <li key={task.planId}>
              {task.done ? <Check aria-hidden="true" className="goal-plan-task-check" /> : <Circle aria-hidden="true" />}
              <small>{task.done ? '已完成' : '未完成'}</small>
              {onOpenTask && task.planId ? <button type="button" title="前往待办事项"
                onClick={() => onOpenTask(task.planId!)}>{task.displayName}</button> : <span>{task.displayName}</span>}
            </li>)}
          </ul>}
          {!!stats?.missing && <small className="goal-plan-missing">{stats.missing} 条关联待办已移除、重复或暂不可读取，未计入完成率。</small>}
          {!!eventRefs && <div className="goal-plan-meetings">
            <small>关联会议 · 不计入任务完成率</small>
            {meetings.length > 0 && <ul className="goal-plan-task-list" aria-label={plan.title + '关联会议'}>
              {meetings.map(event => <li key={event.id}>
                <small>{event.state === 'cancelled' ? '已取消' : meetingRange(event)}</small>
                {onOpenEvent ? <button type="button" title="前往会议"
                  onClick={() => onOpenEvent(event.id)}>{event.title}</button> : <span>{event.title}</span>}
              </li>)}
            </ul>}
            {events === undefined ? <small>当前无法读取关联会议。</small> : eventRefs > meetings.length &&
              <small>{eventRefs - meetings.length} 场关联会议暂未找到。</small>}
          </div>}
        </li>;
      })}
    </ul>}
  </div>;
}
