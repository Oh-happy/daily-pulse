import type { ClarifyPlan, WorkdeskQuestion } from '@shared/types';
import { api, ipc, failure } from '../components/ui';
import { applyGoalChanges, parseGoalsMarkdown, type GoalPlan } from './goals';
import { linkTaskToPlan } from './goal-task-links';
import { parsePlanBatch, type PlanEntry } from './goal-plan-batch-parse';
import { todoGoalsPath } from './todo-plan-write';

export interface Attempt {
  signature: string;
  requestId: string;
}
export function reuseAttempt(previous: Attempt | undefined, payload: unknown): Attempt {
  const signature = JSON.stringify(payload);
  return previous?.signature === signature ? previous : { signature, requestId: crypto.randomUUID() };
}

export type EntryKind = 'auto' | PlanEntry['kind'];
export type Mode = 'add' | 'note' | 'confirm';
export interface PlanRetry {
  attempts: Map<string, Attempt[]>;
  pending?: { scope: ClarifyPlan; workspace: string; ids: string[]; remaining: string; retained: string };
}

export function parseEntries(text: string, kind: EntryKind) {
  if (kind === 'auto') return parsePlanBatch(text);
  const title = text.trim();
  const error =
    title && (title.length > 300 || /[\x00-\x1f\x7f]|<!--|-->/.test(title))
      ? '请填写不超过 300 字的单行标题，多行请使用智能识别'
      : '';
  return {
    items: title ? [{ kind, title, raw: text }] : [],
    error,
    counts: { question: 0, todo: 0, decision: 0 }
  };
}

async function checkWorkspace(workspace: string) {
  const status = await ipc(api.workdesk.status());
  if (!status.canWriteTasks || status.workspaceId !== workspace)
    throw Error('工作区已变化，请重新打开随手记');
}
export async function readDirectory(workspace: string) {
  const [file, vault] = await Promise.all([
    ipc(api.markdown.readRawFile(todoGoalsPath)),
    ipc(api.markdown.getVaultStatus())
  ]);
  await checkWorkspace(workspace);
  if (!vault.vaultPath) throw Error('本地知识库不可用');
  return {
    workspace,
    path: vault.vaultPath,
    sha: file?.sha256,
    goals: parseGoalsMarkdown(file?.content ?? '')
  };
}
export type Directory = Awaited<ReturnType<typeof readDirectory>>;
export function planError(e: unknown) {
  return (e as { code?: string })?.code === 'MARKDOWN_CONFLICT'
    ? '目标或计划已变更，请刷新计划后重试，输入已保留。'
    : failure(e);
}
async function validate(directory: Directory, scope: ClarifyPlan) {
  const file = await ipc(api.markdown.readRawFile(todoGoalsPath));
  await checkWorkspace(directory.workspace);
  if (!file || file.sha256 !== directory.sha) throw Error('目标或计划已变更，请刷新计划后重试，输入已保留。');
  const matching = directory.goals.filter((g) => g.id === scope.goalId);
  if (
    matching.length !== 1 ||
    (scope.planId && matching[0].plans?.filter((p) => p.id === scope.planId).length !== 1)
  )
    throw Error('目标或计划不存在或不唯一，请重新选择');
  return file;
}
export async function writePlans(directory: Directory, scope: ClarifyPlan, change: GoalPlan | string[]) {
  const file = await validate(directory, scope);
  const { goals } = directory;
  const next = Array.isArray(change)
    ? change.reduce((list, id) => linkTaskToPlan(list, id, scope.goalId, scope.planId), goals)
    : goals.map((g) => (g.id === scope.goalId ? { ...g, plans: [...(g.plans ?? []), change] } : g));
  const content = applyGoalChanges(file.content, goals, next);
  const parsed = parseGoalsMarkdown(content);
  const plan = parsed
    .find((g) => g.id === scope.goalId)
    ?.plans?.find((p) => p.id === (Array.isArray(change) ? scope.planId : change.id));
  if (!plan || (Array.isArray(change) && change.some((id) => !plan.taskIds.includes(id.toLowerCase()))))
    throw Error('无法保存计划关联，请检查目标文件');
  const result = await ipc(
    api.markdown.saveRawFile(todoGoalsPath, content, file.sha256, { expectedVaultPath: directory.path })
  );
  return { ...directory, goals: parsed, sha: result.sha256 };
}

