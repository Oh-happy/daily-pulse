import { describe, expect, it } from 'vitest';
import type { WorkdeskEvent } from '@shared/types/workdesk';
import { meetingFields, meetingInput, meetingOnDate, meetingWallToIso, meetingRange } from '../../../src/renderer/lib/workdesk-events';
import { workdeskItemKind, workdeskTaskView } from '../../../src/renderer/lib/workdesk-tasks';
import { localDateTimeToIso } from '../../../src/renderer/lib/workdesk-capture';

const event = {
  id:'m1', revision:2, title:'会议', timezone:'Asia/Shanghai',
  startAt:'2027-01-01T01:23:45.000Z', endAt:'2027-01-01T03:00:00.000Z',
  reminderMinutes:10, location:'小会议室', link:'https://example.test',
  state:'scheduled', createdAt:'2026-12-28T01:00:00Z', updatedAt:'2026-12-28T01:00:00Z'
} satisfies WorkdeskEvent;
describe('WorkDesk mixed agenda', () => {
  it('round trips meeting zone seconds, revision, reminder, and optional location/link', () => {
    expect(meetingFields(event).start).toBe('2027-01-01T09:23:45');
    expect(meetingInput(meetingFields(event), event)).toMatchObject({id:event.id, revision:2, startAt:event.startAt,endAt:event.endAt,reminderMinutes:10});
    expect(meetingRange(event)).toContain('09:23:45 – 11:00');
    expect(meetingInput({...meetingFields(event),end:'2027-01-01T11:30:09',reminderMinutes:'',link:'',location:''},event))
      .toMatchObject({endAt:'2027-01-01T03:30:09.000Z',reminderMinutes:null,link:'',location:''});
  });
  it('rejects invalid interval, unsupported links, invalid calendar date or missing DST time', () => {
    expect(() => meetingInput({...meetingFields(event),end:'2027-01-01T09:00'},event)).toThrow();
    expect(() => meetingInput({...meetingFields(event),link:'javascript:alert(1)'},event)).toThrow();
    expect(meetingWallToIso('2027-02-30T09:30:00','Asia/Shanghai')).toBeUndefined();
    expect(meetingWallToIso('2027-03-14T02:30','America/New_York')).toBeUndefined();
    expect(meetingWallToIso('2027-01-01T09:23:45','Asia/Shanghai')).toBe(event.startAt);
  });
  it('uses local-calendar overlap (exclusive end) and omits cancelled meetings', () => {
    const crossing = {...event,startAt:new Date('2027-01-01T23:30:00').toISOString(),endAt:new Date('2027-01-02T00:00:00').toISOString()};
    expect(meetingOnDate(crossing,'2027-01-01')).toBe(true);
    expect(meetingOnDate(crossing,'2027-01-02')).toBe(false);
    expect(meetingOnDate({...crossing,state:'cancelled'},'2027-01-01')).toBe(false);
  });
  it('classifies only tasks with date and exact time as timed and reaches exact second', () => {
    const task = {index:1,name:'确认',displayName:'确认',done:false,group:'今日',dueDate:'2027-01-01'};
    const ordinary = workdeskTaskView(task,undefined,'2027-01-01',Date.parse('2027-01-01T01:23:44Z'));
    const metadata = {planId:'a',state:'pending' as const,dueTime:'09:23:45',timezone:'Asia/Shanghai',waitingFor:null,followUpAt:null,completedAt:null,sourceRecordId:null,revision:1};
    expect(workdeskItemKind(ordinary)).toBe('task');
    expect(workdeskItemKind(workdeskTaskView(task,metadata,'2027-01-01'))).toBe('timed');
    expect(workdeskTaskView(task,metadata,'2027-01-01',Date.parse('2027-01-01T01:23:44Z')).deliveryOverdue).toBe(false);
    expect(workdeskTaskView(task,metadata,'2027-01-01',Date.parse('2027-01-01T01:23:45Z')).deliveryOverdue).toBe(true);
    expect(localDateTimeToIso('2027-01-01T09:23:45')).toBe(new Date('2027-01-01T09:23:45').toISOString());
  });
});
