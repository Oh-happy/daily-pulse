import { VaultGitSyncService } from '@main/markdown/git-sync';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS, DEFAULT_APP_TRACKER_CONFIG } from '@shared/constants/defaults';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  AppError,
  ERROR_CODES,
  type IpcResult,
  type MarkdownFileChangedEvent,
  type NotesChangedEvent
} from '@shared/types';
import { sanitizeWindowTitle } from '@main/collectors/app-tracker/sanitizer';
import type { AppTrackerService } from '@main/collectors/app-tracker';

type IpcHandlerFn = (event: unknown, ...args: unknown[]) => Promise<IpcResult<unknown>>;

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, IpcHandlerFn>();
  const state = {
    userDataPath: '',
    isPackaged: true
  };
  return {
    handlers,
    state,
    shellOpenPath: vi.fn(async () => ''),
    shellOpenExternal: vi.fn(async () => undefined),
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })),
    onHeadersReceived: vi.fn(),
    getAllWindows: vi.fn(() => [] as unknown[])
  };
});

vi.mock('electron', () => ({
  app: {
    getName: () => 'DailyPulse',
    getVersion: () => '0.1.0',
    getPath: () => electronMock.state.userDataPath,
    get isPackaged() {
      return electronMock.state.isPackaged;
    }
  },
  dialog: {
    showOpenDialog: electronMock.showOpenDialog
  },
  shell: {
    openPath: electronMock.shellOpenPath,
    openExternal: electronMock.shellOpenExternal
  },
  ipcMain: {
    removeHandler: (channel: string) => {
      electronMock.handlers.delete(channel);
    },
    handle: (channel: string, handler: IpcHandlerFn) => {
      electronMock.handlers.set(channel, handler);
    }
  },
  session: {
    defaultSession: {
      webRequest: {
        onHeadersReceived: electronMock.onHeadersReceived
      }
    }
  },
  BrowserWindow: class MockBrowserWindow {
    static getAllWindows() {
      return electronMock.getAllWindows();
    }
  }
}));

import {
  type IpcDependencies,
  registerIpcHandlers,
  sanitizeJsonValue,
  sanitizeSensitiveText,
  toIpcError,
  unregisterIpcHandlers
} from '@main/ipc';
import { resolveAllowedOpenPath } from '@main/ipc/system.ipc';
import { DualZoneIntegrityError, VaultError, VaultManager, VaultWatcher } from '@main/markdown';
import {
  DailyPulseDatabase,
  NotesRepository,
  SecretStore,
  SecretStoreError,
  SettingsRepository
} from '@main/storage';
import { buildContentSecurityPolicy, isAllowedNavigationUrl } from '@main/windows';

const tempDirs: string[] = [];

function createTempDir(prefix = 'daily-pulse-ipc-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function invokeHandler<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
  const handler = electronMock.handlers.get(channel);
  if (!handler) {
    throw new Error(`No IPC handler registered for channel: ${channel}`);
  }
  return (await handler({}, ...args)) as IpcResult<T>;
}

beforeEach(() => {
  electronMock.state.userDataPath = createTempDir('daily-pulse-userdata-');
  electronMock.state.isPackaged = true;
  electronMock.shellOpenPath.mockClear();
  electronMock.shellOpenExternal.mockClear();
  electronMock.onHeadersReceived.mockClear();
  electronMock.getAllWindows.mockReset();
  electronMock.getAllWindows.mockReturnValue([]);
});

