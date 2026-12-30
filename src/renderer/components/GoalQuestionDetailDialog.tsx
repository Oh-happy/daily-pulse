import { useState, useRef } from 'react';
import type {
  ClarifyPlan,
  WorkdeskQuestion,
  WorkdeskQuestionStatus,
  WorkdeskSaveQuestionInput
} from '@shared/types';
import { DetailDialog } from './DetailDialog';
import { questionLabels } from './GoalPlans';
import { api, ipc, useRead, useSpace, failure } from './ui';
import { localDateTimeValue } from '../lib/workdesk-tasks';
import { useWorkdeskRevision } from '../lib/workdesk-task-client';
import { saveTodoPlanLink, todoGoalsPath, todoRoadmapPath } from '../lib/todo-plan-write';
import { tasks } from '../lib/roadmap';

async function linkTask(plan: ClarifyPlan, id: string, vaultPath: string) {
  const read = (path: string) => ipc(api.markdown.readRawFile(path));
  const [goalSnapshot, roadmap] = await Promise.all([read(todoGoalsPath), read(todoRoadmapPath)]);
  const task = tasks(roadmap?.content ?? '').find((t) => t.planId === id);
  if (!goalSnapshot || !task) throw Error('目标或待办不可读取');
  await saveTodoPlanLink(
    { goalSnapshot, task, destination: plan, vaultPath },
    {
      read,
      assertScope: async () => {
        if (!(await ipc(api.workdesk.status())).canWriteTasks) throw Error('知识库不可写');
      },
      identify: async () => id,
      save: (content, sha, expectedVaultPath) =>
        ipc(api.markdown.saveRawFile(todoGoalsPath, content, sha, { expectedVaultPath }))
    }
  );
}
export function GoalQuestionDetailDialog({
  plan,
  breadcrumb,
  initial,
  close
}: {
  plan: ClarifyPlan;
  breadcrumb: string;
  initial?: WorkdeskQuestion;
  close: () => void;
}) {
  const { refresh, vault } = useSpace();
  const [q, setQ] = useState(initial);
  const [title, setTitle] = useState(q?.title ?? ''),
    [detail, setDetail] = useState(q?.detail ?? ''),
    [owner, setOwner] = useState(q?.owner ?? '');
  const [status, setStatus] = useState<WorkdeskQuestionStatus>(q?.status ?? 'open');
  const [follow, setFollow] = useState(localDateTimeValue(q?.followUpAt)),
    [resolution, setResolution] = useState(q?.resolution ?? '');
  const [note, setNote] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [createDecision, setDecision] = useState(false),
    [createTask, setTask] = useState(false);
  const [taskTitle, setTaskTitle] = useState(''),
    [group, setGroup] = useState('本周待办'),
    [due, setDue] = useState('');
  const revision = useWorkdeskRevision();
  const current = useRead(
    () => (q ? api.workdesk.getQuestion(q.id) : Promise.resolve({ ok: true as const, data: null })),
    [q?.id, revision]
  );
  const noteRequest = useRef(crypto.randomUUID()),
    request = useRef(crypto.randomUUID());
  function fields(): WorkdeskSaveQuestionInput {
    return {
      goalId: plan.goalId,
      planId: plan.planId,
      title: title.trim(),
      detail,
      owner: owner.trim() || null,
      followUpAt: follow ? new Date(follow).toISOString() : null,
      resolution,
      status
    };
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }
  async function ensureQuestion() {
    if (q) return q;
    const saved = await ipc(
      api.workdesk.saveQuestion({ ...fields(), status: status === 'confirmed' ? 'open' : status })
    );
    setQ(saved);
    return saved;
  }
  async function addNote() {
    await addNoteForSaved(await ensureQuestion());
  }
  async function addNoteForSaved(saved: WorkdeskQuestion) {
    await ipc(
      api.workdesk.addQuestionNote({ requestId: noteRequest.current, questionId: saved.id, content: note })
    );
    noteRequest.current = crypto.randomUUID();
    setNote('');
  }
  async function save(confirming: boolean) {
    const saved = await ensureQuestion();
    if (note.trim()) await addNoteForSaved(saved);
    const draft = { ...fields(), id: saved.id, revision: saved.revision };
    if (confirming) {
      const result = await ipc(
        api.workdesk.confirmQuestion({
          id: saved.id,
          revision: saved.revision,
          draft,
          requestId: request.current,
          resolution,
          createDecision,
          createTask: createTask
            ? {
                title: taskTitle.trim() || title.trim(),
                group: group.trim() || '本周待办',
                dueDate: due || null
              }
            : undefined
        })
      );
      if (result.taskPlanId) {
        try {
          await linkTask(plan, result.taskPlanId, vault.vaultPath!);
        } catch (e) {
          setQ(result.question);
          setTask(false);
          setDecision(false);
          setStatus('confirmed');
          request.current = crypto.randomUUID();
          refresh();
          throw Error('问题已确认，待办已创建。计划关联失败，请在待办事项中关联。' + failure(e));
        }
      }
    } else if (q) await ipc(api.workdesk.saveQuestion(draft));
    refresh();
    close();
  }
  function dismiss() {
    if (busy) return;
    const dirty =
      title !== (q?.title ?? '') ||
      detail !== (q?.detail ?? '') ||
      owner !== (q?.owner ?? '') ||
      status !== (q?.status ?? 'open') ||
      follow !== localDateTimeValue(q?.followUpAt) ||
      resolution !== (q?.resolution ?? '') ||
      note.trim() ||
      createTask ||
      createDecision;
    if (!dirty || confirm('放弃未保存的问题修改？')) close();
  }
  return (
    <DetailDialog title={q ? '问题详情' : '新建问题'} close={dismiss}>
      <fieldset disabled={busy} className="stack clarify-fields">
        <small>{breadcrumb}</small>
        <label>
          问题描述
          <input autoFocus maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <textarea
          aria-label="补充说明"
          placeholder="补充说明（可选）"
          maxLength={4000}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
        />
        <div className="row">
          <label>
            状态
            <select value={status} onChange={(e) => setStatus(e.target.value as WorkdeskQuestionStatus)}>
              {Object.entries(questionLabels).map(([key, text]) => (
                <option key={key} value={key}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          <label>
            确认对象
            <input maxLength={80} value={owner} onChange={(e) => setOwner(e.target.value)} />
          </label>
          <label>
            下次跟进
            <input type="datetime-local" value={follow} onChange={(e) => setFollow(e.target.value)} />
          </label>
        </div>
        <strong>沟通记录</strong>
        {current?.notes.map((n) => (
          <div className="row" key={n.id}>
            <small>{localDateTimeValue(n.createdAt).slice(5, 16).replace('-', '/').replace('T', ' ')}</small>
            <span className="grow">{n.content}</span>
            <button
              type="button"
              onClick={() =>
                void run(async () => {
                  if (confirm('删除这条沟通记录？'))
                    await ipc(api.workdesk.deleteQuestionNote({ id: n.id, questionId: n.questionId }));
                })
              }
            >
              删除
            </button>
          </div>
        ))}
        <div className="row">
          <input
            className="grow"
            placeholder="添加沟通记录"
            maxLength={4000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button type="button" disabled={!title.trim() || !note.trim()} onClick={() => void run(addNote)}>
            ＋
          </button>
        </div>
        {!q && <small>首次添加沟通记录会同时保存问题草稿。</small>}
        <label>
          最终确认结论
          <textarea
            rows={3}
            maxLength={4000}
            value={resolution}
            onChange={(e) => setResolution(e.target.value)}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={createDecision}
            disabled={!!q?.decisionId}
            onChange={(e) => setDecision(e.target.checked)}
          />
          {q?.decisionId ? '已关联决策' : '沉淀为决策记录'}
        </label>
        <label>
          <input
            type="checkbox"
            checked={createTask}
            disabled={!!q?.linkedTaskPlanId}
            onChange={(e) => setTask(e.target.checked)}
          />
          {q?.linkedTaskPlanId ? '已创建执行待办' : '同时创建执行待办'}
        </label>
        {createTask && (
          <>
            <label>
              待办标题
              <input
                maxLength={300}
                placeholder={title}
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
              />
            </label>
            <div className="row">
              <label>
                分组
                <input maxLength={80} value={group} onChange={(e) => setGroup(e.target.value)} />
              </label>
              <label>
                截止日期
                <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
              </label>
            </div>
          </>
        )}
        {error && <small role="alert">{error}</small>}
        <div className="row">
          {q && (
            <button
              type="button"
              onClick={() =>
                void run(async () => {
                  if (confirm('删除问题和全部沟通记录？')) {
                    await ipc(api.workdesk.deleteQuestion({ id: q.id, revision: q.revision }));
                    close();
                  }
                })
              }
            >
              删除问题
            </button>
          )}
          <span className="grow" />
          <button type="button" onClick={dismiss}>
            取消
          </button>
          <button
            type="button"
            disabled={!title.trim() || status === 'confirmed' || createDecision || createTask}
            onClick={() => void run(() => save(false))}
          >
            保存草稿
          </button>
          <button
            type="button"
            className="primary"
            disabled={!title.trim() || !resolution.trim()}
            onClick={() => void run(() => save(true))}
          >
            确认并保存
          </button>
        </div>
      </fieldset>
    </DetailDialog>
  );
}
