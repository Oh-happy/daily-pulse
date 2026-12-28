import { collectArticle } from '../components/ReadingLibrary';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpenText,
  ExternalLink,
  FileText,
  FileUp,
  Globe,
  LoaderCircle,
  Plus,
  RefreshCw,
  Save,
  Square,
  X
} from 'lucide-react';
import type { BrowserState } from '@shared/types';
import { sanitizePersistedUrl, scrubSensitiveText } from '@shared/web-safety';
import { normalizeUserUrl } from '../lib/browser-url';
import { Action, api, failure, ipc, notify, report, useSpace } from '../components/ui';

const emptyState: BrowserState = { tabs: [], activeTabId: null };
const shortcuts = [
  { name: '飞书', url: 'https://www.feishu.cn/' },
  { name: '飞书文档', url: 'https://www.feishu.cn/product/docs' },
  { name: '微信公众平台', url: 'https://mp.weixin.qq.com/' },
  { name: 'GitHub', url: 'https://github.com/' }
];

export default function BrowserPage({ searchOpen }: { searchOpen: boolean }) {
  const { day, openChat, vault } = useSpace();
  const [state, setState] = useState<BrowserState>(emptyState);
  const [address, setAddress] = useState('');
  const [newTabDraft, setNewTabDraft] = useState(false);
  const [notice, setNotice] = useState<{ text: string; kind: 'info' | 'success' | 'error' } | null>(null);
  const [ready, setReady] = useState(false);
  const noticeTimerRef = useRef<number | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const homeRef = useRef<HTMLElement>(null);
  const stateRef = useRef(state);
  const active = state.tabs.find((tab) => tab.id === state.activeTabId);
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
    <div className="browser-page">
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
        <input
          className="browser-address"
          type="text"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          placeholder="粘贴飞书 / 微信链接，或输入网址后回车"
          aria-label="阅读空间地址"
          spellCheck={false}
        />
        <button type="submit" className="primary">打开</button>
        <Action disabled={!active?.url || active.loading || newTabDraft || !vault.exists} title={vault.exists ? undefined : '请先连接本地知识库'} run={async () => {
          showNotice('正在自动滚屏读取正文并生成 AI 摘要…', 'info', 0);
          try {
            const page = await ipc(api.browser.capturePage(active!.id, 40000, { fullPage: true }));
            await collectArticle(page, day, vault.vaultPath);
            showNotice(`已收藏全文（${page.excerpt.length} 字）到精读库并生成 AI 摘要`, 'success', 6000);
          } catch (error) {
            showNotice(`收藏失败：${failure(error)}`, 'error', 6000);
          }
        }}>收藏并 AI 总结</Action>
        <Action disabled={!active?.url || active.loading || newTabDraft} run={async () => {
          showNotice('正在读取网页正文以开启 AI 伴读…', 'info', 0);
          try {
            const page = await ipc(api.browser.capturePage(active!.id, 12000, { fullPage: true }));
            setNotice(null);
            openChat({scene:'browser', key:page.url, title:page.title || page.url, page});
          } catch (error) {
            showNotice(`开启伴读失败：${failure(error)}`, 'error', 6000);
          }
        }}>问 AI（伴读）</Action>
        <Action
          disabled={!active?.url || active.loading || newTabDraft}
          title="抓取当前网页正文写入今日总结（适合短文/普通网页；超长飞书文档建议导出 MD/PDF 后用「导入文档」，更省 Token）"
          run={capturePage}
        ><BookOpenText />读正文入总结</Action>
        <Action
          title="推荐：长文档（如飞书/Notion）优先导出为 Markdown / PDF / Word 后导入，无网页噪音、内容最完整且最省 Token"
          run={importDocument}
        ><FileUp />导入文档</Action>
        <Action disabled={!active?.url || active.loading || newTabDraft} run={saveLink}><Save />仅存链接</Action>
        <Action
          disabled={!active?.url || active.loading || newTabDraft}
          title="在系统默认浏览器打开当前网页"
          run={() => active && ipc(api.system.openExternal(active.url))}
        ><ExternalLink />系统浏览器打开</Action>
      </form>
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
          <section className="browser-home">
            <FileText />
            <h1>安全浏览飞书、微信与网页链接</h1>
            <p>粘贴飞书/微信链接即可直接打开。网页在独立沙箱中运行，并保持各自登录状态。</p>
            <div className="browser-shortcuts">
              {shortcuts.map((item) => (
                <button key={item.url} onClick={() => void ipc(api.browser.openUrl(item.url)).catch(report)}>
                  <Globe />{item.name}
                </button>
              ))}
            </div>
            <small>最多打开 8 个标签 · 仅支持 HTTP/HTTPS · 无 Node.js / IPC 权限</small>
            <small>💡 省 Token 建议：超长飞书 / Notion 文档建议先导出为 Markdown、PDF 或 Word，再用上方「导入文档」读取，无网页噪音且更完整</small>
            <small>🔗 系统集成：支持文档「右键 → 打开方式 → DailyPulse」或拖到程序图标自动导入总结，也支持 dailypulse://open?url=... 与 dailypulse://note?text=... 快捷指令直达</small>
          </section>
        )}
        {active?.error && <div className="notice warn browser-error">网页加载失败：{active.error}</div>}
      </div>
    </div>
  );
}