afterEach(() => {
  unregisterIpcHandlers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('IPC Security, Error Normalization, CSP, and Navigation', () => {
  it('sanitizes sensitive credentials and preserves valid AppError/Error codes in toIpcError', () => {
    const sanitized = sanitizeSensitiveText(
      'Authorization: Bearer my-jwt-token-123 token=abc123 api_key="k987" api-key:xyz789 password=secretpass sk-1234567890abcdef ghp-1234567890abcdef xoxb-1234567890abcdef'
    );
    expect(sanitized).not.toContain('my-jwt-token-123');
    expect(sanitized).not.toContain('abc123');
    expect(sanitized).not.toContain('k987');
    expect(sanitized).not.toContain('xyz789');
    expect(sanitized).not.toContain('secretpass');
    expect(sanitized).not.toContain('1234567890abcdef');
    expect(sanitized).toContain('[REDACTED]');

    expect(
      toIpcError(new AppError(ERROR_CODES.INVALID_INPUT, 'bad token=supersecret', { field: 'x' }))
    ).toEqual({
      code: ERROR_CODES.INVALID_INPUT,
      message: 'bad token=[REDACTED]',
      details: { field: 'x' }
    });

    expect(
      toIpcError(new VaultError(ERROR_CODES.VAULT_PATH_TRAVERSAL, 'blocked', { path: '../a' }))
    ).toEqual({
      code: ERROR_CODES.VAULT_PATH_TRAVERSAL,
      message: 'blocked',
      details: { path: '../a' }
    });

    expect(
      toIpcError(new SecretStoreError(ERROR_CODES.SAFE_STORAGE_UNAVAILABLE, 'locked'))
    ).toEqual({
      code: ERROR_CODES.SAFE_STORAGE_UNAVAILABLE,
      message: 'locked',
      details: undefined
    });

    const integrityErr = new DualZoneIntegrityError('UNMATCHED_START', 'broken markers');
    integrityErr.backupPath = '/vault/.dailypulse-backups/file.bak.md';
    expect(toIpcError(integrityErr)).toEqual({
      code: ERROR_CODES.DUAL_ZONE_INTEGRITY_ERROR,
      message: 'broken markers',
      details: {
        reason: 'UNMATCHED_START',
        backupPath: '/vault/.dailypulse-backups/file.bak.md'
      }
    });

    const plainWithKnownCode = Object.assign(new Error('invalid input'), {
      code: ERROR_CODES.INVALID_INPUT
    });
    expect(toIpcError(plainWithKnownCode)).toEqual({
      code: ERROR_CODES.INVALID_INPUT,
      message: 'invalid input',
      details: undefined
    });

    const plainWithUnknownCode = Object.assign(new Error('fs error'), { code: 'ENOENT' });
    expect(toIpcError(plainWithUnknownCode)).toEqual({
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'fs error',
      details: undefined
    });
  });

  it('redacts extended auth headers, token prefixes, sensitive JSON keys, and circular references', () => {
    const text = [
      'Authorization: Basic dXNlcjpwYXNz',
      'Authorization: Token tok_abc123456',
      'ghp_1234567890abcdef',
      'gho_1234567890abcdef',
      'ghu_1234567890abcdef',
      'ghs_1234567890abcdef',
      'github_pat_1234567890abcdef',
      'secret_1234567890abcdef',
      'ntn_1234567890abcdef',
      'xoxb-1234567890abcdef',
      'xoxp_1234567890abcdef',
      'sk_1234567890abcdef',
      'meta=secret_key'
    ].join(' ');
    const sanitized = sanitizeSensitiveText(text);
    for (const leaked of ['dXNlcjpwYXNz', 'tok_abc123456', '1234567890abcdef']) {
      expect(sanitized).not.toContain(leaked);
    }
    expect(sanitized).toContain('Authorization: Basic [REDACTED]');
    expect(sanitized).toContain('Authorization: Token [REDACTED]');
    expect(sanitized).toContain('ghp_[REDACTED]');
    expect(sanitized).toContain('github_pat_[REDACTED]');
    expect(sanitized).toContain('secret_[REDACTED]');
    expect(sanitized).toContain('ntn_[REDACTED]');
    expect(sanitized).toContain('xoxb-[REDACTED]');
    expect(sanitized).toContain('xoxp_[REDACTED]');
    expect(sanitized).toContain('sk_[REDACTED]');
    expect(sanitized).toContain('meta=secret_key');

    const shared = { note: 'ok' };
    const payload: Record<string, unknown> = {
      token: 'raw-token',
      secret: { nested: 'raw' },
      password: 'pw',
      passwd: 'pw2',
      apiKey: 'ak1',
      api_key: 'ak2',
      authorization: 'Basic xyz',
      cookie: 'session=abc',
      credential: 'cred',
      sharedA: shared,
      sharedB: shared,
      message: 'Bearer bearer-secret-123'
    };
    payload.self = payload;

    const clean = sanitizeJsonValue(payload);
    expect(clean).toEqual({
      token: '[REDACTED]',
      secret: '[REDACTED]',
      password: '[REDACTED]',
      passwd: '[REDACTED]',
      apiKey: '[REDACTED]',
      api_key: '[REDACTED]',
      authorization: '[REDACTED]',
      cookie: '[REDACTED]',
      credential: '[REDACTED]',
      sharedA: { note: 'ok' },
      sharedB: { note: 'ok' },
      message: 'Bearer [REDACTED]',
      self: '[Circular]'
    });

    const ipcErr = toIpcError(new AppError(ERROR_CODES.INVALID_INPUT, 'failed', payload));
    expect(ipcErr.details).toEqual(clean);
  });

  it('builds strict production CSP and HMR-compatible development CSP', () => {
    const prodCsp = buildContentSecurityPolicy(undefined);
    expect(prodCsp).toContain("script-src 'self'");
    expect(prodCsp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(prodCsp).toContain("connect-src 'self'");

    const devCsp = buildContentSecurityPolicy('http://localhost:5173');
    expect(devCsp).toContain("script-src 'self' 'unsafe-inline'");
    expect(devCsp).toContain('ws:');
    expect(devCsp).toContain('http://localhost:*');
    expect(devCsp).toContain('ws://localhost:5173');
  });

  it('restricts will-navigate URLs strictly to renderer/index.html or dev origin', () => {
    const fakeIndexPath = path.join(createTempDir(), 'out', 'renderer', 'index.html');
    const fileUrl = pathToFileURL(fakeIndexPath).toString();

    expect(
      isAllowedNavigationUrl(fileUrl, { devServerUrl: undefined, rendererIndexPath: fakeIndexPath })
    ).toBe(true);
    expect(
      isAllowedNavigationUrl(`${fileUrl}#/quick-note`, {
        devServerUrl: undefined,
        rendererIndexPath: fakeIndexPath
      })
    ).toBe(true);
    expect(
      isAllowedNavigationUrl(`${fileUrl}?mode=tray#/quick-note`, {
        devServerUrl: undefined,
        rendererIndexPath: fakeIndexPath
      })
    ).toBe(true);
    expect(
      isAllowedNavigationUrl('http://localhost:5173/#/settings', {
        devServerUrl: 'http://localhost:5173',
        rendererIndexPath: fakeIndexPath
      })
    ).toBe(true);

    const siblingHtml = pathToFileURL(
      path.join(path.dirname(fakeIndexPath), 'evil.html')
    ).toString();
    expect(
      isAllowedNavigationUrl(siblingHtml, {
        devServerUrl: undefined,
        rendererIndexPath: fakeIndexPath
      })
    ).toBe(false);
    expect(
      isAllowedNavigationUrl('file:///etc/passwd', {
        devServerUrl: undefined,
        rendererIndexPath: fakeIndexPath
      })
    ).toBe(false);
    expect(
      isAllowedNavigationUrl('file://evil.example/etc/passwd', {
        devServerUrl: undefined,
        rendererIndexPath: fakeIndexPath
      })
    ).toBe(false);
    expect(
      isAllowedNavigationUrl('https://evil.example/', {
        devServerUrl: undefined,
        rendererIndexPath: fakeIndexPath
      })
    ).toBe(false);
    expect(
      isAllowedNavigationUrl('javascript:alert(1)', {
        devServerUrl: undefined,
        rendererIndexPath: fakeIndexPath
      })
    ).toBe(false);
    expect(
      isAllowedNavigationUrl('file:///%E0%A4%A', {
        devServerUrl: undefined,
        rendererIndexPath: fakeIndexPath
      })
    ).toBe(false);
  });

  it('enforces strict path boundaries in resolveAllowedOpenPath and system:openPath', async () => {
    const vaultDir = createTempDir('daily-pulse-vault-');
    const outsideDir = createTempDir('daily-pulse-outside-');
    const mdFile = path.join(vaultDir, 'Daily', '2026-12-27.md');
    const sqliteFile = path.join(electronMock.state.userDataPath, 'dailypulse.sqlite');
    const bundleDir = path.join(vaultDir, 'Evil.app');
    const bundleSubDir = path.join(bundleDir, 'Contents');
    const bundleMdFile = path.join(bundleSubDir, 'note.md');
    const outsideMd = path.join(outsideDir, 'outside.md');
    const escapeLink = path.join(vaultDir, 'escape.md');

    fs.mkdirSync(path.dirname(mdFile), { recursive: true });
    fs.mkdirSync(bundleSubDir, { recursive: true });
    fs.writeFileSync(mdFile, '# ok', 'utf8');
    fs.writeFileSync(bundleMdFile, '# inside app', 'utf8');
    fs.writeFileSync(sqliteFile, 'db', 'utf8');
    fs.writeFileSync(outsideMd, '# outside', 'utf8');
    fs.symlinkSync(outsideMd, escapeLink);

    const roots = { vaultPath: vaultDir, userDataPath: electronMock.state.userDataPath };
    expect(resolveAllowedOpenPath(vaultDir, roots)).toBe(fs.realpathSync(vaultDir));
    expect(resolveAllowedOpenPath(mdFile, roots)).toBe(fs.realpathSync(mdFile));
    expect(resolveAllowedOpenPath(electronMock.state.userDataPath, roots)).toBe(
      fs.realpathSync(electronMock.state.userDataPath)
    );

    expect(() => resolveAllowedOpenPath('', roots)).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT })
    );
    expect(() => resolveAllowedOpenPath(null, roots)).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT })
    );
    expect(() => resolveAllowedOpenPath(outsideMd, roots)).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.VAULT_PATH_TRAVERSAL })
    );
    expect(() => resolveAllowedOpenPath(escapeLink, roots)).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.VAULT_PATH_TRAVERSAL })
    );
    expect(() => resolveAllowedOpenPath(sqliteFile, roots)).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT })
    );
    expect(() => resolveAllowedOpenPath(bundleDir, roots)).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT })
    );
    expect(() => resolveAllowedOpenPath(bundleSubDir, roots)).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT })
    );
    expect(() => resolveAllowedOpenPath(bundleMdFile, roots)).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT })
    );

    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const settingsRepo = new SettingsRepository(db);
    await settingsRepo.setSection('vault.config', {
      ...DEFAULT_APP_SETTINGS['vault.config'],
      vaultPath: vaultDir
    });
    const watcher = new VaultWatcher(() => {});
    const vaultManager = new VaultManager(
      () => settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath
    );

    try {
      registerIpcHandlers({
        databasePath: ':memory:',
        settingsRepo,
        notesRepo: new NotesRepository(db),
        secretStore: new SecretStore(db, {
          isEncryptionAvailable: () => false,
          encryptString: (v) => Buffer.from(v),
          decryptString: (b) => b.toString('utf8')
        }),
        vaultManager,
        vaultWatcher: watcher,
        getMainWindow: () => null
      });

      const okRes = await invokeHandler<void>(IPC_CHANNELS.SYSTEM_OPEN_PATH, mdFile);
      expect(okRes).toEqual({ ok: true, data: undefined });
      expect(electronMock.shellOpenPath).toHaveBeenCalledWith(fs.realpathSync(mdFile));

      const blockedRes = await invokeHandler<void>(IPC_CHANNELS.SYSTEM_OPEN_PATH, outsideMd);
      expect(blockedRes.ok).toBe(false);
      if (!blockedRes.ok) {
        expect(blockedRes.error.code).toBe(ERROR_CODES.VAULT_PATH_TRAVERSAL);
      }

      const emptyRes = await invokeHandler<void>(IPC_CHANNELS.SYSTEM_OPEN_PATH, '   ');
      expect(emptyRes.ok).toBe(false);
      if (!emptyRes.ok) {
        expect(emptyRes.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }
    } finally {
      watcher.stop();
      await db.close();
    }
  });

  it('auto-creates structure and activates VaultWatcher for an empty vault, and validates settings/notes payloads', async () => {
    const emptyVaultDir = createTempDir('daily-pulse-empty-vault-');
    const events: MarkdownFileChangedEvent[] = [];
    const watcher = new VaultWatcher((event) => events.push(event), { debounceMs: 40 });
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const settingsRepo = new SettingsRepository(db);
    const notesRepo = new NotesRepository(db);
    const vaultManager = new VaultManager(
      () => settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath
    );

    try {
      registerIpcHandlers({
        databasePath: ':memory:',
        settingsRepo,
        notesRepo,
        vaultGitSync: new VaultGitSyncService(settingsRepo, {} as never),
        secretStore: new SecretStore(db, {
          isEncryptionAvailable: () => false,
          encryptString: (v) => Buffer.from(v),
          decryptString: (b) => b.toString('utf8')
        }),
        vaultManager,
        vaultWatcher: watcher,
        getMainWindow: () => null
      });

      const badSection = await invokeHandler(IPC_CHANNELS.SETTINGS_UPDATE_SECTION, 'unknown.key', {
        a: 1
      });
      expect(badSection.ok).toBe(false);
      if (!badSection.ok) {
        expect(badSection.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }

      for (const badValue of [{}, null, [], 'text', 42]) {
        const res = await invokeHandler(
          IPC_CHANNELS.SETTINGS_UPDATE_SECTION,
          'vault.config',
          badValue
        );
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe(ERROR_CODES.INVALID_INPUT);
        }
      }

      const invalid = { ok: false, error: { code: 'INVALID_INPUT' } };
      for (const gitSync of [
        { remoteUrl: 'https://user:pwd@host/r' },
        { branch: '-main' },
        { tokenSecretRef: 'a b' },
        { token: 'no' },
        { allowLocalRemoteForTest: true },
        { commitAuthorName: 'a\nb' },
        { enabled: true }
      ]) {
        expect(
          await invokeHandler(IPC_CHANNELS.SETTINGS_UPDATE_SECTION, 'vault.config', { gitSync })
        ).toMatchObject(invalid);
        expect(await invokeHandler(IPC_CHANNELS.VAULT_SYNC_TEST_CONNECTION, gitSync)).toMatchObject(
          invalid
        );
        expect(
          await invokeHandler(IPC_CHANNELS.VAULT_SYNC_INIT_OR_CONNECT, { config: gitSync })
        ).toMatchObject(invalid);
      }
      expect(
        await invokeHandler(IPC_CHANNELS.VAULT_SYNC_SYNC_NOW, { direction: 'bad' })
      ).toMatchObject(invalid);
      expect(await invokeHandler(IPC_CHANNELS.VAULT_SYNC_GET_STATUS)).toMatchObject({
        ok: true,
        data: { state: 'disabled' }
      });
      const fallbackDefault = DEFAULT_APP_SETTINGS['ai.config'].fallback!;
      for (const patch of [
        {},
        { magpieModel: 'same' },
        { mode: 'provider', provider: 'magpie' },
        { enabled: 1 },
        { unknown: 'key' }
      ]) {
        expect(
          await invokeHandler(IPC_CHANNELS.SETTINGS_UPDATE_SECTION, 'ai.config', {
            magpie: { selectedModel: 'same' },
            fallback: { ...fallbackDefault, enabled: true, ...patch }
          })
        ).toMatchObject(invalid);
      }
      const saveVault = await invokeHandler(IPC_CHANNELS.SETTINGS_UPDATE_SECTION, 'vault.config', {
        vaultPath: emptyVaultDir,
        autoWatch: true,
        backupBeforeRepair: true
      });
      expect(saveVault.ok).toBe(true);

      for (const subdir of ['Daily', 'Monthly', 'Plans', 'Growth']) {
        expect(fs.existsSync(path.join(emptyVaultDir, subdir))).toBe(true);
      }

      const externalNotePath = path.join(emptyVaultDir, 'Daily', '2026-12-27.md');
      await new Promise((resolve) => setTimeout(resolve, 100));
      fs.writeFileSync(externalNotePath, '# external write', 'utf8');
      const start = Date.now();
      const deadline = start + 3000;
      let retryCount = 0;
      while (events.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (events.length === 0 && retryCount < 3 && Date.now() - start >= 600 + retryCount * 400) {
          retryCount++;
          fs.writeFileSync(externalNotePath, `# external write ${retryCount}`, 'utf8');
        }
      }
      expect(events.length).toBeGreaterThanOrEqual(1);
      expect(events[0].relativePath).toBe('Daily/2026-12-27.md');

      const blankCreate = await invokeHandler(IPC_CHANNELS.NOTES_CREATE, { content: '   ' });
      expect(blankCreate.ok).toBe(false);
      if (!blankCreate.ok) {
        expect(blankCreate.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }

      const created = await invokeHandler<{ id: string }>(IPC_CHANNELS.NOTES_CREATE, {
        content: '有效笔记',
        noteDate: '2026-12-27'
      });
      expect(created.ok).toBe(true);
      if (!created.ok) {
        return;
      }

      const blankUpdate = await invokeHandler(IPC_CHANNELS.NOTES_UPDATE, created.data.id, {
        content: '   \n\t  '
      });
      expect(blankUpdate.ok).toBe(false);
      if (!blankUpdate.ok) {
        expect(blankUpdate.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }

      const missingUpdate = await invokeHandler(IPC_CHANNELS.NOTES_UPDATE, 'does-not-exist', {
        content: 'ok'
      });
      expect(missingUpdate.ok).toBe(false);
      if (!missingUpdate.ok) {
        expect(missingUpdate.error.code).toBe(ERROR_CODES.NOT_FOUND);
      }
    } finally {
      watcher.stop();
      await db.close();
    }
  });

  it('previews redaction via main-process IPC matching sanitizeWindowTitle and rejecting invalid inputs', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const settingsRepo = new SettingsRepository(db);
    const watcher = new VaultWatcher(() => {});
    const vaultManager = new VaultManager(
      () => settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath
    );
    const stubTracker = {
      getStatus: () => ({
        enabled: false,
        paused: false,
        manuallyPaused: false,
        running: false,
        failures: 0
      }),
      setEnabled: vi.fn(),
      start: vi.fn(),
      scanApps: vi.fn(async () => []),
      report: vi.fn(),
      checkPermission: vi.fn()
    } as unknown as AppTrackerService;

    try {
      registerIpcHandlers({
        appTracker: stubTracker,
        databasePath: ':memory:',
        settingsRepo,
        notesRepo: new NotesRepository(db),
        secretStore: new SecretStore(db, {
          isEncryptionAvailable: () => false,
          encryptString: (v) => Buffer.from(v),
          decryptString: (b) => b.toString('utf8')
        }),
        vaultManager,
        vaultWatcher: watcher,
        getMainWindow: () => null
      });

      const rules = [
        ...DEFAULT_APP_TRACKER_CONFIG.redactionRules,
        { id: 'empty', name: 'empty', pattern: '', replacement: '[X]', enabled: true },
        { id: 'broken', name: 'broken', pattern: '[', replacement: '[X]', enabled: true },
        { id: 'custom', name: 'custom', pattern: 'PROJ-\\d+', replacement: '[PROJ]', enabled: true }
      ];
      const sampleTitles = [
        '浏览器 · user@example.com?token=abc PROJ-42',
        'Secret Tab - Incognito',
        '无痕浏览',
        'x'.repeat(2500)
      ];

      for (const privacyMode of ['redacted', 'full', 'app_only'] as const) {
        for (const title of sampleTitles) {
          const res = await invokeHandler<string>(IPC_CHANNELS.APP_TRACKER_PREVIEW_REDACTION, {
            title,
            rules,
            privacyMode
          });
          expect(res).toEqual({
            ok: true,
            data: sanitizeWindowTitle(title, {
              ...DEFAULT_APP_TRACKER_CONFIG,
              windowTitleMode: privacyMode,
              redactionRules: rules
            })
          });
        }
      }

      const defaultModeRes = await invokeHandler<string>(
        IPC_CHANNELS.APP_TRACKER_PREVIEW_REDACTION,
        {
          title: 'user@example.com',
          rules: DEFAULT_APP_TRACKER_CONFIG.redactionRules
        }
      );
      expect(defaultModeRes).toEqual({
        ok: true,
        data: sanitizeWindowTitle('user@example.com', {
          ...DEFAULT_APP_TRACKER_CONFIG,
          windowTitleMode: 'redacted'
        })
      });

      const redosRes = await invokeHandler<string>(IPC_CHANNELS.APP_TRACKER_PREVIEW_REDACTION, {
        title: `start finish ${'a'.repeat(1000)}!`,
        rules: [
          { id: 'r1', name: 'start', pattern: 'start', replacement: 'first', enabled: true },
          { id: 'r2', name: 'slow', pattern: 'a+a+a+a+a+b', replacement: 'bad', enabled: true },
          { id: 'r3', name: 'finish', pattern: 'finish', replacement: 'last', enabled: true }
        ],
        privacyMode: 'redacted'
      });
      expect(redosRes.ok).toBe(true);
      if (redosRes.ok) {
        expect(redosRes.data.startsWith('first last ')).toBe(true);
      }

      const badInputs: unknown[][] = [
        [],
        [{ title: 'ok', rules: [] }, { extra: true }],
        [null],
        [{ title: 'ok', rules: [], extra: 1 }],
        [{ title: 'a'.repeat(4097), rules: [] }],
        [{ title: 'bad\0title', rules: [] }],
        [
          {
            title: 'ok',
            rules: Array.from({ length: 51 }, () => ({ pattern: 'a', enabled: true }))
          }
        ],
        [{ title: 'ok', rules: [], privacyMode: 'invalid' }],
        [{ title: 'ok', rules: [{ pattern: 'a', enabled: 'yes' }] }],
        [{ title: 'ok', rules: [{ pattern: 'a'.repeat(513), enabled: true }] }],
        [{ title: 'ok', rules: [{ pattern: 'a', replacement: 'r'.repeat(129), enabled: true }] }]
      ];

      for (const args of badInputs) {
        const res = await invokeHandler(IPC_CHANNELS.APP_TRACKER_PREVIEW_REDACTION, ...args);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe(ERROR_CODES.INVALID_INPUT);
        }
      }
    } finally {
      watcher.stop();
      await db.close();
    }
  });

  it('broadcasts notes:changed to all live windows only on successful create/update/delete', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const settingsRepo = new SettingsRepository(db);
    const notesRepo = new NotesRepository(db);
    const watcher = new VaultWatcher(() => {});
    const vaultManager = new VaultManager(
      () => settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath
    );

    const makeWin = (destroyed = false) => ({
      isDestroyed: () => destroyed,
      webContents: {
        send: vi.fn()
      }
    });
    const mainWin = makeWin(false);
    const quickWin = makeWin(false);
    const destroyedWin = makeWin(true);
    electronMock.getAllWindows.mockReturnValue([mainWin, quickWin, destroyedWin]);

    try {
      registerIpcHandlers({
        databasePath: ':memory:',
        settingsRepo,
        notesRepo,
        secretStore: new SecretStore(db, {
          isEncryptionAvailable: () => false,
          encryptString: (v) => Buffer.from(v),
          decryptString: (b) => b.toString('utf8')
        }),
        vaultManager,
        vaultWatcher: watcher,
        getMainWindow: () => mainWin as unknown as Electron.BrowserWindow
      });

      const badCreate = await invokeHandler(IPC_CHANNELS.NOTES_CREATE, { content: '   ' });
      expect(badCreate.ok).toBe(false);
      expect(mainWin.webContents.send).not.toHaveBeenCalled();
      expect(quickWin.webContents.send).not.toHaveBeenCalled();

      const created = await invokeHandler<{ id: string; noteDate: string }>(
        IPC_CHANNELS.NOTES_CREATE,
        {
          content: '悬浮窗随手记',
          noteDate: '2026-12-27'
        }
      );
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const createdPayload = mainWin.webContents.send.mock.calls[0]?.[1] as NotesChangedEvent;
      expect(mainWin.webContents.send).toHaveBeenCalledTimes(1);
      expect(quickWin.webContents.send).toHaveBeenCalledTimes(1);
      expect(destroyedWin.webContents.send).not.toHaveBeenCalled();
      expect(mainWin.webContents.send.mock.calls[0]?.[0]).toBe(IPC_CHANNELS.NOTES_CHANGED);
      expect(createdPayload).toMatchObject({
        action: 'created',
        noteId: created.data.id,
        noteDate: '2026-12-27'
      });
      expect(typeof createdPayload.timestamp).toBe('string');

      const badUpdate = await invokeHandler(IPC_CHANNELS.NOTES_UPDATE, created.data.id, {
        content: '  '
      });
      expect(badUpdate.ok).toBe(false);
      expect(mainWin.webContents.send).toHaveBeenCalledTimes(1);

      const updated = await invokeHandler<{ id: string; noteDate: string }>(
        IPC_CHANNELS.NOTES_UPDATE,
        created.data.id,
        { content: '修改后的随手记', noteDate: '2026-12-28' }
      );
      expect(updated.ok).toBe(true);
      expect(mainWin.webContents.send).toHaveBeenCalledTimes(2);
      expect(quickWin.webContents.send).toHaveBeenCalledTimes(2);
      expect(mainWin.webContents.send.mock.calls[1]?.[1]).toMatchObject({
        action: 'updated',
        noteId: created.data.id,
        noteDate: '2026-12-28'
      });

      const missingDelete = await invokeHandler<boolean>(
        IPC_CHANNELS.NOTES_DELETE,
        'missing-note-id'
      );
      expect(missingDelete).toEqual({ ok: true, data: false });
      expect(mainWin.webContents.send).toHaveBeenCalledTimes(2);

      const deleted = await invokeHandler<boolean>(IPC_CHANNELS.NOTES_DELETE, created.data.id);
      expect(deleted).toEqual({ ok: true, data: true });
      expect(mainWin.webContents.send).toHaveBeenCalledTimes(3);
      expect(quickWin.webContents.send).toHaveBeenCalledTimes(3);
      expect(destroyedWin.webContents.send).not.toHaveBeenCalled();
      expect(mainWin.webContents.send.mock.calls[2]?.[1]).toMatchObject({
        action: 'deleted',
        noteId: created.data.id,
        noteDate: '2026-12-28'
      });
    } finally {
      watcher.stop();
      await db.close();
    }
  });

  it('allows activeDataDir in resolveAllowedOpenPath and validates ai.config profiles and ccSwitch bounds', async () => {
    const vaultDir = createTempDir('dp-vault-open-');
    const customDataDir = createTempDir('dp-active-data-');
    const roots = {
      vaultPath: vaultDir,
      userDataPath: electronMock.state.userDataPath,
      activeDataDir: customDataDir
    };
    expect(resolveAllowedOpenPath(customDataDir, roots)).toBe(fs.realpathSync(customDataDir));

    const { validateAiConfig } = await import('@main/ipc/settings.ipc');
    const { validateCollectors } = await import('@main/ipc/collector.ipc');
    const base = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);

    const valid = validateAiConfig(
      {
        profiles: [
          {
            id: 'p1',
            name: '主档案',
            provider: 'cc_switch',
            ccSwitch: { appType: 'claude', providerId: 'main', model: 'claude-sonnet-4' }
          },
          {
            id: 'p2',
            name: '备档案',
            provider: 'api',
            api: {
              vendor: 'anthropic',
              baseUrl: 'https://api.anthropic.com',
              model: 'claude-3-7-sonnet',
              secretRef: 'ai.profile.p2',
              authHeaderMode: 'bearer'
            }
          }
        ],
        activeProfileId: 'p1',
        fallbackProfileId: 'p2',
        fallback: { enabled: true, mode: 'provider', magpieModel: '', provider: 'api' }
      },
      base
    );
    expect(valid.activeProvider).toBe('cc_switch');
    expect(valid.activeProfileId).toBe('p1');
    expect(valid.fallbackProfileId).toBe('p2');

    // Rejects duplicate profile ids and same primary/backup profile id.
    expect(() =>
      validateAiConfig(
        {
          profiles: [
            { id: 'dup', name: 'A', provider: 'magpie', magpie: { selectedModel: 'm1' } },
            { id: 'dup', name: 'B', provider: 'magpie', magpie: { selectedModel: 'm2' } }
          ]
        },
        base
      )
    ).toThrowError(expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT }));

    expect(() =>
      validateAiConfig(
        {
          profiles: [{ id: 'p1', name: 'A', provider: 'magpie', magpie: { selectedModel: 'm1' } }],
          activeProfileId: 'p1',
          fallbackProfileId: 'p1',
          fallback: { enabled: true, mode: 'provider', magpieModel: '', provider: 'api' }
        },
        base
      )
    ).toThrowError(expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT }));

    // Collector validation accepts absolute ccSwitchDbPath and rejects relative ones.
    const collectorCfg = validateCollectors({
      aiSessions: { ccSwitchUsageEnabled: true, ccSwitchDbPath: customDataDir }
    });
    expect(collectorCfg.aiSessions.ccSwitchUsageEnabled).toBe(true);
    expect(() =>
      validateCollectors({ aiSessions: { ccSwitchDbPath: 'relative/cc-switch.db' } })
    ).toThrowError(expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT }));

    // Profiles validate against DEFAULT_APP_SETTINGS rather than inheriting prev secretRef/gatewayUrlOverride.
    const prevWithCustom = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
    prevWithCustom.api.secretRef = 'ai.custom.prev';
    prevWithCustom.magpie.gatewayUrlOverride = 'http://127.0.0.1:9999';
    const validatedFromDefaults = validateAiConfig(
      {
        profiles: [
          {
            id: 'p-api',
            name: 'API',
            provider: 'api',
            api: { vendor: 'openai', baseUrl: 'https://api.openai.com', model: 'gpt-4o-mini' }
          },
          {
            id: 'p-magpie',
            name: 'Magpie',
            provider: 'magpie',
            magpie: { selectedModel: 'm1' }
          }
        ]
      },
      prevWithCustom
    );
    const apiProfile = validatedFromDefaults.profiles?.find((p) => p.id === 'p-api');
    const magpieProfile = validatedFromDefaults.profiles?.find((p) => p.id === 'p-magpie');
    expect(apiProfile?.provider === 'api' && apiProfile.api.secretRef).toBe('ai.apiKey');
    expect(
      magpieProfile?.provider === 'magpie' && magpieProfile.magpie.gatewayUrlOverride
    ).toBeUndefined();

    // Rejects fallbackProfileId self-loop against legacy primary when activeProfileId is null.
    expect(() =>
      validateAiConfig(
        {
          activeProvider: 'magpie',
          magpie: { selectedModel: 'same-model' },
          profiles: [
            {
              id: 'p-same',
              name: 'Same Magpie',
              provider: 'magpie',
              magpie: { selectedModel: 'same-model' }
            }
          ],
          activeProfileId: null,
          fallbackProfileId: 'p-same',
          fallback: { enabled: true, mode: 'provider', magpieModel: '', provider: 'api' }
        },
        base
      )
    ).toThrowError(expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT }));
  });

  it('allows only numeric anchored token count keys and redacts string or prefixed sensitive token keys', () => {
    const clean = sanitizeJsonValue({
      inputTokens: 120,
      outputTokens: 80,
      ccSwitchInputTokens: 1600,
      ccSwitchOutputTokens: 350,
      cacheReadTokens: 40,
      cacheCreationTokens: 10,
      strInputTokens: 'sk-not-a-count',
      inputTokensStr: 'not-a-count',
      inputTokensAsString: '120'
    });
    expect(clean).toEqual({
      inputTokens: 120,
      outputTokens: 80,
      ccSwitchInputTokens: 1600,
      ccSwitchOutputTokens: 350,
      cacheReadTokens: 40,
      cacheCreationTokens: 10,
      strInputTokens: '[REDACTED]',
      inputTokensStr: '[REDACTED]',
      inputTokensAsString: '[REDACTED]'
    });

    const stricter = sanitizeJsonValue({
      inputTokens: '123456',
      ccSwitchInputTokens: 'secret-token',
      secretInputTokens: 10,
      apiKeyTotalTokens: 20,
      passwordPromptTokens: 30,
      fooInputTokens: 40
    });
    expect(stricter).toEqual({
      inputTokens: '[REDACTED]',
      ccSwitchInputTokens: '[REDACTED]',
      secretInputTokens: '[REDACTED]',
      apiKeyTotalTokens: '[REDACTED]',
      passwordPromptTokens: '[REDACTED]',
      fooInputTokens: '[REDACTED]'
    });
  });
});

