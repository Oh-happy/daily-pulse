import { describe, expect, it } from 'vitest';
import type { WorkdeskTaskMeta } from '@shared/types/workdesk';
const taskPath = '../../../src/renderer/lib/workdesk-tasks';
const { filterWorkdeskTaskViews, localDateTimeValue, validLocalDateTime, workdeskTaskView, workdeskTaskViews } = await import(taskPath);
const base = { planId: 'a', index: 1, group: '本周待办', displayName: '一条旧任务', name: '一条旧任务', done: false };
const meta: WorkdeskTaskMeta = {
  planId: 'a', state: 'waiting', dueTime: '14:30', timezone: 'Asia/Shanghai',
  waitingFor: '组员', followUpAt: '2026-12-29T02:00:00.000Z',
  completedAt: null, sourceRecordId: null, revision: 1
};

describe('WorkDesk action buckets', () => {
  it('keeps time-specific deadlines independent of a separately snoozed follow-up', () => {
    const now = Date.parse('2026-12-29T02:01:00.000Z');
    const original = workdeskTaskView({ ...base, dueDate: '2026-12-29' }, meta, '2026-12-29', now);
    expect(original.followUpDue).toBe(true);
    expect(original.deliveryOverdue).toBe(false);
    const later = { ...meta, followUpAt: '2026-12-29T08:00:00.000Z' };
    const deferred = workdeskTaskView({ ...base, dueDate: '2026-12-29' }, later, '2026-12-29', now);
    expect(deferred.followUpDue).toBe(false);
    expect(deferred.actionLabel).toContain('截止 2026-12-29 14:30');
    expect(workdeskTaskView({ ...base, dueDate: '2026-12-29' }, later, '2026-12-29',
      Date.parse('2026-12-29T07:00:00.000Z')).deliveryOverdue).toBe(true);
  });

  it('keeps date-only tasks open through their local day', () => {
    const task = { ...base, dueDate: '2026-12-29' };
    expect(workdeskTaskView(task, undefined, '2026-12-29').bucket).toBe('today');
    expect(workdeskTaskView(task, undefined, '2026-12-30').bucket).toBe('overdue');
  });

  it('uses roadmap completion, not a stale metadata state, as task truth', () => {
    expect(workdeskTaskView({ ...base, done: true }, meta, '2026-12-30')).toMatchObject({
      state: 'done', bucket: 'done', followUpDue: false, deliveryOverdue: false
    });
    expect(workdeskTaskView(base, { ...meta, state: 'done' }, '2026-12-29').state).toBe('pending');
  });

  it('prioritizes delivery debt, then next action, with mutually exclusive groups', () => {
    const day = '2026-12-29';
    const now = Date.parse('2026-12-29T07:00:00.000Z');
    const rows = workdeskTaskViews([
      { ...base, planId: 'done', index: 2, done: true, dueDate: '2026-12-28' },
      { ...base, planId: 'soon', index: 3, dueDate: '2027-01-03' },
      { ...base, planId: 'date-only', index: 4, dueDate: day },
      { ...base, planId: 'urgent', index: 5, dueDate: '2026-12-28' },
      { ...base, index: 6, dueDate: day },
      { ...base, planId: 'none', index: 7 },
      { ...base, planId: 'later', index: 8, dueDate: '2027-01-20' }
    ], [meta], day, now);
    expect(rows.map(({ task }: { task: { planId?: string } }) => task.planId)).toEqual(['urgent', 'a', 'date-only', 'soon', 'later', 'none', 'done']);
    expect(filterWorkdeskTaskViews(rows, 'overdue').map(({ task }: { task: { planId?: string } }) => task.planId)).toEqual(['urgent', 'a']);
    expect(filterWorkdeskTaskViews(rows, 'waiting').map(({ task }: { task: { planId?: string } }) => task.planId)).toEqual(['a']);
    expect(filterWorkdeskTaskViews(rows, 'follow_up').map(({ task }: { task: { planId?: string } }) => task.planId)).toEqual(['a']);
    expect(filterWorkdeskTaskViews(rows, 'date', day).map(({ task }: { task: { planId?: string } }) => task.planId)).toEqual(['a', 'date-only']);
  });

  it('validates the local datetime without normalizing invalid calendar input', () => {
    expect(validLocalDateTime('2026-02-30T10:30')).toBe(false);
    expect(validLocalDateTime('2028-02-29T10:30')).toBe(true);
    expect(validLocalDateTime('2026-12-29T25:00')).toBe(false);
    expect(localDateTimeValue('bad-date')).toBe('');
  });
});
