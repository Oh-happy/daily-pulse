import type { Session } from 'electron';

export async function clearBrowserCache(target: Pick<Session, 'clearCache' | 'clearStorageData'>) {
  await target.clearCache();
  await target.clearStorageData({ storages: ['cachestorage'] });
}
