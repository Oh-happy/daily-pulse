import type { CollectedItem } from '@shared/types';
import { tasks, type RoadmapTask } from './roadmap';

export interface DashboardAgendaItem {
  key: string;
  kind: 'meeting' | 'task';
  label: '日程' | '逾期' | '待办' | '已完成';
  title: string;
  timestamp?: string;
  meta?: string;
  done?: boolean;
  overdue?: boolean;
  todoDate?: string;
  todoIndex?: number;
}

function normalizeAgendaTitle(value: string): string {
  return value
    .replace(/\s*<!--\s*plan-id:[a-f0-9-]{36}\s*-->\s*$/i, '')
    .replace(/(?:^|\s)(?:📅\s*|@)\d{4}-\d{2}-\d{2}\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase();
}

function isIncludedRoadmapTask(task: RoadmapTask, day: string): boolean {
  if (task.dueDate === day) return true;
  if (!task.done && !!task.dueDate && task.dueDate < day) return true;
  if (task.group === '今日待办') {
    return !task.done || !task.dueDate || task.dueDate === day;
  }
  return false;
}

export function buildDashboardAgenda(
  collected: CollectedItem[],
  roadmapMarkdown: string,
  day: string
): DashboardAgendaItem[] {
  const meetings: DashboardAgendaItem[] = [];
  const externalTasks: DashboardAgendaItem[] = [];
  const roadmapOverdue: DashboardAgendaItem[] = [];
  const roadmapOpen: DashboardAgendaItem[] = [];
  const roadmapDone: DashboardAgendaItem[] = [];
  const roadmapKeys = new Set<string>();

  for (const task of tasks(roadmapMarkdown)) {
    if (!isIncludedRoadmapTask(task, day)) continue;
    const title = (task.displayName || task.group).trim();
    if (!title) continue;
    for (const candidate of [task.displayName, task.name, task.name.slice(0, 120), task.displayName.slice(0, 120)]) {
      const normalized = normalizeAgendaTitle(candidate);
      if (normalized) roadmapKeys.add(normalized);
    }
    const overdue = !task.done && !!task.dueDate && task.dueDate < day;
    const entry: DashboardAgendaItem = {
      key: `roadmap-${task.index}`,
      kind: 'task',
      label: task.done ? '已完成' : overdue ? '逾期' : '待办',
      title,
      meta: task.dueDate === day ? '今日' : task.dueDate ?? task.group,
      done: task.done,
      overdue,
      todoDate: task.dueDate,
      todoIndex: task.index
    };
    if (task.done) roadmapDone.push(entry);
    else if (overdue) roadmapOverdue.push(entry);
    else roadmapOpen.push(entry);
  }

  const seenCollectedTasks = new Set<string>();
  collected.forEach((item, index) => {
    if (item.category === 'meeting') {
      meetings.push({
        key: `meeting-${item.id || index}`,
        kind: 'meeting',
        label: '日程',
        title: item.title,
        timestamp: item.timestamp
      });
      return;
    }
    if (item.category !== 'task') return;
    const normalized = normalizeAgendaTitle(item.title);
    if (normalized && (roadmapKeys.has(normalized) || seenCollectedTasks.has(normalized))) return;
    if (normalized) seenCollectedTasks.add(normalized);
    const done = item.metrics?.completed === 1 || item.tags?.includes('completed');
    externalTasks.push({
      key: `task-${item.id || index}`,
      kind: 'task',
      label: done ? '已完成' : '待办',
      title: item.title,
      timestamp: item.timestamp,
      done: Boolean(done)
    });
  });

  return [...meetings, ...roadmapOverdue, ...roadmapOpen, ...externalTasks, ...roadmapDone];
}
