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
export {
  DEEP_LINK_MAX_RAW_URL_LENGTH,
  DEEP_LINK_MAX_TAG_LENGTH,
  DEEP_LINK_MAX_TAGS,
  DEEP_LINK_MAX_TEXT_CHARS,
  DEEP_LINK_SCHEME,
  DEEP_LINK_SUPPORTED_FILE_EXTENSIONS,
  buildImportedDocumentNote,
  createDeepLinkCoordinator,
  extractDeepLinkTargetsFromArgv,
  isSupportedDocumentExtension,
  parseDeepLinkUrl,
  registerDefaultProtocolClient,
  validateDeepLinkFilePath
} from './deep-link';
export type {
  DeepLinkAction,
  DeepLinkServices,
  RawDeepLinkTarget,
  SupportedImportExtension
} from './deep-link';
