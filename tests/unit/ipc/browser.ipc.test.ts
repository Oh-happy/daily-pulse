import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import type { IpcResult } from '@shared/types';
import { registerIpcHandlers, unregisterIpcHandlers, type IpcDependencies } from '@main/ipc';
import { InAppBrowserManager } from '@main/browser';
import { BROWSER_PARTITION } from '@main/browser/url-safety';

const mocks = vi.hoisted(() => {
  type Handler = (event: unknown, ...args: unknown[]) => Promise<IpcResult<unknown>>;
  const handlers = new Map<string, Handler>();
  const views: Array<Record<string, unknown>> = [];
  const cache = { clearCache: vi.fn(), clearStorageData: vi.fn() };
  return { handlers, views, cache, fromPartition: vi.fn(() => cache) };
});

vi.mock('electron', () => {
  class MockContents {
    handlers = new Map<string, (...args: any[]) => void>();
    windowHandler?: (details: { url: string }) => { action: string };
    destroyed = false;
    url = '';
    title = '';
    loadURL = vi.fn(async (url: string) => {
      if (this.destroyed) throw new Error('destroyed');
      this.url = url;
      this.handlers.get('did-navigate')?.({}, url);
      this.handlers.get('did-stop-loading')?.();
    });
    navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() };
    on(event: string, handler: (...args: any[]) => void) { this.handlers.set(event, handler); return this; }
    setWindowOpenHandler(handler: (details: { url: string }) => { action: string }) { this.windowHandler = handler; }
    isDestroyed() { return this.destroyed; }
    close() { if (!this.destroyed) { this.destroyed = true; this.handlers.get('destroyed')?.(); } }
    reload = vi.fn();
    stop = vi.fn();
    isLoadingMainFrame() { return false; }
    getURL() { return this.url; }
    executeJavaScript = vi.fn(async () => ({ title: 'Example', text: '  first\n second token=example-value  ' }));
  }
  class MockView {
    webContents = new MockContents();
    visible = false;
    constructor(public options: Record<string, unknown>) { mocks.views.push(this as unknown as Record<string, unknown>); }
    setVisible = vi.fn((value: boolean) => { this.visible = value; });
    setBounds = vi.fn();
  }
  return {
    session: { fromPartition: mocks.fromPartition },
    WebContentsView: MockView,
    BrowserWindow: class { static getAllWindows() { return []; } },
    ipcMain: {
      removeHandler: (channel: string) => mocks.handlers.delete(channel),
      handle: (channel: string, handler: any) => mocks.handlers.set(channel, handler)
    }
  };
});

function windowStub() {
  const children: unknown[] = [];
  return {
    contentView: {
      children,
      addChildView: vi.fn((view: unknown) => children.push(view)),
      removeChildView: vi.fn((view: unknown) => {
        const index = children.indexOf(view);
        if (index >= 0) children.splice(index, 1);
      })
    },
    webContents: { focus: vi.fn(), send: vi.fn(), isDestroyed: () => false },
    isDestroyed: () => false
  };
}

async function call<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
  const handler = mocks.handlers.get(channel);
  if (!handler) throw new Error(`missing handler ${channel}`);
  return (await handler({}, ...args)) as IpcResult<T>;
}

function dependencies(manager: InAppBrowserManager): IpcDependencies {
  return { getBrowserManager: () => manager } as IpcDependencies;
}

afterEach(() => {
  unregisterIpcHandlers();
  mocks.handlers.clear();
  mocks.views.length = 0;
});

