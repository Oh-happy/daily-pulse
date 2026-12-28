import { CalendarClock, ChevronLeft, ChevronRight, RefreshCw, Sparkles } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { WorkdeskCandidate, WorkdeskCandidateAcceptance, WorkdeskCandidateResult } from '@shared/types/workdesk';
import { candidateKind, candidateReviewFields, candidateReviewPayload, candidateSchedule } from '../lib/workdesk-candidates';
import { itemKinds, type WorkdeskItemKind } from '../lib/workdesk-events';
import { DetailDialog } from './DetailDialog';
import { candidateSourceLabel, WorkdeskCandidateSourceDialog } from './WorkdeskCandidateSource';
import { MeetingFieldsEditor } from './WorkdeskMeetingForm';
import { api, failure, ipc, notify, today, useSpace } from './ui';
import '../styles/workdesk-candidates.css';

const pageSize = 6;

export function WorkdeskCandidates({ canWriteTasks, onChanged, onDerived }: {
  canWriteTasks?: boolean;
  onChanged?: () => void;
  onDerived?: (planId: string) => void;
}) {
  const { version } = useSpace();
  const heading = useId();
  const [date, setDate] = useState('');
  const [rows, setRows] = useState<WorkdeskCandidate[]>([]);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [reload, setReload] = useState(0);
  const [working, setWorking] = useState(false);
  const [review, setReview] = useState<WorkdeskCandidate>();
  const [viewSource, setViewSource] = useState<WorkdeskCandidate>();
  const [open, setOpen] = useState(true);
  const locked = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const reviewOpener = useRef<HTMLButtonElement | null>(null);
  const alive = useRef(true);
  const currentDate = useRef(date);
  currentDate.current = date;
  const support = typeof api.workdesk?.listCandidates === 'function';

  useEffect(() => {
    alive.current = true;
    if (!support) return;
    const unsubscribe = api.workdesk.onChanged(event => {
      if (event.kind === 'candidates' || event.kind === 'tasks' || event.kind === 'events') setReload(n => n + 1);
    });
    return () => { alive.current = false; unsubscribe(); };
  }, [support]);

  useEffect(() => {
    if (!support) return;
    let active = true;
    setLoading(true);
    setReadError('');
    void ipc(api.workdesk.listCandidates(date || undefined)).then(items => {
      if (!active) return;
      const pending = items.filter(item => (!date || item.date === date) && item.state === 'pending');
      setRows(pending);
      setPage(prior => Math.min(prior, Math.max(0, Math.ceil(pending.length / pageSize) - 1)));
    }).catch(e => {
      if (active) setReadError(failure(e));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [support, date, reload, version]);

  function chooseDate(value: string) {
    if (value > today() || locked.current || value === date) return;
    setRows([]);
    setPage(0);
    setReadError('');
    setActionError('');
    setLoading(true);
    setDate(value);
  }

  async function refresh() {
    if (locked.current) return;
    const selectedDate = date;
    locked.current = true;
    setWorking(true);
    setActionError('');
    try {
      const items = await ipc(api.workdesk.refreshCandidates(date || today()));
      if (!alive.current || currentDate.current !== selectedDate) return;
      const pending = items.filter(item => (!date || item.date === date) && item.state === 'pending');
      if (date) setRows(pending);
      setPage(0);
      // Clear any stale initial-list error by reading the persisted snapshot again.
      setReload(n => n + 1);
      notify('已更新本机自动候选');
    } catch (e) {
      if (alive.current) setActionError(failure(e));
    } finally {
      locked.current = false;
      if (alive.current) setWorking(false);
    }
  }

  async function ignore(candidate: WorkdeskCandidate) {
    if (locked.current || !confirm('忽略这条候选？同一来源的这条建议不会因再次刷新而重新出现。原始采集记录不会被删除。')) return;
    locked.current = true;
    setWorking(true);
    setActionError('');
    try {
      await ipc(api.workdesk.dismissCandidate({ id: candidate.id, revision: candidate.revision }));
      if (!alive.current) return;
      setRows(current => current.filter(item => item.id !== candidate.id));
      setReload(n => n + 1);
      notify('候选已忽略，原始采集记录仍保留');
      requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
      onChanged?.();
    } catch (e) {
      if (alive.current) {
        setActionError(failure(e));
        setReload(n => n + 1);
      }
    } finally {
      locked.current = false;
      if (alive.current) setWorking(false);
    }
  }

  function closeReview() {
    setReview(undefined);
    requestAnimationFrame(() => {
      if (reviewOpener.current?.isConnected) reviewOpener.current.focus({ preventScroll: true });
      else headingRef.current?.focus({ preventScroll: true });
    });
  }

  function accepted(candidate: WorkdeskCandidate, result: WorkdeskCandidateResult) {
    if (!alive.current) return;
    setReview(undefined);
    setRows(current => current.filter(item => item.id !== candidate.id));
    setReload(n => n + 1);
    onChanged?.();
    if (result.kind === 'task') onDerived?.(result.result.planId);
    notify(result.kind === 'event' ? '会议已添加到本机日程' : '待办已创建；自动候选已处理');
    requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
  }

  if (!support) return null;

  return <div className="workdesk-auto-candidates" role="region" aria-labelledby={heading}>
    <div className="workdesk-candidate-heading">
      <div>
        <h2 id={heading} ref={headingRef} tabIndex={-1}><Sparkles aria-hidden="true" /> 自动候选 · 待确认</h2>
        <small>来自已核实日期的自动采集或手动记录建议，仅本机。确认前不会创建待办或会议。</small>
      </div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        {open ? '收起候选' : '展开候选'}{!loading && !readError ? ' · ' + rows.length + ' 条' : ''}
      </button>
    </div>
    {open && <>
      <div className="workdesk-candidate-controls">
        <label>采集日期（留空显示全部） <input type="date" aria-label="候选采集日期" max={today()} value={date}
          disabled={working || !!review} onChange={event => chooseDate(event.target.value)} /></label>
        {date && <button type="button" disabled={working || !!review} onClick={() => chooseDate('')}>全部日期</button>}
        <button type="button" disabled={working || loading || !!review} onClick={() => void refresh()}>
          <RefreshCw aria-hidden="true" /> 从已保存采集记录更新候选
        </button>
      </div>
      <small>默认显示所有日期的未处理候选，跨日保留。更新只读取本机已保存的今日采集快照，不重新调用模型；已忽略或已确认的同一条建议不会重复出现。</small>
      {readError && <p className="workdesk-error" role="alert">读取候选失败：{readError} <button type="button" onClick={() => setReload(n => n + 1)}>重试</button></p>}
      {actionError && <p role="alert" className="workdesk-error">{actionError}</p>}
      {loading ? <p role="status">读取本机候选…</p> : !readError && rows.length === 0 ?
        <p className="workdesk-candidate-empty">{date ? '这一天暂无待确认候选。' : '暂无待确认候选。'} 可以继续手动记录，或在完成采集后更新今日候选。</p> : null}
      {!loading && !readError && rows.length > 0 && <>
        <div className="workdesk-candidate-count"><b>{rows.length} 条待确认</b><small>建议类型和时间可以修改</small></div>
        <div className="workdesk-candidate-list">
          {rows.slice(page * pageSize, (page + 1) * pageSize).map(candidate => {
            const kind = candidateKind(candidate);
            return <article key={candidate.id} className="workdesk-candidate-item">
              <div className="workdesk-candidate-info">
                <small className="workdesk-candidate-meta">
                  <span data-kind={kind} className="workdesk-candidate-badge">{itemKinds[kind]}</span> · {candidateSourceLabel(candidate.source)} · {candidate.date}
                </small>
                <b className="workdesk-candidate-title">{candidate.title}</b>
                <small className="workdesk-candidate-time"><CalendarClock aria-hidden="true" /> {candidateSchedule(candidate)}</small>
              </div>
              <div className="workdesk-candidate-actions">
                <button type="button" disabled={working} onClick={() => setViewSource(candidate)}>查看来源</button>
                <button type="button" disabled={working} onClick={() => void ignore(candidate)}>忽略</button>
                <button type="button" className="primary" disabled={working} onClick={event => { reviewOpener.current = event.currentTarget; setReview(candidate); }}>确认整理</button>
              </div>
            </article>;
          })}
        </div>
        {rows.length > pageSize && <div className="workdesk-candidate-pages" role="group" aria-label="候选分页">
          <button type="button" aria-label="候选上一页" disabled={page === 0 || working} onClick={() => setPage(n => n - 1)}><ChevronLeft /></button>
          <small>第 {page + 1} / {Math.ceil(rows.length / pageSize)} 页</small>
          <button type="button" aria-label="候选下一页" disabled={(page + 1) * pageSize >= rows.length || working} onClick={() => setPage(n => n + 1)}><ChevronRight /></button>
        </div>}
      </>}
    </>}
    {viewSource && <WorkdeskCandidateSourceDialog key={viewSource.id} candidate={viewSource} close={() => setViewSource(undefined)} />}
    {review && <CandidateReview key={review.id} candidate={review} canWriteTasks={canWriteTasks}
      close={closeReview} accepted={result => accepted(review, result)} />}
  </div>;
}

function CandidateReview({ candidate, canWriteTasks, close, accepted }: {
  candidate: WorkdeskCandidate;
  canWriteTasks?: boolean;
  close: () => void;
  accepted: (result: WorkdeskCandidateResult) => void;
}) {
  const [fields, setFields] = useState(() => candidateReviewFields(candidate));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const attempts = useRef<{ signature: string; input: WorkdeskCandidateAcceptance }>();
  const dirty = JSON.stringify(fields) !== JSON.stringify(candidateReviewFields(candidate));
  const taskBlocked = fields.kind !== 'event' && canWriteTasks !== true;

  function changeKind(kind: WorkdeskItemKind) {
    setError('');
    setFields(previous => {
      const title = previous.kind === 'event' ? previous.meeting.title : previous.title;
      return { ...previous, kind, title, meeting: { ...previous.meeting, title } };
    });
  }
  function requestClose() {
    if (!lock.current && (!dirty || confirm('取消候选整理？未保存的修改将丢弃，候选仍保留。'))) close();
  }
  async function submit() {
    if (lock.current || taskBlocked) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const signature = JSON.stringify(fields);
      const input = attempts.current?.signature === signature ? attempts.current.input :
        candidateReviewPayload(candidate, fields, crypto.randomUUID());
      attempts.current = { signature, input };
      const result = await ipc(api.workdesk.acceptCandidate(input));
      accepted(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : failure(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return <DetailDialog title="确认自动候选" close={requestClose}>
    <div className="workdesk-candidate-review">
      <div className="notice">
        <small>采集日期 {candidate.date} · 来源 {candidateSourceLabel(candidate.source)} · 建议 {itemKinds[candidateKind(candidate)]}</small>
        <p>{candidate.title}</p>
        <small>{candidateSchedule(candidate)}</small>
        <small>这是规则推导的短标题，不是完整会话。仅保存你确认后的字段，不携带原始会话正文，不自动外发。</small>
      </div>
      <label>整理为
        <select value={fields.kind} disabled={busy} onChange={event => changeKind(event.target.value as WorkdeskItemKind)}>
          {Object.entries(itemKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {fields.kind === 'event' ? <>
        <MeetingFieldsEditor fields={fields.meeting} disabled={busy} onChange={meeting => { setError(''); setFields(previous => ({ ...previous, meeting })); }} />
        {!candidate.endAt && <small>候选未确定会议结束时间时请手动填写，不自动推断会议时长。</small>}
      </> : <>
        <label>任务名称<input value={fields.title} disabled={busy} maxLength={240} onChange={event => {
          setError(''); setFields(previous => ({ ...previous, title: event.target.value }));
        }} /></label>
        <div className="workdesk-candidate-fields">
          <label>截止日期{fields.kind === 'task' ? '（可选）' : ''}
            <input type="date" required={fields.kind === 'timed'} value={fields.dueDate} disabled={busy} onChange={event => {
              setError(''); setFields(previous => ({ ...previous, dueDate: event.target.value }));
            }} /></label>
          {fields.kind === 'timed' && <label>截止时间<input type="time" step={1} required value={fields.dueTime} disabled={busy} onChange={event => {
            setError(''); setFields(previous => ({ ...previous, dueTime: event.target.value }));
          }} /></label>}
        </div>
        <small>时区：{fields.timezone} · {fields.kind === 'task' ? '普通待办按所选日期的次日零点截止。' : '限时待办可精确到秒。'}</small>
        {taskBlocked && <p className="notice warn" role="status">当前存储模式不能创建本机扩展待办。可改为会议或忽略候选；转待办需使用本地知识库并关闭 Git 同步。</p>}
      </>}
      {error && <p role="alert" className="workdesk-error">{error}。候选仍保留，确认内容无误后可重试；若提示版本变化，请关闭后刷新。</p>}
      <div className="workdesk-candidate-actions">
        <button type="button" disabled={busy} onClick={requestClose}>返回</button>
        <button type="button" className="primary" disabled={busy || taskBlocked}
          onClick={() => void submit()}>{busy ? '正在保存…' : '确认创建' + (fields.kind === 'event' ? '会议' : '待办')}</button>
      </div>
    </div>
  </DetailDialog>;
}
