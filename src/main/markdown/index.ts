export {
  DualZoneIntegrityError,
  computeSha256,
  parseDualZoneMarkdown,
  replaceAiZone,
  replaceUserZone
} from './dual-zone';
export {
  buildDailyTemplate,
  buildMonthlyTemplate,
  buildRoadmapTemplate,
  buildMilestonesTemplate
} from './templates';
export {
  VaultError,
  VaultManager,
  isValidDailyPeriodKey,
  isValidMonthlyPeriodKey,
  initializeDefaultVault,
  resolveDefaultVaultPath
} from './vault-manager';
export type { SelfWriteHandler } from './vault-manager';
export { VaultWatcher } from './watcher';
export type { VaultWatcherOptions } from './watcher';

export { VaultGitSyncService, ensureVaultGitIgnore } from './git-sync';
