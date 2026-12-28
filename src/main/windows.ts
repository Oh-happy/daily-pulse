import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, screen, session, shell } from 'electron';

let cspInstalled = false;

export function getRendererIndexPath(): string {
  return path.resolve(__dirname, '../renderer/index.html');
}

export function buildContentSecurityPolicy(devServerUrl?: string): string {
  if (devServerUrl) {
    const connectSources = new Set([
      "'self'",
      'ws:',
      'wss:',
      'http://localhost:*',
      'http://127.0.0.1:*'
    ]);
    try {
      const parsed = new URL(devServerUrl);
      connectSources.add(parsed.origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
        connectSources.add(`${wsProtocol}//${parsed.host}`);
      }
    } catch {
      // Ignore malformed dev server URL.
    }

    return [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      `connect-src ${Array.from(connectSources).join(' ')}`,
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'"
    ].join('; ');
  }

  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'"
  ].join('; ');
}

export function installContentSecurityPolicy(devServerUrl?: string): void {
  if (cspInstalled) {
    return;
  }

  const effectiveDevUrl =
    devServerUrl ?? (!app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined);
  const csp = buildContentSecurityPolicy(effectiveDevUrl);

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders: Record<string, string | string[]> = {};
    for (const [headerName, headerValue] of Object.entries(details.responseHeaders ?? {})) {
      if (headerName.toLowerCase() === 'content-security-policy') {
        continue;
      }
      responseHeaders[headerName] = headerValue;
    }
    responseHeaders['Content-Security-Policy'] = [csp];
    callback({ responseHeaders });
  });

  cspInstalled = true;
}

export function isAllowedNavigationUrl(
  targetUrl: string,
  options?: { devServerUrl?: string; rendererIndexPath?: string }
): boolean {
  let parsedTarget: URL;
  try {
    parsedTarget = new URL(targetUrl);
  } catch {
    return false;
  }

  const devServerUrl =
    options && 'devServerUrl' in options
      ? options.devServerUrl
      : !app.isPackaged
        ? process.env['ELECTRON_RENDERER_URL']
        : undefined;

  if (devServerUrl) {
    try {
      const parsedDev = new URL(devServerUrl);
      if (
        (parsedDev.protocol === 'http:' || parsedDev.protocol === 'https:') &&
        parsedTarget.origin === parsedDev.origin
      ) {
        return true;
      }
    } catch {
      // Ignore malformed dev server URL.
    }
  }

  if (parsedTarget.protocol !== 'file:') {
    return false;
  }

  const rendererPath = path.resolve(options?.rendererIndexPath ?? getRendererIndexPath());
  const allowedFileUrl = pathToFileURL(rendererPath);
  if (parsedTarget.host !== allowedFileUrl.host) {
    return false;
  }

  try {
    const targetPathname = decodeURIComponent(parsedTarget.pathname);
    const allowedPathname = decodeURIComponent(allowedFileUrl.pathname);
    if (process.platform === 'win32') {
      return targetPathname.toLowerCase() === allowedPathname.toLowerCase();
    }
    return targetPathname === allowedPathname;
  } catch {
    return false;
  }
}

export function createMainWindow(options?: { showOnReady?: boolean }): BrowserWindow {
  const showOnReady = options?.showOnReady ?? true;
  const devServerUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined;
  installContentSecurityPolicy(devServerUrl);

  const win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: 'DailyPulse',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  if (showOnReady) {
    win.once('ready-to-show', () => {
      win.show();
    });
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedNavigationUrl(targetUrl)) {
      event.preventDefault();
    }
  });

  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(getRendererIndexPath());
  }

  return win;
}

const QUICK_NOTE_WIDTH = 480;
// Keep the caption, capture controls and default save actions visible in the quick window.
const QUICK_NOTE_HEIGHT = 440;

export function positionQuickNoteWindow(win: BrowserWindow): void {
  const cursorPoint = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursorPoint);
  const { x, y, width, height } = display.workArea;

  const targetX = Math.round(x + (width - QUICK_NOTE_WIDTH) / 2);
  const targetY = Math.round(y + Math.max(48, Math.min(height * 0.18, height - QUICK_NOTE_HEIGHT)));
  const clampedX = Math.max(x, Math.min(targetX, x + width - QUICK_NOTE_WIDTH));
  const clampedY = Math.max(y, Math.min(targetY, y + height - QUICK_NOTE_HEIGHT));

  win.setPosition(clampedX, clampedY, false);
}

export function createQuickNoteWindow(): BrowserWindow {
  const devServerUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined;
  installContentSecurityPolicy(devServerUrl);

  const win = new BrowserWindow({
    width: QUICK_NOTE_WIDTH,
    height: QUICK_NOTE_HEIGHT,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    show: false,
    title: 'DailyPulse 随手记',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedNavigationUrl(targetUrl)) {
      event.preventDefault();
    }
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape' && win.webContents.isLoadingMainFrame()) {
      event.preventDefault();
      win.hide();
    }
  });

  if (devServerUrl) {
    const normalizedBase = devServerUrl.endsWith('/') ? devServerUrl.slice(0, -1) : devServerUrl;
    void win.loadURL(`${normalizedBase}#/quick-note`);
  } else {
    void win.loadFile(getRendererIndexPath(), { hash: '/quick-note' });
  }

  positionQuickNoteWindow(win);
  if (process.platform === 'darwin' && typeof win.setVisibleOnAllWorkspaces === 'function') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  return win;
}
