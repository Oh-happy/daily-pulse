import { useEffect, useRef, useState } from 'react';
import { Pin, PenLine, Trash2, X } from 'lucide-react';
import type { QuickNote, QuickNoteCategory, QuickNotePastePayload } from '@shared/types';
import { segmentNoteText } from '@shared/types/browser';
import { workspaceKey } from '../lib/review-context';
import { WorkdeskCaptureForm, hasWorkdeskCaptureDraft } from './WorkdeskCaptureForm';
import { Action, api, ipc, mod, notify, report, stamp, useRead, useSpace } from './ui';
const names = { memo: '备忘', pitfall: '踩坑', idea: '灵感', plan: '计划' };
const hide = () => ipc(api.system.hideQuickNoteWindow());
function Composer({
  initial,
  noteDate,
  done,
  floating = false
}: {
  initial?: QuickNote;
  noteDate?: string;
  done: () => void;
  floating?: boolean;
}) {
  const [content, set] = useState(initial?.content ?? ''),
    [tags, tag] = useState(initial?.tags.join(' ') ?? ''),
    [category, choose] = useState<QuickNoteCategory>(initial?.category ?? 'memo');
  const ref = useRef<HTMLTextAreaElement>(null),
    submit = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!floating) return;
    let active = true;
    const focus = () => {
      ref.current?.focus();
      ipc(api.settings.getAll())
        .then((s) => {
          if (active) {
            document.documentElement.dataset.theme = s['system.config'].theme;
          }
        })
        .catch((e) => {
          if (active) report(e);
        });
    };
    function esc(e: KeyboardEvent) {
      if (e.key === 'Escape') void hide().catch(report);
    }
    focus();
    window.addEventListener('focus', focus);
    window.addEventListener('keydown', esc);
    return () => {
      active = false;
      window.removeEventListener('focus', focus);
      window.removeEventListener('keydown', esc);
    };
  }, [floating]);
  async function save() {
    const trimmed = content.trim();
    if (!trimmed) return;
    const parsedTags = [...new Set(tags.split(/[\s,，#]+/).filter(Boolean))];
    if (initial) {
      await ipc(api.notes.update(initial.id, { content: trimmed, category, tags: parsedTags }));
    } else {
      await ipc(
        api.notes.create({
          content: trimmed,
          category,
          tags: parsedTags,
          ...(noteDate ? { noteDate } : {})
        })
      );
    }
    set('');
    tag('');
    choose('memo');
    done();
    if (floating) {
      await hide();
    } else notify('随手记已保存');
  }
  return (
    <div
      ref={submit}
      className="composer"
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.target instanceof HTMLButtonElement) {
          return;
        }
        const isModEnter = e.metaKey || e.ctrlKey;
        const isInput = e.target instanceof HTMLInputElement;
        const shouldSubmit = floating
          ? isModEnter || (isInput && !e.shiftKey)
          : isModEnter || !e.shiftKey;
        if (shouldSubmit) {
          e.preventDefault();
          submit.current?.querySelector<HTMLButtonElement>('.primary')?.click();
        }
      }}
    >
      <textarea
        ref={ref}
        autoFocus={floating || !!initial}
        rows={3}
        placeholder={
          floating
            ? `记录想法、进展或遇到的问题…  ${mod}+Enter 保存，Esc 隐藏`
            : '记录想法、进展或遇到的问题…  Shift + Enter 换行'
        }
        value={content}
        onChange={(e) => set(e.target.value)}
      />
      <div className="row">
        {(Object.keys(names) as QuickNoteCategory[]).map((k) => (
          <button aria-pressed={category === k} key={k} onClick={() => choose(k)}>
            {names[k]}
          </button>
        ))}
        <input
          className="grow"
          placeholder="# 标签 · 空格分隔"
          value={tags}
          onChange={(e) => tag(e.target.value)}
        />
        {initial && <button onClick={done}>取消</button>}
        <Action className="primary" disabled={!content.trim()} run={save}>
          保存 {floating ? mod + '+↵' : '↵'}
        </Action>
      </div>
    </div>
  );
}
export function QuickNoteModal() {
  const input = useRef<HTMLTextAreaElement>(null);
  const [scope, setScope] = useState<string>();
  const [paste, setPaste] = useState<{ scope: string; seq: number; payload: QuickNotePastePayload }>();
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  async function close() {
    const current = scopeRef.current;
    if (current && hasWorkdeskCaptureDraft(current) &&
        !confirm('这条记录还未保存。隐藏后可继续编辑本次会话的草稿，确定关闭？')) return;
    await hide();
  }
  useEffect(() => {
    let active = true;
    let sequence = 0;
    const focus = async () => {
      const seq = ++sequence;
      try {
        const [settings, vault] = await Promise.all([
          ipc(api.settings.getAll()), ipc(api.markdown.getVaultStatus())
        ]);
        if (!active || seq !== sequence) return;
        document.documentElement.dataset.theme = settings['system.config'].theme;
        const currentScope = 'window:' + workspaceKey(vault.vaultPath, settings['vault.config']);
        setScope(currentScope);
        requestAnimationFrame(() => input.current?.focus());
        // A normal focus does not read the clipboard. IPC only takes a pending user-triggered snapshot.
        const payload = await ipc(api.system.takeQuickNotePaste());
        if (active && payload) setPaste(previous => previous && previous.seq > seq ? previous : { scope: currentScope, seq, payload });
      } catch (error) { if (active) report(error); }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        void close().catch(report);
      }
    };
    const unlisten = api.system.onQuickNotePaste(() => { void focus(); });
    void focus();
    window.addEventListener('focus', focus);
    window.addEventListener('keydown', onKey);
    return () => {
      active = false;
      unlisten();
      window.removeEventListener('focus', focus);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  return (
    <div className="floating workdesk-floating-capture">
      <div className="row drag">
        <PenLine />
        <h2>随手记</h2>
        <Action run={close}>
          <X /> Esc
        </Action>
      </div>
      {scope ? <WorkdeskCaptureForm key={scope} draftKey={scope} inputRef={input} compact
        incomingPaste={paste?.scope === scope ? paste : undefined} onPasteReceived={seq => setPaste(previous => previous?.seq === seq ? undefined : previous)}
        onSaved={continuous => { if (!continuous) return hide(); }}
        placeholder={'记录想法、进展或遇到的问题…  ' + mod + '+Enter 存收集箱，Esc 隐藏'}
        onLegacySave={async value => { await ipc(api.notes.create(value)); return true; }} />
        : <small role="status">正在读取工作区…</small>}
    </div>
  );
}
export function Notes({ notes }: { notes: QuickNote[] }) {
  const { day, refresh, openBrowser } = useSpace();
  const [edit, open] = useState('');
  return (
    <section>
      <h2>随手记</h2>
      <Composer noteDate={day} done={refresh} />
      {notes.map((n) =>
        edit === n.id ? (
          <Composer
            key={n.id}
            initial={n}
            noteDate={day}
            done={() => {
              refresh();
              open('');
            }}
          />
        ) : (
          <div key={n.id} className="entry">
            <div className="row">
              <em>{names[n.category]}</em>
              <small>
                {stamp(n.createdAt)}　{n.tags.map((t) => '#' + t).join(' ')}
              </small>
              <span className="grow" />
              <Action
                title="置顶"
                className={n.pinned ? 'active' : ''}
                run={async () => {
                  await ipc(api.notes.update(n.id, { pinned: !n.pinned }));
                  refresh();
                }}
              >
                <Pin />
              </Action>
              <button title="编辑" onClick={() => open(n.id)}>
                <PenLine />
              </button>
              <Action
                title="删除"
                run={async () => {
                  if (confirm('删除这条记录？')) {
                    await ipc(api.notes.delete(n.id));
                    refresh();
                  }
                }}
              >
                <Trash2 />
              </Action>
            </div>
            <p className="whitespace-pre-wrap">
              {segmentNoteText(n.content).map((part, index) =>
                part.type === 'url' ? (
                  <a
                    key={index}
                    href={part.url}
                    rel="noopener noreferrer"
                    onClick={(event) => {
                      event.preventDefault();
                      openBrowser(part.url);
                    }}
                  >{part.text}</a>
                ) : part.text
              )}
            </p>
          </div>
        )
      )}
    </section>
  );
}
export function useNotes() {
  const { day, version } = useSpace();
  const [noteVersion, bumpNotes] = useState(0);
  useEffect(() => api.notes.onChanged(() => bumpNotes((v) => v + 1)), []);
  return useRead(() => api.notes.list({ date: day }), [day, version, noteVersion]) ?? [];
}
