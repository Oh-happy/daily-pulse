import { useRef, useState } from 'react';
import type { WorkdeskEvent } from '@shared/types/workdesk';
import { meetingFields, meetingInput, type MeetingFields } from '../lib/workdesk-events';
import { useWorkdeskRequestIds } from '../lib/workdesk-task-client';
import { DetailDialog } from './DetailDialog';
import { api, ipc, notify, useSpace } from './ui';

export function MeetingFieldsEditor({ fields, onChange, disabled }: {
  fields: MeetingFields; onChange: (fields: MeetingFields) => void; disabled?: boolean;
}) {
  const set = (patch: Partial<MeetingFields>) => onChange({ ...fields, ...patch });
  return <fieldset className="workdesk-task-form" disabled={disabled}>
    <label>会议名称<input required value={fields.title} maxLength={240} onChange={event => set({ title: event.target.value })} /></label>
    <div className="workdesk-task-fields">
      <label>开始时间<input required type="datetime-local" step={1} value={fields.start} onChange={event => set({ start: event.target.value })} /></label>
      <label>结束时间<input required type="datetime-local" step={1} value={fields.end} onChange={event => set({ end: event.target.value })} /></label>
    </div>
    <small>时区：{fields.timezone} · 可精确到秒，结束须晚于开始。</small>
    <label>地点（可选）<input maxLength={500} value={fields.location} onChange={event => set({ location: event.target.value })} /></label>
    <label>会议链接（可选）<input type="url" maxLength={2000} value={fields.link} onChange={event => set({ link: event.target.value })} /></label>
    <label>提前提醒（分钟，留空不提醒）<input type="number" min={0} max={10080} step={1} value={fields.reminderMinutes} onChange={event => set({ reminderMinutes: event.target.value })} /></label>
    <small>0 表示会议开始时提醒。应用完全退出时不保证准点通知。</small>
  </fieldset>;
}

export function WorkdeskMeetingForm({ initial, date, close, onSaved }: { initial?: WorkdeskEvent; date?: string; close: () => void; onSaved?: () => void }) {
  const [fields, setFields] = useState(() => meetingFields(initial, date));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const run = useWorkdeskRequestIds();
  const { refresh } = useSpace();
  const dirty = JSON.stringify(fields) !== JSON.stringify(meetingFields(initial, date));
  function requestClose() {
    if (!saving.current && (!dirty || confirm('放弃未保存的会议修改？'))) close();
  }
  async function submit() {
    if (saving.current) return;
    setError('');
    saving.current = true;
    setBusy(true);
    try {
      const input = meetingInput(fields, initial);
      await run(JSON.stringify(input), requestId => ipc(api.workdesk.saveEvent({ ...input, requestId })));
      onSaved?.(); refresh(); notify(initial ? '会议修改已保存' : '已添加会议'); close();
    } catch (e) { setError(e instanceof Error ? e.message : '会议保存失败，请重试'); }
    finally { saving.current = false; setBusy(false); }
  }
  return <DetailDialog title={initial?.id ? '编辑会议' : '新增会议'} close={requestClose}>
    <div className="workdesk-task-form" data-dirty={dirty}>
      <MeetingFieldsEditor fields={fields} onChange={values => { setError(''); setFields(values); }} disabled={busy} />
      {error && <p role="alert" className="notice warn">{error}</p>}
      <div className="row"><button type="button" className="primary" disabled={busy || !fields.title.trim()} onClick={() => void submit()}>{busy ? '正在保存…' : '保存会议'}</button>
        <button type="button" disabled={busy} onClick={requestClose}>取消</button></div>
    </div>
  </DetailDialog>;
}
