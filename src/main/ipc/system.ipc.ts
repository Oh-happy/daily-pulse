import fs from 'node:fs';
import path from 'node:path';
import { app, dialog, shell } from 'electron';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  AppError,
  ERROR_CODES,
  type AutoStartStatus,
  type ChangeDataLocationInput,
  type ChangeDataLocationResult,
  type DataLocationInfo,
  type DeepLinkUiEvent,
  type ResetDataLocationOptions,
  type QuickNotePastePayload,
  type SelectDirectoryOptions,
  type SelectFileOptions,
  type ShortcutRegistrationResult,
  type SystemInfo
} from '@shared/types';
import { hasBlockedBundleSegment } from '../storage/data-location';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'obsidian:']);

function isPathInsideRoot(rootPath: string, candidatePath: string): boolean {
  const rel = path.relative(rootPath, candidatePath);
  if (rel === '') {
    return true;
  }
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function getFsErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function findDeepestExistingRealPath(targetPath: string): string | null {
  let current = path.resolve(targetPath);
  while (true) {
    try {
      return fs.realpathSync(current);
    } catch (error) {
      const code = getFsErrorCode(error);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        const parent = path.dirname(current);
        if (parent === current) {
          return null;
        }
        current = parent;
        continue;
      }
      return null;
    }
  }
}

export function resolveAllowedOpenPath(
  targetPath: unknown,
  allowedRoots: { vaultPath: string | null; userDataPath: string; activeDataDir?: string | null }
): string {
  if (typeof targetPath !== 'string' || targetPath.trim().length === 0 || targetPath.includes('\0')) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'Target path must be a non-empty string.');
  }

  const trimmed = targetPath.trim();
  if (!path.isAbsolute(trimmed)) {
    const segments = trimmed.replace(/\\/g, '/').split('/');
    if (segments.some((segment) => segment === '..')) {
      throw new AppError(
        ERROR_CODES.VAULT_PATH_TRAVERSAL,
        `Relative path traversal is not allowed: ${trimmed}`
      );
    }
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'Target path must be an absolute path.');
  }

  const realAllowedRoots: string[] = [];
  for (const rawRoot of [
    allowedRoots.vaultPath,
    allowedRoots.userDataPath,
    allowedRoots.activeDataDir
  ]) {
    const root = rawRoot?.trim();
    if (!root) {
      continue;
    }
    try {
      const resolvedRoot = path.resolve(root);
      if (fs.existsSync(resolvedRoot) && fs.statSync(resolvedRoot).isDirectory()) {
        realAllowedRoots.push(fs.realpathSync(resolvedRoot));
      }
    } catch {
      // Ignore unavailable root directories.
    }
  }

  if (realAllowedRoots.length === 0) {
    throw new AppError(ERROR_CODES.VAULT_PATH_TRAVERSAL, 'No valid allowed root directories exist.');
  }

  const candidate = path.resolve(trimmed);
  let realTarget: string;
  try {
    realTarget = fs.realpathSync(candidate);
  } catch {
    try {
      if (fs.lstatSync(candidate).isSymbolicLink()) {
        throw new AppError(
          ERROR_CODES.VAULT_PATH_TRAVERSAL,
          `Symlink target is outside allowed directories or dangling: ${trimmed}`
        );
      }
    } catch (lstatError) {
      if (lstatError instanceof AppError) {
        throw lstatError;
      }
    }

    const deepest = findDeepestExistingRealPath(candidate);
    if (!deepest || !realAllowedRoots.some((root) => isPathInsideRoot(root, deepest))) {
      throw new AppError(
        ERROR_CODES.VAULT_PATH_TRAVERSAL,
        `Target path is outside allowed directories: ${trimmed}`
      );
    }
    throw new AppError(ERROR_CODES.INVALID_INPUT, `Target path does not exist: ${trimmed}`);
  }

  if (!realAllowedRoots.some((root) => isPathInsideRoot(root, realTarget))) {
    throw new AppError(
      ERROR_CODES.VAULT_PATH_TRAVERSAL,
      `Target path is outside allowed directories: ${trimmed}`
    );
  }

  const blockedExt = hasBlockedBundleSegment(realTarget);
  if (blockedExt) {
    throw new AppError(
      ERROR_CODES.INVALID_INPUT,
      `Opening executable bundle paths is not allowed: ${blockedExt}`
    );
  }

  const stat = fs.statSync(realTarget);
  if (stat.isDirectory()) {
    return realTarget;
  }

  if (stat.isFile()) {
    if (path.extname(realTarget).toLowerCase() !== '.md') {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        'Only directories and .md documents may be opened.'
      );
    }
    return realTarget;
  }

  throw new AppError(
    ERROR_CODES.INVALID_INPUT,
    'Only directories and .md documents may be opened.'
  );
}

