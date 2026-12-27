import { collectArticle } from '../components/ReadingLibrary';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpenText,
  ExternalLink,
  FileText,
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
  const [notice, setNotice] = useState('');
  const [ready, setReady] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const homeRef = useRef<HTMLElement>(null);
  const stateRef = useRef(state);
  const active = state.tabs.find((tab) => tab.id === state.activeTabId);
  stateRef.current = state;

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
  }, [syncBounds, active?.id, ready]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!address.trim()) return;
    try {
      const url = normalizeUserUrl(address.trim());
      void ipc(api.browser.openUrl(url, newTabDraft ? { newTab: true } : undefined)).then(() => setNewTabDraft(false)).catch(report);
    } catch (error) {
      report(error);
    }
  }

  async function saveLink() {
    if (!active?.url) return;
    const url = sanitizePersistedUrl(active.url);
    await ipc(api.notes.create({
      content: `[${scrubSensitiveText(active.title) || url}](${url})`,
      category: 'memo',
      tags: ['网页链接'],
      noteDate: day
    }));
    notify('已保存网页链接到今日随手记');
  }

  async function capturePage() {
    if (!active?.url) return;
    const page = await ipc(api.browser.capturePage(active.id));
    await ipc(api.notes.create({
      content: `[${page.title}](${page.url})\n\n${page.excerpt}${page.truncated ? '\n\n（正文摘录已截断）' : ''}`,
      category: 'memo',
      tags: ['网页摘录'],
      noteDate: day
    }));
    notify('已提取网页正文到今日随手记，生成日报时将自动纳入 AI 总结');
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
          const page = await ipc(api.browser.capturePage(active!.id, 12000));
          setNotice('正在生成摘要…');
          try {
            await collectArticle(page, day, vault.vaultPath);
            setNotice('已收藏并生成 AI 摘要');
          } catch (error) {
            setNotice(failure(error));
            throw error;
          }
        }}>收藏并 AI 总结</Action>
        <Action disabled={!active?.url || active.loading || newTabDraft} run={async () => {
          const page = await ipc(api.browser.capturePage(active!.id, 12000));
          openChat({scene:'browser', key:page.url, title:page.title || page.url, page});
        }}>问 AI（伴读）</Action>
        <Action disabled={!active?.url || active.loading || newTabDraft} run={capturePage}><BookOpenText />读正文入总结</Action>
        <Action disabled={!active?.url || active.loading || newTabDraft} run={saveLink}><Save />仅存链接</Action>
        <Action
          disabled={!active?.url || active.loading || newTabDraft}
          title="在系统默认浏览器打开当前网页"
          run={() => active && ipc(api.system.openExternal(active.url))}
        ><ExternalLink />系统浏览器打开</Action>
      </form>
      {notice && <button role="status" onClick={() => setNotice('')}>{notice} ×</button>}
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
          </section>
        )}
        {active?.error && <div className="notice warn browser-error">网页加载失败：{active.error}</div>}
      </div>
    </div>
  );
}
