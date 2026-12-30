import { WikiIngestDialog } from '../components/WikiIngestDialog';
import { collectArticle } from '../components/ReadingLibrary';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookMarked,
  BookOpenText,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CornerDownLeft,
  ExternalLink,
  FileUp,
  Globe,
  LoaderCircle,
  MessageSquareText,
  NotebookPen,
  Plus,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  X
} from 'lucide-react';
import type { BrowserState } from '@shared/types';
import { parseReadingMarkdown, READING_PATH, updateReadingNote, type ReadingItem } from '@shared/reading';
import { isoWeek } from '@shared/iso-week';
import { sanitizePersistedUrl, scrubSensitiveText } from '@shared/web-safety';
import { inPeriod, type ReviewScope } from '../lib/review-periods';
import { normalizeUserUrl } from '../lib/browser-url';
import { Action, api, failure, ipc, notify, report, useRead, useSpace } from '../components/ui';

type ReadingTimeScope = 'all' | ReviewScope;
type ReadingSourceFilter = 'all' | 'feishu' | 'wechat' | 'github' | 'local' | 'web';

const TIME_SCOPE_KEY = 'dailypulse.reading.timeScope';
const SOURCE_LABELS: Record<ReadingSourceFilter, string> = {
  all: '全部来源',
  feishu: '飞书',
  wechat: '微信公众号',
  github: 'GitHub',
  local: '本地文档',
  web: '网页'
};

function detectReadingSource(url: string): Exclude<ReadingSourceFilter, 'all'> {
  const lower = url.toLowerCase();
  if (lower.includes('feishu.cn') || lower.includes('larkoffice.com')) return 'feishu';
  if (lower.includes('mp.weixin.qq.com') || lower.includes('weixin.qq.com')) return 'wechat';
  if (lower.includes('github.com')) return 'github';
  if (lower.includes('local.dailypulse.internal')) return 'local';
  return 'web';
}

function readStoredTimeScope(): ReadingTimeScope {
  try {
    const val = localStorage.getItem(TIME_SCOPE_KEY);
    if (val === 'all' || val === 'day' || val === 'week' || val === 'month' || val === 'year') return val;
  } catch {
    // ignore
  }
  return 'all';
}