export function registerSystemIpcHandlers(deps: IpcDependencies): void {
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.SYSTEM_GET_INFO), (): SystemInfo => {
    const loc = deps.dataLocationManager?.getInfo();
    const userDataPath = app.getPath('userData');
    const activeDataDir = loc?.activeDataDir ?? userDataPath;
    return {
      appName: app.getName(),
      appVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      electronVersion: process.versions.electron,
      nodeVersion: process.versions.node,
      userDataPath,
      databasePath: deps.databasePath,
      activeDataDir,
      isCustomDataDir: Boolean(loc?.customDataDir && loc.activeDataDir !== loc.defaultUserDataDir),
      isPackaged: app.isPackaged
    };
  });

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_SELECT_DIRECTORY),
    async (_event, options?: SelectDirectoryOptions): Promise<string | null> => {
      const parent = deps.getMainWindow();
      const dialogOptions: Electron.OpenDialogOptions = {
        title: options?.title ?? '选择目录',
        defaultPath: options?.defaultPath,
        properties: ['openDirectory', 'createDirectory']
      };
      const result = parent
        ? await dialog.showOpenDialog(parent, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0];
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_SELECT_FILE),
    async (_event, options?: SelectFileOptions): Promise<string | null> => {
      const parent = deps.getMainWindow();
      const dialogOptions: Electron.OpenDialogOptions = {
        title: options?.title ?? '选择文件',
        defaultPath: options?.defaultPath,
        filters: options?.filters,
        properties: ['openFile']
      };
      const result = parent
        ? await dialog.showOpenDialog(parent, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0];
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_OPEN_EXTERNAL),
    async (_event, url: string): Promise<void> => {
      if (typeof url !== 'string' || url.trim().length === 0) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'Invalid URL provided to openExternal.');
      }
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'Invalid URL provided to openExternal.');
      }
      if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          `Blocked disallowed URL protocol: ${parsed.protocol}`
        );
      }
      await shell.openExternal(parsed.toString());
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_OPEN_PATH),
    async (_event, targetPath: string): Promise<void> => {
      const vaultPath = deps.settingsRepo.getSection(
        'vault.config',
        DEFAULT_APP_SETTINGS['vault.config']
      ).vaultPath;
      const safePath = resolveAllowedOpenPath(targetPath, {
        vaultPath,
        userDataPath: app.getPath('userData'),
        activeDataDir: deps.dataLocationManager?.getInfo().activeDataDir
      });
      const errorMessage = await shell.openPath(safePath);
      if (errorMessage) {
        throw new Error(errorMessage);
      }
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_GET_AUTO_START),
    (): AutoStartStatus => {
      if (!deps.autoStartManager) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '开机自启管理器尚未初始化。');
      }
      return deps.autoStartManager.getStatus();
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_SET_AUTO_START),
    async (_event, enabled: boolean): Promise<AutoStartStatus> => {
      if (typeof enabled !== 'boolean') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'enabled 参数必须为布尔值。');
      }
      if (!deps.autoStartManager) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '开机自启管理器尚未初始化。');
      }
      const status = await deps.autoStartManager.setEnabled(enabled);
      deps.onAutoStartChanged?.();
      return status;
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_OPEN_QUICK_NOTE_WINDOW),
    (): void => {
      deps.openQuickNoteWindow?.();
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_HIDE_QUICK_NOTE_WINDOW),
    (): void => {
      deps.hideQuickNoteWindow?.();
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_GET_QUICK_NOTE_SHORTCUT_STATUS),
    (): ShortcutRegistrationResult => {
      if (!deps.getQuickNoteShortcutStatus) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '全局快捷键管理器尚未初始化。');
      }
      return deps.getQuickNoteShortcutStatus();
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_SET_QUICK_NOTE_SHORTCUT),
    async (_event, shortcut: string): Promise<ShortcutRegistrationResult> => {
      if (typeof shortcut !== 'string') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'shortcut 参数必须为字符串。');
      }
      if (!deps.setQuickNoteShortcut) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '全局快捷键管理器尚未初始化。');
      }
      const result = deps.setQuickNoteShortcut(shortcut);
      if (result.registered) {
        const current = deps.settingsRepo.getSection(
          'system.config',
          DEFAULT_APP_SETTINGS['system.config']
        );
        await deps.settingsRepo.setSection('system.config', {
          ...current,
          quickNoteShortcut: result.shortcut
        });
      }
      return result;
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_GET_QUICK_NOTE_PASTE_SHORTCUT_STATUS),
    (): ShortcutRegistrationResult => deps.getQuickNotePasteShortcutStatus?.() ?? { shortcut: '', registered: false }
  );
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_SET_QUICK_NOTE_PASTE_SHORTCUT),
    async (_event, shortcut: unknown): Promise<ShortcutRegistrationResult> => {
      if (typeof shortcut !== 'string' || shortcut.length > 96) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '粘贴快捷键格式无效。');
      }
      if (!deps.setQuickNotePasteShortcut) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '粘贴快捷键管理器尚未初始化。');
      }
      const current = deps.settingsRepo.getSection('system.config', DEFAULT_APP_SETTINGS['system.config']);
      const result = deps.setQuickNotePasteShortcut(shortcut);
      if (result.registered || !shortcut.trim()) {
        try { await deps.settingsRepo.setSection('system.config', { ...current, quickNotePasteShortcut: result.shortcut }); }
        catch (error) {
          deps.setQuickNotePasteShortcut(current.quickNotePasteShortcut ?? '');
          throw error;
        }
      }
      return result;
    }
  );
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_TAKE_QUICK_NOTE_PASTE),
    (event): QuickNotePastePayload | null => deps.takeQuickNotePaste?.(event) ?? null
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_GET_DATA_LOCATION),
    (): DataLocationInfo => {
      if (!deps.dataLocationManager) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '应用数据位置管理器尚未初始化。');
      }
      return deps.dataLocationManager.getInfo();
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_SELECT_DATA_LOCATION),
    async (_event, options?: SelectDirectoryOptions): Promise<string | null> => {
      const parent = deps.getMainWindow();
      const dialogOptions: Electron.OpenDialogOptions = {
        title: options?.title ?? '选择应用数据保存目录',
        defaultPath: options?.defaultPath ?? deps.dataLocationManager?.getInfo().activeDataDir,
        properties: ['openDirectory', 'createDirectory']
      };
      const result = parent
        ? await dialog.showOpenDialog(parent, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0];
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_CHANGE_DATA_LOCATION),
    async (_event, input: ChangeDataLocationInput): Promise<ChangeDataLocationResult> => {
      if (!deps.dataLocationManager) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '应用数据位置管理器尚未初始化。');
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '数据目录变更参数无效。');
      }
      const allowed = new Set(['targetDir', 'mode', 'overwriteExisting']);
      for (const key of Object.keys(input)) {
        if (!allowed.has(key)) {
          throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, `不支持的参数字段：${key}`);
        }
      }
      if (input.mode !== 'migrate' && input.mode !== 'switch') {
        throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, 'mode 必须为 migrate 或 switch。');
      }
      if (
        input.overwriteExisting !== undefined &&
        typeof input.overwriteExisting !== 'boolean'
      ) {
        throw new AppError(
          ERROR_CODES.DATA_LOCATION_INVALID,
          'overwriteExisting 必须为布尔值。'
        );
      }
      return deps.dataLocationManager.changeLocation({
        targetDir: input.targetDir,
        mode: input.mode,
        overwriteExisting: input.overwriteExisting
      });
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_RESET_DATA_LOCATION),
    async (_event, options?: ResetDataLocationOptions): Promise<ChangeDataLocationResult> => {
      if (!deps.dataLocationManager) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '应用数据位置管理器尚未初始化。');
      }
      if (options !== undefined) {
        if (!options || typeof options !== 'object' || Array.isArray(options)) {
          throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '恢复默认参数无效。');
        }
        for (const key of Object.keys(options)) {
          if (key !== 'migrateBack' && key !== 'overwriteExisting') {
            throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, `不支持的参数字段：${key}`);
          }
        }
        if (options.migrateBack !== undefined && typeof options.migrateBack !== 'boolean') {
          throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, 'migrateBack 必须为布尔值。');
        }
        if (
          options.overwriteExisting !== undefined &&
          typeof options.overwriteExisting !== 'boolean'
        ) {
          throw new AppError(
            ERROR_CODES.DATA_LOCATION_INVALID,
            'overwriteExisting 必须为布尔值。'
          );
        }
      }
      return deps.dataLocationManager.resetLocation(options);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_RELAUNCH_APP),
    (): void => {
      if (!deps.relaunchApp) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '当前环境不支持自动重启应用。');
      }
      deps.relaunchApp();
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SYSTEM_CONSUME_PENDING_DEEP_LINKS),
    (): DeepLinkUiEvent[] => deps.consumePendingDeepLinks?.() ?? []
  );
}