export const defaults = {
  owner: '',
  follow: '',
  due: '',
  group: '本周待办',
  priority: '',
  conclusion: '',
  date: '',
  decision: false,
  task: false,
  taskTitle: ''
};
export async function submitEntries(
  directory: Directory,
  scope: ClarifyPlan,
  retry: PlanRetry,
  input: {
    mode: Mode;
    kind: EntryKind;
    content: string;
    fields: typeof defaults;
    question?: WorkdeskQuestion;
  }
) {
  const { mode, kind, content, fields: f, question: q } = input;
  const { workspace } = directory;
  const ids: string[] = [];
  const errors: string[] = [];
  const failed: string[] = [];
  const unlinked: string[] = [];
  // Consume previous receipts in order, retaining only failed occurrences of identical lines.
  const previous = new Map<string, Attempt[]>();
  function request(payload: unknown) {
    const key = JSON.stringify([workspace, scope, mode, payload]);
    if (!previous.has(key)) {
      previous.set(key, retry.attempts.get(key) ?? []);
      retry.attempts.set(key, []);
    }
    const attempt = reuseAttempt(previous.get(key)!.shift(), payload);
    const queue = retry.attempts.get(key)!;
    queue.push(attempt);
    return { requestId: attempt.requestId, done: () => queue.pop() };
  }
  if (retry.pending) {
    const pending = retry.pending;
    if (pending.workspace !== workspace) throw Error('工作区已变化');
    await writePlans(directory, pending.scope, pending.ids);
    retry.pending = undefined;
    return { remaining: pending.remaining, error: pending.remaining ? '已关联待办，请继续处理剩余行' : '' };
  }
  await validate(directory, scope);
  const taskFields = { group: f.group.trim() || '本周待办', dueDate: f.due || null };
  if (mode !== 'add') {
    if (!q || q.goalId !== scope.goalId || q.planId !== scope.planId) throw Error('请选择待确认问题');
    if (mode === 'note') {
      const data = { questionId: q.id, content: content.trim() };
      const attempt = request(data);
      await ipc(api.workdesk.addQuestionNote({ ...data, requestId: attempt.requestId }));
      attempt.done();
    } else {
      const data = {
        id: q.id,
        revision: q.revision,
        resolution: content.trim(),
        createDecision: f.decision,
        ...(f.task ? { createTask: { ...taskFields, title: f.taskTitle.trim() || q.title } } : {})
      };
      const attempt = request(data);
      const result = await ipc(api.workdesk.confirmQuestion({ ...data, requestId: attempt.requestId }));
      attempt.done();
      if (result.taskPlanId) ids.push(result.taskPlanId);
    }
  } else {
    const batch = parseEntries(content, kind);
    if (batch.error || !batch.items.length) throw Error(batch.error || '请填写事项');
    for (const item of batch.items) {
      try {
        await checkWorkspace(workspace);
        const title = item.title;
        if (item.kind === 'question') {
          await ipc(
            api.workdesk.saveQuestion({
              ...scope,
              title,
              status: 'open',
              ...(kind === 'question'
                ? {
                    owner: f.owner.trim() || null,
                    followUpAt: f.follow ? new Date(f.follow + 'T09:00').toISOString() : null
                  }
                : {})
            })
          );
        } else if (item.kind === 'decision') {
          const decidedAt =
            kind === 'decision' && f.date
              ? new Date(f.date + 'T12:00').toISOString()
              : new Date().toISOString();
          await ipc(
            api.workdesk.saveDecision({
              ...scope,
              title,
              status: 'active',
              conclusion: (kind === 'decision' && f.conclusion.trim()) || title,
              decidedAt
            })
          );
        } else {
          const data =
            kind === 'todo'
              ? { ...taskFields, title: f.priority ? '【' + f.priority + '优先级】' + title : title }
              : { title, group: '本周待办' };
          const attempt = request(data);
          const result = await ipc(api.workdesk.deriveTask({ ...data, requestId: attempt.requestId }));
          if (!result.planId) throw Error('未返回待办标识');
          ids.push(result.planId);
          unlinked.push(item.raw);
          attempt.done();
        }
      } catch (e) {
        failed.push(item.raw);
        errors.push(planError(e));
      }
    }
  }
  const remaining = failed.join('\n');
  if (ids.length) {
    // A committed roadmap task must never be derived again when only its link failed.
    retry.pending = {
      scope,
      workspace,
      ids,
      remaining,
      retained: mode === 'add' ? [...failed, ...unlinked].join('\n') : content
    };
    await writePlans(directory, scope, ids);
    retry.pending = undefined;
  }
  return { remaining, error: errors.length ? failed.length + ' 条未保存，已保留失败行。' + errors[0] : '' };
}
