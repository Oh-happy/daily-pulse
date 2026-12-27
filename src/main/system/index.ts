export { AutoStartManager, HIDDEN_STARTUP_ARG, isHiddenStartup } from './autostart';
export { GlobalShortcutManager } from './shortcuts';
export { PowerMonitorService } from './power-monitor';
export type { PowerMonitorServiceOptions } from './power-monitor';
export {
  normalizePathForComparison,
  validateSmokeUserDataIsolation
} from './smoke-guard';
export type { SmokeIsolationResult } from './smoke-guard';
export { TrayManager, resolveTrayIconPath } from './tray';
export type { TrayManagerDependencies } from './tray';
