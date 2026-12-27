import { IPC_CHANNELS as channels } from '@shared/ipc/channels';
import type { VaultSyncInitInput, VaultSyncNowOptions, VaultGitSyncConfig } from '@shared/types';
import { requireInput } from './collector.ipc';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

function check(value: unknown, keys: string[], extra: unknown[]) {
  requireInput(
    !extra.length &&
      (value === undefined ||
        (value &&
          typeof value === 'object' &&
          Object.getPrototypeOf(value) === Object.prototype &&
          Object.keys(value).every((k) => keys.includes(k)))),
    '同步参数无效'
  );
}

export function registerVaultSyncIpcHandlers(deps: IpcDependencies) {
  const service = deps.vaultGitSync!;
  wrapIpc(trackRegisteredChannel(channels.VAULT_SYNC_GET_STATUS), (_, ...args: unknown[]) => {
    requireInput(!args.length);
    return service.getStatus();
  });
  wrapIpc(
    trackRegisteredChannel(channels.VAULT_SYNC_INIT_OR_CONNECT),
    (_, input?: VaultSyncInitInput, ...extra: unknown[]) => {
      check(input, ['config'], extra);
      return service.initOrConnect(input);
    }
  );
  wrapIpc(
    trackRegisteredChannel(channels.VAULT_SYNC_SYNC_NOW),
    (_, options?: VaultSyncNowOptions, ...extra: unknown[]) => {
      check(options, ['direction', 'reason'], extra);
      const { direction, reason } = options ?? {};
      requireInput(
        (direction === undefined || ['both', 'pull', 'push'].includes(direction)) &&
          (reason === undefined || (typeof reason === 'string' && /^[\w:.-]{1,128}$/.test(reason))),
        '同步方向或原因无效'
      );
      return service.syncNow(options);
    }
  );
  wrapIpc(
    trackRegisteredChannel(channels.VAULT_SYNC_TEST_CONNECTION),
    (_, config?: Partial<VaultGitSyncConfig>, ...extra: unknown[]) => {
      requireInput(!extra.length);
      return service.testConnection(config);
    }
  );
}
