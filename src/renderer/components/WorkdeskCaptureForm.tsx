import { Clipboard, LoaderCircle, XCircle } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { QuickNoteCategory, QuickNotePastePayload, WorkdeskCandidateAcceptance, WorkdeskCaptureInput, WorkdeskPriority, WorkdeskRecord } from '@shared/types';
import { isMemoSaveKey, MEMO_CATEGORIES, parseNoteTags } from '../lib/memo-drawer';
import { detectCaptureCandidates } from '../lib/workdesk-capture';
import { candidateReviewPayload } from '../lib/workdesk-candidates';
import { manualPendingInput, manualReviewFields, splitManualCapture, type ManualCaptureRow } from '../lib/workdesk-manual-split';
import { WorkdeskManualPreview } from './WorkdeskManualPreview';
import { IpcClientError } from '../lib/ipc-client';
import { emptyDeriveFields, WorkdeskDeriveForm, type DeriveFields, deriveDetails } from './WorkdeskDeriveForm';
import { api, failure, ipc, notify } from './ui';
import '../styles/workdesk-capture.css';

interface Attempt {
  signature: string;
  requestId: string;
}
function reuseAttempt(previous: Attempt | undefined, payload: unknown): Attempt {
  const signature = JSON.stringify(payload);
  return previous?.signature === signature ? previous : { signature, requestId: crypto.randomUUID() };
}

interface Draft {
  content: string;
  category: QuickNoteCategory;
  tags: string;
  source: string;
  fromClipboard: boolean;
  priority: WorkdeskPriority;
  noteDate: string;
  capturedAt: string;
  continuous: boolean;
  converting: boolean;
  deriveFields: DeriveFields;
  existing?: WorkdeskRecord;
  captureAttempt?: Attempt;
  deriveAttempt?: Attempt;
  smart?: { mode: 'ai' | 'fallback' | 'local'; rows: ManualCaptureRow[] };
  useLocal?: boolean;
  manualEdits?: Record<string, Partial<ManualCaptureRow>>;
  candidateAcceptance?: WorkdeskCandidateAcceptance;
}

/** Unsubmitted private drafts are kept only in renderer memory, scoped per workspace. */
const drafts = new Map<string, Draft>();
const draftLimit = 8;
const blankDraft = (noteDate = '', continuous = false): Draft => ({
  content: '', category: 'memo', tags: '', source: '', fromClipboard: false, priority: 'normal', noteDate,
  capturedAt: new Date().toISOString(), continuous, converting: false, deriveFields: { ...emptyDeriveFields }
});

export function hasWorkdeskCaptureDraft(key: string) {
  return !!drafts.get(key)?.content.trim();
}

export const workdeskPriorityLabels: Record<WorkdeskPriority, string> = { normal: '普通', high: '高', low: '低' };

