import { describe, expect, it } from 'vitest';
import type { WorkdeskCandidate } from '@shared/types/workdesk';
const modulePath = '../../../src/renderer/lib/workdesk-candidates';
const { candidateKind, candidateReviewFields, candidateReviewPayload, candidateSchedule } = await import(modulePath);
const base: WorkdeskCandidate = {
  id: 'candidate-1', sourceId: 'mock-evidence', source: 'claude', date: '2026-12-28',
  title: '核对虚构任务', kind: 'task', revision: 1, state: 'pending', createdAt: '2026-12-28T00:00:00Z', timezone: 'Asia/Shanghai'
};
describe('automatic candidate review (no action before explicit user confirmation)', () => {
  it('distinguishes date-only ordinary tasks, timed tasks and meetings without carrying original conversation', () => {
    const dateOnly = { ...base, dueDate: '2026-12-29' };
    expect(candidateKind(dateOnly)).toBe('task');
    expect(candidateSchedule(dateOnly)).toContain('2026-12-29');
    expect(candidateReviewPayload(dateOnly, candidateReviewFields(dateOnly), 'request-1')).toEqual({
      candidateId: base.id, revision: 1, kind: 'task',
      task: { requestId: 'request-1', title: base.title, dueDate: '2026-12-29', timezone: 'Asia/Shanghai' }
    });
    const timed = { ...dateOnly, dueTime: '09:13:27' };
    expect(candidateKind(timed)).toBe('timed');
    expect(candidateReviewPayload(timed, candidateReviewFields(timed), 'request-2')).toMatchObject({
      kind: 'task', task: { dueDate: '2026-12-29', dueTime: '09:13:27', timezone: 'Asia/Shanghai' }
    });
    expect(candidateKind({ ...timed, kind:'event' })).toBe('event');
  });
  it('requires explicit date/time for a timed task and omits the old time when changed to ordinary', () => {
    const candidate = { ...base, dueDate:'2026-12-29', dueTime:'09:10:01' };
    const fields = candidateReviewFields(candidate);
    expect(() => candidateReviewPayload(candidate, { ...fields, dueTime:'' }, 'r')).toThrow(/具体时间/);
    expect(() => candidateReviewPayload(candidate, { ...fields, dueDate:'2026-02-30' }, 'r')).toThrow(/截止日期/);
    expect(() => candidateReviewPayload(candidate, { ...fields, dueTime:'24:90:70' }, 'r')).toThrow();
    const normal = candidateReviewPayload(candidate, { ...fields, kind:'task' }, 'r');
    expect(normal.kind).toBe('task');
    if (normal.kind === 'task') expect(normal.task).not.toHaveProperty('dueTime');
  });
  it('does not invent meeting duration, location or reminder and requires confirmed valid end time', () => {
    const candidate = { ...base, kind:'event' as const, startAt:'2026-12-29T01:10:25.000Z' };
    const fields = candidateReviewFields(candidate);
    expect(fields.meeting).toMatchObject({
      title:base.title, start:'2026-12-29T09:10:25', end:'', reminderMinutes:'', location:'', link:''
    });
    expect(() => candidateReviewPayload(candidate, fields, 'r')).toThrow(/结束/);
    expect(() => candidateReviewPayload(candidate, { ...fields, meeting:{ ...fields.meeting, end:'2026-12-29T09:00' } }, 'r')).toThrow(/结束/);
    const accepted = candidateReviewPayload(candidate, { ...fields, meeting:{
      ...fields.meeting, title:'已核对的会议', end:'2026-12-29T10:02:04', location:'虚构地点', reminderMinutes:'15'
    } }, 'r');
    expect(accepted).toEqual({ candidateId:base.id, revision:1, kind:'event', event:{
      requestId:'r',title:'已核对的会议', startAt:'2026-12-29T01:10:25.000Z',endAt:'2026-12-29T02:02:04.000Z',
      timezone:'Asia/Shanghai', location:'虚构地点',link:'',reminderMinutes:15
    }});
  });
  it('rejects stale, dismissed or accepted candidates before IPC and validates title', () => {
    const fields = candidateReviewFields(base);
    expect(() => candidateReviewPayload({ ...base, state:'dismissed' }, fields, 'r')).toThrow(/状态已改变/);
    expect(() => candidateReviewPayload({ ...base, state:'accepted' }, fields, 'r')).toThrow(/状态已改变/);
    expect(() => candidateReviewPayload(base, { ...fields, title:'\n' }, 'r')).toThrow(/任务名称/);
  });
});
