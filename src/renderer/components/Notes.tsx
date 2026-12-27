import { useEffect, useRef, useState } from 'react';
import { Pin, PenLine, Trash2, X } from 'lucide-react';
import type { QuickNote, QuickNoteCategory } from '@shared/types';
import { segmentNoteText } from '@shared/types/browser';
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
  return (
    <div className="floating">
      <div className="row drag">
        <PenLine />
        <h2>随手记</h2>
        <Action run={hide}>
          <X /> Esc
        </Action>
      </div>
      <Composer floating done={() => {}} />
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
