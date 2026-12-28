import { clearBrowserCache } from '../browser/cache';
import { BROWSER_PARTITION } from '../browser/url-safety';
import { dialog, session } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import type {
  BrowserBounds,
  BrowserCapture,
  BrowserCaptureOptions,
  BrowserState,
  BrowserTab
} from '@shared/types';
import { readLocalDocument, SUPPORTED_IMPORT_EXTENSIONS } from '../browser/document-reader';
import { trackRegisteredChannel, wrapIpc } from './index';

export type BrowserOpenOptions = { newTab?: boolean };

/**
 * Small delegating wrapper: the native WebContentsView manager is created/destroyed
 * with each main window, while IPC handlers live for the whole application lifetime.
 */
export interface BrowserManagerDelegate {
  openUrl: (url: string, options?: BrowserOpenOptions) => BrowserState;
  activateTab: (tabId: string) => BrowserState;
  closeTab: (tabId: string) => BrowserState;
  navigate: (tabId: string, url: string) => BrowserState;
  goBack: (tabId: string) => BrowserState;
  goForward: (tabId: string) => BrowserState;
  reload: (tabId: string) => BrowserState;
  stop: (tabId: string) => BrowserState;
  capturePage: (tabId: string, maxChars?: number, options?: BrowserCaptureOptions) => Promise<BrowserCapture>;
  setBounds: (bounds: BrowserBounds | null) => void;
  getState: () => BrowserState;
  destroyAll: () => void;
}

function invalid(message: string): never {
  throw new Error(message);
}

export function validateBrowserTabId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f\d-]{36}$/i.test(value)) {
    invalid('Invalid browser tab id.');
  }
  return value;
}

export function validateBrowserBounds(value: unknown): BrowserBounds {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalid('Browser bounds must be an object.');
  }
  const source = value as Record<string, unknown>;
  const keys = ['x', 'y', 'width', 'height', 'visible'];
  if (Object.keys(source).some((key) => !keys.includes(key)) || typeof source.visible !== 'boolean') {
    invalid('Browser bounds contain unsupported fields.');
  }
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    const number = source[key];
    if (
      typeof number !== 'number' ||
      !Number.isSafeInteger(number) ||
      (key === 'x' || key === 'y' ? number < 0 : number <= 0) ||
      number > 100_000
    ) {
      invalid('Browser bounds must contain valid screen coordinates.');
    }
  }
  return {
    x: source.x as number,
    y: source.y as number,
    width: source.width as number,
    height: source.height as number,
    visible: source.visible
  };
}

export function registerBrowserIpcHandlers(getManager: () => BrowserManagerDelegate | undefined): void {
  const manager = (): BrowserManagerDelegate => {
    const current = getManager();
    if (!current) invalid('The in-app browser is unavailable while the window is closed.');
    return current;
  };
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.BROWSER_CLEAR_CACHE), () =>
    clearBrowserCache(session.fromPartition(BROWSER_PARTITION))
  );
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.BROWSER_GET_STATE), () => manager().getState());
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.BROWSER_OPEN_URL),
    (_event, url: string, options?: BrowserOpenOptions) => {
      if (
        options !== undefined &&
        (!options || typeof options !== 'object' || Array.isArray(options) ||
          Object.keys(options).some((key) => key !== 'newTab') || typeof options.newTab !== 'boolean')
      ) {
        invalid('Invalid new-tab option.');
      }
      return manager().openUrl(url, options);
    }
  );
  for (const [channel, action] of [
    [IPC_CHANNELS.BROWSER_ACTIVATE_TAB, 'activateTab'],
    [IPC_CHANNELS.BROWSER_CLOSE_TAB, 'closeTab'],
    [IPC_CHANNELS.BROWSER_GO_BACK, 'goBack'],
    [IPC_CHANNELS.BROWSER_GO_FORWARD, 'goForward'],
    [IPC_CHANNELS.BROWSER_RELOAD, 'reload'],
    [IPC_CHANNELS.BROWSER_STOP, 'stop']
  ] as const) {
    wrapIpc(trackRegisteredChannel(channel), (_event, tabId: string) =>
      manager()[action](validateBrowserTabId(tabId))
    );
  }
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.BROWSER_NAVIGATE), (_event, tabId: string, url: string) =>
    manager().navigate(validateBrowserTabId(tabId), url)
  );
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.BROWSER_CAPTURE_PAGE),
    (_event, tabId: string, maxChars?: number, options?: BrowserCaptureOptions) => {
      if (
        options !== undefined &&
        (!options ||
          typeof options !== 'object' ||
          Array.isArray(options) ||
          Object.keys(options).some((key) => key !== 'fullPage') ||
          (options.fullPage !== undefined && typeof options.fullPage !== 'boolean'))
      ) {
        invalid('Invalid capture options.');
      }
      return manager().capturePage(validateBrowserTabId(tabId), maxChars, options);
    }
  );
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.BROWSER_IMPORT_DOCUMENT), async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择要导入的文档（支持 Markdown / PDF / Word / TXT / HTML）',
      properties: ['openFile'],
      filters: [
        { name: '文档文件', extensions: [...SUPPORTED_IMPORT_EXTENSIONS] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return null;
    }
    return readLocalDocument(picked.filePaths[0]);
  });
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.BROWSER_SET_BOUNDS), (_event, bounds: unknown) => {
    manager().setBounds(validateBrowserBounds(bounds));
  });
}

// Kept for focused tests which need to exercise view teardown independently.
export type { BrowserTab };
