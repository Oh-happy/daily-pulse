import { LoaderCircle, PenLine, Pin, Plus, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { QuickNoteCategory } from '@shared/types';
import { MEMO_CATEGORIES, isMemoSaveKey, nextFocusAfterTab, parseNoteTags } from '../lib/memo-drawer';
import {
  DASHBOARD_MEMO_FILTERS,
  dashboardMemoCounts,
  dashboardMemos,
  ensureMemoController,
  type MemoControllerEntry,
  type MemoFilter
} from '../lib/dashboard-memos';
import { createMemoController, type MemoController } from '../lib/memo-controller';
import { api, failure, ipc, mod, notify, stamp, useSpace } from './ui';

function makeMemoController(day: string, changed: () => void): MemoController {
  return createMemoController({
    list: filter => ipc(api.notes.list(filter)),
    create: input => ipc(api.notes.create(input)),
    update: (id, patch) => ipc(api.notes.update(id, patch)),
    delete: id => ipc(api.notes.delete(id)),
    onChanged: listener => api.notes.onChanged(listener)
  }, day, changed);
}

export function EditMemoDialog({ id, controller, close }: {
  id: string;
  controller: ReturnType<typeof createMemoController>;
  close: () => void;
}) {
  const note = controller.notes.find(item => item.id === id);
  const [content, setContent] = useState(note?.content ?? '');
  const [category, setCategory] = useState<QuickNoteCategory>(note?.category ?? 'memo');
  const [tags, setTags] = useState(note?.tags.join(' ') ?? '');
  const [pinned, setPinned] = useState(note?.pinned ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const mounted = useRef(true);
  const saving = useRef(false);
  const requestCloseRef = useRef(requestClose);
  const initial = useRef({ content, category, tags, pinned });
  const missing = !note && controller.loaded;
  const dirty = content !== initial.current.content || category !== initial.current.category ||
    tags !== initial.current.tags || pinned !== initial.current.pinned;

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    contentRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        requestCloseRef.current();
      } else if (event.key === 'Tab') {
        const next = nextFocusAfterTab(document.activeElement, dialogRef.current!, event.shiftKey);
        if (next instanceof HTMLElement) {
          event.preventDefault();
          next.focus();
        }
      }
    }
    window.addEventListener('keydown', onKey, true);
    return () => {
      mounted.current = false;
      window.removeEventListener('keydown', onKey, true);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    requestCloseRef.current = requestClose;
  });

  function requestClose() {
    if (saving.current) return;
    if (dirty && !confirm('存在未保存的随手记修改，确定放弃并关闭？')) return;
    close();
  }

  async function save() {
    if (!note || !content.trim() || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    const saved = await controller.edit(note.id, {
      content: content.trim(), category, tags: parseNoteTags(tags), pinned
    });
    if (mounted.current) {
      saving.current = false;
      setBusy(false);
      if (saved) {
        notify('随手记已更新');
        close();
      } else {
        setError(controller.error ? failure(controller.error) : '随手记未保存，请重试。');
      }
    }
  }

  async function remove() {
    if (!note || saving.current || !confirm('删除这条随手记？此操作不可撤销。')) return;
    saving.current = true;
    setBusy(true);
    setError('');
    const removed = await controller.remove(note.id);
    if (mounted.current) {
      saving.current = false;
      setBusy(false);
      if (removed) {
        notify('随手记已删除');
        close();
      } else {
        setError(controller.error ? failure(controller.error) : '随手记未删除，请重试。');
      }
    }
  }

  function onFieldKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (isMemoSaveKey(event.key, event.ctrlKey, event.metaKey, event.altKey)) {
      event.preventDefault();
      void save();
    }
  }

  return <div className="shade dashboard-memo-shade" onMouseDown={event => {
    if (event.target === event.currentTarget) requestClose();
  }}>
    <section ref={dialogRef} className="dialog dashboard-memo-dialog" role="dialog" aria-modal="true"
      aria-labelledby={titleId}>
      <div className="row">
        <h2 id={titleId}>编辑随手记</h2>
        <button type="button" aria-label="关闭编辑随手记" disabled={busy} onClick={requestClose}><X /></button>
      </div>
      {missing ? <div className="notice warn" role="alert">这条随手记已在其他窗口删除，请关闭后查看最新列表。</div> : <>
        <label>正文<textarea ref={contentRef} rows={7} maxLength={20000} value={content}
          disabled={busy} onChange={event => setContent(event.target.value)}
          onKeyDown={onFieldKeyDown}
          placeholder="保留正文中的 Markdown 与待办条目 · ⌘/Ctrl+Enter 保存" /></label>
        <div className="row dashboard-memo-categories" role="group" aria-label="编辑随手记分类">
          {(Object.keys(MEMO_CATEGORIES) as QuickNoteCategory[]).map(key =>
            <button type="button" key={key} data-category={key} aria-pressed={category === key}
              disabled={busy} onClick={() => setCategory(key)}>{MEMO_CATEGORIES[key]}</button>)}
        </div>
        <label>标签<input aria-label="编辑随手记标签" value={tags} disabled={busy}
          placeholder="# 标签 · 空格分隔" onChange={event => setTags(event.target.value)}
          onKeyDown={onFieldKeyDown} /></label>
        <label className="dashboard-memo-pin"><input type="checkbox" checked={pinned} disabled={busy}
          onChange={event => setPinned(event.target.checked)} /><Pin />置顶这条随手记</label>
      </>}
      {error && <div className="notice warn" role="alert">{error}</div>}
      <div className="row dashboard-memo-dialog-actions">
        {!missing && <button type="button" className="dashboard-memo-delete" disabled={busy}
          onClick={() => void remove()}><Trash2 />删除</button>}
        <span className="grow" />
        <button type="button" disabled={busy} onClick={requestClose}>{missing ? '关闭' : '取消'}</button>
        {!missing && <button type="button" className="primary" disabled={busy || !content.trim()}
          aria-busy={busy} onClick={() => void save()}>{busy && <LoaderCircle className="animate-spin" />}保存修改</button>}
      </div>
    </section>
  </div>;
}