it('validates no_app settings and webcal URLs', async () => {
  const { validateCollectors } = await import('@main/ipc/collector.ipc');
  const url = 'https://example.org/hook';
  const dir = os.tmpdir();
  const feishu = {
    authMode: 'no_app', caldavEnabled: true, caldavServerUrl: 'https://caldav.feishu.cn',
    caldavUsername: 'user', caldavPasswordRef: 'feishu.caldavPassword',
    localExportDirs: Array(20).fill(dir), extraWebhookUrls: Array(10).fill(url)
  };
  const feeds = [{ id: '1', name: 'test', url: 'webcal://calendar.example/a', enabled: true }];
  expect(validateCollectors({ feishu, ics: { feeds } }).feishu).toMatchObject(feishu);
  for (const patch of [
    { authMode: 'unknown' }, { caldavEnabled: 1 }, { caldavUsername: 'a\0b' },
    { caldavPasswordRef: 'bad/ref' }, { caldavServerUrl: 'http://example.org' },
    { caldavServerUrl: 'https://user@example.org' }, { caldavServerUrl: '' },
    { localExportDirs: ['relative'] }, { localExportDirs: [dir + '\0'] }, { localExportDirs: Array(21).fill(dir) },
    { extraWebhookUrls: ['http://example.org'] }, { extraWebhookUrls: ['https://user@example.org'] },
    { extraWebhookUrls: [''] }, { extraWebhookUrls: Array(11).fill(url) }
  ]) expect(() => validateCollectors({ feishu: patch })).toThrow();
  for (const invalid of ['ftp://example.org', 'webcal://user@example.org', 'webcal:relative']) {
    expect(() => validateCollectors({ ics: { feeds: [{ ...feeds[0], url: invalid }] } })).toThrow();
  }
});

