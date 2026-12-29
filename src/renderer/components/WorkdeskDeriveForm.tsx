import { useEffect, useMemo, useRef, useState } from 'react';
import type { WorkdeskDeriveTaskInput } from '@shared/types';
import { detectCaptureCandidates, localDateTimeToIso } from '../lib/workdesk-capture';
import { validDate } from '../lib/roadmap';

export interface DeriveFields {
  title: string;
  dueDate: string;
  dueTime: string;
  waiting: boolean;
  waitingFor: string;
  followUp: string;
}

export const emptyDeriveFields: DeriveFields = {
  title: '', dueDate: '', dueTime: '', waiting: false, waitingFor: '', followUp: ''
};

export function deriveDetails(fields: DeriveFields): Omit<WorkdeskDeriveTaskInput, 'requestId' | 'sourceRecordId' | 'sourceRevision'> {
  const title = fields.title.trim();
  if (!title || title.length > 240 || /[\r\n]/.test(title)) throw new Error('请填写单行任务名称（最多 240 字）');
  if (fields.dueDate && !validDate(fields.dueDate)) throw new Error('请选择有效的截止日期');
  if (fields.dueTime && (!fields.dueDate || !localDateTimeToIso(fields.dueDate + 'T' + fields.dueTime))) {
    throw new Error('请选择有效的截止日期和时间');
  }
  const waitingFor = fields.waitingFor.trim();
  if (fields.waiting && !waitingFor) throw new Error('请填写等待谁回复');
  const followUpAt = fields.waiting && fields.followUp ? localDateTimeToIso(fields.followUp) : undefined;
  if (fields.waiting && fields.followUp && !followUpAt) throw new Error('请选择有效的跟进时间');
  return {
    title,
    ...(fields.dueDate ? { dueDate: fields.dueDate } : {}),
    ...(fields.dueTime ? { dueTime: fields.dueTime } : {}),
    ...(fields.dueTime || followUpAt ? { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {}),
    ...(fields.waiting ? { state: 'waiting', waitingFor, ...(followUpAt ? { followUpAt } : {}) } : {})
  };
}

export function WorkdeskDeriveForm({ content, capturedAt, fields, setFields, submit, cancel, busy, message, direct = false, label = direct ? '创建待办' : '创建待办并归档原文' }: {
  content: string;
  capturedAt: string;
  fields: DeriveFields;
  setFields: (fields: DeriveFields) => void;
  submit: (fields: ReturnType<typeof deriveDetails>) => Promise<void>;
  cancel: () => void;
  busy: boolean;
  message?: string;
  direct?: boolean;
  label?: string;
}) {
  const [timed, setTimed] = useState(!!fields.dueTime);
  const [invalid, setInvalid] = useState('');
  const titleInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    titleInput.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const suggestions = useMemo(() => detectCaptureCandidates(content, new Date(capturedAt)), [content, capturedAt]);
  const update = (patch: Partial<DeriveFields>) => {
    setInvalid('');
    setFields({ ...fields, ...patch });
  };
  function save() {
    setInvalid('');
    try {
      if (timed && (!fields.dueDate || !fields.dueTime)) throw new Error('限时待办必须确认截止日期及时间');
      void submit(deriveDetails(timed ? fields : {...fields,dueTime:''}));
    }
    catch (error) { setInvalid((error as Error).message); }
  }
  return (
    <div role="group" aria-label="新建待办" className="workdesk-derive"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (!busy) cancel();
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !busy) {
          event.preventDefault();
          event.stopPropagation();
          save();
        }
      }}>
      <h3>新建待办</h3>
      {!direct && <small>只将你确认的任务名称和截止日期写入路线图。原文保留在本机收集箱，不会附到任务里。</small>}
      <label>任务名称
        <input ref={titleInput} value={fields.title} onChange={event => update({ title: event.target.value })}
          placeholder="例如：确认上线名单" maxLength={240} disabled={busy} />
      </label>
      {suggestions.ambiguous && <small role="status">时间有歧义，请确认实际截止日期和时分。</small>}
      {(suggestions.dates.length > 0 || suggestions.times.length > 0) && (
        <div className="workdesk-chips" aria-label="识别到的时间候选">
          {suggestions.dates.map(item => (
            <button key={item.value} type="button" disabled={busy} aria-pressed={fields.dueDate === item.value}
              title={item.label} onClick={() => update({ dueDate: item.value })}>{item.value}</button>
          ))}
          {suggestions.times.map(item => (
            <button key={item.value} type="button" disabled={busy} aria-pressed={fields.dueTime === item.value}
              title={item.label} onClick={() => {setTimed(true); update({ dueTime: item.value });}}>{item.value}</button>
          ))}
        </div>
      )}
      <div className="workdesk-seg-field">
        <span className="workdesk-seg-label">任务类型</span>
        <div className="editorial-seg workdesk-seg" role="group" aria-label="任务类型">
          <button type="button" disabled={busy} aria-pressed={!timed}
            onClick={() => { setTimed(false); update({ dueTime: '' }); }}>普通待办</button>
          <button type="button" disabled={busy} aria-pressed={timed}
            onClick={() => setTimed(true)}>限时待办</button>
        </div>
      </div>
      <div className="workdesk-input-grid">
        <label>截止日期（可选）
          <input type="date" value={fields.dueDate} onChange={event => update({
            dueDate: event.target.value, ...(!event.target.value && { dueTime: '' })
          })} disabled={busy} />
        </label>
        {timed && <label>截止时间
          <input type="time" step={1} required value={fields.dueTime} onChange={event => update({ dueTime: event.target.value })} disabled={busy} />
        </label>}
      </div>
      <label className="workdesk-check">
        <input type="checkbox" checked={fields.waiting} disabled={busy} onChange={event => update({ waiting: event.target.checked })} />
        等待他人
      </label>
      {fields.waiting && (
        <div className="workdesk-input-grid">
          <label>等待对象
            <input value={fields.waitingFor} maxLength={80} disabled={busy}
              onChange={event => update({ waitingFor: event.target.value })} placeholder="姓名或团队" />
            {suggestions.contact && (
              <button type="button" disabled={busy} onClick={() => update({ waitingFor: suggestions.contact! })}>
                使用候选：{suggestions.contact}
              </button>
            )}
          </label>
          <label>下次跟进（留空不提醒）
            <input type="datetime-local" step={1} value={fields.followUp} disabled={busy}
              onChange={event => update({ followUp: event.target.value })} />
            <small>跟进提醒与交付截止分别计算。</small>
          </label>
        </div>
      )}
      {(invalid || message) && <p role="alert" className="workdesk-error">{invalid || message}</p>}
      <div className="workdesk-actions">
        <button type="button" onClick={cancel} disabled={busy}>返回</button>
        <button type="button" className="primary" disabled={busy || !fields.title.trim() || (timed && (!fields.dueDate || !fields.dueTime))} aria-busy={busy} onClick={save}>
          {busy ? '正在创建…' : label}
        </button>
      </div>
    </div>
  );
}
