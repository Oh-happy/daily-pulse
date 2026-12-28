import { describe, expect, it } from 'vitest';
import { applyGoalChanges, parseGoalsMarkdown, removeGoalBlock, serializeGoalsMarkdown,
  type GoalItem, type GoalPlan } from '../../../src/renderer/lib/goals';
import { computeGoalTaskProgress, computeLinkedGoalProgress, computePlanProgress, computePlanTaskProgress,
  eventPlanLink, linkedPlanEvents, linkedPlanTasks, linkEventToPlan, linkTaskToPlan, makePlan, taskPlanLink } from '../../../src/renderer/lib/goal-task-links';
import { tasks, type RoadmapTask } from '../../../src/renderer/lib/roadmap';

const taskA = 'a0000000-0000-4000-8000-000000000001';
const taskB = 'a0000000-0000-4000-8000-000000000002';
const taskC = 'a0000000-0000-4000-8000-000000000003';
const taskD = 'a0000000-0000-4000-8000-000000000004';

const roadmap = [
  '## 工作',
  `- [x] 确认需求 <!-- plan-id:${taskA.toUpperCase()} -->`,
  `- [ ] 开发 MCP 接口 <!-- plan-id:${taskB} -->`,
  `- [x] 部门会议 <!-- plan-id:${taskC} -->`,
  '- [x] 没有稳定 ID 的旧待办',
  ''
].join('\n');

const row = (id: string, done = true): RoadmapTask =>
  ({ planId: id, index: 0, displayName: '待办', name: '待办', group: '默认', done });
const plan = (id: string, taskIds: string[] = [], done?: boolean): GoalPlan =>
  ({ id, title: id, taskIds, ...(done === undefined ? {} : { done }) });
const goal = (id: string, plans?: GoalPlan[]): GoalItem =>
  ({ id, title: id, horizon: 'long_term', status: 'active', steps: [], ...(plans ? { plans } : {}) });

