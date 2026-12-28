import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  ERROR_CODES,
  type IpcResult,
  type WeChatImportPreviewResult,
  type WeChatImportRecord,
  type WeChatImportSaveResult
} from '@shared/types';

type HandlerFn = (event: unknown, ...args: unknown[]) => Promise<IpcResult<unknown>>;

const electronMock = vi.hoisted(() => ({
  handlers: new Map<string, HandlerFn>()
}));

vi.mock('electron', () => ({
  app: { getName: () => 'DailyPulse', getVersion: () => '0.1.0', getPath: () => '/tmp', isPackaged: false },
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
  shell: { openPath: vi.fn(async () => ''), openExternal: vi.fn(async () => undefined) },
  ipcMain: {
    removeHandler: (channel: string) => electronMock.handlers.delete(channel),
    handle: (channel: string, fn: HandlerFn) => electronMock.handlers.set(channel, fn)
  },
  BrowserWindow: class MockBrowserWindow {
    static getAllWindows() {
      return [];
    }
  }
}));

import { registerIpcHandlers, unregisterIpcHandlers } from '@main/ipc';
import { validateCollectors } from '@main/ipc/collector.ipc';
import { VaultManager, VaultWatcher } from '@main/markdown';
import {
  DailyPulseDatabase,
  NotesRepository,
  SecretStore,
  SettingsRepository,
  WeChatImportsRepository
} from '@main/storage';

async function invoke<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
  const fn = electronMock.handlers.get(channel);
  if (!fn) throw new Error(`Missing handler: ${channel}`);
  return (await fn({}, ...args)) as IpcResult<T>;
}

afterEach(() => {
  unregisterIpcHandlers();
});

