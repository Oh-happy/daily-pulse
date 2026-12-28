import type { RawMarkdownFile } from '@shared/types';
import type { WorkdeskEvent } from '@shared/types/workdesk';
import { applyGoalChanges, canonicalGoalEventId, canonicalGoalTaskId, parseGoalsMarkdown } from './goals';
import { linkEventToPlan, linkTaskToPlan } from './goal-task-links';
import { tasks, type RoadmapTask } from './roadmap';

export const todoGoalsPath = 'Plans/goals.md';
export const todoRoadmapPath = 'Plans/roadmap.md';

export type TodoPlanDestination = { goalId: string; planId: string } | null;

interface TodoPlanWrite {
  task: RoadmapTask;
  roadmapSha?: string;
  goalSnapshot: RawMarkdownFile;
  destination: TodoPlanDestination;
  vaultPath: string;
}
interface TodoPlanPorts {
  assertScope: () => Promise<void>;
  read: (path: string) => Promise<RawMarkdownFile | null>;
  identify: (index: number, sha256: string, expectedVaultPath: string) => Promise<string>;
  save: (content: string, expectedSha256: string, expectedVaultPath: string) => Promise<unknown>;
}

function uniqueTask(raw: string, id: string) {
  return tasks(raw).filter(row => canonicalGoalTaskId(row.planId) === id).length === 1;
}

/** The immutable dialog snapshot protects edits against movement, rename or deletion of the selected plan. */
export async function saveTodoPlanLink(input: TodoPlanWrite, ports: TodoPlanPorts) {
  const { task, roadmapSha, goalSnapshot, destination, vaultPath } = input;
  await ports.assertScope();
  const [goalFile, roadmap] = await Promise.all([ports.read(todoGoalsPath), ports.read(todoRoadmapPath)]);
  await ports.assertScope();
  if (!goalFile || goalFile.sha256 !== goalSnapshot.sha256) {
    throw new Error('目标或计划已改动。请关闭此窗口后重新选择。');
  }
  const goals = parseGoalsMarkdown(goalFile.content);
  if (destination) {
    const matching = goals.filter(goal => goal.id === destination.goalId);
    if (matching.length !== 1 || matching[0].plans?.filter(plan => plan.id === destination.planId).length !== 1) {
      throw new Error('所选计划已不存在，请重新选择。');
    }
  }
  if (!roadmap) throw new Error('待办原文不存在，未保存关联。');
  let id = canonicalGoalTaskId(task.planId);
  if (id) {
    if (!uniqueTask(roadmap.content, id)) throw new Error('待办已删除，或有重复的待办标识，未保存关联。');
  } else {
    if (!destination) return;
    // Old tasks get an ID only after the user explicitly saves a selected plan.
    // The index is valid only within the exact revision that opened the picker.
    if (task.planId || !roadmapSha || roadmap.sha256 !== roadmapSha ||
        !tasks(roadmap.content).some(row => row.index === task.index && !row.planId)) {
      throw new Error('待办已改动。请关闭此窗口后重开，不会按标题猜测关联。');
    }
    id = canonicalGoalTaskId(await ports.identify(task.index, roadmapSha, vaultPath));
    await ports.assertScope();
    const updatedRoadmap = await ports.read(todoRoadmapPath);
    if (!id || !updatedRoadmap || !uniqueTask(updatedRoadmap.content, id)) {
      throw new Error('无法确认待办的唯一标识，未保存关联。');
    }
  }
  const next = linkTaskToPlan(goals, id, destination?.goalId ?? null, destination?.planId ?? null);
  const text = applyGoalChanges(goalFile.content, goals, next);
  if (text === goalFile.content) return;
  await ports.assertScope();
  await ports.save(text, goalFile.sha256, vaultPath);
}

/** Only link the exact meeting still in this workspace. Never rewrite the agenda or a task. */
export async function saveMeetingPlanLink(input: {
  event: WorkdeskEvent;
  goalSnapshot: RawMarkdownFile;
  destination: TodoPlanDestination;
  vaultPath: string;
}, ports: Pick<TodoPlanPorts, 'assertScope' | 'read' | 'save'> & {
  readEvents: () => Promise<readonly WorkdeskEvent[]>;
}) {
  const { event, goalSnapshot, destination, vaultPath } = input;
  const id = canonicalGoalEventId(event.id);
  if (!id) throw new Error('会议没有有效的标识，未保存关联。');
  await ports.assertScope();
  const [goalFile, events] = await Promise.all([ports.read(todoGoalsPath), ports.readEvents()]);
  await ports.assertScope();
  if (!goalFile || goalFile.sha256 !== goalSnapshot.sha256) {
    throw new Error('目标或计划已改动。请关闭此窗口后重新选择。');
  }
  const matches = events.filter(row => canonicalGoalEventId(row.id) === id);
  if (matches.length !== 1 || matches[0].revision !== event.revision ||
      (destination && matches[0].state !== 'scheduled')) {
    throw new Error('会议已改动、取消或移出当前知识库。请重新打开后再操作。');
  }
  const goals = parseGoalsMarkdown(goalFile.content);
  const next = linkEventToPlan(goals, id, destination?.goalId ?? null, destination?.planId ?? null);
  const text = applyGoalChanges(goalFile.content, goals, next);
  if (text === goalFile.content) return;
  await ports.assertScope();
  await ports.save(text, goalFile.sha256, vaultPath);
}
