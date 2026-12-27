import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Copy, LockKeyhole, Trash2 } from 'lucide-react';
import type { MarkdownDocKind } from '@shared/types';
import {
  applySaveConflict,
  applySaveSuccess,
  isDraftDirty,
  joinVaultPath,
  reconcileExternalSnapshot,
  type EditorDraft,
  type EditorSnapshot
} from '../lib/editor-state';
import { IpcClientError } from '../lib/ipc-client';
import { parseMarkdownBlocks, type InlineToken } from '../lib/markdown-safe';
import { addTask, editTask, groups, tasks } from '../lib/roadmap';
import { Action, api, failure, ipc, mod, notify, report, useSpace } from './ui';

function renderInline(tokens: InlineToken[]) {
  return tokens.map((token, idx) => {
    if (token.type === 'bold') return <b key={idx}>{token.text}</b>;
    if (token.type === 'code') return <code key={idx}>{token.text}</code>;
    if (token.type === 'link') {
      return (
        <a
          key={idx}
          href={token.href}
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            void ipc(api.system.openExternal(token.href)).catch(report);
          }}
        >
          {token.text}
        </a>
      );
    }
    return token.text;
  });
}

function renderHeading(level: number, key: number, children: ReactNode) {
  switch (Math.min(6, Math.max(1, level))) {
    case 1:
      return <h1 key={key}>{children}</h1>;
    case 2:
      return <h2 key={key}>{children}</h2>;
    case 3:
      return <h3 key={key}>{children}</h3>;
    case 4:
      return <h4 key={key}>{children}</h4>;
    case 5:
      return <h5 key={key}>{children}</h5>;
    default:
      return <h6 key={key}>{children}</h6>;
  }
}

