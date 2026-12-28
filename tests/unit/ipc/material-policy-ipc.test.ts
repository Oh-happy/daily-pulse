import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import type { MaterialPolicySnapshot } from '@shared/material-policy';
import type { IpcResult } from '@shared/types';

type Handler = (event: unknown, ...args: unknown[]) => Promise<IpcResult<unknown>>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
  ipcMain: { removeHandler: (key: string) => handlers.delete(key), handle: (key: string, callback: Handler) => handlers.set(key, callback) },
  BrowserWindow: class {},
  dialog: {}, shell: {}, session: {}
}));
import { registerWorkdeskIpcHandlers } from '@main/ipc/workdesk.ipc';
import type { IpcDependencies } from '@main/ipc';
import { VaultManager } from '@main/markdown';
import { DailyPulseDatabase, SettingsRepository, WorkdeskRepository } from '@main/storage';
import { MaterialPolicyRepository } from '@main/storage/repositories/material-policy.repo';
import { WorkdeskTaskService } from '@main/workdesk/tasks';

it('material-policy IPC allows only the trusted main frame and never accepts a stale workspace or revision', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-material-policy-ipc-'));
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  const settingsRepo = new SettingsRepository(db);
  const vaultManager = new VaultManager(() => settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath);
  const repo = new WorkdeskRepository(db);
  const materialPolicies = new MaterialPolicyRepository(db);
  const tasks = new WorkdeskTaskService(repo, { settingsRepo, vaultManager });
  const mainFrame = {}, sender = { mainFrame }, event = { sender, senderFrame: mainFrame };
  const onChange = vi.fn();
  const useVault = async (name: string) => {
    const vaultPath = path.join(dir, name); fs.mkdirSync(vaultPath);
    await settingsRepo.setSection('vault.config', { ...DEFAULT_APP_SETTINGS['vault.config'], vaultPath });
  };
  registerWorkdeskIpcHandlers({ settingsRepo, vaultManager } as IpcDependencies, {
    repo, materialPolicies, tasks, isTrustedSender: candidate => candidate === sender, onChange,
    previewMaterials: async () => ({ items:[], text:'', markdown:'' }),
    privatePlanIds: () => new Set(), modelRoadmap: async () => null
  });
  const invoke = (channel: string, input?: unknown, caller: unknown = event) =>
    handlers.get(channel)!(caller, input) as Promise<IpcResult<MaterialPolicySnapshot>>;

  try {
    await useVault('a');
    const snapshot = await invoke(IPC_CHANNELS.WORKDESK_GET_MATERIAL_POLICY);
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) throw new Error('failed to load material policy');
    const change = { workspaceId: snapshot.data.workspaceId, expectedRevision: 0, source: 'git', audience: 'work', permission: 'deny' };
    await expect(invoke(IPC_CHANNELS.WORKDESK_GET_MATERIAL_POLICY, undefined, { sender: { mainFrame }, senderFrame: mainFrame }))
      .resolves.toMatchObject({ ok: false });
    await expect(invoke(IPC_CHANNELS.WORKDESK_UPDATE_MATERIAL_POLICY, change, { sender, senderFrame: {} }))
      .resolves.toMatchObject({ ok: false });
    await expect(invoke(IPC_CHANNELS.WORKDESK_UPDATE_MATERIAL_POLICY, { ...change, source: 'credential', permission: 'auto_select' }))
      .resolves.toMatchObject({ ok: false });
    await expect(invoke(IPC_CHANNELS.WORKDESK_UPDATE_MATERIAL_POLICY, {
      workspaceId: change.workspaceId, expectedRevision: 0, changes: [
        { source: 'git', audience: 'work', permission: 'deny' },
        { source: 'attachment', audience: 'work', permission: 'auto_select' },
        { source: 'reflection', audience: 'work', permission: 'confirm_each_time' }
      ]
    })).resolves.toMatchObject({ ok: true, data: { revision: 1, sources: {
      git: { work: 'deny' }, attachment: { personal: 'deny', work: 'auto_select' }, reflection: { work: 'confirm_each_time' }
    } } });
    await expect(invoke(IPC_CHANNELS.WORKDESK_UPDATE_MATERIAL_POLICY, change))
      .resolves.toMatchObject({ ok: false });
    await useVault('b');
    await expect(invoke(IPC_CHANNELS.WORKDESK_RESET_MATERIAL_POLICY, {
      workspaceId: change.workspaceId, expectedRevision: 1
    })).resolves.toMatchObject({ ok: false });
    const newScope = await invoke(IPC_CHANNELS.WORKDESK_GET_MATERIAL_POLICY);
    expect(newScope).toMatchObject({ ok: true, data: { revision: 0, sources: { git: { work: 'confirm_each_time' } } } });
    if (!newScope.ok) throw new Error('failed to load second material policy');
    expect(newScope.data.workspaceId).not.toBe(change.workspaceId);
    expect(materialPolicies.get(change.workspaceId).sources.git.work).toBe('deny');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ kind: 'material-policies' });
  } finally {
    await db.close(); handlers.clear(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