describe('WeChat IPC handlers & collector validation', () => {
  it('previews without DB write, redacts and deduplicates on import, lists/deletes imports, and rejects invalid/oversized payloads', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const watcher = new VaultWatcher(() => {});
    try {
      const settingsRepo = new SettingsRepository(db);
      const wechatImportsRepo = new WeChatImportsRepository(db);
      registerIpcHandlers({
        databasePath: ':memory:',
        settingsRepo,
        notesRepo: new NotesRepository(db),
        wechatImportsRepo,
        secretStore: new SecretStore(db, {
          isEncryptionAvailable: () => false,
          encryptString: (v) => Buffer.from(v),
          decryptString: (b) => b.toString('utf8')
        }),
        vaultManager: new VaultManager(() => null),
        vaultWatcher: watcher,
        getMainWindow: () => null
      });

      const sample = [
        '「测试群的聊天记录」',
        '张三 2026-12-27 10:00:00',
        '联系电话 13800138000，已发送需求',
        '李四 2026-12-27 10:05:00',
        '[文件] spec.md'
      ].join('\n');

      // 1. previewImport must NOT write to DB and must redact PII.
      const previewRes = await invoke<WeChatImportPreviewResult>(IPC_CHANNELS.WECHAT_PREVIEW_IMPORT, {
        rawText: sample,
        sourceType: 'paste',
        defaultDate: '2026-12-27'
      });
      expect(previewRes.ok).toBe(true);
      if (!previewRes.ok) return;
      expect(previewRes.data.totalMessages).toBe(2);
      expect(previewRes.data.sampleMessages[0].content).toContain('[PHONE]');
      expect(wechatImportsRepo.list()).toHaveLength(0);

      // 2. importPasted writes once and skips duplicates on second import.
      const save1 = await invoke<WeChatImportSaveResult>(IPC_CHANNELS.WECHAT_IMPORT_PASTED, {
        rawText: sample,
        sourceType: 'paste',
        defaultDate: '2026-12-27'
      });
      expect(save1.ok).toBe(true);
      if (!save1.ok) return;
      expect(save1.data.imports).toHaveLength(1);
      expect(save1.data.skippedDuplicates).toBe(0);
      expect(save1.data.imports[0].messages[0].content).toContain('[PHONE]');
      expect(save1.data.imports[0].messages[0].content).not.toContain('13800138000');

      const save2 = await invoke<WeChatImportSaveResult>(IPC_CHANNELS.WECHAT_IMPORT_PASTED, {
        rawText: sample,
        sourceType: 'paste',
        defaultDate: '2026-12-27'
      });
      expect(save2.ok).toBe(true);
      if (!save2.ok) return;
      expect(save2.data.imports).toHaveLength(0);
      expect(save2.data.skippedDuplicates).toBe(1);

      // 3. listImports & deleteImport
      const listed = await invoke<WeChatImportRecord[]>(IPC_CHANNELS.WECHAT_LIST_IMPORTS, {
        date: '2026-12-27'
      });
      expect(listed.ok).toBe(true);
      if (!listed.ok) return;
      expect(listed.data).toHaveLength(1);

      const deleted = await invoke<boolean>(IPC_CHANNELS.WECHAT_DELETE_IMPORT, listed.data[0].id);
      expect(deleted).toEqual({ ok: true, data: true });

      // Explicit user source, no automatic attribution and no cross-platform deduplication.
      const generic = {rawText: '目标： 完成评审\n后续： 联系 13800138000', sourceType: 'paste', defaultDate: '2026-12-27'};
      const unknownPreview = await invoke<WeChatImportPreviewResult>(IPC_CHANNELS.WECHAT_PREVIEW_IMPORT, {...generic, platform:'unknown'});
      expect(unknownPreview.ok).toBe(true);
      if (!unknownPreview.ok) return;
      expect(unknownPreview.data).toMatchObject({ platform:'unknown', totalMessages:1 });
      expect(unknownPreview.data.sampleMessages[0]).toMatchObject({sender:'未知',localDate:'2026-12-27',content:'目标： 完成评审\n后续： 联系 [PHONE]'});
      const sameContent = {rawText:sample, sourceType:'paste',defaultDate:'2026-12-27'};
      for (const platform of ['wechat','feishu','unknown']) {
        const saved = await invoke<WeChatImportSaveResult>(IPC_CHANNELS.WECHAT_IMPORT_PASTED,{...sameContent,platform});
        expect(saved).toMatchObject({ok:true,data:{imports:[{platform}],skippedDuplicates:0}});
      }
      expect(await invoke(IPC_CHANNELS.WECHAT_IMPORT_PASTED,{...sameContent,platform:'feishu'}))
        .toMatchObject({ok:true,data:{imports:[],skippedDuplicates:1}});
      expect(await invoke(IPC_CHANNELS.WECHAT_PREVIEW_IMPORT,{...generic,platform:'not-real'})).toMatchObject({ok:false,error:{code:ERROR_CODES.INVALID_INPUT}});
      const fallback = await invoke<WeChatImportPreviewResult>(IPC_CHANNELS.WECHAT_PREVIEW_IMPORT,{
        ...generic, rawText: 'a'.repeat(1995) + '13800138000 END', platform:'other'
      });
      expect(fallback.ok).toBe(true);
      if (fallback.ok) {
        expect(fallback.data.sampleMessages.map(m=>m.content).join('')).toContain('[PHONE]');
        expect(fallback.data.sampleMessages.map(m=>m.content).join('')).not.toContain('13800138000');
      }

      // 4. Reject oversized paste (>2 MiB), path traversal fileName, disallowed extension, invalid date.
      const badPayloads = [
        { rawText: 'x'.repeat(2 * 1024 * 1024 + 10), sourceType: 'paste', defaultDate: '2026-12-27' },
        { rawText: 'hello', sourceType: 'file_drop', fileName: '../evil.txt', defaultDate: '2026-12-27' },
        { rawText: 'hello', sourceType: 'file_drop', fileName: 'db.sqlite', defaultDate: '2026-12-27' },
        { rawText: 'hello', sourceType: 'paste', defaultDate: '2026-02-30' }
      ];
      for (const payload of badPayloads) {
        const res = await invoke(IPC_CHANNELS.WECHAT_IMPORT_PASTED, payload);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }
    } finally {
      watcher.stop();
      await db.close();
    }
  });

  it('validates wechat and wecom sections in validateCollectors strictly', () => {
    const base = structuredClone(DEFAULT_APP_SETTINGS['collectors.config']);
    const ok = validateCollectors(
      {
        wechat: {
          enabled: true,
          exportDirs: ['/tmp'],
          allowedChats: ['研发群'],
          ignoredChats: ['私密群'],
          redactBuiltInPii: true,
          redactPatterns: ['PROJ-\\d+'],
          maxItemsPerDay: 100,
          maxFileSizeBytes: 1024 * 1024,
          maxScanDepth: 3
        },
        wecom: {
          enabled: true,
          webhookPushEnabled: true,
          pushMonthlyDigest: true,
          webhookSecretRef: 'wecom.webhookUrl',
          pushFormat: 'markdown',
          feedEnabled: true,
          feedWebhookUrl: 'https://example.com/feed',
          feedAuthSecretRef: 'wecom.feedAuth',
          timeoutMs: 15_000
        }
      },
      base
    );
    expect(ok.wechat.enabled).toBe(true);
    expect(ok.wecom.pushMonthlyDigest).toBe(true);

    const invalidCases = [
      { wechat: { exportDirs: ['relative/path'] } },
      { wechat: { redactPatterns: ['(a+)+b'] } },
      { wechat: { maxScanDepth: 6 } },
      { wechat: { maxFileSizeBytes: 1024 } },
      { wecom: { feedWebhookUrl: 'http://example.com/feed' } },
      { wecom: { feedWebhookUrl: 'https://user:pass@example.com/feed' } },
      { wecom: { webhookSecretRef: '' } },
      { wecom: { pushFormat: 'html' } },
      { wecom: { timeoutMs: 500 } }
    ];
    for (const bad of invalidCases) {
      expect(() => validateCollectors(bad, base)).toThrowError(
        expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT })
      );
    }
  });
});
