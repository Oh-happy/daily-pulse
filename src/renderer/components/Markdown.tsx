import { createPortal } from 'react-dom';
import { initialReflection } from '@shared/initial-reflection';
import { reportView, type WorkReport } from '../lib/work-report';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import type { MarkdownDocKind, ReportMode } from '@shared/types';
import { extractSuggestedActions, nextDay, normalizeActionKey } from '../lib/ai-actions';
import {
  applySaveConflict,
  applySaveSuccess,
  isDraftDirty,
  joinVaultPath,
  reconcileExternalSnapshot,
  type EditorDraft,
  type EditorSnapshot
} from '../lib/editor-state';
import { buildSnippet, highlightedSegments, locateHighlights, tokenizeQuery } from '../lib/global-search';
import { IpcClientError } from '../lib/ipc-client';
import { parseMarkdownBlocks, type InlineToken } from '../lib/markdown-safe';
import { addTask, editTask, ensurePlanIds, groups, tasks, validDate } from '../lib/roadmap';
import { Action, api, failure, ipc, notify, report, useSpace as useUiSpace } from './ui';
import { useWorkdeskTaskActions, useWorkdeskTaskState } from '../lib/workdesk-task-client';

function useSpace(): ReturnType<typeof useUiSpace> {
  try {
    return useUiSpace();
  } catch {
    // Server-rendered Markdown unit tests mock the entire UI module.
    return null as unknown as ReturnType<typeof useUiSpace>;
  }
}

function highlightText(text: string, terms: string[]): ReactNode {
  if (!terms.length) return text;
  const highlights = locateHighlights(text, terms);
  return highlightedSegments({ text, highlights }).map((part, i) =>
    part.match ? <mark key={i} className="search-match">{part.text}</mark> : part.text
  );
}

