import { LoaderCircle, Pin, Search, Trash2, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { QuickNoteCategory } from '@shared/types';
import {
  MEMO_CATEGORIES,
  isMemoSaveKey,
  nextFocusAfterTab,
  noteSegments,
  parseNoteTags,
  visibleMemos
} from '../lib/memo-drawer';
import { createMemoController } from '../lib/memo-controller';
import { api, failure, ipc, notify, stamp, useSpace } from './ui';

export function MemoDrawer({ close }: { close: () => void }) {
  const { day, version } = useSpace();
  const [controller] = useState(() => createMemoController({
    list: filter => ipc(api.notes.list(filter)),
    create: input => ipc(api.notes.create(input)),
    update: (id, patch) => ipc(api.notes.update(id, patch)),
    delete: id => ipc(api.notes.delete(id)),
    onChanged: listener => api.notes.onChanged(listener)
  }, day, () => setRevision(value => value + 1)));
  const [, setRevision] = useState(0);
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');
  const [category, setCategory] = useState<QuickNoteCategory>('memo');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const pendingRef = useRef(pending);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const mounted = useRef(true);
  const titleId = useId();
  pendingRef.current = pending;

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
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
      controller.dispose();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => { if (version > 0) void controller.reload(); }, [version]);

  async function mutate(id: string, action: () => Promise<boolean>) {
    if (pendingRef.current.has(id)) return false;
    const next = new Set(pendingRef.current).add(id);
    pendingRef.current = next;
    setPending(next);
    const saved = await action();
    if (mounted.current) {
      const remaining = new Set(pendingRef.current);
      remaining.delete(id);
      pendingRef.current = remaining;
      setPending(remaining);
    }
    return saved;
  }

  async function save() {
    const trimmed = content.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    const saved = await controller.create({ content: trimmed, category, tags: parseNoteTags(tags) });
    if (mounted.current) {
      setBusy(false);
      if (saved) {
        setContent('');
        setTags('');
        setCategory('memo');
        notify('闪念已保存');
        inputRef.current?.focus();
      }
    }
  }

  const visible = visibleMemos(controller.notes, query);
  return (
    <div className="shade memo-shade" onClick={close}>
      <section
        ref={dialogRef}
        className="memo-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={event => event.stopPropagation()}
      >
        <header className="row memo-heading">
          <div className="grow">
            <h2 id={titleId}>闪念随手记</h2>
            <small>留住此刻的想法，再慢慢整理。</small>
          </div>
          <button type="button" title="关闭（Esc）" aria-label="关闭随手记" onClick={close}><X /></button>
        </header>
        <div className="composer memo-composer">
          <textarea
            ref={inputRef}
            aria-label="随手记内容"
            rows={3}
            maxLength={20000}
            value={content}
            disabled={busy}
            placeholder="你现在在想什么？Shift+Enter 换行，⌘/Ctrl+Enter 保存"
            onChange={event => setContent(event.target.value)}
            onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
              if (event.nativeEvent.isComposing) return;
              if (isMemoSaveKey(event.key, event.ctrlKey, event.metaKey, event.altKey)) {
                event.preventDefault();
                void save();
              }
            }}
          />
          <div className="row memo-category" aria-label="随手记分类" role="group">
            {(Object.keys(MEMO_CATEGORIES) as QuickNoteCategory[]).map(key => (
              <button type="button" key={key} aria-pressed={category === key}
                disabled={busy} onClick={() => setCategory(key)}>{MEMO_CATEGORIES[key]}</button>
            ))}
          </div>
          <div className="row">
            <input className="grow" aria-label="随手记标签" placeholder="# 标签 · 空格分隔"
              disabled={busy} value={tags} onChange={event => setTags(event.target.value)} />
            <button type="button" className="primary" disabled={busy || !content.trim()}
              aria-busy={busy} onClick={() => void save()}>{busy ? <LoaderCircle className="animate-spin" /> : null}保存</button>
          </div>
        </div>
        <div className="row memo-filter">
          <Search />
          <input className="grow" type="search" aria-label="筛选今日随手记"
            placeholder="搜索正文、标签或分类…" value={query} onChange={event => setQuery(event.target.value)} />
          {query && <button type="button" aria-label="清空筛选" onClick={() => setQuery('')}><X /></button>}
        </div>
        <div className="memo-stream" aria-live="polite" aria-busy={!controller.loaded}>
          {!!controller.error && <div className="notice warn row" role="alert">
            <span className="grow">{controller.error ? failure(controller.error) : ''}</span>
            <button type="button" onClick={() => void controller.reload()}>重试</button>
          </div>}
          {!controller.loaded ? <small>正在读取今日随手记…</small> :
            !visible.length ? <div className="memo-empty"><small>{query ? '没有匹配的随手记。' : '今天还没有随手记，写下第一条闪念吧。'}</small></div> :
            visible.map(note => <article className="memo-card" key={note.id} data-pinned={note.pinned}>
              <div className="row memo-card-meta">
                <em>{MEMO_CATEGORIES[note.category]}</em>
                <small>{stamp(note.createdAt)}{note.pinned ? ' · 已置顶' : ''}</small>
                <span className="grow" />
                <button type="button" title={note.pinned ? '取消置顶' : '置顶'} aria-label={note.pinned ? '取消置顶' : '置顶'}
                  aria-pressed={note.pinned} disabled={pending.has(note.id)}
                  onClick={() => void mutate(note.id, () => controller.pin(note.id))}><Pin /></button>
                <button type="button" title="删除" aria-label="删除随手记" disabled={pending.has(note.id)}
                  onClick={() => { if (confirm('删除这条随手记？')) void mutate(note.id, () => controller.remove(note.id)); }}><Trash2 /></button>
              </div>
              <div className="memo-body">{noteSegments(note.content).map((segment, index) =>
                segment.todo ? <label className="memo-todo" key={index}>
                  <input type="checkbox" checked={segment.todo.done} disabled={pending.has(note.id)}
                    aria-label={segment.todo.text || '待办条目'}
                    onChange={event => void mutate(note.id, () => controller.toggleTodo(note.id, segment.todo!.index, event.target.checked))} />
                  <span>{segment.todo.marker + segment.text}</span>
                </label> : <span className="whitespace-pre-wrap" key={index}>{segment.text}</span>)}
              </div>
              {note.tags.length > 0 && <small className="memo-tags">{note.tags.map(tag => '#' + tag).join(' ')}</small>}
            </article>)}
        </div>
        <footer className="memo-footer"><small>{day} · {visible.length}/{controller.notes.length} 条 · 与其他窗口实时同步</small></footer>
      </section>
    </div>
  );
}