describe('browser IPC and native view security', () => {
  it('registers browser handlers before the window manager becomes available', async () => {
    let manager: InAppBrowserManager | undefined;
    const getBrowserManager = vi.fn(() => manager);
    registerIpcHandlers({ getBrowserManager } as unknown as IpcDependencies);
    expect(getBrowserManager).not.toHaveBeenCalled();
    const requests = Object.values(IPC_CHANNELS).filter(
      (key) => key.startsWith('browser:') && key !== IPC_CHANNELS.BROWSER_STATE_CHANGED
    );
    expect([...mocks.handlers.keys()].filter((key) => key.startsWith('browser:')).sort())
      .toEqual(requests.sort());

    manager = new InAppBrowserManager(() => null);
    expect(await call('browser:getState')).toEqual({ ok: true, data: manager.getState() });
  });

  it('registers all channels, validates arguments, and blocks non-HTTP navigation', async () => {
    const manager = new InAppBrowserManager(() => null);
    registerIpcHandlers(dependencies(manager));
    expect([...mocks.handlers.keys()].filter((key) => key.startsWith('browser:'))).toHaveLength(13);
    expect((await call('browser:clearCache')).ok).toBe(true);
    expect(mocks.fromPartition).toHaveBeenCalledWith(BROWSER_PARTITION);
    expect(mocks.cache.clearCache).toHaveBeenCalledOnce();
    expect(mocks.cache.clearStorageData.mock.calls).toEqual([[{ storages: ['cachestorage'] }]]);
    for (const [channel, args] of [
      ['browser:openUrl', ['javascript:alert(1)']],
      ['browser:openUrl', ['file:///etc/passwd']],
      ['browser:openUrl', ['https://example.org', { newTab: 'yes' }]],
      ['browser:navigate', ['not-an-id', 'https://example.org']],
      ['browser:setBounds', [{ x: 0, y: 0, width: -1, height: 200, visible: true }]],
      ['browser:setBounds', [{ x: 0, y: 0, width: 100, height: 200, visible: true, extra: true }]],
      ['browser:capturePage', ['not-an-id']],
      ['browser:capturePage', ['00000000-0000-4000-8000-000000000000', 12001]]
    ] as const) {
      expect(await call(channel, ...args)).toMatchObject({ ok: false });
    }
    expect(mocks.views).toHaveLength(0);
    const opened = await call('browser:openUrl', 'obsidian://open');
    expect(opened.ok).toBe(false);
    expect(mocks.views).toHaveLength(0);
    const valid = await call<{ tabs: Array<{ id: string }> }>('browser:openUrl', 'https://example.org');
    expect(valid.ok).toBe(true);
    expect(mocks.views[0].options).toMatchObject({
      webPreferences: {
        partition: BROWSER_PARTITION, sandbox: true, nodeIntegration: false, contextIsolation: true
      }
    });
    expect((mocks.views[0].options as any).webPreferences.preload).toBeUndefined();
    manager.destroyAll();
  });

  it('limits eight tabs and safely routes window.open and non-HTTP redirects', async () => {
    const manager = new InAppBrowserManager(() => null);
    registerIpcHandlers(dependencies(manager));
    for (let index = 0; index < 8; index++) {
      expect((await call('browser:openUrl', `https://example.org/${index}`, { newTab: true })).ok).toBe(true);
    }
    expect((await call('browser:openUrl', 'https://example.org/nine', { newTab: true })).ok).toBe(false);
    expect(mocks.views).toHaveLength(8);
    const contents = mocks.views[0].webContents as any;
    expect(contents.windowHandler({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' });
    expect(contents.windowHandler({ url: 'https://example.org/popup' })).toEqual({ action: 'deny' });
    expect(mocks.views).toHaveLength(8);
    const navigation = { prevented: false, preventDefault() { this.prevented = true; } };
    contents.handlers.get('will-navigate')(navigation, 'file:///private');
    expect(navigation.prevented).toBe(true);
    contents.handlers.get('will-redirect')(navigation, 'obsidian://private', false, true);
    expect(navigation.prevented).toBe(true);
    manager.destroyAll();
  });

  it('rejects loading, same-URL reloads and changed URLs during capture', async () => {
    const manager = new InAppBrowserManager(() => null);
    const id = manager.openUrl('https://example.org').activeTabId!;
    const c = mocks.views[0].webContents as any;
    c.handlers.get('did-start-loading')();
    await expect(manager.capturePage(id)).rejects.toThrow();
    c.handlers.get('did-stop-loading')();
    const pending = manager.capturePage(id);
    c.handlers.get('did-start-navigation')({}, c.url, false, true);
    await expect(pending).rejects.toThrow();
    const changed = manager.capturePage(id);
    c.url += 'new';
    await expect(changed).rejects.toThrow();
  });

  it('ignores stale failures and forwards both shortcuts', async () => {
    const win = windowStub();
    const manager = new InAppBrowserManager(() => win as any);
    const id = manager.openUrl('https://example.org').activeTabId!;
    const c = mocks.views[0].webContents as any;
    c.loadURL.mockRejectedValueOnce(new Error('stale'));
    manager.navigate(id, 'https://example.org/old');
    manager.navigate(id, 'https://example.org/new');
    await Promise.resolve();
    expect(manager.getState().tabs[0].error).toBeNull();
    for (const key of ['j', 'k']) {
      c.handlers.get('before-input-event')({ preventDefault: vi.fn() }, { type: 'keyDown', meta: true, key });
      expect(win.webContents.send).toHaveBeenCalledWith(IPC_CHANNELS.REVIEW_CHAT_OPEN, key === 'j' ? 'chat' : 'search');
    }
  });

  it('captures only the active live HTTP(S) tab and cleans up all views', async () => {
    const win = windowStub();
    const manager = new InAppBrowserManager(() => win as any);
    registerIpcHandlers(dependencies(manager));
    const first = await call<{ activeTabId: string }>('browser:openUrl', 'https://example.org/first');
    const second = await call<{ activeTabId: string }>('browser:openUrl', 'https://example.org/second', { newTab: true });
    if (!first.ok || !second.ok) throw new Error(`fixture failed: ${JSON.stringify({ first, second })}`);
    expect(second.data.activeTabId).toMatch(/^[a-f\d-]{36}$/i);
    const inactive = await call('browser:capturePage', first.data.activeTabId);
    expect(inactive.ok).toBe(false);
    const captured = await call<{ title: string; excerpt: string; url: string }>('browser:capturePage', second.data.activeTabId, 200);
    if (!captured.ok) throw new Error(`capture failed: ${JSON.stringify(captured)}`);
    expect(captured.data).toMatchObject({ title: 'Example', excerpt: 'first second token=[REDACTED]', url: 'https://example.org/second' });    expect(await call('browser:setBounds', { x: 20, y: 30, width: 700, height: 500, visible: true })).toMatchObject({ ok: true });
    expect(win.contentView.children).toHaveLength(1);
    await call('browser:closeTab', second.data.activeTabId);
    expect((mocks.views[1].webContents as any).destroyed).toBe(true);
    expect((mocks.views[0] as any).visible).toBe(true);
    manager.destroyAll();
    expect(mocks.views.every((view) => (view.webContents as any).destroyed)).toBe(true);
    expect(win.contentView.children).toHaveLength(0);
    expect((await call('browser:openUrl', 'https://example.org/after-close')).ok).toBe(false);
    manager.destroyAll(); // Idempotent shutdown.
  });
});