function renderInline(tokens: InlineToken[], terms: string[], openBrowser: (url: string) => void) {
  return tokens.map((token, idx) => {
    if (token.type === 'bold') return <b key={idx}>{highlightText(token.text, terms)}</b>;
    if (token.type === 'code') return <code key={idx}>{highlightText(token.text, terms)}</code>;
    if (token.type === 'link') {
      return (
        <a
          key={idx}
          href={token.href}
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            if (typeof openBrowser === 'function' && /^https?:\/\//i.test(token.href)) {
              openBrowser(token.href);
            } else {
              void ipc(api.system.openExternal(token.href)).catch(report);
            }
          }}
        >
          {highlightText(token.text, terms)}
        </a>
      );
    }
    return highlightText(token.text, terms);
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

export function Markdown({ text, focusQuery }: { text: string; focusQuery?: string }) {
  const { openBrowser } = useSpace() ?? {
    openBrowser: (url: string) => void ipc(api.browser.openUrl(url)).catch(report)
  };
  const terms = tokenizeQuery(focusQuery ?? '');
  const blocks = parseMarkdownBlocks(text);
  return (
    <article>
      {blocks.map((block, i) => {
        if (block.type === 'code') return <pre key={i}>{highlightText(block.content, terms)}</pre>;
        if (block.type === 'hr') return <hr key={i} />;
        if (block.type === 'table') {
          return (
            <div key={i} className="md-table-wrap">
              <table>
                <thead>
                  <tr>
                    {block.headers.map((tokens, col) => (
                      <th
                        key={col}
                        scope="col"
                        style={{ textAlign: block.alignments[col] ?? 'left' }}
                      >
                        {renderInline(tokens, terms, openBrowser)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, index) => (
                    <tr key={index}>
                      {row.map((tokens, col) => (
                        <td key={col} style={{ textAlign: block.alignments[col] ?? 'left' }}>
                          {renderInline(tokens, terms, openBrowser)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.type === 'heading') {
          return renderHeading(block.level, i, renderInline(block.tokens, terms, openBrowser));
        }
        if (block.type === 'quote')
          return <blockquote key={i}>{renderInline(block.tokens, terms, openBrowser)}</blockquote>;
        return (
          <p key={i}>
            {block.prefix}
            {renderInline(block.tokens, terms, openBrowser)}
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
function Board({ value, save, sha }: { value: string; save: (s: string) => Promise<boolean>; sha?: string }) {
  const { status, meta } = useWorkdeskTaskState();
  const command = useWorkdeskTaskActions();
  const operationsLoading = !!api.workdesk && !status;
  const local = status?.canWriteTasks === true;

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
                    <Action title="切换完成状态" disabled={operationsLoading} run={() => local
                      ? command.update(i, sha ?? '', meta.find(item => item.planId === i.planId)?.revision, { state: done ? 'pending' : 'done' })
                      : save(editTask(value, i.index, !done))}>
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
                      disabled={operationsLoading}
                      run={async () => {
                        if (!confirm(local ? '将计划移到回收站？' : '删除此计划？')) return;
                        if (local) {
                          await command.trash(i, sha ?? '', meta.find(item => item.planId === i.planId)?.revision);
                          notify('计划已移到回收站');
                        } else await save(editTask(value, i.index, null));
                      }}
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
function SuggestedActionsCard({ actions, period }: { actions: string[]; period: string }) {
  const { vault, storageMode, version, refresh, openTodo } = useSpace();
  const [roadmap, setRoadmap] = useState<{ content: string; sha256?: string }>({ content: '' });
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [group, setGroup] = useState('本周待办');
  const [due, setDue] = useState(() => nextDay(period));
  const [busy, setBusy] = useState(false);
  const [busyItem, setBusyItem] = useState<string | null>(null);
  const seq = useRef(0);
  const saving = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    setDue(nextDay(period));
  }, [period]);

  async function loadRoadmap() {
    if (!vault.exists) {
      setRoadmap({ content: '' });
      setLoaded(false);
      setLoadError('');
      setConflict(false);
      return;
    }
    const current = ++seq.current;
    try {
      const file = await ipc(api.markdown.readRawFile('Plans/roadmap.md'));
      if (current !== seq.current || saving.current || !mounted.current) return;
      setRoadmap({ content: file?.content ?? '', sha256: file?.sha256 });
      setLoaded(true);
      setConflict(false);
      setLoadError('');
    } catch (e) {
      if (current !== seq.current || !mounted.current) return;
      setLoadError(failure(e));
    }
  }

  useEffect(() => {
    void loadRoadmap();
    return () => {
      seq.current++;
    };
  }, [vault.exists, vault.vaultPath, version]);

  useEffect(
    () =>
      api.markdown.onFileChanged((e) => {
        if (e.relativePath.replaceAll('\\', '/') === 'Plans/roadmap.md' && !saving.current) {
          void loadRoadmap();
        }
      }),
    [vault.exists, vault.vaultPath]
  );

  const existingKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const item of tasks(roadmap.content)) {
      keys.add(normalizeActionKey(item.displayName));
      keys.add(normalizeActionKey(item.name));
    }
    return keys;
  }, [roadmap.content]);

  const groupOptions = useMemo(
    () => [...new Set(['今日待办', '本周待办', '本月重点', '长期目标', ...groups(roadmap.content)])],
    [roadmap.content]
  );
  const selectedGroup = groupOptions.includes(group) ? group : '本周待办';
  const pendingActions = useMemo(
    () => actions.filter((item) => !existingKeys.has(normalizeActionKey(item))),
    [actions, existingKeys]
  );

  async function importActions(targetItems: string[], mode: 'single' | 'all') {
    if (saving.current || !vault.exists || targetItems.length === 0) return;
    if (due && !validDate(due)) {
      notify('截止日期格式无效，请重新选择');
      return;
    }
    saving.current = true;
    setBusy(true);
    setBusyItem(mode === 'single' ? targetItems[0] : null);
    setConflict(false);
    let savedOk = false;
    try {
      const latest = await ipc(api.markdown.readRawFile('Plans/roadmap.md'));
      const latestContent = latest?.content ?? '';
      const latestExisting = new Set<string>();
      for (const item of tasks(latestContent)) {
        latestExisting.add(normalizeActionKey(item.displayName));
        latestExisting.add(normalizeActionKey(item.name));
      }
      const seenBatch = new Set<string>();
      const toAdd: string[] = [];
      for (const item of targetItems) {
        const key = normalizeActionKey(item);
        if (!key || latestExisting.has(key) || seenBatch.has(key)) continue;
        seenBatch.add(key);
        toAdd.push(item);
      }
      if (toAdd.length === 0) {
        seq.current++;
        if (mounted.current) {
          setRoadmap({ content: latestContent, sha256: latest?.sha256 });
          setLoaded(true);
          setLoadError('');
        }
        notify(mode === 'single' ? '该行动项已在待办中' : '所有建议行动项均已在待办中');
        return;
      }
      let next = latestContent;
      let addedCount = 0;
      for (const item of [...toAdd].reverse()) {
        const updated = addTask(next, selectedGroup, item, due || undefined);
        if (updated !== next) {
          next = updated;
          addedCount++;
        }
      }
      if (addedCount === 0) {
        notify('未写入待办，请检查 Plans/roadmap.md 中的代码围栏格式');
        return;
      }
      if (storageMode === 'hybrid') next = ensurePlanIds(next);
      const saved = await ipc(api.markdown.saveRawFile('Plans/roadmap.md', next, latest?.sha256));
      seq.current++;
      if (mounted.current) {
        setRoadmap({ content: next, sha256: saved.sha256 });
        setLoaded(true);
        setConflict(false);
        setLoadError('');
      }
      savedOk = true;
      const skippedCount = targetItems.length - toAdd.length;
      notify(
        mode === 'single'
          ? '已加入待办事项'
          : `已加入 ${addedCount} 条待办事项${skippedCount > 0 ? `（跳过 ${skippedCount} 条已存在项）` : ''}`
      );
    } catch (e) {
      if (e instanceof IpcClientError && e.code === 'MARKDOWN_CONFLICT') {
        if (mounted.current) setConflict(true);
        notify('Plans/roadmap.md 已被外部修改，未覆盖外部内容，请重新读取后重试');
      } else {
        report(e);
      }
    } finally {
      saving.current = false;
      if (mounted.current) {
        setBusy(false);
        setBusyItem(null);
      }
      if (savedOk) refresh();
    }
  }

  return (
    <div className="ai-actions">
      <div className="ai-actions-head">
        <strong className="ai-actions-title">✨ 建议加入待办 · {actions.length} 条</strong>
        <div className="ai-actions-controls">
          <select
            aria-label="目标分组"
            value={selectedGroup}
            disabled={busy}
            onChange={(e) => setGroup(e.target.value)}
          >
            {groupOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
          <input
            type="date"
            aria-label="截止日期"
            min="1900-01-01"
            max="9999-12-31"
            value={due}
            disabled={busy}
            onChange={(e) => setDue(e.target.value)}
          />
          <button
            type="button"
            className="primary"
            disabled={busy || !loaded || pendingActions.length === 0}
            onClick={() => void importActions(pendingActions, 'all')}
          >
            一键全部加入
          </button>
          <button
            type="button"
            onClick={() => openTodo?.(due && validDate(due) ? due : undefined)}
          >
            待办事项 →
          </button>
        </div>
      </div>
      {conflict && (
        <div className="notice warn row" role="alert">
          <span className="grow">Plans/roadmap.md 已在外部修改，未覆盖外部内容，请重新读取后重试。</span>
          <button type="button" disabled={busy} onClick={() => void loadRoadmap()}>
            重新读取
          </button>
        </div>
      )}
      {loadError && !conflict && (
        <div className="notice warn row" role="alert">
          <span className="grow">{loadError}</span>
          <button type="button" disabled={busy} onClick={() => void loadRoadmap()}>
            重新读取
          </button>
        </div>
      )}
      <div className="ai-actions-list">
        {actions.map((action) => {
          const exists = existingKeys.has(normalizeActionKey(action));
          return (
            <div key={normalizeActionKey(action)} className="ai-action-row">
              <span className="ai-action-text">{action}</span>
              {exists ? (
                <span className="ai-action-done">✓ 已加入</span>
              ) : (
                <button
                  type="button"
                  disabled={busy || !loaded}
                  onClick={() => void importActions([action], 'single')}
                >
                  {busyItem === action ? '加入中…' : '+ 加入'}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
export type ReportLayoutView = 'both' | 'personal' | 'work';

export function MarkdownDualEditor({
  kind,
  period = '',
  meta,
  focusQuery,
  focusToken,
  renderTasks,
  roadmapMenu,
  confirmedTasksOnly = false,
  onAskAi,
  workReport,
  activeReportMode,
  compareReports,
  compactReportTools = false,
  initialReportView = 'both',
  initialDraft,
  emptyAction
}: {
  kind: MarkdownDocKind;
  period?: string;
  meta?: string;
  focusQuery?: string;
  focusToken?: number;
  roadmapMenu?: HTMLElement | null;
  confirmedTasksOnly?: boolean;
  renderTasks?: (value: string, save: (text: string) => Promise<boolean>, locked: boolean, sha256?: string) => ReactNode;
  onAskAi?: () => void;
  workReport?: WorkReport;
  activeReportMode?: ReportMode;
  compareReports?: boolean;
  compactReportTools?: boolean;
  initialReportView?: ReportLayoutView;
  initialDraft?: EditorDraft;
  emptyAction?: (label: string) => ReactNode;
}) {
  const { vault, storageMode, version, refresh } = useSpace();
  const dual = kind === 'weekly' || kind === 'daily' || kind === 'monthly';
  const path = {
    daily: 'Daily/' + period + '.md',
    weekly: 'Weekly/' + period + '.md',
    monthly: 'Monthly/' + period + '.md',
    roadmap: 'Plans/roadmap.md',
    milestones: 'Growth/milestones.md'
  }[kind];
  const full = joinVaultPath(vault.vaultPath, path);
  const workFull = workReport ? joinVaultPath(vault.vaultPath, workReport.path) : '';
  const [draft, setDraft] = useState<EditorDraft | undefined>(initialDraft),
    [loadError, setLoadError] = useState(''),
    [busy, lock] = useState(false),
    [rawPersonal, toggleRawPersonal] = useState(false),
    [rawWork, toggleRawWork] = useState(false),
    [reportViewMode, setReportViewMode] = useState<ReportLayoutView>(initialReportView);
  const [queryHit, setQueryHit] = useState<{ index: number; total: number; label: string } | null>(
    null
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const sourceText = useRef('');
  const [sourceMatch, setSourceMatch] = useState<string>();
  const seq = useRef(0),
    saving = useRef(false),
    mounted = useRef(true),
    lastVersionRef = useRef(version),
    draftRef = useRef<EditorDraft | undefined>(initialDraft);
  draftRef.current = draft;
  const dirty = isDraftDirty(draft);
  const [weeklyLayout, setWeeklyLayout] = useState<'split' | 'read' | 'write'>('split');

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function read(): Promise<EditorSnapshot & { raw?: string }> {
    if (dual) {
      const d = await ipc(api.markdown.readDocument(kind, period));
      return {
        sha: d?.sha256,
        raw: d?.raw,
        body: d?.userContent ?? initialReflection[kind],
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
      sourceText.current = incoming.raw ?? incoming.body;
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
    if (storageMode === 'hybrid' && kind === 'roadmap') text = ensurePlanIds(text);
    // Overview checkboxes and counters reflect only the last confirmed file.
    const optimistic = confirmedTasksOnly ? currentDraft : { ...currentDraft, text };
    draftRef.current = optimistic;
    if (mounted.current) setDraft(optimistic);
    try {
      const expectedSha256 = force ? undefined : currentDraft.base.sha;
      if (!force && !expectedSha256 && (await read()).sha) {
        throw new IpcClientError({ code: 'MARKDOWN_CONFLICT', message: '外部文件已创建' });
      }
      const result = dual
        ? await ipc(api.markdown.saveUserZone(kind, period, text, force ? undefined : expectedSha256 ?? null))
        : await ipc(api.markdown.saveRawFile(path, text, expectedSha256));
      const nextDraft = applySaveSuccess(currentDraft, text, result.sha256);
      draftRef.current = nextDraft;
      if (mounted.current) setDraft(nextDraft);
      saved = true;
      notify('已保存到知识库');
      return true;
    } catch (e) {
      if (e instanceof IpcClientError && e.code === 'MARKDOWN_CONFLICT') {
        const conflicted = applySaveConflict(currentDraft, optimistic.text);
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

  const personalView = dual ? reportView(kind, draft?.base.ai ?? '', undefined) : undefined;
  const personalContent = (personalView?.content ?? '').trim();
  const workView = dual && workReport ? reportView(kind, '', workReport) : undefined;
  const workContent = (workView?.content ?? '').trim();
  const hasPersonal = Boolean(personalContent);
  const hasWork = Boolean(workContent);
  const hasBoth = hasPersonal && hasWork;
  const workLoading = Boolean(workReport && workReport.content === undefined && !workReport.error);
  const [compare, setCompare] = useState(false);
  useEffect(() => setCompare(false), [activeReportMode, period, focusToken]);
  const effectiveView: ReportLayoutView = activeReportMode
    ? (compareReports ?? (compare && hasBoth)) ? 'both' : activeReportMode === 'work_report' ? 'work' : 'personal'
    :
    reportViewMode === 'both'
      ? hasBoth
        ? 'both'
        : hasPersonal
          ? 'personal'
          : hasWork
            ? 'work'
            : 'personal'
      : reportViewMode;

  // 从全局搜索跳转而来时：自动预览 Markdown 并统计/滚动到第一个关键词命中。
  useEffect(() => {
    const q = focusQuery?.trim();
    if (!q) {
      setQueryHit(null);
      return;
    }
    if (!draft) return;
    toggleRawPersonal(false);
    toggleRawWork(false);
  }, [focusQuery, focusToken, draft?.base.sha, dual]);

  useEffect(() => {
    const q = focusQuery?.trim();
    if (!q) {
      setQueryHit(null);
      return;
    }
    if (!draft) return;
    const root = rootRef.current;
    if (!root) return;
    const articles = Array.from(root.querySelectorAll('article'));
    let total = 0;
    let label = '';
    for (const article of articles) {
      const marks = article.querySelectorAll('mark.search-match');
      total += marks.length;
      if (!label && marks.length > 0) {
        const pane = article.closest('.editorial-ai-pane, .editorial-work-pane, section');
        label = pane?.querySelector('h2')?.textContent?.trim() ?? '';
      }
    }
    if (total === 0) {
      // Frontmatter, link destinations and other hidden Markdown syntax have no preview node.
      const combined = dual ? [sourceText.current, workContent].filter(Boolean).join('\n') : sourceText.current;
      const snippet = buildSnippet(combined, tokenizeQuery(q));
      setSourceMatch(snippet.highlights.length ? snippet.text : undefined);
      setQueryHit(null);
      return;
    }
    setSourceMatch(undefined);
    setQueryHit({ index: 1, total, label });
    const target = root.querySelector('mark.search-match');
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusQuery, focusToken, draft?.text, personalContent, workContent, rawPersonal, rawWork, dual, effectiveView]);

  const suggestedActions = useMemo(() => {
    if (!dual) return [];
    const source =
      effectiveView === 'personal'
        ? personalContent
        : effectiveView === 'work'
          ? workContent
          : personalContent || workContent;
    return extractSuggestedActions(source);
  }, [dual, effectiveView, personalContent, workContent]);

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
  const canOpenPersonal = vault.exists && !!full && !!base.sha;
  const canOpenWork = vault.exists && !!workFull && hasWork;

  function reportTools(target: 'personal' | 'work', empty = false) {
    const isWork = target === 'work';
    const raw = isWork ? rawWork : rawPersonal;
    const toggle = isWork ? toggleRawWork : toggleRawPersonal;
    const content = isWork ? workContent : personalContent;
    const filename = isWork ? workFull : full;
    const canOpen = isWork ? canOpenWork : canOpenPersonal;
    return <div className="editorial-pane-tools">
      {!empty && <CopyText text={content} label="复制" />}
      <details className="report-more">
        <summary>更多操作</summary>
        <div className="report-more-menu">
          {!empty && <button type="button" onClick={() => toggle(!raw)}>{raw ? '预览' : '查看源码'}</button>}
          <Action disabled={!canOpen} run={() => ipc(api.system.openPath(filename))}>系统打开</Action>
          <Action disabled={!canOpen} run={() => ipc(api.system.openExternal('obsidian://open?path=' + encodeURIComponent(filename)))}>在 Obsidian 打开</Action>
        </div>
      </details>
    </div>;
  }

  function renderPersonalPane() {
    return (
      <div className="editorial-ai-pane">
        <div className="editorial-pane-head">
          <div className="editorial-pane-title">
            <h2>个人复盘版</h2>
            {meta && <small>{meta}</small>}
          </div>
          {compactReportTools ? reportTools('personal') : (
          <div className="editorial-pane-tools">
            {onAskAi && (
              <button type="button" className="editorial-mini-btn" onClick={onAskAi}>
                追问 AI
              </button>
            )}
            <button type="button" className="editorial-mini-btn" onClick={() => toggleRawPersonal(!rawPersonal)}>
              {rawPersonal ? '预览' : '源码'}
            </button>
            <CopyText text={personalContent} label="复制" />
            <Action className="editorial-mini-btn" disabled={!canOpenPersonal} run={() => ipc(api.system.openPath(full))}>
              系统打开
            </Action>
            <Action
              className="editorial-mini-btn"
              disabled={!canOpenPersonal}
              run={() =>
                ipc(api.system.openExternal('obsidian://open?path=' + encodeURIComponent(full)))
              }
            >
              Obsidian
            </Action>
          </div>
          )}
        </div>
        {rawPersonal ? (
          <pre>{personalContent}</pre>
        ) : (
          <div className="editorial-prose">
            <Markdown text={personalContent} focusQuery={focusQuery} />
          </div>
        )}
      </div>
    );
  }

  function renderWorkPane() {
    return (
      <div className="editorial-work-pane">
        <div className="editorial-pane-head">
          <div className="editorial-pane-title">
            <h2>工作汇报版</h2>
            {workReport && <small>{workReport.path}</small>}
          </div>
          {compactReportTools ? reportTools('work') : (
          <div className="editorial-pane-tools">
            <button type="button" className="editorial-mini-btn" onClick={() => toggleRawWork(!rawWork)}>
              {rawWork ? '预览' : '源码'}
            </button>
            <CopyText text={workContent} label="复制" />
            <Action className="editorial-mini-btn" disabled={!canOpenWork} run={() => ipc(api.system.openPath(workFull))}>
              系统打开
            </Action>
            <Action
              className="editorial-mini-btn"
              disabled={!canOpenWork}
              run={() =>
                ipc(api.system.openExternal('obsidian://open?path=' + encodeURIComponent(workFull)))
              }
            >
              Obsidian
            </Action>
          </div>
          )}
        </div>
        {rawWork ? (
          <pre>{workContent}</pre>
        ) : (
          <div className="editorial-prose">
            <Markdown text={workContent} focusQuery={focusQuery} />
          </div>
        )}
      </div>
    );
  }

  function renderEmptyPane(target: 'personal' | 'work') {
    const isWork = target === 'work';
    const view = isWork ? workView : personalView;
    return (
      <div className={isWork ? 'editorial-work-pane' : 'editorial-ai-pane'}>
        <div className="editorial-pane-head">
          <div className="editorial-pane-title">
            <h2>{isWork ? '工作汇报版' : '个人复盘版'}</h2>
          </div>
          {compactReportTools ? reportTools(target, true) : (
          <div className="editorial-pane-tools">
            {!isWork && onAskAi && (
              <button type="button" className="editorial-mini-btn" onClick={onAskAi}>
                追问 AI
              </button>
            )}
            <Action
              className="editorial-mini-btn"
              disabled={isWork ? !canOpenWork : !canOpenPersonal}
              run={() => ipc(api.system.openPath(isWork ? workFull : full))}
            >
              系统打开
            </Action>
            <Action
              className="editorial-mini-btn"
              disabled={isWork ? !canOpenWork : !canOpenPersonal}
              run={() =>
                ipc(api.system.openExternal('obsidian://open?path=' + encodeURIComponent(isWork ? workFull : full)))
              }
            >
              Obsidian
            </Action>
          </div>
          )}
        </div>
        {isWork && workReport?.error ? (
          <small role="alert">{workReport.error}</small>
        ) : isWork && workLoading ? (
          <small>正在读取工作汇报版…</small>
        ) : (
          <div className="editorial-empty">
            <h3>{view?.emptyTitle}</h3>
            <p>{isWork ? '点击上方「生成工作汇报版」，根据获准使用的工作素材生成独立汇报。' : '使用上方生成按钮开始复盘。手写反思会独立保留。'}</p>
            {view && emptyAction?.(view.emptyAction)}
          </div>
        )}
      </div>
    );
  }

  const showBoth = effectiveView === 'both' && (hasBoth || compareReports === true);
  const showSinglePersonal = effectiveView === 'personal';
  const showSingleWork = effectiveView === 'work';
  const hasActiveSingleContent = (showSinglePersonal && hasPersonal) || (showSingleWork && hasWork);
  const weeklyPersonal = kind === 'weekly' && showSinglePersonal;
  const writing = weeklyPersonal && weeklyLayout !== 'read';
  const split = writing && weeklyLayout === 'split';
  function editWeekly(value: string) {
    const current = draftRef.current;
    if (!current || saving.current) return;
    const next = { ...current, text: value };
    draftRef.current = next;
    setDraft(next);
  }
  const sheetClassName = writing
    ? split ? 'editorial-sheet dual-reports' : 'editorial-sheet single'
    : showBoth
    ? 'editorial-sheet dual-reports'
    : hasActiveSingleContent && suggestedActions.length > 0
      ? 'editorial-sheet with-actions'
      : 'editorial-sheet single';

  return (
    <div className="stack" data-dirty={((!dual || kind === 'weekly') && dirty) || conflict} ref={rootRef}>
      {focusQuery?.trim() && sourceMatch && !queryHit && (
        <div className="notice">原文匹配片段　{highlightText(sourceMatch, tokenizeQuery(focusQuery))}</div>
      )}
      {focusQuery?.trim() && queryHit && (
        <div className="notice row search-jump-notice">
          <span className="grow">
            搜索定位：「{focusQuery.trim()}」命中 {queryHit.total} 处
            {queryHit.label ? ` · 位于「${queryHit.label}」` : ''}
          </span>
          <button
            type="button"
            onClick={() => {
              const root = rootRef.current;
              const marks = root ? Array.from(root.querySelectorAll('mark.search-match')) : [];
              const next = marks[(queryHit.index % Math.max(1, marks.length))] as HTMLElement | undefined;
              if (next) {
                next.scrollIntoView({ block: 'center', behavior: 'smooth' });
                setQueryHit({ ...queryHit, index: queryHit.index + 1 });
              }
            }}
          >
            下一处
          </button>
        </div>
      )}
      {loadError && (
        <div className="notice warn row" role="alert">
          <span className="grow">{loadError}</span>
          <Action run={() => load(true)}>重新读取</Action>
        </div>
      )}
      {!dual && roadmapMenu && createPortal(<>
            <Action className="editorial-mini-btn" disabled={!canOpenPersonal} run={() => ipc(api.system.openPath(full))}>
              {kind === 'roadmap' ? '打开路线图原文' : '系统打开'}
            </Action>
            <Action
              className="editorial-mini-btn"
              disabled={!canOpenPersonal}
              run={() =>
                ipc(api.system.openExternal('obsidian://open?path=' + encodeURIComponent(full)))
              }
            >
              Obsidian
            </Action>
            <Action disabled={!canOpenPersonal} run={async () => { await navigator.clipboard.writeText(full); notify('已复制路线图路径'); }}>复制文件路径</Action>
      </>, roadmapMenu)}
      {!dual && roadmapMenu === undefined && (
        <div className="editorial-bar">
          <small className="editorial-path">{path}</small>
          <div className="editorial-bar-right">
            <Action className="editorial-mini-btn" disabled={!canOpenPersonal} run={() => ipc(api.system.openPath(full))}>
              {kind === 'roadmap' ? '打开路线图原文' : '系统打开'}
            </Action>
            <Action
              className="editorial-mini-btn"
              disabled={!canOpenPersonal}
              run={() =>
                ipc(api.system.openExternal('obsidian://open?path=' + encodeURIComponent(full)))
              }
            >
              Obsidian
            </Action>
          </div>
        </div>
      )}
      {conflict && (kind !== 'weekly' || weeklyPersonal) && (
        <div className="notice warn row" role="alert">
          文件已在外部修改
          <Action disabled={busy} run={() => {
            if (kind === 'weekly' && dirty && !window.confirm('放弃未保存的本周反思并重新加载？')) return;
            return load(true);
          }}>
            重新加载外部版本
          </Action>
          {(renderTasks || kind === 'weekly') && <CopyText text={text} label="复制我的修改" />}
        </div>
      )}
      {renderTasks && (
        <>
          {dirty && !busy && !conflict && (
            <div className="notice warn row">
              待办修改尚未保存
              <Action run={() => save(text)}>重试保存</Action>
              <Action run={() => load(true)}>放弃修改并重新读取</Action>
            </div>
          )}
          <fieldset disabled={!confirmedTasksOnly && (busy || dirty || conflict)}>
            {renderTasks(text, (s) => save(s), busy || dirty || conflict, base.sha)}
          </fieldset>
        </>
      )}
      {!renderTasks && kind === 'roadmap' && (
        <div className="stack">
          {dirty && !busy && !conflict && (
            <div className="notice warn row">
              计划修改尚未保存
              <Action run={() => save(text)}>重试保存</Action>
              <Action run={() => load(true)}>放弃修改并重新读取</Action>
            </div>
          )}
          <fieldset disabled={busy || dirty || conflict}>
            <Board key={base.sha ?? 'empty'} value={text} sha={base.sha} save={(s) => save(s)} />
          </fieldset>
        </div>
      )}
      {!renderTasks && dual && (
        <>
          {activeReportMode && compareReports === undefined && hasBoth && <div className="editorial-report-bar">
            <button type="button" aria-pressed={compare} onClick={() => setCompare(v => !v)}>
              {compare ? '退出对照' : '并排对照'}
            </button>
            {compare && <small>生成操作仅更新{activeReportMode === 'work_report' ? '工作汇报' : '个人复盘'}</small>}
          </div>}
          {!activeReportMode && (hasPersonal || hasWork) && (
            <div className="editorial-report-bar">
              <div className="editorial-seg" role="group" aria-label="报告视图">
                <button
                  type="button"
                  disabled={!hasBoth}
                  title={hasBoth ? '左右并排对照个人复盘与工作汇报' : '同时生成个人复盘版与工作汇报版后可并排对照'}
                  aria-pressed={hasBoth && effectiveView === 'both'}
                  onClick={() => setReportViewMode('both')}
                >
                  并排对照
                </button>
                <button
                  type="button"
                  aria-pressed={effectiveView === 'personal'}
                  onClick={() => setReportViewMode('personal')}
                >
                  个人复盘
                </button>
                <button
                  type="button"
                  aria-pressed={effectiveView === 'work'}
                  onClick={() => setReportViewMode('work')}
                >
                  工作汇报
                </button>
              </div>
            </div>
          )}
          {weeklyPersonal && <div className="editorial-report-bar">
            <div className="editorial-seg" role="group" aria-label="周总结布局">
              {(['split', 'read', 'write'] as const).map((layout, i) =>
                <button key={layout} aria-pressed={weeklyLayout === layout} onClick={() => setWeeklyLayout(layout)}>
                  {['双栏对照', '只看简报', '专注手写'][i]}
                </button>)}
            </div>
            {dirty && <small role="status">手写反思尚未保存</small>}
          </div>}
          <div className={sheetClassName}>
            {writing ? <>
              {split && (hasPersonal ? renderPersonalPane() : renderEmptyPane('personal'))}
              <div className="editorial-write-pane">
                <div className="row"><h2 className="grow">个人手写反思</h2>
                  <button disabled={busy} onClick={() => editWeekly([text,
                    '### 核心复盘', '本周最重要的成果与证据：', '决策偏差与原因：', '下周要验证的行动：'
                  ].filter(Boolean).join('\n\n') + '\n')}>插入核心复盘模板</button>
                  <Action disabled={busy || conflict || !dirty} run={() => save(text)}>保存反思</Action>
                </div>
                <textarea aria-label="本周手写反思" disabled={busy} value={text}
                  onChange={event => editWeekly(event.target.value)} />
              </div>
            </> : showBoth ? (
              <>
                {hasPersonal ? renderPersonalPane() : renderEmptyPane('personal')}
                {hasWork ? renderWorkPane() : renderEmptyPane('work')}
              </>
            ) : showSinglePersonal ? (
              hasPersonal ? (
                <>
                  {renderPersonalPane()}
                  {suggestedActions.length > 0 && (
                    <aside className="editorial-actions-pane" aria-label="建议加入待办">
                      <SuggestedActionsCard actions={suggestedActions} period={period} />
                    </aside>
                  )}
                </>
              ) : (
                renderEmptyPane('personal')
              )
            ) : showSingleWork && hasWork ? (
              <>
                {renderWorkPane()}
                {suggestedActions.length > 0 && (
                  <aside className="editorial-actions-pane" aria-label="建议加入待办">
                    <SuggestedActionsCard actions={suggestedActions} period={period} />
                  </aside>
                )}
              </>
            ) : (
              renderEmptyPane('work')
            )}
          </div>
          {(showBoth || split) && suggestedActions.length > 0 && (
            <section className="editorial-actions-below" aria-label="建议加入待办">
              <SuggestedActionsCard actions={suggestedActions} period={period} />
            </section>
          )}
        </>
      )}
    </div>
  );
}
