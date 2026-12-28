import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  ArrowRight,
  BookOpen,
  ChartNoAxesCombined,
  FileText,
  NotebookPen,
  Search,
  Sparkles,
  Target,
  X
} from 'lucide-react';
import { api, ipc, mod, useSpace } from './ui';
import { parseGoalsMarkdown } from '../lib/goals';
import {
  SEARCH_CATEGORIES,
  SEARCH_CATEGORY_LABELS,
  clampHighlights,
  findKeywordRanges,
  highlightedSegments,
  searchAll,
  selectionIndex,
  loadSearchReports,
  type SearchResponse,
  type SearchInputDocuments,
  type SearchCategory,
  type SearchHit,
  type SearchTarget
} from '../lib/global-search';

export type SearchCategoryFilter = SearchCategory | 'all';

const SEARCH_DEBOUNCE_MS = 180;
const EMPTY = searchAll({}, '');
interface Snapshot {
  key: string;
  documents: SearchInputDocuments;
  warnings: string[];
}
const MAX_VISIBLE_HITS = 200;

function snippetForHit(hit: SearchHit, tokens: string[]) {
  const ranges = hit.snippetHighlights.length
    ? hit.snippetHighlights
    : findKeywordRanges(hit.snippet, tokens);
  return { text: hit.snippet, highlights: clampHighlights(hit.snippet, ranges) };
}

const CATEGORY_ICONS: Record<SearchCategory, typeof FileText> = {
  daily: BookOpen,
  monthly: ChartNoAxesCombined,
  notes: NotebookPen,
  todo: ArrowRight,
  roadmap: FileText,
  reading: BookOpen,
  goals: Target,
  milestones: Sparkles
};

