import { useState } from 'react';
import type { WorkdeskQuestion, WorkdeskDecision } from '@shared/types';
import { parsePlanBatch, type PlanEntry } from '../lib/goal-plan-batch-parse';
import { DetailDialog } from './DetailDialog';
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

export function GoalPlans({
  workspace,
  plans,
  tasks,
  tasksReady,
  events,
  progressOf,
  disabled,
  draft,
  onAdd,
  onEdit,
  onDelete,
  onChangeDraft,
  onSaveDraft,
  onCancelDraft,
  onOpenTask,
  onOpenEvent,
  onAddTask
}: {
  workspace?: PlanWorkspace;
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
    return (
      <form
        className="goal-plan-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled && draft.title.trim()) onSaveDraft();
        }}
      >
        <input
          type="text"
          autoFocus
          value={draft.title}
          maxLength={180}
          disabled={disabled}
          aria-label={draft.planId ? '修改计划名称' : '新计划名称'}
          placeholder="例如：完成幻觉检测系统建设"
          onChange={(event) => onChangeDraft(event.target.value)}
          onKeyDown={(event) => {
            if (acceptPlaceholderOnTab(event, draft.title, onChangeDraft)) return;
            if (event.nativeEvent.isComposing && event.key === 'Enter') event.preventDefault();
            if (!event.nativeEvent.isComposing && event.key === 'Escape') {
              event.preventDefault();
              onCancelDraft();
            }
          }}
        />
        <button type="submit" className="primary" disabled={disabled || !draft.title.trim()}>
          {draft.planId ? '保存计划' : '添加计划'}
        </button>
        <button type="button" onClick={onCancelDraft}>
          取消
        </button>
      </form>
    );
  }

  return (
    <div className="goal-plans" aria-label="目标下的计划">
      <div className="goal-plan-heading">
        <h3>
          <ClipboardList aria-hidden="true" />
          阶段计划 <small>{plans.length} 项</small>
        </h3>
        <button type="button" disabled={disabled || !!draft} onClick={onAdd}>
          <Plus aria-hidden="true" />
          新建计划
        </button>
      </div>
      {draft && !draft.planId && editForm()}
      {plans.length === 0 && !draft && <small>先为目标新建一个阶段计划，再到待办事项关联具体任务。</small>}
      {plans.length > 0 && (
        <ul className="goal-plan-list">
          {plans.map((plan) => {
            const stats = tasksReady ? planProgress(plan) : undefined;
            const linked = stats?.linked ?? [];
            const hasTaskRefs = plan.taskIds.length > 0;
            const meetings = events ? linkedPlanEvents(plan, events) : [];
            const eventRefs = plan.eventIds?.length ?? 0;
            const progressUnavailable = hasTaskRefs && !tasksReady;
            const editing = draft?.planId === plan.id;
            return (
              <li key={plan.id} className="goal-plan-item">
                <details open>
                  <summary className="plan-summary">{plan.title}</summary>
                  <div className="goal-plan-head">
                    <div className="goal-plan-actions">
                      {onAddTask && (
                        <details
                          className="plan-menu"
                          onBlur={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
                          }}
                        >
                          <summary>＋ 添加 ▾</summary>
                          <div
                            onClick={(e) => {
                              e.currentTarget.parentElement!.removeAttribute('open');
                            }}
                          >
                            {workspace && (
                              <>
                                <button
                                  type="button"
                                  disabled={disabled || !!draft}
                                  onClick={() => workspace.batch(plan)}
                                >
                                  批量添加
                                </button>
                                <button
                                  type="button"
                                  disabled={disabled || !!draft}
                                  onClick={() => workspace.question(plan)}
                                >
                                  新建问题
                                </button>
                                <button
                                  type="button"
                                  disabled={disabled || !!draft}
                                  onClick={() => workspace.decision(plan)}
                                >
                                  新建决策
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              className="goal-plan-add-todo-btn"
                              disabled={disabled || !!draft}
                              onClick={() => onAddTask(plan)}
                              aria-label={'添加待办到 ' + plan.title}
                            >
                              <Plus aria-hidden="true" />
                              新建待办
                            </button>
                          </div>
                        </details>
                      )}
                      <details className="plan-menu">
                        <summary aria-label="计划操作">···</summary>
                        <div onClick={(e) => e.currentTarget.parentElement!.removeAttribute('open')}>
                          <button
                            type="button"
                            disabled={disabled || !!draft}
                            onClick={() => onEdit(plan)}
                            aria-label={'编辑计划 ' + plan.title}
                          >
                            <Pencil aria-hidden="true" />
                            编辑计划
                          </button>
                          <button
                            type="button"
                            disabled={disabled || !!draft}
                            onClick={() => onDelete(plan)}
                            aria-label={'删除计划 ' + plan.title}
                          >
                            <Trash2 aria-hidden="true" />
                            删除计划
                          </button>
                        </div>
                      </details>
                    </div>
                  </div>
                  {editing && editForm()}
                  <div className="goal-plan-progress">
                    <small>
                      {progressUnavailable
                        ? '关联待办进度暂不可用'
                        : stats?.total
                          ? `已完成 ${stats.completed} / ${stats.total} 条有效待办`
                          : '尚未拆解 · 无有效关联待办'}
                    </small>
                    {stats?.percent !== undefined && <b>{stats.percent}%</b>}
                  </div>
                  {stats?.percent !== undefined && (
                    <progress max={100} value={stats.percent} aria-label={plan.title + '的进度'} />
                  )}
                  {plan.done && <small>保留历史手动完成标记，不计入任务完成率。</small>}
                  <PlanGroups
                    plan={plan}
                    workspace={workspace}
                    linked={linked}
                    disabled={disabled || !!draft}
                    renderTask={(task) => (
                      <li key={task.planId}>
                        {task.done ? (
                          <Check aria-hidden="true" className="goal-plan-task-check" />
                        ) : (
                          <Circle aria-hidden="true" />
                        )}
                        <small>{task.done ? '已完成' : '未完成'}</small>
                        {onOpenTask && task.planId ? (
                          <button
                            type="button"
                            title="编辑待办标题"
                            aria-haspopup="dialog"
                            disabled={disabled}
                            onClick={() => onOpenTask(task.planId!)}
                          >
                            {task.displayName}
                          </button>
                        ) : (
                          <span>{task.displayName}</span>
                        )}
                      </li>
                    )}
                  />
                  {!!stats?.missing && (
                    <small className="goal-plan-missing">
                      {stats.missing} 条关联待办已移除、重复或暂不可读取，未计入完成率。
                    </small>
                  )}
                  {!!eventRefs && (
                    <div className="goal-plan-meetings">
                      <small>关联会议 · 不计入任务完成率</small>
                      {meetings.length > 0 && (
                        <ul className="goal-plan-task-list" aria-label={plan.title + '关联会议'}>
                          {meetings.map((event) => (
                            <li key={event.id}>
                              <small>{event.state === 'cancelled' ? '已取消' : meetingRange(event)}</small>
                              {onOpenEvent ? (
                                <button type="button" title="前往会议" onClick={() => onOpenEvent(event.id)}>
                                  {event.title}
                                </button>
                              ) : (
                                <span>{event.title}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                      {events === undefined ? (
                        <small>当前无法读取关联会议。</small>
                      ) : (
                        eventRefs > meetings.length && (
                          <small>{eventRefs - meetings.length} 场关联会议暂未找到。</small>
                        )
                      )}
                    </div>
                  )}
                </details>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export interface PlanWorkspace {
  questions: WorkdeskQuestion[];
  decisions: WorkdeskDecision[];
  question: (plan: GoalPlan, item?: WorkdeskQuestion) => void;
  decision: (plan: GoalPlan, item?: WorkdeskDecision) => void;
  batch: (plan: GoalPlan) => void;
  submit: (plan: GoalPlan, items: PlanEntry[]) => Promise<{ failedLines: string[]; error?: string }>;
}
export const questionLabels = { open: '待确认', waiting: '等待回复', confirmed: '已确认', deferred: '搁置' };
function PlanGroups({
  plan,
  workspace,
  linked,
  disabled,
  renderTask
}: {
  plan: GoalPlan;
  workspace?: PlanWorkspace;
  linked: RoadmapTask[];
  disabled: boolean;
  renderTask: (t: RoadmapTask) => React.ReactNode;
}) {
  const [tab, setTab] = useState(0);
  const questions = workspace?.questions.filter((q) => q.planId === plan.id) ?? [];
  const decisions = workspace?.decisions.filter((d) => d.planId === plan.id) ?? [];
  const counts = [
    questions.length + linked.length + decisions.length,
    questions.length,
    linked.length,
    decisions.length
  ];
  const done = linked.filter((t) => t.done);
  const confirmed = questions.filter((q) => q.status === 'confirmed');
  const row = (q: WorkdeskQuestion) => (
    <button
      type="button"
      disabled={disabled}
      key={q.id}
      className="plan-entry"
      onClick={() => workspace?.question(plan, q)}
    >
      <small data-phase={q.status}>{questionLabels[q.status]}</small>
      <span>{q.title}</span>
      <small>{q.owner}</small>
      {q.status === 'confirmed' && <span>{q.resolution}</span>}
    </button>
  );
  return (
    <div className="plan-groups">
      {workspace && (
        <div className="row">
          {['全部', '待确认', '执行待办', '决策记录'].map((name, index) => (
            <button key={name} type="button" aria-pressed={tab === index} onClick={() => setTab(index)}>
              {name} {counts[index]}
            </button>
          ))}
        </div>
      )}
      {workspace && (tab === 1 || (!tab && questions.length > 0)) && (
        <details open>
          <summary>
            待确认问题 ({confirmed.length}/{questions.length})
          </summary>
          {questions.filter((q) => q.status !== 'confirmed').map(row)}
          {!!confirmed.length && (
            <details>
              <summary>已确认 {confirmed.length}</summary>
              {confirmed.map(row)}
            </details>
          )}
        </details>
      )}
      {(tab === 2 || (!tab && linked.length > 0)) && (
        <details open>
          <summary>
            执行待办 ({done.length}/{linked.length})
          </summary>
          <ul className="goal-plan-task-list">{linked.filter((t) => !t.done).map(renderTask)}</ul>
          {!!done.length && (
            <details>
              <summary>已完成 {done.length}</summary>
              <ul className="goal-plan-task-list">{done.map(renderTask)}</ul>
            </details>
          )}
        </details>
      )}
      {workspace && (tab === 3 || (!tab && decisions.length > 0)) && (
        <details key={tab} open={tab === 3}>
          <summary>决策记录 ({decisions.length})</summary>
          {decisions.map((d) => (
            <button
              type="button"
              key={d.id}
              disabled={disabled}
              className="plan-entry"
              onClick={() => workspace.decision(plan, d)}
            >
              <small data-phase={d.status}>{d.status === 'active' ? '有效' : '已变更'}</small>
              <span>{d.title}</span>
            </button>
          ))}
        </details>
      )}
      {workspace && <PlanInput disabled={disabled} submit={(items) => workspace.submit(plan, items)} />}
    </div>
  );
}
export function PlanInput({
  close,
  submit,
  disabled
}: {
  close?: () => void;
  submit: (items: PlanEntry[]) => ReturnType<PlanWorkspace['submit']>;
  disabled?: boolean;
}) {
  const [text, setText] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const { items, counts, error: invalid } = parsePlanBatch(text);
  const input = {
    value: text,
    disabled: busy || disabled,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setError('');
      setText(e.target.value);
    }
  };
  const form = (
    <form
      className="plan-input"
      onSubmit={async (event) => {
        event.preventDefault();
        if (invalid || busy || disabled || !items.length) return;
        setBusy(true);
        try {
          const result = await submit(items);
          setText(result.failedLines.join('\n'));
          setError(result.error ?? '');
          if (!result.error) close?.();
        } catch (e) {
          setError(String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      {close ? (
        <>
          <textarea {...input} rows={8} autoFocus placeholder="? 问题、- 待办、! 决策，每行一条" />
          <small>
            识别到 {counts.question} 个问题、{counts.todo} 个待办、{counts.decision} 条决策
          </small>
        </>
      ) : (
        <input {...input} placeholder="＋ 快速添加待办，输入 ? 开头添加问题" />
      )}
      <button disabled={!!invalid || !items.length || busy || disabled}>{close ? '确认添加' : '添加'}</button>
      {(invalid || error) && <small role="alert">{invalid || error}</small>}
    </form>
  );
  return close ? (
    <DetailDialog
      title="批量添加"
      close={() => {
        if (!busy && (!text.trim() || confirm('放弃未添加的内容？'))) close();
      }}
    >
      {form}
    </DetailDialog>
  ) : (
    form
  );
}