// Only React text nodes and fixed elements. Zero dangerouslySetInnerHTML; unsafe URLs stay inert text.
export function Markdown({ text }: { text: string }) {
  const blocks = parseMarkdownBlocks(text);
  return (
    <article>
      {blocks.map((block, i) => {
        if (block.type === 'code') return <pre key={i}>{block.content}</pre>;
        if (block.type === 'hr') return <hr key={i} />;
        if (block.type === 'heading') {
          return renderHeading(block.level, i, renderInline(block.tokens));
        }
        if (block.type === 'quote')
          return <blockquote key={i}>{renderInline(block.tokens)}</blockquote>;
        return (
          <p key={i}>
            {block.prefix}
            {renderInline(block.tokens)}
          </p>
        );
      })}
    </article>
  );
}
function CopyText({ text, label }: { text: string; label: string }) {
  return (
    <Action
      run={async () => {
        await navigator.clipboard.writeText(text);
        notify('已复制');
      }}
    >
      <Copy />
      {label}
    </Action>
  );
}
function Board({ value, save }: { value: string; save: (s: string) => Promise<boolean> }) {
  const [name, set] = useState(''),
    [group, select] = useState('本周待办');
  const [editing, edit] = useState<number>(),
    [title, rename] = useState('');
  const items = tasks(value);
  const groupOptions = [...new Set(['长期目标', '本月重点', '本周待办', ...groups(value)])];
  async function submitNew() {
    if (!name.trim()) return;
    if (await save(addTask(value, group, name))) {
      set('');
    }
  }
  async function submitEdit(index: number) {
    if (!title.trim()) return;
    if (await save(editTask(value, index, title.trim()))) {
      edit(undefined);
    }
  }
  return (
    <>
      <div className="row">
        <select value={group} onChange={(e) => select(e.target.value)}>
          {groupOptions.map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <input
          className="grow"
          placeholder="下一步行动"
          value={name}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submitNew();
            }
          }}
        />
        <Action disabled={!name.trim()} run={submitNew}>
          添加计划
        </Action>
      </div>
      <div className="cols">
        {[false, true].map((done) => (
          <section key={String(done)}>
            <h2>{done ? '已完成' : '进行中'}</h2>
            {items
              .filter((i) => i.done === done)
              .map((i) => (
                <div key={i.index} className="entry">
                  <small>{i.group}</small>
                  <div className="row">
                    <Action title="切换完成状态" run={() => save(editTask(value, i.index, !done))}>
                      {done ? '☑' : '☐'}
                    </Action>
                    {editing === i.index ? (
                      <>
                        <input
                          className="grow"
                          value={title}
                          onChange={(e) => rename(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                              e.preventDefault();
                              void submitEdit(i.index);
                            } else if (e.key === 'Escape') {
                              edit(undefined);
                            }
                          }}
                        />
                        <Action disabled={!title.trim()} run={() => submitEdit(i.index)}>
                          更新计划
                        </Action>
                        <button onClick={() => edit(undefined)}>取消</button>
                      </>
                    ) : (
                      <>
                        <span className="grow">{i.name}</span>
                        <button
                          onClick={() => {
                            edit(i.index);
                            rename(i.name);
                          }}
                        >
                          编辑
                        </button>
                      </>
                    )}
                    <Action
                      title="删除计划"
                      run={() =>
                        confirm('删除此计划？') ? save(editTask(value, i.index, null)) : false
                      }
                    >
                      <Trash2 />
                    </Action>
                  </div>
                </div>
              ))}
          </section>
        ))}
      </div>
    </>
  );
}
export function MarkdownDualEditor({
  kind,
  period = '',
  meta
}: {
  kind: MarkdownDocKind;
  period?: string;
  meta?: string;
}) {
  const { vault, version, refresh } = useSpace();
  const dual = kind === 'daily' || kind === 'monthly';
  const path = {
    daily: 'Daily/' + period + '.md',
    monthly: 'Monthly/' + period + '.md',
    roadmap: 'Plans/roadmap.md',
    milestones: 'Growth/milestones.md'
  }[kind];
  const full = joinVaultPath(vault.vaultPath, path);
  const [draft, setDraft] = useState<EditorDraft>(),
    [loadError, setLoadError] = useState(''),
    [busy, lock] = useState(false),
    [preview, show] = useState(false),
    [raw, toggle] = useState(false);
  const seq = useRef(0),
    saving = useRef(false),
    mounted = useRef(true),
    lastVersionRef = useRef(version),
    draftRef = useRef<EditorDraft | undefined>(undefined);
  draftRef.current = draft;
  const dirty = isDraftDirty(draft);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function updateDraftText(updater: (prevText: string) => string) {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = { ...prev, text: updater(prev.text) };
      draftRef.current = next;
      return next;
    });
  }

  async function read(): Promise<EditorSnapshot> {
    if (dual) {
      const d = await ipc(api.markdown.readDocument(kind, period));
      return {
        sha: d?.sha256,
        body:
          d?.userContent ??
          (kind === 'daily'
            ? '## 今日反思\n\n## 未来计划增补\n\n## 个人成长感悟\n'
            : '## 本月复盘\n\n## 下月计划\n'),
        ai: d?.aiContent ?? ''
      };
    }
    const d = await ipc(api.markdown.readRawFile(path));
    return { sha: d?.sha256, body: d?.content ?? '', ai: '' };
  }

  async function load(force = false, external = false) {
    const current = ++seq.current;
    try {
      const incoming = await read();
      if (current !== seq.current || saving.current || !mounted.current) return;
      const { draft: nextDraft, outcome } = reconcileExternalSnapshot(draftRef.current, incoming, {
        force
      });
      setLoadError('');
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      if (external && outcome === 'synced') notify('已同步外部修改');
    } catch (e) {
      if (current !== seq.current || !mounted.current) return;
      const message = failure(e);
      setLoadError(message);
      notify(message);
    }
  }

  useEffect(() => {
    draftRef.current = undefined;
    setDraft(undefined);
    setLoadError('');
    lastVersionRef.current = version;
    void load();
    return () => {
      seq.current++;
    };
  }, [kind, period, path]);

  useEffect(() => {
    if (lastVersionRef.current === version) return;
    lastVersionRef.current = version;
    void load(false, false);
  }, [version]);

  useEffect(
    () =>
      api.markdown.onFileChanged((e) => {
        if (e.relativePath.replaceAll('\\', '/') === path) {
          void load(false, true);
        }
      }),
    [kind, period, path]
  );

  async function save(text: string, force = false): Promise<boolean> {
    const currentDraft = draftRef.current;
    if (!currentDraft || saving.current || (currentDraft.conflict && !force)) return false;
    saving.current = true;
    lock(true);
    seq.current++;
    let saved = false;
    const optimistic = { ...currentDraft, text };
    draftRef.current = optimistic;
    if (mounted.current) setDraft(optimistic);
    try {
      const expectedSha256 = force ? undefined : currentDraft.base.sha;
      if (!force && !expectedSha256 && (await read()).sha) {
        throw new IpcClientError({ code: 'MARKDOWN_CONFLICT', message: '外部文件已创建' });
      }
      const result = dual
        ? await ipc(api.markdown.saveUserZone(kind, period, text, expectedSha256))
        : await ipc(api.markdown.saveRawFile(path, text, expectedSha256));
      const nextDraft = applySaveSuccess(currentDraft, text, result.sha256);
      draftRef.current = nextDraft;
      if (mounted.current) setDraft(nextDraft);
      saved = true;
      notify('已保存到知识库');
      return true;
    } catch (e) {
      if (e instanceof IpcClientError && e.code === 'MARKDOWN_CONFLICT') {
        const conflicted = applySaveConflict(currentDraft, text);
        draftRef.current = conflicted;
        if (mounted.current) setDraft(conflicted);
      } else {
        report(e);
      }
      return false;
    } finally {
      saving.current = false;
      if (mounted.current) lock(false);
      if (saved) refresh();
    }
  }

  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        const currentDraft = draftRef.current;
        if (currentDraft && isDraftDirty(currentDraft)) {
          void save(currentDraft.text);
        }
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [path, kind, period]);

  if (!draft) {
    return (
      <div className="stack">
        {loadError && (
          <div className="notice warn row" role="alert">
            <span className="grow">{loadError}</span>
          </div>
        )}
        <Action run={() => load(true)}>重新读取 {path}</Action>
      </div>
    );
  }

  const { text, base, conflict } = draft;
  const canOpen = vault.exists && !!full && !!base.sha;
  return (
    <div className="stack" data-dirty={dirty || conflict}>
      {loadError && (
        <div className="notice warn row" role="alert">
          <span className="grow">{loadError}</span>
          <Action run={() => load(true)}>重新读取</Action>
        </div>
      )}
      <div className="row">
        <small className="grow">{path}</small>
        <Action disabled={!canOpen} run={() => ipc(api.system.openPath(full))}>
          系统打开
        </Action>
        <Action
          disabled={!canOpen}
          run={() =>
            ipc(api.system.openExternal('obsidian://open?path=' + encodeURIComponent(full)))
          }
        >
          Obsidian 打开
        </Action>
      </div>
      {dual && (
        <div className="notice row">
          <LockKeyhole />
          双区保护已启用 · 重新生成仅更新 AI 总结区，您的手写区 100% 不会被覆盖
        </div>
      )}
      {conflict && (
        <div className="notice warn row" role="alert">
          文件已在外部修改
          <Action disabled={busy} run={() => load(true)}>
            重新加载外部版本
          </Action>
          <Action disabled={busy} run={() => save(text, true)}>
            覆盖保存我的修改
          </Action>
          <CopyText text={text} label="复制我的修改" />
        </div>
      )}
      {kind === 'roadmap' && (
        <div className="stack">
          {dirty && !conflict && (
            <small className="notice">请先保存下方 Markdown 原文修改后再使用看板快捷操作。</small>
          )}
          <fieldset disabled={busy || dirty || conflict}>
            <Board key={base.sha ?? 'empty'} value={text} save={(s) => save(s)} />
          </fieldset>
        </div>
      )}
      <div className={dual ? 'cols' : 'stack'}>
        {dual && (
          <section>
            <div className="row">
              <h2>AI 总结 · 只读</h2>
              <button onClick={() => toggle(!raw)}>{raw ? '预览' : '原文'}</button>
              <CopyText text={base.ai} label="复制" />
            </div>
            <small>{meta}</small>
            {raw ? (
              <pre>{base.ai}</pre>
            ) : (
              <Markdown text={base.ai || '暂无总结，点击生成开始复盘。'} />
            )}
          </section>
        )}
        <section>
          <div className="row">
            <h2>
              {dual ? '个人手写区' : 'Markdown 原文'}
              {dirty ? ' · 未保存' : ''}
            </h2>
            <button onClick={() => show(!preview)}>{preview ? '编辑' : '预览'}</button>
            <Action
              className="primary"
              disabled={!dirty || busy || conflict}
              run={() => save(text)}
            >
              保存 {mod}+S
            </Action>
          </div>
          {preview ? (
            <Markdown text={text} />
          ) : (
            <>
              <textarea
                className="editor"
                disabled={busy}
                value={text}
                onChange={(e) => updateDraftText(() => e.target.value)}
              />
              <button
                disabled={busy}
                onClick={() => updateDraftText((prevText) => prevText + '\n- [ ] ')}
              >
                ＋ 插入待办
              </button>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
