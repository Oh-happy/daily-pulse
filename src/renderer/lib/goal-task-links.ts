import { canonicalGoalEventId, canonicalGoalTaskId, computeGoalProgress, type GoalItem, type GoalPlan } from './goals';
import type { WorkdeskEvent } from '@shared/types/workdesk';
import type { RoadmapTask } from './roadmap';

const entityId = /^[A-Za-z0-9_-]{1,128}$/;
type LinkKind = 'taskIds' | 'eventIds';
type PlanLink = { goalId: string; planId: string };

export function makePlan(title: string): GoalPlan {
  const clean = title.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
  if (!clean) throw new Error('计划名称不能为空');
  const id = globalThis.crypto?.randomUUID?.() ??
    Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return { id: 'goal-plan-' + id, title: clean, taskIds: [] };
}

function uniqueIndex<T>(rows: readonly T[], idOf: (row: T) => string | undefined) {
  const index = new Map<string, T | undefined>();
  for (const row of rows) {
    const id = idOf(row);
    if (id) index.set(id, index.has(id) ? undefined : row);
  }
  return index;
}

function normalizeId(value: unknown, kind: LinkKind) {
  return kind === 'taskIds' ? canonicalGoalTaskId(value) : canonicalGoalEventId(value);
}

function idsOf(plan: GoalPlan, kind: LinkKind) {
  return new Set((plan[kind] ?? []).map(id => normalizeId(id, kind)).filter((id): id is string => !!id));
}

function ambiguousTaskLinks(goals: readonly GoalItem[]) {
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const goal of goals) for (const plan of goal.plans ?? []) {
    for (const id of idsOf(plan, 'taskIds')) {
      if (seen.has(id)) ambiguous.add(id);
      seen.add(id);
    }
  }
  return ambiguous;
}

function indexedPlanTasks(plan: GoalPlan, index: ReadonlyMap<string, RoadmapTask | undefined>,
  ambiguous: ReadonlySet<string>) {
  return [...idsOf(plan, 'taskIds')].flatMap(id => {
    const task = ambiguous.has(id) ? undefined : index.get(id);
    return task ? [task] : [];
  });
}

export function linkedPlanTasks(plan: GoalPlan, tasks: readonly RoadmapTask[], goals: readonly GoalItem[] = []): RoadmapTask[] {
  return indexedPlanTasks(plan, uniqueIndex(tasks, row => canonicalGoalTaskId(row.planId)), ambiguousTaskLinks(goals));
}

export function linkedPlanEvents(plan: GoalPlan, events: readonly WorkdeskEvent[]): WorkdeskEvent[] {
  const index = uniqueIndex(events, row => canonicalGoalEventId(row.id));
  return [...idsOf(plan, 'eventIds')].flatMap(id => {
    const event = index.get(id);
    // Cancelled/missing meetings remain historical references until explicitly unlinked.
    return event ? [event] : [];
  });
}

export interface GoalTaskProgress {
  completed: number;
  total: number;
  /** Undefined when no valid tasks remain; do not display 100% or invent a denominator. */
  percent: number | undefined;
  missing: number;
}

function progress(completed: number, total: number, missing: number): GoalTaskProgress {
  return {
    completed, total, missing,
    percent: total ? completed === total ? 100 : Math.min(99, Math.round(completed / total * 100)) : undefined
  };
}

/** Index once for pages displaying many plans; repeated and dangling references never inflate totals. */
export function createGoalTaskProgress(tasks: readonly RoadmapTask[], goals: readonly GoalItem[] = []) {
  const index = uniqueIndex(tasks, row => canonicalGoalTaskId(row.planId));
  const blocked = ambiguousTaskLinks(goals);
  function planStats(plan: GoalPlan) {
    const linked = indexedPlanTasks(plan, index, blocked);
    return {
      ...progress(linked.filter(task => task.done).length, linked.length, idsOf(plan, 'taskIds').size - linked.length),
      linked
    };
  }
  function goalStats(goal: GoalItem) {
    const ambiguous = goals.length ? blocked : ambiguousTaskLinks([goal]);
    const referenced = new Set((goal.plans ?? []).flatMap(plan => [...idsOf(plan, 'taskIds')]));
    let completed = 0, total = 0;
    for (const id of referenced) {
      const task = ambiguous.has(id) ? undefined : index.get(id);
      if (!task) continue;
      total++;
      if (task.done) completed++;
    }
    return progress(completed, total, referenced.size - total);
  }
  return { plan: planStats, goal: goalStats };
}

