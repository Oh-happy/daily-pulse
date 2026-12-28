import type { WorkdeskCandidate, WorkdeskCandidateAcceptance } from '@shared/types/workdesk';
import { validDate } from './roadmap';
import { meetingFields, meetingInput, meetingWallToIso, zonedWallTime, type MeetingFields, type WorkdeskItemKind } from './workdesk-events';

export interface CandidateReviewFields {
  kind: WorkdeskItemKind;
  title: string;
  dueDate: string;
  dueTime: string;
  timezone: string;
  meeting: MeetingFields;
}

export function candidateKind(candidate: WorkdeskCandidate): WorkdeskItemKind {
  return candidate.kind === 'event' ? 'event' : candidate.dueTime ? 'timed' : 'task';
}

export function candidateReviewFields(candidate: WorkdeskCandidate): CandidateReviewFields {
  const timezone = candidate.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    kind: candidateKind(candidate), title: candidate.title,
    dueDate: candidate.dueDate ?? '', dueTime: candidate.dueTime ?? '', timezone,
    meeting: {
      ...meetingFields(), title: candidate.title, timezone, link: candidate.link ?? '',
      start: candidate.startAt ? zonedWallTime(candidate.startAt, timezone) : '',
      end: candidate.endAt ? zonedWallTime(candidate.endAt, timezone) : '',
      reminderMinutes: '' // A candidate does not invent a duration or reminder.
    }
  };
}

export function candidateReviewPayload(candidate: WorkdeskCandidate, fields: CandidateReviewFields, requestId: string): WorkdeskCandidateAcceptance {
  if (!requestId || candidate.state !== 'pending') throw new Error('候选状态已改变，请刷新后重新确认。');
  const base = { candidateId: candidate.id, revision: candidate.revision };
  if (fields.kind === 'event') {
    return { ...base, kind: 'event', event: { ...meetingInput(fields.meeting), requestId } };
  }
  const title = fields.title.trim();
  if (!title || title.length > 240 || /[\r\n]/.test(title)) throw new Error('请填写单行任务名称（最多 240 字）。');
  if (fields.dueDate && !validDate(fields.dueDate)) throw new Error('请选择实际截止日期。');
  if (fields.kind === 'timed') {
    if (!fields.dueDate || !fields.dueTime) throw new Error('限时待办必须确认截止日期及具体时间。');
    if (!meetingWallToIso(fields.dueDate + 'T' + fields.dueTime, fields.timezone)) {
      throw new Error('截止时分秒无效，请检查日期、时间与时区。');
    }
  }
  return {
    ...base, kind: 'task', task: {
      requestId, title,
      ...(fields.dueDate ? { dueDate: fields.dueDate, timezone: fields.timezone } : {}),
      ...(fields.kind === 'timed' ? { dueTime: fields.dueTime } : {})
    }
  };
}

export function candidateSchedule(candidate: WorkdeskCandidate): string {
  const kind = candidateKind(candidate);
  if (kind === 'task') return candidate.dueDate ? candidate.dueDate + ' · 日期截止' : '未指定截止日期';
  if (kind === 'timed') return [candidate.dueDate || '日期待确认', candidate.dueTime || '日期截止'].join(' · ');
  const zone = candidate.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const from = candidate.startAt ? zonedWallTime(candidate.startAt, zone).replace('T', ' ') :
    [candidate.dueDate, candidate.dueTime].filter(Boolean).join(' ') || '开始时间待确认';
  const to = candidate.endAt ? zonedWallTime(candidate.endAt, zone).replace('T', ' ') : '结束时间待确认';
  return from + ' – ' + to;
}
