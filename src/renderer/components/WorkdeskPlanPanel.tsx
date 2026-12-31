import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import type { ClarifyPlan, WorkdeskQuestion } from '@shared/types';
import { api, ipc, today } from './ui';
import { makePlan } from '../lib/goal-task-links';
import {
  defaults,
  parseEntries,
  planError,
  readDirectory,
  submitEntries,
  writePlans,
  type Directory,
  type EntryKind,
  type Mode,
  type PlanRetry
} from '../lib/workdesk-plan-entry';

const empty = { goalId: '', planId: '' };
const types = { auto: '智能识别', question: '待确认问题', todo: '执行待办', decision: '决策记录' };
function remembered(key: string): ClarifyPlan {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof value?.goalId === 'string' && typeof value.planId === 'string') return value;
  } catch {
    /* Storage may be unavailable in a private window. */
  }
  return empty;
}
type Props = {
  workspace: string;
  content: string;
  busy: boolean;
  retry: PlanRetry;
  primary: RefObject<HTMLButtonElement>;
  left: ReactNode;
  inbox: () => void;
  lock: () => boolean;
  unlock: () => void;
  retain: (text: string) => void;
  finish: (remaining: string, message: string) => void;
};
export function WorkdeskPlanPanel({
  workspace,
  content,
  busy,
  retry,
  primary,
  left,
  inbox,
  lock,
  unlock,
  retain,
  finish
}: Props) {
  const key = 'daily-pulse:quick-plan:' + workspace;
  const [directory, setDirectory] = useState<Directory>();
  const [scope, setScope] = useState(() => retry.pending?.scope ?? remembered(key));
  const [version, reload] = useState(0);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<Mode>('add');
  const [kind, setKind] = useState<EntryKind>('auto');
  const [fields, setFields] = useState(() => ({ ...defaults, date: today() }));
  const [questions, setQuestions] = useState<WorkdeskQuestion[]>();
  const [questionId, selectQuestion] = useState('');
  const goal = directory?.goals.find((g) => g.id === scope.goalId);
  const plan = goal?.plans?.find((p) => p.id === scope.planId);
  const question = questions?.find((q) => q.id === questionId);
  const answering = mode !== 'add';
  const pending = retry.pending;
  const batch = parseEntries(content, kind);
  function patch(change: Partial<typeof fields>) {
    setFields((prev) => ({ ...prev, ...change }));
  }
  function choose(next: ClarifyPlan) {
    setScope(next);
    setMode('add');
    setCreating(false);
    setTitle('');
    setError('');
    setFields({ ...defaults, date: today() });
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Remembering is optional. */
    }
  }
  useEffect(() => {
    let active = true;
    setDirectory(undefined);
    setError('');
    void readDirectory(workspace)
      .then((d) => {
        if (active) setDirectory(d);
      })
      .catch((e) => {
        if (active) setError(planError(e));
      });
    return () => {
      active = false;
    };
  }, [workspace, version]);
  useEffect(() => {
    setQuestions(undefined);
    selectQuestion('');
    if (!answering || !plan || pending) return;
    let active = true;
    void ipc(api.workdesk.listQuestions({ ...scope, statuses: ['open', 'waiting'] }))
      .then((rows) => {
        if (active) setQuestions(rows);
      })
      .catch((e) => {
        if (active) setError(planError(e));
      });
    return () => {
      active = false;
    };
  }, [answering, scope, plan, pending]);

  async function run(create = false) {
    if (!directory || !goal || !lock()) return;
    setError('');
    try {
      if (create) {
        const next = makePlan(title);
        setDirectory(await writePlans(directory, scope, next));
        choose({ goalId: goal.id, planId: next.id });
      } else {
        const result = await submitEntries(directory, scope, retry, {
          content,
          fields,
          kind,
          mode,
          question
        });
        if (result.remaining) reload((v) => v + 1);
        finish(result.remaining, result.error);
      }
    } catch (e) {
      if (retry.pending) retain(retry.pending.retained);
      setError(planError(e));
    } finally {
      unlock();
    }
  }
  const disabled = busy || !content.trim() || (answering ? !question : !!batch.error || !batch.items.length);
  const taskFields = (
    <>
      <label>
        任务分组
        <input maxLength={80} value={fields.group} onChange={(e) => patch({ group: e.target.value })} />
      </label>
      <label>
        截止日期
        <input type="date" value={fields.due} onChange={(e) => patch({ due: e.target.value })} />
      </label>
    </>
  );
  return (
    <>
      <div className="quick-plan">
        <fieldset disabled={busy || !!pending}>
          <div className="quick-plan-row">
            <label>
              关联目标
              <select value={goal?.id ?? ''} onChange={(e) => choose({ goalId: e.target.value, planId: '' })}>
                <option value="">暂不关联</option>
                {directory?.goals.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              阶段计划
              <select
                disabled={!goal}
                value={plan?.id ?? ''}
                onChange={(e) => choose({ ...scope, planId: e.target.value })}
              >
                <option value="">选择阶段计划</option>
                {goal?.plans?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </label>
            {goal && (
              <button type="button" onClick={() => setCreating(!creating)}>
                {creating ? '取消' : '+ 新建计划'}
              </button>
            )}
          </div>
          {!goal && <small>可去目标与计划页新建目标</small>}
          {creating && (
            <div className="quick-plan-row">
              <label>
                计划名称
                <input
                  maxLength={120}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && title.trim()) {
                      e.preventDefault();
                      void run(true);
                    }
                  }}
                />
              </label>
              <button type="button" disabled={!title.trim()} onClick={() => void run(true)}>
                创建并选中
              </button>
            </div>
          )}
          {plan && !pending && (
            <>
              <div className="quick-plan-row" role="group" aria-label="操作模式">
                <button type="button" aria-pressed={!answering} onClick={() => setMode('add')}>
                  新增事项
                </button>
                <button
                  type="button"
                  aria-pressed={answering}
                  onClick={() => {
                    if (!answering) {
                      setMode('note');
                      patch({ task: false, decision: false });
                    }
                  }}
                >
                  补充答案
                </button>
                {!answering && (
                  <label>
                    <select
                      aria-label="事项类型"
                      value={kind}
                      onChange={(e) => setKind(e.target.value as EntryKind)}
                    >
                      {Object.entries(types).map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              {!answering ? (
                <div className="quick-plan-row">
                  {batch.error ? (
                    <small role="alert">{batch.error}</small>
                  ) : (
                    kind === 'auto' && (
                      <small aria-live="polite">
                        已识别 {batch.counts.question} 个问题 · {batch.counts.todo} 个待办 ·{' '}
                        {batch.counts.decision} 条决策
                        <br />
                        每行一项，? 问题 / - 待办 / ! 决策，无前缀默认待办
                      </small>
                    )
                  )}
                  {kind === 'question' && (
                    <>
                      <label>
                        确认对象
                        <input
                          maxLength={80}
                          value={fields.owner}
                          onChange={(e) => patch({ owner: e.target.value })}
                        />
                      </label>
                      <label>
                        跟进日期
                        <input
                          type="date"
                          value={fields.follow}
                          onChange={(e) => patch({ follow: e.target.value })}
                        />
                      </label>
                    </>
                  )}
                  {kind === 'todo' && (
                    <>
                      {taskFields}
                      <label>
                        优先级（写入标题）
                        <select value={fields.priority} onChange={(e) => patch({ priority: e.target.value })}>
                          <option value="">普通</option>
                          <option>高</option>
                          <option>低</option>
                        </select>
                      </label>
                    </>
                  )}
                  {kind === 'decision' && (
                    <>
                      <label>
                        确认结论
                        <input
                          placeholder="默认使用正文"
                          value={fields.conclusion}
                          onChange={(e) => patch({ conclusion: e.target.value })}
                        />
                      </label>
                      <label>
                        决策日期
                        <input
                          type="date"
                          value={fields.date}
                          onChange={(e) => patch({ date: e.target.value })}
                        />
                      </label>
                    </>
                  )}
                </div>
              ) : questions?.length === 0 ? (
                <small>该计划下暂无待确认问题，可切换到『新增事项』录入</small>
              ) : (
                questions && (
                  <>
                    <label>
                      待确认问题
                      <select
                        value={questionId}
                        onChange={(e) => {
                          selectQuestion(e.target.value);
                          patch({ task: false, decision: false, taskTitle: '' });
                        }}
                      >
                        <option value="">请选择问题</option>
                        {questions.map((q) => (
                          <option key={q.id} value={q.id}>
                            {q.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="quick-plan-row">
                      <button type="button" aria-pressed={mode === 'note'} onClick={() => setMode('note')}>
                        追加沟通记录
                      </button>
                      <button
                        type="button"
                        aria-pressed={mode === 'confirm'}
                        onClick={() => setMode('confirm')}
                      >
                        确认最终结论
                      </button>
                    </div>
                    <small>
                      请在上方正文填写{mode === 'note' ? '沟通进展，问题状态保持不变' : '最终结论'}
                    </small>
                    {mode === 'confirm' && (
                      <div className="quick-plan-row">
                        <label className="workdesk-check">
                          <input
                            type="checkbox"
                            checked={fields.decision}
                            onChange={(e) => patch({ decision: e.target.checked })}
                          />
                          沉淀为决策记录
                        </label>
                        <label className="workdesk-check">
                          <input
                            type="checkbox"
                            checked={fields.task}
                            onChange={(e) => patch({ task: e.target.checked })}
                          />
                          同时创建执行待办
                        </label>
                        {fields.task && (
                          <>
                            <label>
                              待办标题
                              <input
                                maxLength={300}
                                placeholder={question?.title}
                                value={fields.taskTitle}
                                onChange={(e) => patch({ taskTitle: e.target.value })}
                              />
                            </label>
                            {taskFields}
                          </>
                        )}
                      </div>
                    )}
                  </>
                )
              )}
            </>
          )}
        </fieldset>
        {pending && (
          <small>待办已创建，仅需重试关联。{pending.remaining && '另有未保存行，关联后可继续处理。'}</small>
        )}
        {pending && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!confirm('已创建的待办会保留，可稍后在待办事项中手动关联。放弃本次自动关联？')) return;
              retry.pending = undefined;
              finish(pending.remaining, '待办已保留，请手动关联。');
            }}
          >
            稍后手动关联
          </button>
        )}
        {error && (
          <div role="alert" className="workdesk-error">
            {error}
          </div>
        )}
        <button type="button" disabled={busy} onClick={() => reload((v) => v + 1)}>
          刷新计划
        </button>
      </div>
      <div className="workdesk-footer-bar workdesk-actions">
        <div className="workdesk-footer-left">{!pending && left}</div>
        <div className="workdesk-footer-right">
          {!pending && (
            <button
              type="button"
              ref={directory && !plan ? primary : undefined}
              title="保存到收集箱"
              className={plan ? 'workdesk-btn-ghost' : 'primary'}
              disabled={busy || !content.trim()}
              onClick={inbox}
            >
              保存随手记
            </button>
          )}
          {plan && (
            <button
              type="button"
              ref={primary}
              className="primary"
              disabled={pending ? busy : disabled}
              onClick={() => void run()}
            >
              {pending ? '重试关联' : answering ? '确认并保存' : '加入计划'}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