function shiftAnchorDay(day: string, scope: ReviewScope, delta: number): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  const dt = new Date(y, m - 1, d);
  if (scope === 'day') dt.setDate(dt.getDate() + delta);
  else if (scope === 'week') dt.setDate(dt.getDate() + delta * 7);
  else if (scope === 'month') dt.setMonth(dt.getMonth() + delta);
  else dt.setFullYear(dt.getFullYear() + delta);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function formatScopeLabel(day: string, scope: ReviewScope): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  if (scope === 'year') return `${y}年`;
  if (scope === 'month') return `${y}年${m}月`;
  if (scope === 'week') return `${y}年 ${isoWeek(day)}`;
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${y}年${m}月${d}日 · ${weekdays[new Date(y, m - 1, d).getDay()] ?? ''}`;
}

function formatDayGroupHeading(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const wd = weekdays[new Date(y, m - 1, d).getDay()] ?? '';
  return `${y}年${m}月${d}日 · ${wd}`;
}

const emptyState: BrowserState = { tabs: [], activeTabId: null };
const shortcuts = [
  { name: '飞书', desc: '协作与消息', url: 'https://www.feishu.cn/', tone: 'blue' },
  { name: '飞书文档', desc: '云文档与知识库', url: 'https://www.feishu.cn/product/docs', tone: 'sage' },
  { name: '微信公众号', desc: '文章与深度长文', url: 'https://mp.weixin.qq.com/', tone: 'sage' },
  { name: 'GitHub', desc: '开源项目与文档', url: 'https://github.com/', tone: 'lavender' }
] as const;

export default function BrowserPage({ searchOpen }: { searchOpen: boolean }) {
  const { day, openChat, refresh, vault, version } = useSpace();
  const [state, setState] = useState<BrowserState>(emptyState);
  const [address, setAddress] = useState('');
  const [newTabDraft, setNewTabDraft] = useState(false);
  const [shelfTab, setShelfTab] = useState<'all' | 'ai' | 'notes'>('all');
  const [timeScope, setTimeScope] = useState<ReadingTimeScope>(readStoredTimeScope);
  const [anchorDay, setAnchorDay] = useState(day);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<ReadingSourceFilter>('all');
  const [tagFilter, setTagFilter] = useState('');
  const [pageSize, setPageSize] = useState(20);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [compileId, setCompileId] = useState<string>();
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);
  const [drawerNote, setDrawerNote] = useState('');
  const [notice, setNotice] = useState<{ text: string; kind: 'info' | 'success' | 'error' } | null>(null);
  const [ready, setReady] = useState(false);
  const noticeTimerRef = useRef<number | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const homeRef = useRef<HTMLElement>(null);
  const stateRef = useRef(state);
  const active = state.tabs.find((tab) => tab.id === state.activeTabId);
  const readingFile = useRead(
    () => (vault.exists ? api.markdown.readRawFile(READING_PATH) : Promise.resolve({ ok: true as const, data: null })),
    [version, vault.exists, vault.vaultPath]
  );
  const savedArticles = useMemo(
    () =>
      parseReadingMarkdown(readingFile?.content ?? '')
        .reverse()
        .sort((a, b) => b.date.localeCompare(a.date)),
    [readingFile?.content]
  );
  const allTags = useMemo(
    () => [...new Set(savedArticles.flatMap((item) => item.tags))],
    [savedArticles]
  );
  const timeFiltered = useMemo(
    () =>
      timeScope === 'all'
        ? savedArticles
        : savedArticles.filter((item) => inPeriod(item.date, anchorDay, timeScope)),
    [savedArticles, timeScope, anchorDay]
  );
  const aiCount = useMemo(
    () => timeFiltered.filter((item) => item.summaryPoints.length > 0).length,
    [timeFiltered]
  );
  const noteCount = useMemo(
    () => timeFiltered.filter((item) => item.note.trim().length > 0).length,
    [timeFiltered]
  );
  const filteredArticles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return timeFiltered.filter((item) => {
      if (shelfTab === 'ai' && item.summaryPoints.length === 0) return false;
      if (shelfTab === 'notes' && !item.note.trim()) return false;
      if (sourceFilter !== 'all' && detectReadingSource(item.url) !== sourceFilter) return false;
      if (tagFilter && !item.tags.includes(tagFilter)) return false;
      if (q) {
        const haystack = [
          item.title,
          item.url,
          item.note,
          item.tags.join(' '),
          item.summaryPoints.join(' ')
        ]
          .join('\n')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [timeFiltered, shelfTab, sourceFilter, tagFilter, searchQuery]);

  const visibleArticles = filteredArticles.slice(0, pageSize);
  const groupedArticles = useMemo(() => {
    const groups = new Map<string, { key: string; label: string; items: ReadingItem[] }>();
    for (const item of visibleArticles) {
      let key = item.date;
      let label = formatDayGroupHeading(item.date);
      if (timeScope === 'month') {
        try {
          key = isoWeek(item.date);
          label = `第 ${key.slice(-2)} 周 · ${key}`;
        } catch {
          key = item.date;
        }
      } else if (timeScope === 'year') {
        key = item.date.slice(0, 7);
        const [yy, mm] = key.split('-');
        label = yy && mm ? `${yy}年${Number(mm)}月` : key;
      }
      const existing = groups.get(key);
      if (existing) existing.items.push(item);
      else groups.set(key, { key, label, items: [item] });
    }
    return [...groups.values()];
  }, [visibleArticles, timeScope]);

  const selectedArticle = useMemo(
    () => savedArticles.find((item) => item.id === selectedArticleId) ?? null,
    [savedArticles, selectedArticleId]
  );

  useEffect(() => {
    setDrawerNote(selectedArticle?.note ?? '');
  }, [selectedArticle?.id, selectedArticle?.note]);

  const selectTimeScope = (next: ReadingTimeScope) => {
    setTimeScope(next);
    setPageSize(20);
    try {
      localStorage.setItem(TIME_SCOPE_KEY, next);
    } catch {
      // ignore
    }
  };

  const showChrome = Boolean(active || state.tabs.length > 0 || newTabDraft);
  stateRef.current = state;

  const showNotice = useCallback((text: string, kind: 'info' | 'success' | 'error' = 'info', autoHideMs = 5000) => {
    if (noticeTimerRef.current) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice({ text, kind });
    if (autoHideMs > 0) {
      noticeTimerRef.current = window.setTimeout(() => {
        setNotice(null);
        noticeTimerRef.current = null;
      }, autoHideMs);
    }
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
  }, []);

  useEffect(() => {
    let mounted = true;
    ipc(api.browser.getState())
      .then((next) => {
        if (mounted) {
          setState(next);
          setReady(true);
        }
      })
      .catch(report);
    const off = api.browser.onStateChanged((next) => {
      if (mounted) setState(next);
    });
    return () => {
      mounted = false;
      off();
      void api.browser.setBounds({ x: 0, y: 0, width: 1, height: 1, visible: false });
    };
  }, []);

  useEffect(() => {
    const open = (event: Event) => {
      const url = (event as CustomEvent<unknown>).detail;
      if (typeof url !== 'string') return;
      setNewTabDraft(false);
      void ipc(api.browser.openUrl(url)).catch(report);
    };
    window.addEventListener('browser:open', open);
    return () => window.removeEventListener('browser:open', open);
  }, []);

  useEffect(() => {
    if (!newTabDraft) setAddress(active?.url ?? '');
  }, [active?.id, active?.url, newTabDraft]);

  const syncBounds = useCallback(() => {
    const element = viewport.current;
    const current = stateRef.current;
    if (!element || searchOpen || !current.activeTabId || document.hidden) {
      void api.browser.setBounds({ x: 0, y: 0, width: 1, height: 1, visible: false });
      return;
    }
    if (homeRef.current) homeRef.current.hidden = true;
    const rect = element.getBoundingClientRect();
    const visible = rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0;
    void api.browser.setBounds({
      x: Math.max(0, Math.round(rect.x)),
      y: Math.max(0, Math.round(rect.y)),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
      visible
    }).then((result) => {
      if (homeRef.current) homeRef.current.hidden = false;
      if (!result.ok) report(result.error);
    }).catch(report);
  }, [searchOpen]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(syncBounds);
    observer.observe(element);
    syncBounds();
    window.addEventListener('resize', syncBounds);
    window.addEventListener('blur', syncBounds);
    window.addEventListener('focus', syncBounds);
    document.addEventListener('visibilitychange', syncBounds);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncBounds);
      window.removeEventListener('blur', syncBounds);
      window.removeEventListener('focus', syncBounds);
      document.removeEventListener('visibilitychange', syncBounds);
      void api.browser.setBounds({ x: 0, y: 0, width: 1, height: 1, visible: false });
    };
  }, [syncBounds, active?.id, ready, notice]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!address.trim()) return;
    try {
      const url = normalizeUserUrl(address.trim());
      void ipc(api.browser.openUrl(url, newTabDraft ? { newTab: true } : undefined))
        .then(() => setNewTabDraft(false))
        .catch((error) => showNotice(failure(error), 'error', 6000));
    } catch (error) {
      showNotice(failure(error), 'error', 6000);
    }
  }

  async function saveLink() {
    if (!active?.url) return;
    try {
      const url = sanitizePersistedUrl(active.url);
      await ipc(api.notes.create({
        content: `[${scrubSensitiveText(active.title) || url}](${url})`,
        category: 'memo',
        tags: ['网页链接'],
        noteDate: day
      }));
      showNotice('已保存网页链接到今日随手记（可在「今日概览」底部查看）', 'success');
      notify('已保存网页链接到今日随手记');
    } catch (error) {
      showNotice(`保存链接失败：${failure(error)}`, 'error', 6000);
    }
  }

  async function capturePage() {
    if (!active?.url) return;
    showNotice('正在自动滚屏读取完整正文（长文档需几秒钟）…', 'info', 0);
    try {
      const page = await ipc(api.browser.capturePage(active.id, 40000, { fullPage: true }));
      const charCount = page.excerpt.length;
      if (!charCount) {
        showNotice('当前网页未提取到可见正文，请确认页面已加载完成', 'error', 6000);
        return;
      }

      let noteContent = `[${page.title}](${page.url})\n\n${page.excerpt}${page.truncated ? '\n\n（正文摘录已截断）' : ''}`;
      let summaryUsed = false;

      if (charCount > 3000) {
        showNotice(`已读取全文（共 ${charCount} 字），正在用 AI 提炼核心要点写入今日总结…`, 'info', 0);
        try {
          const distilled = await ipc(
            api.reading.summarizeArticle({
              url: page.url,
              title: page.title,
              excerpt: page.excerpt,
              tags: ['网页摘录']
            })
          );
          const bullets = distilled.summaryPoints.map((point) => `- ${point}`).join('\n');
          const preview = page.excerpt.slice(0, 1000).trim();
          noteContent = [
            `[${page.title}](${page.url})`,
            '',
            `### AI 全文要点提炼（原文共 ${charCount} 字${page.truncated ? '+' : ''}）`,
            bullets,
            '',
            `> 原文节选：${preview}${charCount > 1000 ? '…' : ''}`
          ].join('\n');
          summaryUsed = true;
        } catch {
          noteContent = `[${page.title}](${page.url})\n\n${page.excerpt.slice(0, 6000)}\n\n（原文共 ${charCount} 字，AI 提炼暂不可用，已保存前 6000 字）`;
        }
      }

      await ipc(api.notes.create({
        content: noteContent,
        category: 'memo',
        tags: ['网页摘录'],
        noteDate: day
      }));
      const msg = summaryUsed
        ? `已读取全文（${charCount} 字）并由 AI 提炼要点写入今日随手记，生成日报时将自动纳入总结`
        : `已提取网页正文（${charCount} 字）到今日随手记，生成日报时将自动纳入 AI 总结`;
      showNotice(msg, 'success', 7000);
      notify(msg);
    } catch (error) {
      showNotice(`提取正文失败：${failure(error)}`, 'error', 6000);
    }
  }

  async function importDocument() {
    try {
      const doc = await ipc(api.browser.importDocument());
      if (!doc) return;
      let noteContent = `【本地文档】${doc.title}（${doc.format.toUpperCase()} · ${doc.charCount} 字）\n\n${doc.excerpt}${doc.truncated ? '\n\n（文档较长，已截断）' : ''}`;
      let summaryUsed = false;

      if (doc.excerpt.length > 3000) {
        showNotice(`已读取「${doc.fileName}」（共 ${doc.charCount} 字），正在用 AI 提炼核心要点…`, 'info', 0);
        try {
          const distilled = await ipc(
            api.reading.summarizeArticle({
              url: `https://local.dailypulse.internal/doc/${encodeURIComponent(doc.fileName)}`,
              title: doc.title,
              excerpt: doc.excerpt,
              tags: ['文档摘录', doc.format.toUpperCase()]
            })
          );
          const bullets = distilled.summaryPoints.map((point) => `- ${point}`).join('\n');
          const preview = doc.excerpt.slice(0, 1000).trim();
          noteContent = [
            `【本地文档】${doc.title}（${doc.format.toUpperCase()} · 原文共 ${doc.charCount} 字）`,
            '',
            '### AI 全文要点提炼',
            bullets,
            '',
            `> 原文节选：${preview}${doc.excerpt.length > 1000 ? '…' : ''}`
          ].join('\n');
          summaryUsed = true;
        } catch {
          noteContent = `【本地文档】${doc.title}（${doc.format.toUpperCase()} · 原文共 ${doc.charCount} 字）\n\n${doc.excerpt.slice(0, 6000)}\n\n（AI 提炼暂不可用，已保存前 6000 字）`;
        }
      }

      await ipc(api.notes.create({
        content: noteContent,
        category: 'memo',
        tags: ['文档摘录', doc.format.toUpperCase()],
        noteDate: day
      }));
      const msg = summaryUsed
        ? `已导入「${doc.fileName}」（${doc.charCount} 字）并由 AI 提炼要点写入今日随手记`
        : `已导入「${doc.fileName}」（${doc.charCount} 字）到今日随手记，生成日报时将自动纳入总结`;
      showNotice(msg, 'success', 7000);
      notify(msg);
    } catch (error) {
      showNotice(`导入文档失败：${failure(error)}`, 'error', 6000);
    }
  }

  return (
    <div className="browser-page" data-chrome={showChrome}>
      {compileId && <WikiIngestDialog initial={{ type: 'reading', id: compileId }} close={() => setCompileId(undefined)} />}
      {showChrome && (
        <>
          <div className="browser-tabs" role="tablist" aria-label="阅读空间标签">
            {state.tabs.map((tab) => (
              <div className="browser-tab" key={tab.id} data-active={tab.id === state.activeTabId}>
                <button
                  role="tab"
                  aria-selected={tab.id === state.activeTabId}
                  title={tab.url}
                  onClick={() => void ipc(api.browser.activateTab(tab.id)).catch(report)}
                >
                  {tab.loading ? <LoaderCircle className="animate-spin" /> : <Globe />}
                  <span>{tab.title || '新标签页'}</span>
                </button>
                <button
                  title="关闭标签"
                  aria-label={`关闭 ${tab.title}`}
                  onClick={() => void ipc(api.browser.closeTab(tab.id)).catch(report)}
                >
                  <X />
                </button>
              </div>
            ))}
            <button
              title="新建标签页"
              disabled={state.tabs.length >= 8 || newTabDraft}
              onClick={() => {
                setNewTabDraft(true);
                setAddress('');
                document.querySelector<HTMLInputElement>('.browser-address')?.focus();
              }}
            >
              <Plus />
            </button>
          </div>
          <form className="browser-toolbar" onSubmit={submit}>
            <div className="browser-nav-group">
              <button
                type="button"
                title="后退"
                disabled={!active?.canGoBack}
                onClick={() => active && void ipc(api.browser.goBack(active.id)).catch(report)}
              ><ArrowLeft /></button>
              <button
                type="button"
                title="前进"
                disabled={!active?.canGoForward}
                onClick={() => active && void ipc(api.browser.goForward(active.id)).catch(report)}
              ><ArrowRight /></button>
              {active?.loading ? (
                <button type="button" title="停止" onClick={() => void ipc(api.browser.stop(active.id)).catch(report)}><Square /></button>
              ) : (
                <button type="button" title="刷新" disabled={!active} onClick={() => active && void ipc(api.browser.reload(active.id)).catch(report)}><RefreshCw /></button>
              )}
            </div>
            <input
              className="browser-address"
              type="text"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="粘贴飞书 / 微信链接，或输入网址后回车"
              aria-label="阅读空间地址"
              spellCheck={false}
            />
            <button type="submit" className="primary browser-go-btn">打开</button>
            <div className="browser-action-group">
              <Action disabled={!active?.url || active.loading || newTabDraft || !vault.exists} title={vault.exists ? '收藏全文并生成 AI 摘要' : '请先连接本地知识库'} run={async () => {
                showNotice('正在自动滚屏读取正文并生成 AI 摘要…', 'info', 0);
                try {
                  const page = await ipc(api.browser.capturePage(active!.id, 40000, { fullPage: true }));
                  await collectArticle(page, day, vault.vaultPath);
                  showNotice(`已收藏全文（${page.excerpt.length} 字）到精读库并生成 AI 摘要`, 'success', 6000);
                } catch (error) {
                  showNotice(`收藏失败：${failure(error)}`, 'error', 6000);
                }
              }}><Sparkles /><span>收藏总结</span></Action>
              <Action disabled={!active?.url || active.loading || newTabDraft} title="基于当前网页正文开启 AI 伴读" run={async () => {
                showNotice('正在读取网页正文以开启 AI 伴读…', 'info', 0);
                try {
                  const page = await ipc(api.browser.capturePage(active!.id, 12000, { fullPage: true }));
                  setNotice(null);
                  openChat({scene:'browser', key:page.url, title:page.title || page.url, page});
                } catch (error) {
                  showNotice(`开启伴读失败：${failure(error)}`, 'error', 6000);
                }
              }}><span>AI 伴读</span></Action>
              <Action
                disabled={!active?.url || active.loading || newTabDraft}
                title="抓取当前网页正文写入今日总结（超长文档建议导出 MD/PDF 后用「导入文档」）"
                run={capturePage}
              ><BookOpenText /><span>入总结</span></Action>
              <Action
                title="导入本地 Markdown / PDF / Word 文档"
                run={importDocument}
              ><FileUp /><span>导入</span></Action>
              <Action disabled={!active?.url || active.loading || newTabDraft} title="仅保存当前链接到随手记" run={saveLink}><Save /></Action>
              <Action
                disabled={!active?.url || active.loading || newTabDraft}
                title="在系统默认浏览器打开当前网页"
                run={() => active && ipc(api.system.openExternal(active.url))}
              ><ExternalLink /></Action>
            </div>
          </form>
        </>
      )}
      {notice && (
        <div className={`browser-notice browser-notice-${notice.kind}`} role="status">
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="关闭提示">×</button>
        </div>
      )}
      <div className="browser-viewport" ref={viewport} aria-label="网页视图">
        {active && (
          <section className="browser-home" ref={homeRef}>
            <Globe />
            <h2>当前网页已在独立沙箱视图中显示</h2>
            <p>如果原生视图暂未出现，应用会在窗口尺寸变化后自动同步位置。</p>
          </section>
        )}
        {!active && (
          <div className="reading-workbench">
            <div className="reading-workbench-head">
              <div>
                <div className="reading-workbench-title">
                  <span className="reading-workbench-badge"><BookOpenText /></span>
                  <h1>阅读空间</h1>
                </div>
                <p>独立沙箱阅读飞书、微信与网页长文，一键提炼 AI 摘要并沉淀到个人精读库。</p>
              </div>
              <Action className="primary reading-import-cta" run={importDocument}>
                <FileUp />＋ 导入本地文档
              </Action>
            </div>

            <form className="reading-omni-bar" onSubmit={submit}>
              <Search className="reading-omni-icon" />
              <input
                className="browser-address"
                type="text"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="粘贴网页、飞书或微信文章链接，回车直接阅读…"
                aria-label="粘贴文章链接"
                spellCheck={false}
              />
              <button type="submit" className="reading-omni-submit" disabled={!address.trim()} title="打开阅读">
                <span>开始阅读</span>
                <CornerDownLeft />
              </button>
            </form>

            <div className="reading-quick-sites">
              {shortcuts.map((item) => (
                <button
                  key={item.url}
                  type="button"
                  className="reading-site-chip"
                  data-tone={item.tone}
                  onClick={() => void ipc(api.browser.openUrl(item.url)).catch(report)}
                >
                  <span className="reading-site-icon"><Globe /></span>
                  <span className="reading-site-text">
                    <b>{item.name}</b>
                    <small>{item.desc}</small>
                  </span>
                  <ArrowUpRight className="reading-site-arrow" />
                </button>
              ))}
            </div>

            <section className="reading-shelf">
              <div className="reading-shelf-top">
                <div className="reading-shelf-tabs" role="tablist" aria-label="阅读工作台列表">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={shelfTab === 'all'}
                    onClick={() => setShelfTab('all')}
                  >
                    <BookMarked />全部收藏 ({timeFiltered.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={shelfTab === 'ai'}
                    onClick={() => setShelfTab('ai')}
                  >
                    <Sparkles />AI 摘要 ({aiCount})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={shelfTab === 'notes'}
                    onClick={() => setShelfTab('notes')}
                  >
                    <NotebookPen />我的笔记 ({noteCount})
                  </button>
                </div>

                <div className="reading-shelf-search-wrap">
                  <label className="reading-shelf-search">
                    <Search />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => { setSearchQuery(e.target.value); setPageSize(20); }}
                      placeholder="搜索标题、AI 摘要、标签或笔记…"
                      aria-label="搜索阅读收藏"
                    />
                  </label>
                  <button
                    type="button"
                    className="reading-filter-btn"
                    aria-pressed={filterOpen || sourceFilter !== 'all' || Boolean(tagFilter)}
                    onClick={() => setFilterOpen((v) => !v)}
                  >
                    <SlidersHorizontal />筛选
                  </button>
                </div>
              </div>

              <div className="reading-time-bar">
                <div className="editorial-seg" role="group" aria-label="阅读时间维度">
                  {(
                    [
                      ['all', '全部'],
                      ['day', '日'],
                      ['week', '周'],
                      ['month', '月'],
                      ['year', '年']
                    ] as const
                  ).map(([scopeKey, scopeLabel]) => (
                    <button
                      key={scopeKey}
                      type="button"
                      aria-pressed={timeScope === scopeKey}
                      onClick={() => selectTimeScope(scopeKey)}
                    >
                      {scopeLabel}
                    </button>
                  ))}
                </div>

                {timeScope !== 'all' && (
                  <div className="reading-period-stepper">
                    <button
                      type="button"
                      aria-label="上一周期"
                      onClick={() => setAnchorDay((d) => shiftAnchorDay(d, timeScope, -1))}
                    >
                      <ChevronLeft />
                    </button>
                    <span>{formatScopeLabel(anchorDay, timeScope)}</span>
                    <button
                      type="button"
                      aria-label="下一周期"
                      onClick={() => setAnchorDay((d) => shiftAnchorDay(d, timeScope, 1))}
                    >
                      <ChevronRight />
                    </button>
                    {anchorDay !== day && (
                      <button type="button" className="reading-today-btn" onClick={() => setAnchorDay(day)}>
                        今天
                      </button>
                    )}
                  </div>
                )}

                <div className="reading-inline-stats">
                  <span>收藏 <b>{timeFiltered.length}</b> 篇</span>
                  <span>AI 总结 <b>{aiCount}</b> 篇</span>
                  <span>笔记 <b>{noteCount}</b> 篇</span>
                </div>
              </div>

              {filterOpen && (
                <div className="reading-filter-drawer">
                  <div className="reading-filter-row">
                    <span>来源</span>
                    <div className="reading-filter-pills">
                      {(Object.keys(SOURCE_LABELS) as ReadingSourceFilter[]).map((key) => (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={sourceFilter === key}
                          onClick={() => setSourceFilter(key)}
                        >
                          {SOURCE_LABELS[key]}
                        </button>
                      ))}
                    </div>
                  </div>
                  {allTags.length > 0 && (
                    <div className="reading-filter-row">
                      <span>标签</span>
                      <div className="reading-filter-pills">
                        <button type="button" aria-pressed={!tagFilter} onClick={() => setTagFilter('')}>
                          全部
                        </button>
                        {allTags.slice(0, 14).map((t) => (
                          <button
                            key={t}
                            type="button"
                            aria-pressed={tagFilter === t}
                            onClick={() => setTagFilter(tagFilter === t ? '' : t)}
                          >
                            #{t}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {groupedArticles.length > 0 ? (
                <div className="reading-timeline">
                  {groupedArticles.map((group) => {
                    const isCollapsed = timeScope === 'year' && Boolean(collapsedGroups[group.key]);
                    const defaultPoints = timeScope === 'day' ? 10 : timeScope === 'month' ? 1 : 2;
                    return (
                      <div key={group.key} className="reading-time-group">
                        <div className="reading-group-head">
                          <span className="reading-group-dot" />
                          <b>{group.label}</b>
                          <small>{group.items.length} 篇</small>
                          {timeScope === 'year' && (
                            <button
                              type="button"
                              className="reading-group-toggle"
                              onClick={() =>
                                setCollapsedGroups((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                              }
                            >
                              {isCollapsed ? <>展开 <ChevronDown /></> : <>收起 <ChevronUp /></>}
                            </button>
                          )}
                        </div>
                        {!isCollapsed && (
                          <div className="reading-group-cards">
                            {group.items.map((item) => {
                              const source = detectReadingSource(item.url);
                              const expanded = Boolean(expandedCards[item.id]);
                              const shownPoints = expanded
                                ? item.summaryPoints
                                : item.summaryPoints.slice(0, defaultPoints);
                              const hasMorePoints = item.summaryPoints.length > defaultPoints;
                              return (
                                <article
                                  key={item.id}
                                  className="reading-article-card"
                                  onClick={() => setSelectedArticleId(item.id)}
                                >
                                  <div className="reading-article-head">
                                    <span className="reading-source-badge" data-source={source}>
                                      {SOURCE_LABELS[source]}
                                    </span>
                                    <small>{item.date}</small>
                                    <button
                                      type="button"
                                      className="reading-open-btn"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void ipc(api.browser.openUrl(item.url)).catch(report);
                                      }}
                                    >
                                      打开原文 <ArrowUpRight />
                                    </button>
                                  </div>
                                  <h3 className="reading-article-title">{item.title}</h3>
                                  {shownPoints.length > 0 && (
                                    <div className="reading-article-summary">
                                      <div className="reading-summary-label">
                                        <Sparkles />AI 摘要
                                      </div>
                                      <ul>
                                        {shownPoints.map((pt, idx) => (
                                          <li key={idx}>{pt}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                  {item.note.trim() && (
                                    <div className="reading-article-note">
                                      <NotebookPen />
                                      <span>{item.note}</span>
                                    </div>
                                  )}
                                  <div className="reading-article-foot">
                                    <div className="reading-shelf-tags">
                                      {item.tags.slice(0, 4).map((t) => (
                                        <span key={t}>#{t}</span>
                                      ))}
                                    </div>
                                    <div className="reading-article-actions">
                                      {hasMorePoints && (
                                        <button
                                          type="button"
                                          className="reading-expand-btn"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setExpandedCards((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
                                          }}
                                        >
                                          {expanded ? <>收起摘要 <ChevronUp /></> : <>展开全部 ({item.summaryPoints.length}) <ChevronDown /></>}
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        className="reading-detail-btn"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setSelectedArticleId(item.id);
                                        }}
                                      >
                                        阅读详情
                                      </button>
                                    </div>
                                  </div>
                                </article>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {filteredArticles.length > pageSize && (
                    <div className="reading-load-more">
                      <button type="button" onClick={() => setPageSize((n) => n + 20)}>
                        加载更多（剩余 {filteredArticles.length - pageSize} 篇）
                      </button>
                    </div>
                  )}
                </div>
              ) : savedArticles.length > 0 ? (
                <div className="reading-filter-empty">
                  <p>当前筛选或时间范围内暂无阅读记录。</p>
                  <button
                    type="button"
                    onClick={() => {
                      selectTimeScope('all');
                      setShelfTab('all');
                      setSourceFilter('all');
                      setTagFilter('');
                      setSearchQuery('');
                    }}
                  >
                    查看全部 {savedArticles.length} 篇收藏
                  </button>
                </div>
              ) : (
                <div className="reading-shelf-empty">
                  <div className="reading-empty-card">
                    <span className="reading-empty-dot" data-tone="blue"><Globe /></span>
                    <b>沙箱直读</b>
                    <small>飞书、微信与网页各自保持登录态，最多同开 8 个标签。</small>
                  </div>
                  <div className="reading-empty-card">
                    <span className="reading-empty-dot" data-tone="sage"><Sparkles /></span>
                    <b>收藏即提炼</b>
                    <small>打开文章后点击「收藏总结」，自动滚屏提取正文并生成 AI 要点。</small>
                  </div>
                  <Action className="reading-empty-card reading-empty-action" run={importDocument}>
                    <span className="reading-empty-dot" data-tone="sand"><FileUp /></span>
                    <b>导入长文档（省 Token）</b>
                    <small>支持 Markdown / PDF / Word，点击立即导入今日总结。</small>
                  </Action>
                </div>
              )}
            </section>

            <div className="reading-workbench-foot">
              支持文档「右键 → 打开方式 → DailyPulse」自动导入总结，也支持 <code>dailypulse://open?url=...</code> 快捷直达
            </div>
          </div>
        )}
        {!active && selectedArticle && (
          <div
            className="reading-drawer-shade"
            onMouseDown={(e) => { if (e.target === e.currentTarget) setSelectedArticleId(null); }}
          >
            <aside className="reading-detail-drawer" role="dialog" aria-label="阅读详情">
              <div className="reading-drawer-head">
                <div>
                  <span className="reading-source-badge" data-source={detectReadingSource(selectedArticle.url)}>
                    {SOURCE_LABELS[detectReadingSource(selectedArticle.url)]}
                  </span>
                  <small>{selectedArticle.date}</small>
                </div>
                <button
                  type="button"
                  className="dp-confirm-close"
                  aria-label="关闭阅读详情"
                  onClick={() => setSelectedArticleId(null)}
                >
                  <X />
                </button>
              </div>
              <h2 className="reading-drawer-title">{selectedArticle.title}</h2>
              {selectedArticle.tags.length > 0 && (
                <div className="reading-shelf-tags">
                  {selectedArticle.tags.map((t) => (
                    <span key={t}>#{t}</span>
                  ))}
                </div>
              )}
              <div className="reading-drawer-section">
                <div className="reading-drawer-section-title">
                  <Sparkles />AI 总结要点
                </div>
                {selectedArticle.summaryPoints.length > 0 ? (
                  <ol className="reading-drawer-points">
                    {selectedArticle.summaryPoints.map((pt, idx) => (
                      <li key={idx}>
                        <span className="reading-point-num">{String(idx + 1).padStart(2, '0')}</span>
                        <span>{pt}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <small>该文章暂未生成 AI 摘要，打开原文后可点击「收藏总结」提炼要点。</small>
                )}
              </div>
              <div className="reading-drawer-section">
                <div className="reading-drawer-section-title">
                  <NotebookPen />我的思考与笔记
                </div>
                <textarea
                  rows={4}
                  value={drawerNote}
                  onChange={(e) => setDrawerNote(e.target.value)}
                  placeholder="记录自己的理解、启发或行动想法…"
                />
                {readingFile && vault.vaultPath && (
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <Action
                      disabled={drawerNote === selectedArticle.note}
                      run={async () => {
                        await ipc(
                          api.markdown.saveRawFile(
                            READING_PATH,
                            updateReadingNote(readingFile.content, selectedArticle.id, drawerNote),
                            readingFile.sha256,
                            { exclusiveCreate: false, expectedVaultPath: vault.vaultPath! }
                          )
                        );
                        refresh();
                        notify('个人笔记已保存');
                      }}
                    >
                      保存笔记
                    </Action>
                  </div>
                )}
              </div>
              <div className="reading-drawer-foot wiki-reading-actions">
                <button type="button" disabled={drawerNote !== selectedArticle.note}
                  title="编译已保存的摘要与笔记" onClick={() => setCompileId(selectedArticle.id)}>✦ 编译到 Wiki</button>
                <button
                  type="button"
                  onClick={() => {
                    const excerpt = [
                      ...selectedArticle.summaryPoints,
                      selectedArticle.note ? `个人笔记：${selectedArticle.note}` : ''
                    ]
                      .filter(Boolean)
                      .join('\n');
                    openChat({
                      scene: 'browser',
                      key: selectedArticle.url,
                      title: selectedArticle.title,
                      page: { url: selectedArticle.url, title: selectedArticle.title, excerpt, truncated: false }
                    });
                  }}
                >
                  <MessageSquareText />问 AI
                </button>
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    setSelectedArticleId(null);
                    void ipc(api.browser.openUrl(selectedArticle.url)).catch(report);
                  }}
                >
                  打开原文 <ArrowUpRight />
                </button>
              </div>
            </aside>
          </div>
        )}
        {active?.error && <div className="notice warn browser-error">网页加载失败：{active.error}</div>}
      </div>
    </div>
  );
}