it('explains the extra Feishu webhook protocol requirement and reads legacy settings', async () => {
  const { validateCollectors, readConfig } = await import('@main/ipc/collector.ipc');
  for (const url of ['http://example.org', 'https:example.org', 'https://user@example.org', '']) {
    expect(() => validateCollectors({ feishu: { extraWebhookUrls: [url] } })).toThrow(/额外群机器人.*https:\/\//);
  }
  const feishu = { enabled: true, authMode: 'webhook_only', webhookUrl: 'https://example.org/hook' };
  const repo = { getSection: () => ({ feishu }) } as unknown as Parameters<typeof readConfig>[0];
  expect(readConfig(repo).feishu).toMatchObject({
    ...feishu, caldavEnabled: false, extraWebhookUrls: [], localExportDirs: []
  });
});

it('isolates keys on provider or origin changes before listing or testing models', async () => {
  const { changeApiDestination } = await import('@shared/constants/ai-presets');
  const { validateAiConfig } = await import('@main/ipc/settings.ipc');
  const { ApiProvider } = await import('@main/ai/api.provider');
  const prev = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  const old = prev.api;
  const fetch = vi.fn();
  const getSecret = vi.fn(async (ref: string) => ref === old.secretRef ? 'old-key' : null);
  const provider = new ApiProvider({getSecret} as unknown as ConstructorParameters<typeof ApiProvider>[0],{fetch});
  for (const next of [{...old,baseUrl:'https://other.example/v1'}, {...old,vendor:'anthropic' as const}]) {
    expect(() => validateAiConfig({api:next}, prev)).toThrow(/密钥/);
    const isolated = changeApiDestination(old, next);
    expect(isolated.secretRef).not.toBe(old.secretRef);
    await expect(provider.listModels(isolated)).rejects.toThrow(/API Key/);
    expect((await provider.testConnection(isolated)).ok).toBe(false);
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(changeApiDestination(old,{...old,baseUrl:new URL('/v2',old.baseUrl).href}).secretRef).toBe(old.secretRef);
});

describe('report input validation', () => {
  it.each([
    [IPC_CHANNELS.PIPELINE_GENERATE_DAILY, { targetDate: '2026-12-28' }, 'dailyPipeline'],
    [IPC_CHANNELS.PIPELINE_GENERATE_MONTHLY, { targetMonth: '2026-12' }, 'monthlyPipeline']
  ] as const)('validates modes before running %s', async (channel, period, pipeline) => {
    const run = vi.fn(async () => ({}));
    registerIpcHandlers({ [pipeline]: { run } } as unknown as IpcDependencies);
    const workdeskConsent = { workspaceId: 'fixture', fromDate: '2026-12-28', toDate: '2026-12-28',
      audience: 'work', ids: [], snapshot: '[]', supplement: 'MOCK_CONFIRMED_FACT' };
    for (const request of [period, { ...period, reportMode: 'personal_review' },
      { ...period, reportMode: 'work_report', workdeskConsent }]) {
      expect(await invokeHandler(channel, request)).toMatchObject({ ok: true });
      expect(run).toHaveBeenLastCalledWith(expect.objectContaining(request));
    }
    for (const unconfirmed of [undefined, { ...workdeskConsent, supplement: ' ' }]) {
      expect(await invokeHandler(channel, { ...period, reportMode: 'work_report', workdeskConsent: unconfirmed }))
        .toMatchObject({ ok: false, error: { code: ERROR_CODES.INVALID_INPUT } });
    }
    for (const reportMode of [null, '', 'work', 1, ['work_report']]) {
      expect(await invokeHandler(channel, { ...period, reportMode })).toMatchObject({
        ok: false, error: { code: ERROR_CODES.INVALID_INPUT }
      });
    }
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('validates habits and scores together, preserving scores on item-only updates', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const settingsRepo = new SettingsRepository(db);
      registerIpcHandlers({ settingsRepo } as IpcDependencies);
      const save = (value: unknown) => invokeHandler(IPC_CHANNELS.SETTINGS_UPDATE_SECTION, 'habits.config', value);
      const scores = { '2024-02-29': 10, '2024-01-01': 1 };
      expect(await save({ items: [], scores })).toMatchObject({ ok: true, data: { scores } });
      for (const bad of [null, [], { bad: 5 }, { '2023-02-29': 1 }, ...[0, 11, 5.5, '4'].map(n => ({ '2024-02-29': n }))]) {
        expect(await save({ items: [], scores: bad })).toMatchObject({ ok: false });
      }
      expect(await save({ items: [{}], scores: {} })).toMatchObject({ ok: false });
      expect(await save({ items: [] })).toEqual({ ok: true, data: { items: [], scores } });
      expect(await save({ items: [], scores: {} })).toEqual({ ok: true, data: { items: [], scores: {} } });
      const moods = { '2024-02-29': '舒服' };
      expect(await save({ items: [], moods, scores })).toMatchObject({ ok: true, data: { moods, scores } });
      for (const bad of [null, [], { bad: '忙碌' }, { '2023-02-29': '燃尽' }, { '2024-02-29': '自定义' }, { '2024-02-29': 1 }]) {
        expect(await save({ items: [], moods: bad })).toMatchObject({ ok: false });
      }
      expect(await save({ items: [] })).toMatchObject({ ok: true, data: { moods, scores } });
      expect(await save({ items: [], moods: {} })).toEqual({ ok: true, data: { items: [], scores, moods: {} } });
    } finally {
      await db.close();
    }
  });
});
