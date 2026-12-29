import { useRef, useState } from 'react';
import type { WorkdeskTaskMeta, WorkdeskTaskUpdateInput, WorkdeskTaskState } from '@shared/types/workdesk';
import type { RoadmapTask } from '../lib/roadmap';
import { formatWorkdeskDateTime, localDateTimeValue, validLocalDateTime, workdeskTaskStateLabel } from '../lib/workdesk-tasks';
import { DetailDialog } from './DetailDialog';
import { Action, api, useRead } from './ui';
import { WorkdeskOutcomeForm } from './OutcomeManager';
import '../styles/workdesk-tasks.css';

export type WorkdeskTaskPatch = Omit<WorkdeskTaskUpdateInput, 'requestId' | 'planId' | 'index' | 'revision' | 'expectedSha256'>;
export interface WorkdeskTaskDetailProps {
  item: RoadmapTask;
  meta?: WorkdeskTaskMeta;
  close: () => void;
  save: (patch: WorkdeskTaskPatch) => Promise<unknown>;
  onOpenSource: (recordId: string) => void;
  onCandidateSource?: () => Promise<void>;
  onOutcome: () => void;
}

export function WorkdeskTaskDetail({ item, meta, close, save, onOpenSource, onCandidateSource, onOutcome }: WorkdeskTaskDetailProps) {
  const [state, setState] = useState<Exclude<WorkdeskTaskState, 'done'>>(meta?.state && meta.state !== 'done' ? meta.state : 'pending');
  const [dueDate, setDueDate] = useState(item.dueDate ?? '');
  const [dueTime, setDueTime] = useState(meta?.dueTime ?? '');
  const [type, setType] = useState<'task' | 'timed'>(meta?.dueTime && item.dueDate ? 'timed' : 'task');
  const [waitingFor, setWaitingFor] = useState(meta?.waitingFor ?? '');
  const [followUp, setFollowUp] = useState(localDateTimeValue(meta?.followUpAt));
  const [noReminder, setNoReminder] = useState(meta?.state === 'waiting' && !meta.followUpAt);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const dirty = !item.done && (
    state !== (meta?.state && meta.state !== 'done' ? meta.state : 'pending')
    || type !== (meta?.dueTime && item.dueDate ? 'timed' : 'task') || dueDate !== (item.dueDate ?? '') || dueTime !== (meta?.dueTime ?? '')
    || state === 'waiting' && (waitingFor !== (meta?.waitingFor ?? '')
      || followUp !== localDateTimeValue(meta?.followUpAt)
      || noReminder !== (meta?.state === 'waiting' && !meta.followUpAt))
  );
  const followValid = noReminder || validLocalDateTime(followUp);
  const valid = (type !== 'timed' || !!dueDate && !!dueTime) && (state !== 'waiting' || !!waitingFor.trim() && followValid);
  function requestClose() {
    if (!saving.current && (!dirty || confirm('放弃未保存的任务修改？'))) close();
  }
  async function submit() {
    if (saving.current || !valid) return;
    saving.current = true;
    setBusy(true);
    try {
      await save({
        state,
        dueDate: dueDate || null,
        dueTime: type === 'timed' && dueDate && dueTime ? dueTime : null,
        timezone: type === 'timed' && dueDate && dueTime ? (meta?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone) || null : null,
        waitingFor: state === 'waiting' ? waitingFor.trim() : null,
        followUpAt: state === 'waiting' && !noReminder && followUp ? new Date(followUp).toISOString() : null
      });
      close();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return <DetailDialog title={item.displayName} close={requestClose}>
    <div className="workdesk-task-form" data-dirty={dirty}>
      <p className="workdesk-task-muted">{item.group} · {item.done ? '已完成' : workdeskTaskStateLabel[meta?.state === 'done' ? 'pending' : meta?.state ?? 'pending']}</p>
      {meta?.sourceRecordId && <button type="button" onClick={() => {
        if (!dirty || confirm('放弃未保存的任务修改并查看原文？')) onOpenSource(meta.sourceRecordId!);
      }}>查看来源原文</button>}
      {!meta?.sourceRecordId && onCandidateSource && <Action disabled={busy} run={async () => {
        if (!dirty || confirm('放弃未保存的任务修改并查看来源？')) await onCandidateSource();
      }}>查看来源</Action>}
      {item.done ? <>
        <p>{meta?.completedAt ? '完成于 ' + formatWorkdeskDateTime(meta.completedAt) : '完成时间未知，可在记录成果时补录。'}</p>
        <div className="row">
          <button type="button" className="primary" onClick={onOutcome}>记成果</button>
          <Action run={async () => { await save({ state: 'pending' }); close(); }}>撤销完成</Action>
        </div>
      </> : <>
        <fieldset disabled={busy} className="workdesk-task-form">
          <div className="workdesk-seg-field">
            <span className="workdesk-seg-label">任务状态</span>
            <div className="editorial-seg workdesk-seg" role="group" aria-label="任务状态">
              {([['pending', '待处理'], ['in_progress', '进行中'], ['waiting', '等待他人']] as const).map(([val, label]) => (
                <button type="button" key={val} disabled={busy} aria-pressed={state === val}
                  onClick={() => setState(val)}>{label}</button>
              ))}
            </div>
          </div>
          <div className="workdesk-seg-field">
            <span className="workdesk-seg-label">任务类型</span>
            <div className="editorial-seg workdesk-seg" role="group" aria-label="任务类型">
              <button type="button" disabled={busy} aria-pressed={type === 'task'}
                onClick={() => { setType('task'); setDueTime(''); }}>普通待办</button>
              <button type="button" disabled={busy} aria-pressed={type === 'timed'}
                onClick={() => setType('timed')}>限时待办</button>
            </div>
          </div>
          <div className="workdesk-task-fields">
            <label>截止日期 <input type="date" value={dueDate} max="9999-12-31" onChange={event => setDueDate(event.target.value)} /></label>
            {type === 'timed' && <label>截止时间 <input type="time" step={1} required value={dueTime} disabled={!dueDate} onChange={event => setDueTime(event.target.value)} /></label>}
          </div>
          {type === 'timed' && <small>截止时区：{meta?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone} · 可精确到秒。</small>}
          {type === 'task' && dueDate && <small>未指定时分时，到当地次日零点才算逾期。</small>}
          {state === 'waiting' && <>
            <label>等待谁或哪个团队 <input value={waitingFor} maxLength={120} required onChange={event => setWaitingFor(event.target.value)} /></label>
            <label className="workdesk-task-check"><input type="checkbox" checked={noReminder} onChange={event => setNoReminder(event.target.checked)} /> 暂不提醒</label>
            {!noReminder && <label>下次跟进 <input type="datetime-local" step={1} value={followUp} required onChange={event => setFollowUp(event.target.value)} /></label>}
            <small>跟进时间和交付截止独立。应用完全退出时不保证准点通知，启动后会检查未处理提醒。</small>
          </>}
        </fieldset>
        <div className="row">
          <Action className="primary" run={submit} disabled={!valid || busy}>保存任务设置</Action>
          <button type="button" disabled={busy} onClick={requestClose}>取消</button>
        </div>
      </>}
    </div>
  </DetailDialog>;
}

export function WorkdeskOutcomeEditor({ item, planId, meta, close }: {
  item: RoadmapTask; planId: string; meta?: WorkdeskTaskMeta; close: () => void;
}) {
  const [attempt, retry] = useState(0);
  const initial = useRead(() => api.workdesk.listOutcomes({ planId, limit: 20 }), [planId, attempt]);
  if (!initial) return <DetailDialog title="记录工作成果" close={close}>
    <div className="row"><small>正在读取此任务的本地成果…</small><button type="button" onClick={() => retry(value => value + 1)}>重试</button></div>
  </DetailDialog>;
  return <WorkdeskOutcomeForm key={planId + ':' + (initial[0]?.id ?? 'new')}
    draft={{ planId, title: item.displayName, taskTitle: item.displayName, occurredAt: meta?.completedAt }}
    initial={initial[0]} close={close} />;
}
