import { scrubSensitiveText } from '@shared/web-safety';
import { randomUUID } from 'node:crypto';
import { WebContentsView, type BrowserWindow, type WebContents } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  BROWSER_MAX_TABS,
  type BrowserBounds,
  type BrowserCapture,
  type BrowserCaptureOptions,
  type BrowserState,
  type BrowserTab
} from '@shared/types';
import {
  BROWSER_PARTITION,
  FULL_PAGE_CAPTURE_SCRIPT,
  PAGE_CAPTURE_SCRIPT,
  sanitizeBrowserCapture,
  validateBrowserUrl,
  validateCaptureLength,
  validateFullCaptureLength
} from './url-safety';

interface TabEntry {
  tab: BrowserTab;
  view: WebContentsView;
  navGeneration: number;
  loadRequest: number;
}

export class InAppBrowserManager {
  private tabs = new Map<string, TabEntry>();
  private activeTabId: string | null = null;
  private bounds: BrowserBounds | null = null;
  private windowVisible = true;
  private destroyed = false;

  constructor(private readonly getMainWindow: () => BrowserWindow | null) {}

  openUrl(raw: string, options?: { newTab?: boolean }): BrowserState {
    const url = validateBrowserUrl(raw);
    this.assertAlive();
    if (!options?.newTab && this.activeTabId) {
      return this.navigate(this.activeTabId, url);
    }
    if (this.tabs.size >= BROWSER_MAX_TABS) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `阅读空间最多同时打开 ${BROWSER_MAX_TABS} 个标签。`);
    }
    const view = new WebContentsView({
      webPreferences: {
        partition: BROWSER_PARTITION,
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true
      }
    });
    const id = randomUUID();
    const entry: TabEntry = {
      tab: {
        id,
        url: '',
        title: '新标签页',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        error: null
      },
      view,
      navGeneration: 0,
      loadRequest: 0
    };
    this.attachGuards(entry);
    this.tabs.set(id, entry);
    this.activeTabId = id;
    this.navigate(id, url);
    return this.getState();
  }

  activateTab(tabId: string): BrowserState {
    this.requireTab(tabId);
    this.activeTabId = tabId;
    this.applyBounds();
    this.emit();
    return this.getState();
  }

  closeTab(tabId: string): BrowserState {
    const entry = this.requireTab(tabId);
    const win = this.getMainWindow();
    if (win && !win.isDestroyed()) {
      try {
        win.contentView.removeChildView(entry.view);
      } catch {
        // The view may already be detached while the window is hiding.
      }
    }
    entry.view.setVisible(false);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
    this.tabs.delete(tabId);
    if (this.activeTabId === tabId) {
      this.activeTabId = this.tabs.keys().next().value ?? null;
    }
    this.applyBounds();
    this.emit();
    return this.getState();
  }

  navigate(tabId: string, raw: string): BrowserState {
    const url = validateBrowserUrl(raw);
    const entry = this.requireTab(tabId);
    entry.tab.error = null;
    entry.tab.loading = true;
    entry.tab.url = url;
    entry.tab.title = scrubSensitiveText(url);
    entry.navGeneration++;
    const request = ++entry.loadRequest;
    void entry.view.webContents.loadURL(url).catch((error) => {
      if (request === entry.loadRequest && entry.tab.loading && entry.tab.url === url && this.tabs.has(tabId) && !entry.view.webContents.isDestroyed()) {
        entry.tab.loading = false;
        entry.tab.error = formatSafeError(error);
        this.emit();
      }
    });
    this.applyBounds();
    this.emit();
    return this.getState();
  }

  goBack(tabId: string): BrowserState {
    const entry = this.requireTab(tabId);
    if (entry.view.webContents.navigationHistory.canGoBack()) {
      entry.navGeneration++;
      entry.loadRequest++;
      entry.view.webContents.navigationHistory.goBack();
    }
    return this.getState();
  }

  goForward(tabId: string): BrowserState {
    const entry = this.requireTab(tabId);
    if (entry.view.webContents.navigationHistory.canGoForward()) {
      entry.navGeneration++;
      entry.loadRequest++;
      entry.view.webContents.navigationHistory.goForward();
    }
    return this.getState();
  }

  reload(tabId: string): BrowserState {
    const entry = this.requireTab(tabId);
    entry.navGeneration++;
    entry.loadRequest++;
    entry.view.webContents.reload();
    return this.getState();
  }

  stop(tabId: string): BrowserState {
    this.requireTab(tabId).view.webContents.stop();
    return this.getState();
  }

  async capturePage(
    tabId: string,
    maxChars?: number,
    options?: BrowserCaptureOptions
  ): Promise<BrowserCapture> {
    const fullPage = options?.fullPage === true;
    const limit = fullPage
      ? validateFullCaptureLength(maxChars)
      : validateCaptureLength(maxChars);
    const entry = this.requireTab(tabId);
    if (this.activeTabId !== tabId || entry.view.webContents.isDestroyed()) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '只能读取当前激活且仍存在的阅读空间标签。');
    }
    const contents = entry.view.webContents;
    const generation = entry.navGeneration;
    if (entry.tab.loading || contents.isLoadingMainFrame() || entry.tab.error)
      throw new AppError(ERROR_CODES.INVALID_INPUT, '请等待网页加载完成后再摘录。');
    const url = validateBrowserUrl(contents.getURL());
    if (url !== entry.tab.url)
      throw new AppError(ERROR_CODES.INVALID_INPUT, '网页地址已变化，请重新摘录。');
    const script = fullPage ? FULL_PAGE_CAPTURE_SCRIPT : PAGE_CAPTURE_SCRIPT;
    const raw = (await entry.view.webContents.executeJavaScript(script + '(' + limit + ')', true)) as {
      title?: unknown;
      text?: unknown;
      truncated?: unknown;
    };
    // Recheck after yielding to the renderer: the tab may have changed or navigated.
    if (this.activeTabId !== tabId || this.tabs.get(tabId) !== entry || entry.view.webContents.isDestroyed()) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '网页标签已切换或关闭，未读取正文。');
    }
    const committedUrl = validateBrowserUrl(entry.view.webContents.getURL());
    if (generation !== entry.navGeneration || url !== committedUrl || url !== entry.tab.url || entry.tab.loading ||
        contents.isLoadingMainFrame() || entry.tab.error)
      throw new AppError(ERROR_CODES.INVALID_INPUT, '网页已跳转，请重新摘录。');
    return sanitizeBrowserCapture({ ...raw, url: committedUrl }, limit, { fullPage });
  }

  setBounds(bounds: BrowserBounds | null): void {
    this.bounds = bounds && bounds.visible ? { ...bounds } : null;
    if (bounds?.visible) this.windowVisible = true;
    this.applyBounds();
  }

  setWindowVisible(visible: boolean): void {
    this.windowVisible = visible;
    this.applyBounds();
  }

  getState(): BrowserState {
    return {
      tabs: [...this.tabs.values()].map(({ tab }) => ({ ...tab })),
      activeTabId: this.activeTabId
    };
  }

  destroyAll(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const id of [...this.tabs.keys()]) {
      const entry = this.tabs.get(id);
      if (!entry) continue;
      const win = this.getMainWindow();
      if (win && !win.isDestroyed()) {
        try {
          win.contentView.removeChildView(entry.view);
        } catch {
          // The window may already have detached its children during close.
        }
      }
      if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
    }
    this.tabs.clear();
    this.activeTabId = null;
    this.bounds = null;
  }

  private requireTab(tabId: string): TabEntry {
    this.assertAlive();
    if (typeof tabId !== 'string' || !/^[a-f\d-]{36}$/i.test(tabId)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '无效的阅读空间标签 ID。');
    }
    const entry = this.tabs.get(tabId);
    if (!entry) throw new AppError(ERROR_CODES.NOT_FOUND, '阅读空间标签不存在或已关闭。');
    return entry;
  }

  private assertAlive(): void {
    if (this.destroyed) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '阅读空间已关闭。');
    }
  }

  private attachGuards(entry: TabEntry): void {
    const contents: WebContents = entry.view.webContents;
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt ||
          !['j', 'k'].includes(input.key.toLowerCase()) || entry.tab.id !== this.activeTabId) return;
      event.preventDefault();
      const win = this.getMainWindow();
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.focus();
        win.webContents.send(IPC_CHANNELS.REVIEW_CHAT_OPEN, input.key.toLowerCase() === 'k' ? 'search' : 'chat');
      }
    });
    contents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
      if (!isMainFrame) return;
      entry.navGeneration++;
      if (!_inPlace) {
        entry.tab.loading = true;
        this.emit();
      }
    });
    contents.on('will-navigate', (event, target) => {
      let valid = true;
      try {
        validateBrowserUrl(target);
      } catch {
        valid = false;
      }
      if (!valid) {
        event.preventDefault();
        entry.tab.error = '已拦截不安全的非 HTTP(S) 跳转。';
        this.emit();
      } else {
        entry.navGeneration++;
        entry.loadRequest++;
        entry.tab.url = target;
      }
    });
    // Also guards main/sub-frame redirects, including non-HTTP custom-scheme targets.
    contents.on('will-redirect', (event, target, _isInPlace, isMainFrame) => {
      if (!isMainFrame) return;
      let nextUrl: string;
      try {
        nextUrl = validateBrowserUrl(target);
      } catch {
        event.preventDefault();
        entry.tab.error = '已拦截不安全的非 HTTP(S) 重定向。';
        this.emit();
        return;
      }
      entry.navGeneration++;
      entry.tab.url = nextUrl;
    });
    contents.setWindowOpenHandler(({ url }) => {
      try {
        this.openUrl(url, { newTab: true });
      } catch (error) {
        entry.tab.error = formatSafeError(error);
        this.emit();
      }
      return { action: 'deny' };
    });
    contents.on('page-title-updated', (event, title) => {
      event.preventDefault();
      entry.tab.title = scrubSensitiveText(title || entry.tab.url);
      this.emit();
    });
    contents.on('did-start-loading', () => {
      entry.tab.loading = true;
      entry.tab.error = null;
      this.emit();
    });
    contents.on('did-stop-loading', () => {
      entry.tab.loading = false;
      this.updateHistory(entry);
      this.emit();
    });
    contents.on('did-navigate', (_event, url) => {
      entry.navGeneration++;
      entry.tab.url = url;
      this.updateHistory(entry);
      this.emit();
    });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return;
      entry.navGeneration++;
      entry.tab.url = url;
      this.updateHistory(entry);
      this.emit();
    });
    contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || url !== entry.tab.url) return; // Aborted by a newer navigation or Stop.
      entry.tab.error = description;
      entry.tab.loading = false;
      entry.navGeneration++;
      entry.tab.url = url;
      this.emit();
    });
    contents.on('destroyed', () => {
      this.tabs.delete(entry.tab.id);
      if (this.activeTabId === entry.tab.id) {
        this.activeTabId = this.tabs.keys().next().value ?? null;
      }
      this.applyBounds();
      this.emit();
    });
  }

  private updateHistory(entry: TabEntry): void {
    const history = entry.view.webContents.navigationHistory;
    entry.tab.canGoBack = history.canGoBack();
    entry.tab.canGoForward = history.canGoForward();
  }

  private applyBounds(): void {
    for (const entry of this.tabs.values()) {
      try {
        entry.view.setVisible(false);
      } catch {
        // A renderer can be gone while window close is in progress.
      }
    }
    const win = this.getMainWindow();
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
    if (!win || win.isDestroyed() || !active || !this.bounds || !this.windowVisible) return;
    const { x, y, width, height } = this.bounds;
    active.view.setBounds({ x, y, width, height });
    try {
      if (!win.contentView.children.includes(active.view)) {
        win.contentView.addChildView(active.view);
      }
      active.view.setVisible(true);
    } catch {
      // Closing the native window is allowed to race this asynchronous bounds update.
    }
  }

  private emit(): void {
    const win = this.getMainWindow();
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.BROWSER_STATE_CHANGED, this.getState());
    }
  }
}
