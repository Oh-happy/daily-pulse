import { Inbox, Link2, Search, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { WorkdeskRecord } from '@shared/types';
import { IpcClientError } from '../lib/ipc-client';
import { MEMO_CATEGORIES } from '../lib/memo-drawer';
import { compactRecordPreview } from '../lib/workdesk-capture';
import { workspaceKey } from '../lib/review-context';
import { DetailDialog } from './DetailDialog';
import { workdeskPriorityLabels } from './WorkdeskCaptureForm';
import { WorkdeskCandidates } from './WorkdeskCandidates';
import { deriveDetails, emptyDeriveFields, WorkdeskDeriveForm, type DeriveFields } from './WorkdeskDeriveForm';
import { api, failure, ipc, notify, stamp, useSpace } from './ui';
import '../styles/workdesk-capture.css';

const pageSize = 24;
interface InboxMemory {
  query: string;
  source: string;
  page: number;
  focused?: string;
  scrollTop: number;
  form?: { id: string; fields: DeriveFields; attempt?: { signature: string; requestId: string; sourceRevision: number } };
}
const inboxMemory = new Map<string, InboxMemory>();
function remember(key: string, state: InboxMemory) {
  inboxMemory.delete(key);
  inboxMemory.set(key, state);
  if (inboxMemory.size > 12) inboxMemory.delete(inboxMemory.keys().next().value!);
}

export interface WorkdeskInboxProps {
  view: 'inbox' | 'all';
  onOpenTask?: (planId: string) => void;
  onDerived?: (planId: string) => void;
  onChanged?: () => void;
  focusRecordId?: string;
}

export function WorkdeskInbox(props: WorkdeskInboxProps) {
  const { settings, vault } = useSpace();
  const key = workspaceKey(vault?.vaultPath ?? null, settings['vault.config']) + ':' + props.view;
  return <InboxView {...props} memoryKey={key} key={key} />;
}

function InboxView({ view, onOpenTask, onDerived, onChanged, focusRecordId, memoryKey }: WorkdeskInboxProps & { memoryKey: string }) {
  const { openMemo, version } = useSpace();
  const [memory, setMemory] = useState<InboxMemory>(() => inboxMemory.get(memoryKey) ?? {
    query: '', source: '', page: 0, scrollTop: 0
  });
  const current = useRef(memory);
  const listRef = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [narrow, setNarrow] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(!!focusRecordId);
  const [revision, bump] = useState(0);
  const [records, setRecords] = useState<WorkdeskRecord[]>([]);
  const [selectedElsewhere, setSelectedElsewhere] = useState<WorkdeskRecord | undefined>();
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [detailBusy, setDetailBusy] = useState(false);
  const busyRef = useRef(false);
  const [canWrite, setCanWrite] = useState<{ canWriteTasks: boolean; reason?: string }>();
  const [createdPlanId, setCreatedPlanId] = useState('');
  const focusedId = memory.focused;
  const pageItems = records.slice(0, pageSize);
  const selected = pageItems.find(item => item.id === focusedId) ??
    (selectedElsewhere?.id === focusedId ? selectedElsewhere : undefined);
  const recordForm = memory.form?.id === selected?.id ? memory.form : undefined;

  function update(patch: Partial<InboxMemory>) {
    const next = { ...current.current, ...patch };
    current.current = next;
    remember(memoryKey, next);
    setMemory(next);
  }
  function refresh() {
    bump(value => value + 1);
    onChanged?.();
  }
  useEffect(() => api.workdesk.onChanged(event => {
    if (event.kind === 'records' || event.kind === 'tasks' || event.kind === 'trash') bump(value => value + 1);
  }), []);
  useEffect(() => {
    if (!container.current) return;
    const measure = () => setNarrow((container.current?.clientWidth ?? 0) < 1040);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (focusRecordId) {
      update({ focused: focusRecordId });
      setDialogOpen(true);
    }
  }, [focusRecordId]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setReadError('');
    const timer = window.setTimeout(async () => {
      try {
        const items = await ipc(api.workdesk.listRecords({
          state: view, query: memory.query.trim() || undefined, source: memory.source.trim() || undefined,
          limit: pageSize + 1, offset: memory.page * pageSize
        }));
        if (!active) return;
        if (items.length === 0 && memory.page > 0) {
          update({ page: memory.page - 1 });
          return;
        }
        setRecords(items);
      } catch (error) {
        if (active) setReadError(failure(error));
      } finally { if (active) setLoading(false); }
    }, memory.query || memory.source ? 180 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [view, revision, version, memory.query, memory.source, memory.page]);
  useEffect(() => {
    if (loading || !listRef.current) return;
    listRef.current.scrollTop = current.current.scrollTop;
  }, [loading]);
  useEffect(() => {
    let active = true;
    void ipc(api.workdesk.status()).then(status => {
      if (active) setCanWrite(status);
    }).catch(() => {
      if (active) setCanWrite({ canWriteTasks: false, reason: '无法读取任务存储状态。' });
    });
    return () => { active = false; };
  }, [version]);
  useEffect(() => {
    const onPage = pageItems.find(item => item.id === focusedId);
    if (!focusedId || onPage) {
      // Keep the selected snapshot mounted while a successful derivation removes it from the inbox.
      setSelectedElsewhere(onPage);
      return;
    }
    let active = true;
    void ipc(api.workdesk.getRecord(focusedId)).then(item => {
      if (active) {
        setSelectedElsewhere(item?.state !== 'trash' ? item ?? undefined : undefined);
        if (!item || item.state === 'trash') setDetailError('原文已移入回收站，或不在当前工作区。');
      }
    }).catch(error => {
      if (active) setDetailError(failure(error));
    });
    return () => { active = false; };
  }, [focusedId, records, revision]);

  function choose(item: WorkdeskRecord, from: HTMLButtonElement) {
    opener.current = from;
    update({ focused: item.id });
    setDetailError('');
    setCreatedPlanId('');
    setDialogOpen(true);
  }
  function clearSelection() {
    setDialogOpen(false);
    update({ focused: undefined });
    opener.current?.focus();
  }
  async function mutate(action: () => Promise<unknown>, success: string, clear = false) {
    if (busyRef.current) return;
    busyRef.current = true;
    setDetailBusy(true);
    setDetailError('');
    try {
      await action();
      if (clear) clearSelection();
      notify(success);
      refresh();
    } catch (error) {
      setDetailError(failure(error));
      bump(value => value + 1);
    } finally {
      busyRef.current = false;
      setDetailBusy(false);
    }
  }

  async function derive(task: ReturnType<typeof deriveDetails>) {
    if (!selected) return;
    const sourceRecordId = selected.id;
    const payload = { ...task, sourceRecordId };
    const signature = JSON.stringify(payload);
    const previous = current.current.form?.attempt;
    const attempt = previous?.signature === signature ? previous :
      { signature, requestId: crypto.randomUUID(), sourceRevision: selected.revision };
    if (current.current.form) update({ form: { ...current.current.form, attempt } });
    await mutate(async () => {
      let result;
      try {
        result = await ipc(api.workdesk.deriveTask({ ...payload, requestId: attempt.requestId, sourceRevision: attempt.sourceRevision }));
      } catch (error) {
        // A lost response can accompany a successful write and a new record revision.
        // Retain the initial request/revision unless the server explicitly rejected the source version.
        if (error instanceof IpcClientError && error.code === 'MARKDOWN_CONFLICT' &&
            error.message.includes('来源记录已修改') && current.current.form) {
          update({ form: { ...current.current.form, attempt: undefined } });
        }
        throw error;
      }
      setCreatedPlanId(result.planId);
      update({ form: undefined });
      onDerived?.(result.planId);
    }, '待办已创建，原文已归档');
  }

  const detailBody = selected ? (
    <div className="workdesk-record-detail">
      <div className="workdesk-record-meta">
        <em>{selected.state === 'archived' ? '已归档' : '待整理'}</em>
        <span>仅本地</span>
        <span>{MEMO_CATEGORIES[selected.category]} · {workdeskPriorityLabels[selected.priority]}优先级</span>
      </div>
      <dl>
        <div><dt>记录时间</dt><dd>{selected.noteDate} · {stamp(selected.createdAt).split(' ')[1] ?? ''}</dd></div>
        {selected.source && <div><dt>来源</dt><dd>{selected.source}</dd></div>}
        {!!selected.tags.length && <div><dt>标签</dt><dd>{selected.tags.map(tag => '#' + tag).join(' ')}</dd></div>}
      </dl>
      <p className="workdesk-record-text workdesk-preview">{compactRecordPreview(selected.content)}</p>
      <details className="workdesk-record-expander">
        <summary><span>展开原文</span><span>收起原文</span></summary>
        <p className="workdesk-record-text">{selected.content}</p>
      </details>
      <button type="button" className="workdesk-copy" onClick={async () => {
        try { await navigator.clipboard.writeText(selected.content); notify('原文已复制'); }
        catch { setDetailError('无法写入剪贴板，可选中文字手动复制。'); }
      }}>复制原文</button>
      {!!selected.linkedPlanIds.length && (
        <div className="workdesk-chips" aria-label="关联待办">
          <small><Link2 aria-hidden="true" /> 关联待办 {selected.linkedPlanIds.length} 条</small>
          {onOpenTask && selected.linkedPlanIds.map((planId, index) => (
            <button key={planId} type="button" onClick={() => onOpenTask(planId)}>查看待办 {index + 1}</button>
          ))}
        </div>
      )}
      {createdPlanId && <div className="notice workdesk-chips" role="status">
        待办已创建。原文仍可继续派生其他待办。
        {onOpenTask && !selected.linkedPlanIds.includes(createdPlanId) &&
          <button type="button" onClick={() => onOpenTask(createdPlanId)}>查看新待办</button>}
      </div>}
      {recordForm ? (
        <WorkdeskDeriveForm content={selected.content} capturedAt={selected.createdAt} fields={recordForm.fields}
          setFields={fields => update({ form: { ...recordForm, fields } })}
          submit={derive} busy={detailBusy} message={detailError} cancel={() => {
            setDetailError('');
            update({ form: undefined });
          }} />
      ) : (
        <>
          {detailError && <p role="alert" className="workdesk-error">{detailError}</p>}
          <div className="workdesk-actions">
            <button type="button" disabled={detailBusy} onClick={() => {
              if (confirm('将这条原文移入回收站？已创建的待办不会被删除。')) {
                void mutate(() => ipc(api.workdesk.trashRecord({ id: selected.id, revision: selected.revision })), '已移入回收站', true);
              }
            }}><Trash2 aria-hidden="true" /> 移入回收站</button>
            {selected.state === 'inbox' &&
              <button type="button" disabled={detailBusy} onClick={() => void mutate(
                () => ipc(api.workdesk.archiveRecord({ id: selected.id, revision: selected.revision })), '原文已归档', view === 'inbox'
              )}>直接归档</button>}
            <button type="button" className="primary" disabled={detailBusy || canWrite?.canWriteTasks !== true}
              onClick={() => update({ form: { id: selected.id, fields: { ...emptyDeriveFields } } })}>转为待办</button>
          </div>
          {canWrite?.canWriteTasks === false && <small>{canWrite.reason || '当前工作区不支持转待办。原文仍可整理或归档。'}</small>}
        </>
      )}
    </div>
  ) : <p role={detailError ? 'alert' : 'status'}>{detailError || '请选择一条记录查看原文。'}</p>;

  return (
    <section ref={container} className="workdesk-inbox">
      <div className="workdesk-inbox-head">
        <div><h2>{view === 'inbox' ? '收集箱' : '全部记录'}</h2>
          <small>{view === 'inbox' ? '先收集，稍后整理成待办。原文默认仅在本机。' : '查找待整理或已归档的原文与关联待办。'}</small></div>
        {openMemo && <button type="button" onClick={openMemo}>新建记录</button>}
      </div>
      {view === 'inbox' && <WorkdeskCandidates canWriteTasks={canWrite?.canWriteTasks} onChanged={refresh} onDerived={onDerived} />}
      <div className="workdesk-inbox-filters">
        <label>查找记录
          <span className="workdesk-search"><Search aria-hidden="true" />
            <input type="search" aria-label="查找记录" maxLength={200} value={memory.query}
              placeholder="正文或标签" onChange={event => update({ query: event.target.value, page: 0, scrollTop: 0 })} />
          </span>
        </label>
        {view === 'all' && <label>来源
          <input type="search" value={memory.source} maxLength={120} placeholder="如：研发群"
            onChange={event => update({ source: event.target.value, page: 0, scrollTop: 0 })} />
        </label>}
      </div>
      {readError && <div className="notice warn workdesk-chips" role="alert">
        {readError}<button type="button" onClick={() => bump(value => value + 1)}>重试</button>
      </div>}
      <div className="workdesk-inbox-grid" data-split={!narrow}>
        <div ref={listRef} className="workdesk-inbox-list" aria-busy={loading}
          onScroll={event => {
            current.current = { ...current.current, scrollTop: event.currentTarget.scrollTop };
            remember(memoryKey, current.current);
          }}>
          {loading && !pageItems.length ? <small role="status">正在读取记录…</small> : null}
          {!loading && !readError && !pageItems.length ? <div className="workdesk-inbox-empty">
            <Inbox aria-hidden="true" /><p>{memory.query || memory.source ? '没有匹配的记录。' :
              view === 'inbox' ? '收集箱暂无待整理记录。' : '暂无已收集的记录。'}</p>
          </div> : null}
          {pageItems.map(item => (
            <button type="button" className="workdesk-record" key={item.id} aria-pressed={focusedId === item.id}
              onClick={event => choose(item, event.currentTarget)}>
              <small>{stamp(item.createdAt)} · {item.source || MEMO_CATEGORIES[item.category]}{item.state === 'archived' ? ' · 已归档' : ''}</small>
              <span className="workdesk-preview">{compactRecordPreview(item.content)}</span>
              {item.priority !== 'normal' && <em>{workdeskPriorityLabels[item.priority]}优先级</em>}
            </button>
          ))}
          {(memory.page > 0 || records.length > pageSize) && <div className="workdesk-chips" aria-label="记录分页">
            <button type="button" disabled={memory.page === 0 || loading}
              onClick={() => update({ page: memory.page - 1, scrollTop: 0 })}>上一页</button>
            <small>第 {memory.page + 1} 页</small>
            <button type="button" disabled={records.length <= pageSize || loading}
              onClick={() => update({ page: memory.page + 1, scrollTop: 0 })}>下一页</button>
          </div>}
        </div>
        {!narrow && <div className="workdesk-inbox-detail" tabIndex={-1} onKeyDown={event => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing && !detailBusy) clearSelection();
        }}>{detailBody}</div>}
      </div>
      {narrow && dialogOpen && focusedId && (
        <DetailDialog title="记录详情" close={() => { if (!detailBusy) setDialogOpen(false); }}>
          {detailBody}
        </DetailDialog>
      )}
    </section>
  );
}