export function WorkdeskCaptureForm({ draftKey, noteDate, inputRef, onSaved, onLegacySave, placeholder,
  compact = false, incomingPaste, onPasteReceived }: {
  draftKey: string;
  noteDate?: string;
  inputRef: RefObject<HTMLTextAreaElement>;
  onSaved?: (continuous: boolean) => void | Promise<void>;
  onLegacySave: (input: { content: string; category: QuickNoteCategory; tags: string[]; noteDate?: string }) => Promise<boolean>;
  placeholder?: string;
  compact?: boolean;
  incomingPaste?: { seq: number; payload: QuickNotePastePayload };
  onPasteReceived?: (seq: number) => void;
}) {
  const [draft, setDraft] = useState(() => drafts.get(draftKey) ?? blankDraft(noteDate));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<{ canWriteTasks: boolean; reason?: string }>();
  const [details, setDetails] = useState(false);
  const [queuedPaste, setQueuedPaste] = useState('');
  const seenPaste = useRef<number>();
  const currentDraft = useRef(draft);
  const busyRef = useRef(false);
  const clearVersion = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let active = true;
    const load = () => {
      if (!api.workdesk?.status || !active) return;
      void ipc(api.workdesk.status()).then(next => {
        if (active) setStatus(next);
      }).catch(() => {
        if (active) setStatus({ canWriteTasks: false, reason: '无法读取任务存储状态，请稍后重试。' });
      });
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      active = false;
      window.removeEventListener('focus', load);
    };
  }, []);
  function update(patch: Partial<Draft>) {
    const next = {
      ...currentDraft.current,
      ...(patch.content !== undefined && patch.content !== currentDraft.current.content ? { manualEdits: undefined, smart: undefined, useLocal: false } : {}),
      ...patch
    };
    currentDraft.current = next;
    drafts.delete(draftKey);
    drafts.set(draftKey, next);
    if (drafts.size > draftLimit) drafts.delete(drafts.keys().next().value!);
    if (mounted.current) setDraft(next);
  }

  useEffect(() => {
    if (!incomingPaste || incomingPaste.seq === seenPaste.current) return;
    seenPaste.current = incomingPaste.seq;
    onPasteReceived?.(incomingPaste.seq);
    const payload = incomingPaste.payload;
    if (payload.kind !== 'text') {
      setMessage(payload.kind === 'too-large' ? '剪贴板文字超过 20,000 字，请分段记录。' :
        payload.kind === 'empty' ? '剪贴板里没有文字。' : '无法读取剪贴板，可手动粘贴。');
      return;
    }
    if (busyRef.current || currentDraft.current.content.trim() || currentDraft.current.existing || currentDraft.current.converting) {
      setQueuedPaste(payload.text);
      return;
    }
    update({ content: payload.text, source: '主动粘贴', fromClipboard: true });
    setQueuedPaste('');
    setMessage('');
    inputRef.current?.focus();
  }, [incomingPaste]);

  const suggestions = useMemo(() => detectCaptureCandidates(draft.content, new Date(draft.capturedAt)), [draft.content, draft.capturedAt]);
  const showPreview = typeof api.workdesk?.listCandidates === 'function' &&
    typeof api.workdesk?.acceptCandidate === 'function';
  const [splitting, setSplitting] = useState(false);
  async function split() {
    const source = currentDraft.current;
    if (splitting || busyRef.current || source.existing || !source.content.trim()) return;
    setSplitting(true);
    try {
      const smart = await ipc(api.ai.splitCapture(source.content, source.capturedAt));
      if (mounted.current && source === currentDraft.current && !busyRef.current) update({smart, useLocal:false});
    } catch {
      if (mounted.current && source === currentDraft.current && !busyRef.current) update({smart:{mode:'fallback',rows:[]}});
    } finally { if (mounted.current) setSplitting(false); }
  }
  const manualRows = useMemo(() => showPreview ?
    (draft.smart?.mode === 'ai' && !draft.useLocal ? draft.smart.rows :
      splitManualCapture(draft.content, new Date(draft.capturedAt)))
      .map(row => ({ ...row, ...draft.manualEdits?.[row.localId] })) : [],
  [showPreview, draft.content, draft.capturedAt, draft.manualEdits, draft.smart, draft.useLocal]);
  const selected = manualRows.filter(row => row.selected);
  const canSave = !!draft.content.trim() && !busy;
  const canConvert = status?.canWriteTasks === true;
  const statusHint = status?.reason || '当前工作区暂不支持直接创建待办，仍可保存到收集箱。';

  async function save(kind: 'capture' | 'legacy' | 'derive' | 'candidate', task?: ReturnType<typeof deriveDetails>) {
    if (busyRef.current || !currentDraft.current.content.trim()) return;
    busyRef.current = true;
    setBusy(true);
    setMessage('');
    try {
      const current = currentDraft.current;
      const common = {
        content: kind === 'legacy' ? current.content.trim() : current.content,
        category: current.category,
        tags: parseNoteTags(current.tags),
        ...(current.noteDate ? { noteDate: current.noteDate } : {})
      };
      if (kind === 'legacy') {
        if (!(await onLegacySave(common))) throw new Error('随手记未保存，请重试。');
      } else {
        // Snapshot the edited, selected preview. Default capture stores these
        // pending; only the explicit confirmation button calls acceptCandidate.
        const rows = kind === 'capture' || kind === 'candidate' ? selected : [];
        const candidates = current.existing ? [] : rows.map(manualPendingInput);
        if (kind === 'candidate') {
          if (rows.length !== 1) throw new Error('直接确认前，请只勾选一条候选。');
          if (rows[0].kind !== 'event' && status?.canWriteTasks !== true) throw new Error(statusHint);
          if (!current.existing) {
            // Validate first. An incomplete schedule is fine as a pending
            // candidate, but must not create a partially-confirmed event.
            candidateReviewPayload({
              ...candidates[0], id: 'preview', sourceId: 'preview', source: 'manual', date: '',
              revision: 1, state: 'pending', createdAt: ''
            }, manualReviewFields(rows[0]), 'preview');
          }
        }
        let saved = current.existing;
        if (!saved) {
          const data: Omit<WorkdeskCaptureInput, 'requestId'> = {
            ...common, source: current.source, priority: current.priority,
            ...(candidates.length > 0 ? { candidates } : {})
          };
          const attempt = reuseAttempt(current.captureAttempt, data);
          update({ captureAttempt: attempt });
          saved = await ipc(api.workdesk.capture({ ...data, requestId: attempt.requestId }));
          if (kind === 'derive' || kind === 'candidate') update({ existing: saved });
        }
        if (kind === 'derive' && task) {
          const request = { ...task, sourceRecordId: saved.id, sourceRevision: saved.revision };
          const attempt = reuseAttempt(current.deriveAttempt, request);
          update({ deriveAttempt: attempt });
          await ipc(api.workdesk.deriveTask({ ...request, requestId: attempt.requestId }));
        }
        if (kind === 'candidate') {
          let acceptance = current.candidateAcceptance;
          if (!acceptance) {
            const id = saved.linkedCandidateIds?.[0];
            if (!id) throw new Error('未能读取已保存的候选，可到收集箱查看。');
            const list = await ipc(api.workdesk.listCandidates(saved.noteDate));
            const candidate = list.find(item => item.id === id);
            if (!candidate) throw new Error('已保存的候选不在列表中，请刷新候选区。');
            acceptance = candidateReviewPayload(candidate, manualReviewFields(rows[0]), crypto.randomUUID());
            // Reuse the exact receipt key even if commit preceded a lost reply.
            update({ candidateAcceptance: acceptance });
          }
          await ipc(api.workdesk.acceptCandidate(acceptance));
        }
      }
      const next = blankDraft(noteDate, current.continuous);
      currentDraft.current = next;
      drafts.delete(draftKey);
      if (mounted.current) {
        setDraft(next);
        setDetails(false);
        notify(kind === 'derive' ? '已创建待办，原文归档' :
          kind === 'candidate' ? (selected[0]?.kind === 'event' ? '已加入会议，原文已保留' : '已加入待办，原文已保留') :
          kind === 'capture' ? (current.existing ? '原文已保留，可在收集箱或候选区查看' :
            selected.length ? '原文和候选已保留，尚未加入待办或会议' : '已存入收集箱') : '随手记已保存');
        if (current.continuous) inputRef.current?.focus();
        try { await onSaved?.(current.continuous); }
        catch { setMessage('记录已保存。未能自动隐藏窗口，可手动关闭。'); }
      }
    } catch (error) {
      if (mounted.current) {
        const prior = currentDraft.current.existing;
        const prefix = prior && (kind === 'derive' || kind === 'candidate') ? '原文已存入收集箱；' : '';
        setMessage(prefix + failure(error));
        if (prior && kind === 'derive' && error instanceof IpcClientError && error.code === 'MARKDOWN_CONFLICT' &&
            error.message.includes('来源记录已修改')) {
          const fresh = await ipc(api.workdesk.getRecord(prior.id)).catch(() => null);
          if (fresh && fresh.state !== 'trash') update({ existing: fresh, deriveAttempt: undefined });
        }
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function pasteClipboard() {
    const beforeClear = clearVersion.current;
    try {
      const text = await navigator.clipboard.readText();
      if (!mounted.current || beforeClear !== clearVersion.current) return;
      if (!text.trim()) {
        setMessage('剪贴板里没有文字。');
        return;
      }
      if (busyRef.current || currentDraft.current.existing) return;
      const current = currentDraft.current;
      const field = inputRef.current;
      const start = field?.selectionStart ?? current.content.length;
      const end = field?.selectionEnd ?? start;
      const next = current.content.slice(0, start) + text + current.content.slice(end);
      if (next.length > 20000) {
        setMessage('粘贴后超过 20,000 字，请分段保存。');
        return;
      }
      update({ content: next, source: current.source || '主动粘贴', fromClipboard: true });
      setMessage('');
      field?.focus();
      requestAnimationFrame(() => field?.setSelectionRange(start + text.length, start + text.length));
    } catch {
      if (mounted.current) setMessage('无法读取剪贴板，可把光标放在正文框中手动粘贴。');
    }
  }

  if (draft.converting) {
    return (
      <div className="workdesk-capture" data-compact={compact}>
        <WorkdeskDeriveForm content={draft.content} capturedAt={draft.capturedAt}
          fields={draft.deriveFields} setFields={deriveFields => update({ deriveFields })}
          submit={fields => save('derive', fields)} cancel={() => {
            update({ converting: false });
            setMessage(draft.existing ? '原文已存入收集箱，可在那里继续整理。' : '');
          }}
          busy={busy} message={message} />
      </div>
    );
  }
  return (
    <div className="composer workdesk-capture" data-compact={compact}>
      <textarea
        ref={inputRef} aria-label="随手记内容" rows={3} maxLength={20000}
        value={draft.content} disabled={busy || !!draft.existing}
        placeholder={placeholder ?? '你现在在想什么？Shift+Enter 换行，⌘/Ctrl+Enter 保存'}
        onChange={event => { update({ content: event.target.value }); setMessage(''); }}
        onPaste={() => update({ fromClipboard: true })}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (isMemoSaveKey(event.key, event.ctrlKey, event.metaKey, event.altKey) && !draft.existing) {
            event.preventDefault();
            void save('capture');
          }
        }} />
      <div className="workdesk-chips">
        <button type="button" disabled={busy || !!draft.existing} onClick={() => void pasteClipboard()}>
          <Clipboard aria-hidden="true" /> 从剪贴板粘贴
        </button>
        <button type="button" title="仅清空当前未保存草稿，不删除已保存记录" disabled={busy || splitting || !!draft.existing || (!draft.content && !draft.tags && !draft.source && !queuedPaste)}
          onClick={() => {
            if (busyRef.current || currentDraft.current.existing) return;
            clearVersion.current++;
            const previous = currentDraft.current;
            update({ ...blankDraft(previous.noteDate, previous.continuous), existing: undefined, captureAttempt: undefined,
              deriveAttempt: undefined, smart: undefined, manualEdits: undefined, candidateAcceptance: undefined });
            setQueuedPaste('');
            setMessage('');
            inputRef.current?.focus();
          }}>
          <XCircle aria-hidden="true" /> 清空草稿
        </button>
        <button type="button" aria-expanded={details} onClick={() => setDetails(value => !value)}>
          {details ? '收起选项' : '时间、来源与优先级'}
        </button>
      </div>
      <div className="workdesk-options" aria-hidden={!details}>
        <div className="workdesk-input-grid">
          <label>记录日期
            <input type="date" value={draft.noteDate} disabled={!details || busy || !!draft.existing}
              onChange={event => update({ noteDate: event.target.value })} />
          </label>
          <label>来源（可选）
            <input value={draft.source} maxLength={120} disabled={!details || busy || !!draft.existing} placeholder="如：研发群"
              onChange={event => update({ source: event.target.value })} />
          </label>
          <label>优先级
            <select value={draft.priority} disabled={!details || busy || !!draft.existing}
              onChange={event => update({ priority: event.target.value as WorkdeskPriority })}>
              {Object.entries(workdeskPriorityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="row memo-category" aria-label="随手记分类" role="group">
        {(Object.keys(MEMO_CATEGORIES) as QuickNoteCategory[]).map(key => (
          <button type="button" key={key} data-category={key} aria-pressed={draft.category === key}
            disabled={busy || !!draft.existing} onClick={() => update({ category: key })}>{MEMO_CATEGORIES[key]}</button>
        ))}
      </div>
      <input aria-label="随手记标签" placeholder="# 标签 · 空格分隔" value={draft.tags} disabled={busy || !!draft.existing}
        onChange={event => update({ tags: event.target.value })} />
      {showPreview && draft.content.trim() && !draft.existing && <div className="row">
        {draft.smart?.mode === 'ai' ?
          <button type="button" disabled={busy} onClick={() => update({useLocal: !draft.useLocal})}>
            {draft.useLocal ? '查看 AI 结果' : '查看本地结果'}
          </button> :
          <button type="button" disabled={busy || splitting || draft.smart?.mode === 'local'} onClick={() => void split()}>
            {splitting ? '拆分中…' : draft.smart?.mode === 'fallback' ? '重试智能拆分' : '智能拆分'}
          </button>}
        <small className="grow" role="status">{splitting ? '正在分析，仍可使用本地候选' :
          draft.smart?.mode === 'fallback' ? '智能拆分不可用，已保留本地结果' :
          draft.smart?.mode === 'local' ? '本地已识别，未调用 AI' :
          draft.smart?.mode === 'ai' ? (draft.useLocal ? '本地规则' : '本地规则 + AI · 请核对候选') :
          '点击后先用本地规则，复杂内容会发送给已配置的 AI 引擎'}</small>
      </div>}
      {manualRows.length > 0 && <WorkdeskManualPreview enhanced={draft.smart?.mode === 'ai' && !draft.useLocal} rows={manualRows} disabled={busy || !!draft.existing}
        change={(id, value) => {
          const manualEdits = currentDraft.current.manualEdits;
          update({ manualEdits: { ...manualEdits, [id]: { ...manualEdits?.[id], ...value } } });
          setMessage('');
        }} />}
      {manualRows.length === 0 && (suggestions.dates.length > 0 || suggestions.times.length > 0 || suggestions.urls.length > 0) && (
        <small className="workdesk-suggestions">
          {suggestions.dates.length > 0 && '日期候选：' + suggestions.dates.map(item => item.value).join('、') + '　'}
          {suggestions.times.length > 0 && '时间候选：' + suggestions.times.map(item => item.value).join('、') + '　'}
          {suggestions.urls.length > 0 && suggestions.urls.length + ' 个链接　'}
          {suggestions.ambiguous ? '时间待确认' : '转为待办时可确认'}
        </small>
      )}
      <label className="workdesk-check">
        <input type="checkbox" checked={draft.continuous} disabled={busy}
          onChange={event => update({ continuous: event.target.checked })} /> 连续记录
      </label>
      {message && <p role="alert" className="workdesk-error">{message}</p>}
      {queuedPaste && <div className="notice workdesk-chips" role="status">
        剪贴板已就绪，现有草稿未替换。
        <button type="button" disabled={busy || !!draft.existing} onClick={() => {
          const text = draft.content + (draft.content ? '\n' : '') + queuedPaste;
          if (text.length > 20000) { setMessage('粘贴后超过 20,000 字，请分段记录。'); return; }
          update({ content: text, source: draft.source || '主动粘贴', fromClipboard: true });
          setQueuedPaste('');
          setMessage('');
          inputRef.current?.focus();
        }}>追加到草稿</button>
        <button type="button" onClick={() => setQueuedPaste('')}>忽略</button>
      </div>}
      {selected.length > 1 && <small>多条可先保存为候选；只勾选一条可直接确认加入。</small>}
      <div className="workdesk-actions">
        <button type="button" disabled={!canSave || !!draft.existing}
          title="普通随手记沿用现有复盘设置"
          onClick={() => {
            if (!draft.fromClipboard || confirm('普通随手记可能按现有设置参与复盘。剪贴板原文建议存入仅本地的收集箱，仍保存为普通随手记？')) {
              void save('legacy');
            }
          }}>
          保存随手记
        </button>
        {selected.length > 0 && (!draft.existing || draft.existing.linkedCandidateIds?.length) ? (
          <button type="button" disabled={!canSave || selected.length !== 1 || (selected[0].kind !== 'event' && !canConvert)}
            title={selected.length !== 1 ? '如要直接加入，请只勾选一条；多条可先存入候选。' :
              selected[0].kind !== 'event' && !canConvert ? statusHint : undefined}
            onClick={() => void save('candidate')}>
            {draft.existing ? '重试确认' : selected[0].kind === 'event' ? '确认加入会议' : '确认加入待办'}
          </button>
        ) : (
          <button type="button" disabled={!canSave || !canConvert} title={!canConvert ? statusHint : undefined}
            onClick={() => { update({ converting: true }); setMessage(''); }}>
            {draft.existing ? '继续建待办' : '直接建待办'}
          </button>
        )}
        <button type="button" className="primary" disabled={!canSave} aria-busy={busy} onClick={() => void save('capture')}>
          {busy ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : null}
          {draft.existing ? '保留在收集箱' : selected.length ? '保存原文和候选' : '存入收集箱'}
        </button>
      </div>
      {!compact && <small className="workdesk-shortcut">⌘/Ctrl+Enter 保存原文及勾选的候选，不会直接建待办或会议。普通随手记沿用现有复盘设置。</small>}
      {!canConvert && !!status && <small>{statusHint}</small>}
    </div>
  );
}