describe('goals → plans → roadmap tasks', () => {
  it('uses only opted-in stable task IDs and reflects complete and reopen without editing goals.md', () => {
    const g = goal('ai', [plan('建设幻觉检测', [taskA, taskB])]);
    const rows = tasks(roadmap);
    expect(linkedPlanTasks(g.plans![0], rows).map(x => x.displayName)).toEqual(['确认需求', '开发 MCP 接口']);
    expect(computePlanProgress(g.plans![0], rows)).toBe(50);
    expect(computeLinkedGoalProgress(g, rows)).toBe(50);
    expect(computeLinkedGoalProgress(g, tasks(roadmap.replace('- [ ] 开发', '- [x] 开发')))).toBe(100);
    expect(computeLinkedGoalProgress(g, tasks(roadmap.replace('- [x] 确认', '- [ ] 确认')))).toBe(0);
    expect(taskPlanLink([g], taskC)).toBeUndefined();
  });

  it('weights goals by effective tasks, not plan means, historical steps, empty plans or manual attainment', () => {
    const g = { ...goal('ai', [plan('first', [taskA]), plan('second', [taskB, taskC, taskD]), plan('empty', [], true)]),
      steps: [{ text: '旧的已完成阶段', done: true }, { text: '旧的未完成阶段', done: false }] };
    const rows = [row(taskA), row(taskB, false), row(taskC, false), row(taskD, false)];
    expect(computeGoalTaskProgress(g, rows)).toEqual({ completed: 1, total: 4, percent: 25, missing: 0 });
    expect(computeLinkedGoalProgress({ ...g, status: 'completed' }, rows)).toBe(25);
    expect(computeGoalTaskProgress({ ...goal('legacy'), status: 'completed' }, []).percent).toBeUndefined();
    expect(computeLinkedGoalProgress({ ...goal('legacy'), status: 'completed' }, [])).toBe(100);
    expect(computeLinkedGoalProgress({ ...goal('legacy'), manualProgress: 71 }, [])).toBe(71);
    expect(computePlanTaskProgress(plan('empty', [], true), []).percent).toBeUndefined();
    expect(computePlanProgress(plan('linked', [taskB], true), rows)).toBe(0);
  });

  it('excludes missing, deleted, or ambiguous references and never counts them as a denominator', () => {
    const g = goal('ai', [plan('missing', [taskA, taskD], true)]);
    expect(computeGoalTaskProgress(g, tasks(roadmap))).toEqual({ completed: 1, total: 1, percent: 100, missing: 1 });
    const ambiguousRows = [...tasks(roadmap), row(taskA)];
    expect(linkedPlanTasks(g.plans![0], ambiguousRows)).toEqual([]);
    expect(computeGoalTaskProgress(g, ambiguousRows)).toEqual({ completed: 0, total: 0, percent: undefined, missing: 2 });
    expect(computeGoalTaskProgress(goal('ai', [plan('a', [taskA]), plan('b', [taskA])]), tasks(roadmap)).percent).toBeUndefined();
    const other = goal('duplicate-other', [plan('a', [taskA])]);
    expect(computeGoalTaskProgress(g, tasks(roadmap), [g, other]).percent).toBeUndefined();
    expect(computePlanTaskProgress(plan('bad', ['invalid'], true), []).percent).toBeUndefined();
    const ids = Array.from({ length: 201 }, (_, n) => `a0000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`);
    expect(computePlanProgress(plan('almost', ids), ids.map(id => row(id, id !== ids[0])))).toBe(99);
  });

  it('stores meetings separately even if the UUID matches a task; cancellation cannot affect goal progress', () => {
    const existing = [goal('ai', [plan('first', [taskA, taskB]), plan('second')])];
    const linked = linkEventToPlan(existing, taskA.toUpperCase(), 'ai', 'second');
    const recreated = parseGoalsMarkdown(serializeGoalsMarkdown(linked));
    expect(taskPlanLink(recreated, taskA)).toEqual({ goalId: 'ai', planId: 'first' });
    expect(eventPlanLink(recreated, taskA)).toEqual({ goalId: 'ai', planId: 'second' });
    expect(computeGoalTaskProgress(recreated[0], tasks(roadmap)).percent).toBe(50);
    const cancelled = { id: taskA, title: 'Meeting', state: 'cancelled' as const, revision: 2, timezone: 'Asia/Shanghai',
      startAt: '2026-12-29T01:00:00.000Z', endAt: '2026-12-29T02:00:00.000Z', reminderMinutes: null,
      createdAt: '2026-12-28T01:00:00.000Z', updatedAt: '2026-12-28T01:00:00.000Z' };
    expect(linkedPlanEvents(recreated[0].plans![1], [cancelled])).toEqual([cancelled]);
    expect(computePlanTaskProgress(recreated[0].plans![1], tasks(roadmap)).percent).toBeUndefined();
    const unlinked = linkEventToPlan(recreated, taskA, null, null);
    expect(eventPlanLink(unlinked, taskA)).toBeUndefined();
    expect(taskPlanLink(unlinked, taskA)).toEqual({ goalId: 'ai', planId: 'first' });
  });

  it('preserves manual historical completion percentages when only goal attainment changes', () => {
    const raw = '## 长期愿景\n<!-- goal-id:ai -->\n### 学习\n- 状态：进行中\n- 进度：37%\n> 保留历史\n';
    const before = parseGoalsMarkdown(raw);
    const changed = applyGoalChanges(raw, before, [{ ...before[0], status: 'completed' }]);
    expect(changed).toContain('- 进度：37%');
    expect(changed).toContain('> 保留历史');
  });

  it('moves and unlinks the same task across goals while preserving other references', () => {
    const original = [goal('ai', [plan('build', [taskA, taskB])]), goal('photo', [plan('shoot', [taskC])])];
    const moved = linkTaskToPlan(original, taskA.toUpperCase(), 'photo', 'shoot');
    expect(taskPlanLink(moved, taskA)).toEqual({ goalId: 'photo', planId: 'shoot' });
    expect(moved[0].plans![0].taskIds).toEqual([taskB]);
    expect(moved[1].plans![0].taskIds).toEqual([taskC, taskA]);
    expect(original[0].plans![0].taskIds).toEqual([taskA, taskB]);
    const unlinked = linkTaskToPlan(moved, taskA, null, null);
    expect(taskPlanLink(unlinked, taskA)).toBeUndefined();
    expect(taskPlanLink(unlinked, taskC)).toEqual({ goalId: 'photo', planId: 'shoot' });
    expect(linkTaskToPlan(unlinked, taskA, null, null)).toEqual(unlinked);
  });

  it('rejects invalid destinations and does not guess ambiguous imported references', () => {
    const one = goal('goal', [plan('first', [taskA])]);
    const duplicate = goal('other', [plan('second', [taskA])]);
    expect(taskPlanLink([one, duplicate], taskA)).toBeUndefined();
    expect(() => linkTaskToPlan([one], 'same title', 'goal', 'first')).toThrow('唯一标识');
    expect(() => linkTaskToPlan([one], taskA, 'goal', null)).toThrow('目标和计划');
    expect(() => linkTaskToPlan([one], taskA, 'goal', 'missing')).toThrow('不存在');
    expect(() => linkTaskToPlan([one, one], taskA, 'goal', 'first')).toThrow('不唯一');
    expect(() => linkTaskToPlan([goal('goal', [plan('first'), plan('first')])], taskA, 'goal', 'first')).toThrow('不唯一');
    const repaired = linkTaskToPlan([one, duplicate], taskA, 'goal', 'first');
    expect(taskPlanLink(repaired, taskA)).toEqual({ goalId: 'goal', planId: 'first' });
    expect(repaired[1].plans![0].taskIds).toEqual([]);
  });

  it('gives freshly created plans distinct IDs and safely round-trips a readable title', () => {
    const p = makePlan('  计划 <!-- <+> &lt; &\n 多行 --> ');
    expect(p.title).toBe('计划 <!-- <+> &lt; &  多行 -->');
    expect(makePlan(p.title).id).not.toBe(p.id);
    const g = goal('source', [{ ...p, taskIds: [taskA.toUpperCase(), taskA], done: true }]);
    const raw = serializeGoalsMarkdown([g]);
    expect(raw).toContain('- 计划：计划 &lt;!-- &lt;+&gt; &amp;lt; &amp;');
    expect(raw.match(/<!--/g)).toHaveLength(2); // Goal ID and plan metadata only.
    expect(parseGoalsMarkdown(raw)).toEqual([{ ...g, plans: [{ ...p, taskIds: [taskA], done: true }] }]);
  });

  it('surgeries preserve user material and line endings, remove relations without mutating the roadmap', () => {
    const raw = '\uFEFF## 长期愿景\r\n<!-- goal-id:ai -->\r\n### AI 工程化\r\n- [x] 原有步骤\r\n> 保留这段笔记\r\n\r\n' +
      '## 季度目标\r\n<!-- goal-id:b -->\r\n### 保留另一个目标\r\n';
    const before = parseGoalsMarkdown(raw);
    const p = makePlan('幻觉检测建设');
    const added = applyGoalChanges(raw, before, [{ ...before[0], plans: [p] }, before[1]]);
    const parsed = parseGoalsMarkdown(added);
    const updated = linkTaskToPlan(parsed, taskA, 'ai', p.id);
    const linked = applyGoalChanges(added, parsed, updated);
    expect(linked).toContain('\r\n- [x] 原有步骤\r\n');
    expect(linked).toContain('> 保留这段笔记\r\n');
    expect(linked).not.toMatch(/(?<!\r)\n/);
    expect(linked).not.toContain('确认需求'); // Task content is not persisted in the goal file.
    expect(linked.startsWith('\uFEFF')).toBe(true);
    expect(linked.endsWith(raw.slice(raw.indexOf('## 季度目标')))).toBe(true);
    const linkedGoals = parseGoalsMarkdown(linked);
    expect(taskPlanLink(linkedGoals, taskA)).toEqual({ goalId: 'ai', planId: p.id });
    const removed = applyGoalChanges(linked, linkedGoals, [{ ...linkedGoals[0], plans: [] }, linkedGoals[1]]);
    expect(taskPlanLink(parseGoalsMarkdown(removed), taskA)).toBeUndefined();
    expect(tasks(roadmap).find(x => x.planId?.toLowerCase() === taskA)?.done).toBe(true);
    expect(removeGoalBlock(linked, 'ai')).not.toContain('goal-plan:');
  });

  it('preserves invalid/fenced plan-like lines and keeps duplicate plan IDs stable after deleting the first', () => {
    const initial = serializeGoalsMarkdown([goal('ai', [plan('p', [taskA])])]);
    const planLine = initial.split('\n').find(line => line.includes('goal-plan:'))!;
    const invalidLine = '- 计划：别改这行 <!-- goal-plan:v1:%INVALID -->';
    const raw = initial.replace(planLine, [planLine, planLine, invalidLine, '\x60\x60\x60md', planLine, '\x60\x60\x60'].join('\n'));
    const current = parseGoalsMarkdown(raw);
    expect(current[0].plans!.map(p => p.id)).toEqual(['p', 'p-2']);
    expect(applyGoalChanges(raw, current, current)).toBe(raw);
    const removed = applyGoalChanges(raw, current, [{ ...current[0], plans: current[0].plans!.slice(1) }]);
    expect(removed).toContain(invalidLine);
    expect(removed).toContain('\x60\x60\x60md\n' + planLine + '\n\x60\x60\x60');
    expect(parseGoalsMarkdown(removed)[0].plans!.map(p => p.id)).toEqual(['p-2']);
  });
});
