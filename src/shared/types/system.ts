export interface SystemInfo {
  appName: string;
  appVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  electronVersion: string;
  nodeVersion: string;
  userDataPath: string;
  databasePath: string;
  /** v1.2 新增 */
  activeDataDir: string;
  isCustomDataDir: boolean;
  isPackaged: boolean;
}

export interface DataLocationInfo {
  defaultUserDataDir: string;
  customDataDir: string | null;
  activeDataDir: string;
  activeDatabasePath: string;
  databaseSizeBytes?: number;
  pendingCustomDataDir: string | null;
  requiresRestart: boolean;
  isSameAsVault: boolean;
  overriddenByEnvOrFlag: boolean;
  pointerFilePath: string;
  warning?: string;
}

export interface ChangeDataLocationInput {
  targetDir: string;
  mode: 'migrate' | 'switch';
  /** 仅 migrate 模式：当目标目录已存在 dailypulse.sqlite 时是否先备份并覆盖（默认 false） */
  overwriteExisting?: boolean;
}

export interface ChangeDataLocationResult {
  ok: boolean;
  mode: 'migrate' | 'switch';
  requiresRestart: boolean;
  activeDatabasePath: string;
  nextDatabasePath: string;
  backupPath?: string;
  existingDatabaseFound?: boolean;
  bytesCopied?: number;
  sha256?: string;
  message: string;
}

export interface ResetDataLocationOptions {
  /** 是否把当前自定义目录的数据库迁移回系统默认目录（默认 false，仅切回默认指针） */
  migrateBack?: boolean;
  overwriteExisting?: boolean;
}

export interface SelectDirectoryOptions {
  title?: string;
  defaultPath?: string;
}

export interface SelectFileOptions {
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface AutoStartStatus {
  enabled: boolean;
  supported: boolean;
  isPackaged: boolean;
  appliedToOs: boolean;
  reason?: string;
}

export type QuickNotePastePayload =
  | { kind: 'text'; text: string }
  | { kind: 'empty' | 'too-large' | 'unavailable' };

export interface ShortcutRegistrationResult {
  shortcut: string;
  registered: boolean;
  error?: string;
}

export type DeepLinkUiEvent =
  | {
      kind: 'open-url';
      url: string;
      message?: string;
    }
  | {
      kind: 'notice';
      level: 'info' | 'success' | 'error';
      message: string;
      refresh?: boolean;
    };