export function GlobalSearchModal({ onClose }: { onClose: () => void }) {
  const space = useSpace();
  const { vault, version } = space;
  const [query, setQuery] = useState('');
  const [matchAll, setMatchAll] = useState(true);
  const [category, setCategory] = useState<SearchCategoryFilter>('all');
  const [dataVersion, setDataVersion] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [result, setResult] = useState<{ key: string; response: SearchResponse; failed?: boolean }>();
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState<string>();
  const [expandedNoteId, setExpandedNoteId] = useState<string | null>(null);
  const trimmed = query.trim();
  const key = JSON.stringify([vault.vaultPath, vault.exists, version, dataVersion]);
  const current = snapshot?.key === key ? snapshot : undefined;
  const searchKey = JSON.stringify([key, trimmed, matchAll]);
  const response = result?.key === searchKey ? result.response : EMPTY;
  const loadingDocs = !!trimmed && result?.key !== searchKey;
  const notesList = current?.documents.notes;
  const workerRef = useRef<Worker>();
  const [workerFailed, setWorkerFailed] = useState(false);
  const request = useRef(0);

  // 打开即聚焦输入框；Esc 关闭
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 随手记变化时刷新
  useEffect(
    () =>
      api.notes.onChanged(() => {
        setDataVersion((v) => v + 1);
      }),
    []
  );

  // 知识库文件变化时刷新
  useEffect(
    () =>
      api.markdown.onFileChanged((e) => {
        const normalized = e.relativePath.replaceAll('\\', '/');
        if (
          normalized.startsWith('Daily/') ||
          normalized.startsWith('Monthly/') ||
          normalized === 'Plans/roadmap.md' ||
          normalized === 'Growth/reading.md' ||
          normalized === 'Growth/milestones.md' ||
          normalized === 'Plans/goals.md'
        ) {
          setDataVersion((v) => v + 1);
        }
      }),
    []
  );

  // Load one consistent snapshot per vault revision, independent of keystrokes.
  const needsLoad = !!trimmed && !current;
  useEffect(() => {
    if (!needsLoad) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const warnings: string[] = [];
      const read = (path: string) => ipc(api.markdown.readRawFile(path));
      async function reports(kind: 'daily' | 'monthly') {
        if (!vault.exists) return [];
        const files = await ipc(api.markdown.listFiles(kind));
        const { docs, omitted } = await loadSearchReports(files, read, () => cancelled);
        if (omitted) warnings.push(SEARCH_CATEGORY_LABELS[kind] + ' 已检索 ' + docs.length + '/' + files.length +
          ' 篇（每类最多 750 篇、18 MiB，超限或读取失败的文件已跳过）');
        return docs;
      }
      function optional<T>(promise: Promise<T>, label: string) {
        return promise.catch(() => { warnings.push(label + '读取失败'); return undefined; });
      }
      const [daily, monthly, notes, milestones, roadmap, goals, archive, reading] = await Promise.all([
        optional(reports('daily'), '日报'), optional(reports('monthly'), '月报'),
        optional(ipc(api.notes.list({})), '随手记'),
        optional(ipc(api.pipeline.listMilestones({})), '里程碑'),
        vault.exists ? optional(read('Plans/roadmap.md'), '路线图') : null,
        vault.exists ? optional(read('Plans/goals.md'), '目标') : null,
        vault.exists ? optional(read('Growth/milestones.md'), '里程碑档案') : null,
        vault.exists ? optional(read('Growth/reading.md'), '好文精读') : null
      ]);
      if (!cancelled) setSnapshot({ key, warnings, documents: {
        daily, monthly, notes, milestones, archiveMarkdown: archive?.content, roadmapMarkdown: roadmap?.content,
        readingMarkdown: reading?.content,
        goals: parseGoalsMarkdown(goals?.content ?? '')
      } });
    }, SEARCH_DEBOUNCE_MS);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [needsLoad, key, vault.exists]);

  useEffect(() => {
    if (!current) return;
    if (workerFailed) return;
    try {
      const worker = new Worker(new URL('../lib/global-search.worker.ts', import.meta.url), { type: 'module' });
      workerRef.current = worker;
      worker.onerror = () => setWorkerFailed(true);
      worker.postMessage({ documents: current.documents });
      return () => { worker.terminate(); workerRef.current = undefined; };
    } catch {
      workerRef.current?.terminate();
      workerRef.current = undefined;
      setWorkerFailed(true);
    }
  }, [current, workerFailed]);

  useEffect(() => {
    if (!current || !trimmed) return;
    const worker = workerRef.current;
    if (!worker) {
      // A restricted WebView may disallow file workers. Keep the same search semantics.
      const timer = window.setTimeout(() => {
        try {
          setResult({ key: searchKey, response: searchAll(current.documents, trimmed, { matchAll }) });
        } catch {
          setResult({ key: searchKey, response: EMPTY, failed: true });
        }
      }, SEARCH_DEBOUNCE_MS);
      return () => window.clearTimeout(timer);
    }
    const id = ++request.current;
    worker.onmessage = ({ data }) => {
      if (id === data.id) setResult({ key: searchKey, response: data.response });
    };
    const timer = window.setTimeout(() => worker.postMessage({ id, query: trimmed, matchAll }), SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      worker.onmessage = null;
    };
  }, [current, searchKey, trimmed, matchAll, workerFailed]);

  useEffect(() => {
    setActiveId(undefined);
    setExpandedNoteId(null);
  }, [trimmed, category, matchAll]);

  const noteById = useMemo(() => new Map(notesList?.map(note => [note.id, note])), [notesList]);
  const filtered = useMemo(() => category === 'all' ? response.hits :
    response.hits.filter(hit => hit.category === category), [response, category]);
  const visibleHits = filtered.slice(0, MAX_VISIBLE_HITS);
  const activeIndex = selectionIndex(visibleHits, activeId);
  const selected = visibleHits[activeIndex]?.id;
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, selected]);

  const openHit = useCallback(
    (hit: SearchHit) => {
      const target: SearchTarget = hit.target;
      switch (target.kind) {
        case 'daily':
          space.openDaily?.(target.date, hit.bodyTerms.join(' '));
          onClose();
          break;
        case 'monthly':
          space.openMonthly?.(target.month, hit.bodyTerms.join(' '));
          onClose();
          break;
        case 'note':
          setExpandedNoteId((current) => (current === target.noteId ? null : target.noteId));
          break;
        case 'todo':
          space.openTodo?.(target.date ?? undefined, target.index);
          onClose();
          break;
        case 'roadmap':
          space.openTodo?.();
          onClose();
          break;
        case 'archive':
          space.openMonthly?.(undefined, hit.bodyTerms.join(' '), target.kind);
          onClose();
          break;
        case 'reading':
          space.openMonthly?.(hit.date?.slice(0, 7), hit.bodyTerms.join(' '), hit.id);
          onClose();
          break;
        case 'goals':
          space.openGoals?.(target.goalId);
          onClose();
          break;
        case 'milestones':
          space.openMonthly?.(target.month, hit.bodyTerms.join(' '), hit.id);
          onClose();
          break;
      }
    },
    [onClose, space]
  );

  function handleInputKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || !visibleHits.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveId(visibleHits[selectionIndex(visibleHits, activeId, 1)].id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveId(visibleHits[selectionIndex(visibleHits, activeId, -1)].id);
    } else if (e.key === 'Enter') {
      const hit = visibleHits[activeIndex];
      if (hit) {
        e.preventDefault();
        openHit(hit);
      }
    }
  }

  const totalHits = response.hits.length;
  const showEmpty = trimmed.length > 0 && !loadingDocs && !result?.failed && filtered.length === 0;

  return (
    <div className="shade" onClick={onClose}>
      <section
        className="dialog search-modal"
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row search-input-row">
          <Search />
          <input
            ref={inputRef}
            className="grow"
            aria-label="搜索所有记录"
            placeholder={`搜索日报、月报、精读、随手记、待办、路线图、目标与里程碑…（${mod}K）`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} title="清空">
              <X />
            </button>
          )}
          <button type="button" onClick={onClose} title="关闭" aria-label="关闭搜索">
            Esc
          </button>
        </div>

        <div className="row search-category-row">
          <button
            type="button"
            aria-pressed={category === 'all'}
            onClick={() => setCategory('all')}
          >
            全部 <small>{totalHits}</small>
          </button>
          {SEARCH_CATEGORIES.map((cat) => (
            <button
              type="button"
              key={cat}
              aria-pressed={category === cat}
              onClick={() => setCategory(cat)}
            >
              {SEARCH_CATEGORY_LABELS[cat]} <small>{response.counts[cat]}</small>
            </button>
          ))}
          <button
            type="button"
            className="search-match-mode"
            aria-pressed={matchAll}
            title="切换多关键词匹配方式：全部命中（AND）或任一命中（OR）"
            onClick={() => setMatchAll((v) => !v)}
          >
            {matchAll ? '全部命中' : '任一命中'}
          </button>
        </div>

        <div className="search-results">
          {!trimmed && (
            <div className="search-hint">
              <small>
                输入关键词搜索全部沉淀记录：支持空格分隔多关键词（默认需全部命中，可切换为任一命中），
                覆盖日报、月报、精读、随手记、待办事项、路线图、目标与计划、成长里程碑。
              </small>
            </div>
          )}
          {trimmed && loadingDocs && (
            <div className="search-hint">
              <small>正在加载并检索记录…</small>
            </div>
          )}
          {trimmed && !vault.exists && category !== 'notes' && (
            <div className="notice">
              尚未连接知识库：目前仅能搜索随手记与里程碑，连接目录后还会搜索日报、月报、精读、待办与目标。
            </div>
          )}
          {trimmed && current?.warnings.map(message => <small key={message} role="alert">{message}</small>)}
          {trimmed && result?.key === searchKey && result.failed && <div role="alert">搜索失败，请重新打开搜索。</div>}
          {showEmpty && (
            <div className="search-empty">
              没有找到与「{trimmed}」相关的记录。
              {category !== 'all' && (
                <button type="button" onClick={() => setCategory('all')}>
                  清除分类筛选
                </button>
              )}
            </div>
          )}
          {visibleHits.map((hit, index) => {
            const Icon = CATEGORY_ICONS[hit.category] ?? FileText;
            const noteTarget = hit.target.kind === 'note' ? hit.target : null;
            const isNote = noteTarget !== null;
            const expanded = noteTarget !== null && expandedNoteId === noteTarget.noteId;
            const note = noteTarget ? noteById.get(noteTarget.noteId) : undefined;
            return (
              <div
                key={hit.id}
                className={`search-hit${index === activeIndex ? ' active' : ''}`}
                role="button"
                tabIndex={-1}
                ref={index === activeIndex ? activeRef : undefined}
                onMouseMove={() => setActiveId(hit.id)}
                onClick={() => openHit(hit)}
              >
                <div className="row">
                  <Icon />
                  <span className="search-category-tag">
                    {SEARCH_CATEGORY_LABELS[hit.category]}
                  </span>
                  <b className="grow">{hit.title}</b>
                  {hit.date && <small>{hit.date}</small>}
                </div>
                {hit.subtitle && hit.subtitle !== hit.title && <small>{hit.subtitle}</small>}
                <p className="search-snippet">
                  {highlightedSegments(snippetForHit(hit, response.tokens)).map((seg, segIndex) =>
                    seg.match ? (
                      <mark key={segIndex}>{seg.text}</mark>
                    ) : (
                      <span key={segIndex}>{seg.text}</span>
                    )
                  )}
                </p>
                {isNote && (
                  <div className="search-note-actions">
                    <em>{expanded ? '点击收起' : '点击展开原随手记'}</em>
                    {expanded && note && (
                      <div className="search-note-full" onClick={(e) => e.stopPropagation()}>
                        <p>{note.content}</p>
                        {note.tags.length > 0 && <small>#{note.tags.join(' #')}</small>}
                        <small>{note.noteDate}</small>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {visibleHits.length > 0 && visibleHits.length < filtered.length && (
            <small className="search-more">
              共 {filtered.length} 条结果，当前展示前 {visibleHits.length} 条，可继续输入关键词缩小范围。
            </small>
          )}
        </div>
      </section>
    </div>
  );
}
