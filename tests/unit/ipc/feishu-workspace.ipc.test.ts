import { it, expect, vi, afterEach } from 'vitest';
import { DEFAULT_APP_SETTINGS as defaults } from '@shared/constants/defaults';
import type { IpcResult } from '@shared/types';
import { registerIpcHandlers, unregisterIpcHandlers, type IpcDependencies } from '@main/ipc';
import { FeishuWorkspaceService } from '@main/feishu';
import {
  DailyPulseDatabase,
  FeishuDocMappingsRepository,
  SettingsRepository,
  type SecretStore
} from '@main/storage';
import { VaultManager } from '@main/markdown';
const handlers = vi.hoisted(
  () => new Map<string, (e: unknown, ...args: unknown[]) => Promise<IpcResult<unknown>>>()
);
vi.mock('electron', () => ({
  app: {},
  ipcMain: {
    handle: (key: string, fn: never) => handlers.set(key, fn),
    removeHandler: (key: string) => handlers.delete(key)
  },
  BrowserWindow: class {}
}));
afterEach(unregisterIpcHandlers);
const call = (name: string, ...args: unknown[]) =>
  handlers.get('feishuWorkspace:' + name)!({}, ...args);
const plan = { title: 'test', group: '组', status: '进行中' };
const cases: Record<string, unknown[]> = {
  getStatus: [],
  testConnection: [{}],
  initBitableTables: [],
  listDocs: ['monthly'],
  readDoc: ['daily', '2026-12-01'],
  saveUserZone: ['monthly', '2026-12', 'text', 1],
  listPlans: [{}],
  upsertPlan: [plan],
  deletePlan: ['record'],
  listMilestones: []
};
function register() {
  const service = Object.fromEntries(Object.keys(cases).map((name) => [name, () => name]));
  registerIpcHandlers({
    feishuWorkspaceService: { ...service, tables: () => service },
    settingsRepo: { getSection: () => defaults['vault.config'] }
  } as unknown as IpcDependencies);
}
it('registers and wraps all ten operations', async () => {
  register();
  expect([...handlers.keys()].filter((k) => k.startsWith('feishuWorkspace:'))).toHaveLength(10);
  for (const [name, args] of Object.entries(cases))
    expect(await call(name, ...args)).toEqual({ ok: true, data: name });
});
it('rejects unsafe paths, draft URLs, credential fields, invalid periods, revisions, modes and plan inputs', async () => {
  register();
  const invalid = { ok: false, error: { code: 'INVALID_INPUT' } };
  for (const bad of ['../id', 'a b', 'x?y', 'id#', 'a/'.repeat(100)]) {
    expect(await call('deletePlan', bad)).toMatchObject(invalid);
    expect(await call('initBitableTables', { folderToken: bad })).toMatchObject(invalid);
  }
  for (const bad of [
    { baseUrl: 'http://example.org' },
    { baseUrl: 'https://a@example.org' },
    { appSecret: 'bad' },
    { timeoutMs: 30001 },
    { docTitlePrefix: 'bad\nname' }
  ])
    expect(await call('testConnection', bad)).toMatchObject(invalid);
  expect(await call('saveUserZone', 'daily', '2026-12-01', 'x'.repeat(500001))).toMatchObject(
    invalid
  );
  expect(await call('saveUserZone', 'monthly', '2026-12', '', 0)).toMatchObject(invalid);
  expect(await call('readDoc', 'daily', '2026-02-29')).toMatchObject(invalid);
  expect(await call('upsertPlan', { ...plan, notes: 'x'.repeat(2001) })).toMatchObject(invalid);
  expect(
    await handlers.get('settings:updateSection')!({}, 'vault.config', { storageMode: 'bad' })
  ).toMatchObject(invalid);
});
it('reports ready without a Vault when reusing disabled collector credentials', async () => {
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  try {
    const settingsRepo = new SettingsRepository(db),
      vaultManager = new VaultManager(() => null);
    await settingsRepo.setSection('vault.config', {
      storageMode: 'feishu',
      vaultPath: null,
      feishuBase: { folderToken: 'folder' }
    });
    await settingsRepo.setSection('collectors.config', {
      feishu: { enabled: false, appId: 'app' }
    });
    const service = new FeishuWorkspaceService(
      settingsRepo,
      { hasSecret: async () => true } as unknown as SecretStore,
      new FeishuDocMappingsRepository(db),
      vaultManager
    );
    registerIpcHandlers({
      feishuWorkspaceService: service,
      settingsRepo,
      vaultManager
    } as IpcDependencies);
    expect(await call('getStatus')).toMatchObject({
      ok: true,
      data: { effectiveReady: true, localConfigured: false }
    });
    const status = await handlers.get('markdown:getVaultStatus')!({});
    expect(status).toMatchObject({
      ok: true,
      data: { effectiveReady: true, feishuReady: true, errorCode: undefined }
    });
  } finally {
    await db.close();
  }
});

it('keeps draft auth settings separate and persists initialized table identifiers', async () => {
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  try {
    const settings = new SettingsRepository(db);
    const service = new FeishuWorkspaceService(
      settings,
      {} as SecretStore,
      new FeishuDocMappingsRepository(db),
      new VaultManager(() => null)
    );
    const client = service.tables();
    const init = vi.spyOn(client, 'initBitableTables').mockResolvedValue({
      ok: true,
      message: 'ok',
      appToken: 'app',
      warnings: [],
      plansTable: { tableId: 'plans', tableName: '未来计划', action: 'created', addedFields: [] },
      milestonesTable: {
        tableId: 'milestones',
        tableName: '成长里程碑',
        action: 'reused',
        addedFields: []
      }
    });
    vi.spyOn(service, 'tables').mockReturnValue(client);
    await service.initBitableTables({ credentialSource: 'dedicated', bitableAppToken: 'app' });
    expect(init).toHaveBeenCalledOnce();
    expect(settings.getAll()['vault.config']).toMatchObject({
      storageMode: 'local',
      feishuBase: {
        credentialSource: 'reuse_collector',
        bitableAppToken: 'app',
        plansTableId: 'plans',
        milestonesTableId: 'milestones'
      }
    });
  } finally {
    await db.close();
  }
});