export function computePlanTaskProgress(plan: GoalPlan, tasks: readonly RoadmapTask[], goals: readonly GoalItem[] = []): GoalTaskProgress {
  const { completed, total, percent, missing } = createGoalTaskProgress(tasks, goals).plan(plan);
  return { completed, total, percent, missing };
}

export function computeGoalTaskProgress(goal: GoalItem, tasks: readonly RoadmapTask[], goals: readonly GoalItem[] = []): GoalTaskProgress {
  return createGoalTaskProgress(tasks, goals).goal(goal);
}

/** Legacy history remains readable but never contributes to linked task progress. */
export function legacyGoalProgress(goal: GoalItem): number | undefined {
  if (goal.steps.length) return Math.round(goal.steps.filter(s => s.done).length / goal.steps.length * 100);
  if (goal.manualProgress !== undefined) return goal.manualProgress;
  return undefined;
}

/** Numeric compatibility helpers. UI should use the structured variants to distinguish 0% from not split. */
export function computePlanProgress(plan: GoalPlan, tasks: readonly RoadmapTask[]): number {
  return computePlanTaskProgress(plan, tasks).percent ?? 0;
}
export function computeLinkedGoalProgress(goal: GoalItem, tasks: readonly RoadmapTask[]): number {
  return goal.plans?.length ? computeGoalTaskProgress(goal, tasks).percent ?? 0 : computeGoalProgress(goal);
}

function findPlanLink(goals: readonly GoalItem[], rawId: string, kind: LinkKind): PlanLink | undefined {
  const id = normalizeId(rawId, kind);
  if (!id) return;
  let link: PlanLink | undefined;
  for (const goal of goals) for (const plan of goal.plans ?? []) {
    if (!idsOf(plan, kind).has(id)) continue;
    if (link) return; // Fail closed on manually edited ambiguous links.
    link = { goalId: goal.id, planId: plan.id };
  }
  return link;
}

export function taskPlanLink(goals: readonly GoalItem[], taskId: string) {
  return findPlanLink(goals, taskId, 'taskIds');
}

export function eventPlanLink(goals: readonly GoalItem[], eventId: string) {
  return findPlanLink(goals, eventId, 'eventIds');
}

function linkToPlan(goals: readonly GoalItem[], rawId: string, goalId: string | null, planId: string | null, kind: LinkKind): GoalItem[] {
  const id = normalizeId(rawId, kind);
  if (!id) throw new Error(kind === 'taskIds' ? '此待办没有有效的唯一标识' : '此会议没有有效的唯一标识');
  if ((goalId === null) !== (planId === null)) throw new Error('请选择目标和计划');
  if (goalId !== null && planId !== null) {
    if (!entityId.test(goalId) || !entityId.test(planId)) throw new Error('目标或计划标识无效');
    const matchingGoals = goals.filter(goal => goal.id === goalId);
    if (matchingGoals.length !== 1 ||
      matchingGoals[0].plans?.filter(plan => plan.id === planId).length !== 1) {
      throw new Error('所选目标或计划不存在或不唯一，请刷新后重试');
    }
  }
  return goals.map(goal => {
    if (!goal.plans?.length) return goal;
    let changed = false;
    const plans = goal.plans.map(plan => {
      const before = plan[kind] ?? [];
      const links = before.filter(link => normalizeId(link, kind) !== id);
      const target = goal.id === goalId && plan.id === planId;
      if ((target && links.length + 1 === before.length && before.includes(id)) ||
          (!target && links.length === before.length)) return plan;
      changed = true;
      return { ...plan, [kind]: target ? [...links, id] : links };
    });
    return changed ? { ...goal, plans } : goal;
  });
}

/** The caller validates the actual record and saves under the current workspace + revision. */
export function linkTaskToPlan(goals: readonly GoalItem[], taskId: string, goalId: string | null, planId: string | null) {
  return linkToPlan(goals, taskId, goalId, planId, 'taskIds');
}
export function linkEventToPlan(goals: readonly GoalItem[], eventId: string, goalId: string | null, planId: string | null) {
  return linkToPlan(goals, eventId, goalId, planId, 'eventIds');
}
