import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import type { SettingsRepository } from '../storage';
import type { VaultManager } from '../markdown';

function hashScope(scope: unknown[]): string {
  return 'desk-' + createHash('sha256').update(JSON.stringify(scope)).digest('hex');
}

export function localWorkdeskWorkspaceId(vaultPath: string | null): string {
  const resolved = vaultPath ? path.resolve(vaultPath) : '';
  let canonical = resolved;
  if (resolved) {
    try { canonical = realpathSync.native(resolved); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return hashScope(['local', canonical]);
}

/** Rendering code cannot choose a workspace, path, or storage mode. */
export function resolveWorkdeskWorkspace(
  settingsRepo: Pick<SettingsRepository, 'getSection'>,
  vaultManager: Pick<VaultManager, 'getVaultStatus'>
): { id: string; canWriteTasks: boolean; vaultPath: string | null } {
  const config = settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
  const mode = config.storageMode ?? 'local';
  const status = vaultManager.getVaultStatus();
  const vaultPath = status.vaultPath;
  let canonical = vaultPath ? path.resolve(vaultPath) : '';
  if (canonical && status.exists) {
    canonical = realpathSync.native(canonical);
  }
  // In remote-only mode isolate distinct Bitable bindings from each other.
  const base = config.feishuBase;
  const scope = mode === 'feishu'
    ? ['feishu', canonical, base?.bitableAppToken || base?.wikiSpaceId || base?.folderToken || 'unconfigured', base?.plansTableId ?? '']
    : ['local', canonical];
  const id = hashScope(scope);
  const canWriteTasks = mode === 'local' && !!vaultPath && status.exists && !config.gitSync?.enabled;
  return { id, canWriteTasks, vaultPath };
}