export function DashboardMemoCard() {
  const { day, version, openMemo } = useSpace();
  const [, setRevision] = useState(0);
  const bump = useCallback(() => setRevision(value => value + 1), []);
  const holderRef = useRef<MemoControllerEntry<MemoController> | null>(null);
  if (!holderRef.current) {
    holderRef.current = { day, controller: makeMemoController(day, bump), disposed: false };
  }
  const [controller, setController] = useState<MemoController>(() => holderRef.current!.controller);
  const [filter, setFilter] = useState<MemoFilter>('all');
  const [editing, setEditing] = useState<string>();
  const lastVersionRef = useRef(version);

  useEffect(() => {
    const { entry, recreated } = ensureMemoController(
      holderRef.current,
      day,
      targetDay => makeMemoController(targetDay, bump)
    );
    holderRef.current = entry;
    if (recreated) {
      setController(entry.controller);
      setEditing(undefined);
    }
    return () => {
      entry.disposed = true;
      entry.controller.dispose();
    };
  }, [day, bump]);

  useEffect(() => {
    if (version === lastVersionRef.current) return;
    lastVersionRef.current = version;
    if (version > 0) void controller.reload();
  }, [version, controller]);

  const counts = dashboardMemoCounts(controller.notes);
  const notes = dashboardMemos(controller.notes, filter);
  return <section className="dashboard-memo-card" aria-label="今日随手记">
    <div className="row">
      <div className="grow"><h2>今日随手记</h2><small>留住想法，随时继续整理。</small></div>
      <button type="button" className="dashboard-memo-new" onClick={() => openMemo?.()}><Plus />记一条</button>
    </div>
    <div className="dashboard-memo-filters" role="group" aria-label="随手记分类筛选">
      {DASHBOARD_MEMO_FILTERS.map(key => <button type="button" key={key} data-category={key}
        aria-pressed={filter === key} onClick={() => setFilter(key)}>
        {key === 'all' ? '全部' : MEMO_CATEGORIES[key]}<span>{counts[key]}</span>
      </button>)}
    </div>
    {!!controller.error && <div className="notice warn row" role="alert">
      <span className="grow">{failure(controller.error)}</span>
      <button type="button" onClick={() => void controller.reload()}>重试</button>
    </div>}
    <div className="dashboard-memo-list" aria-live="polite" aria-busy={!controller.loaded}>
      {!controller.loaded ? <small>正在读取今日随手记…</small> : !notes.length ?
        <div className="dashboard-memo-empty"><PenLine /><small>{filter === 'all'
          ? `今日暂无随手记，点击右上角『＋ 记一条』或按 ${mod}+⇧+N 记录`
          : `今日暂无${MEMO_CATEGORIES[filter]}分类的随手记，可切换分类或点击『＋ 记一条』。`}</small></div> :
        notes.map(note => <button type="button" className="dashboard-memo-entry" key={note.id}
          data-category={note.category} aria-label={'编辑随手记：' + note.content.slice(0, 80)}
          onClick={() => setEditing(note.id)}>
          <span className="dashboard-memo-entry-meta">
            <em>{MEMO_CATEGORIES[note.category]}</em><small>{stamp(note.createdAt)}</small>
            {note.pinned && <span title="已置顶" aria-label="已置顶"><Pin /></span>}
          </span>
          <span className="dashboard-memo-preview">{note.content}</span>
          {note.tags.length > 0 && <small className="dashboard-memo-tags">{note.tags.map(tag => '#' + tag).join(' ')}</small>}
        </button>)}
    </div>
    <footer><small>{day} · {notes.length}/{counts.all} 条 · 与其他窗口实时同步</small></footer>
    {editing && <EditMemoDialog id={editing} controller={controller} close={() => setEditing(undefined)} />}
  </section>;
}
