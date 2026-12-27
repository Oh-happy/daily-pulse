export type VaultGitSyncAuthMode = 'ssh' | 'https_token' | 'system';

export interface VaultGitSyncConfig {
  enabled: boolean;
  remoteUrl: string;
  branch: string;
  authMode: VaultGitSyncAuthMode;
  /** SecretStore 密钥引用名（仅 https_token 模式使用），严禁存放明文 Token */
  tokenSecretRef: string;
  autoPullOnStart: boolean;
  autoPushAfterSummary: boolean;
  commitAuthorName: string;
  commitAuthorEmail: string;
}

export type VaultSyncState =
  'disabled' | 'unconfigured' | 'idle' | 'syncing' | 'synced' | 'conflict' | 'error';

export type VaultSyncAction = 'init' | 'pull' | 'push' | 'sync';
export type VaultSyncOutcome = 'success' | 'noop' | 'conflict' | 'error';

export interface VaultSyncStatus {
  state: VaultSyncState;
  enabled: boolean;
  vaultConfigured: boolean;
  gitAvailable: boolean;
  gitVersion?: string;
  isGitRepo: boolean;
  remoteUrl: string;
  branch: string;
  authMode: VaultGitSyncAuthMode;
  ahead: number;
  behind: number;
  dirtyFilesCount: number;
  conflictFiles: string[];
  lastSyncAt: string | null;
  lastSyncAction: VaultSyncAction | null;
  lastSyncOutcome: VaultSyncOutcome | null;
  lastError: string | null;
  guidance?: string;
}

export interface VaultSyncInitInput {
  /** 可选覆盖配置；传入时先校验并持久化到 vault.config.gitSync */
  config?: Partial<VaultGitSyncConfig>;
}

export interface VaultSyncNowOptions {
  /** 默认 'both'（安全拉取 + 必要时提交并推送） */
  direction?: 'both' | 'pull' | 'push';
  /** 提交说明附加原因（如 'daily:2026-12-27'） */
  reason?: string;
}

export interface VaultSyncResult {
  ok: boolean;
  action: VaultSyncAction;
  outcome: VaultSyncOutcome;
  message: string;
  pulledCommits: number;
  pushedCommits: number;
  committedFiles: number;
  conflictFiles: string[];
  guidance?: string;
  status: VaultSyncStatus;
}

export interface VaultSyncTestResult {
  ok: boolean;
  gitAvailable: boolean;
  gitVersion?: string;
  remoteReachable: boolean;
  branchExistsOnRemote: boolean;
  message: string;
}

import { AppError } from '../errors';
import { ERROR_CODES } from './common';

function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw new AppError(ERROR_CODES.INVALID_INPUT, message);
}

export function validateGitRemoteUrl(
  raw: string,
  authMode: VaultGitSyncAuthMode = 'system'
): string {
  const invalid = '请使用不含凭据的 HTTPS 或 SSH 仓库地址';
  check(typeof raw === 'string' && raw.length <= 2048 && !/^-|[\s\p{Cc}\\?#]/u.test(raw), invalid);
  if (authMode === 'https_token') check(raw.startsWith('https://'), '访问令牌仅可用于 HTTPS');
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.][A-Za-z0-9.-]*:[A-Za-z0-9._/@-]+$/.test(raw)) {
    check(!raw.split(':')[1].includes('..'), invalid);
    return raw;
  }
  check(/^(https|ssh):\/\/[^/]+\/.+/.test(raw), invalid);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError(ERROR_CODES.INVALID_INPUT, invalid);
  }
  check(
    url.hostname && !url.hostname.startsWith('-') && !url.password && url.pathname.length > 1,
    invalid
  );
  const authority = raw.split('/')[2];
  check(
    !authority.includes('@') || (url.protocol === 'ssh:' && /^[\w.][\w.-]*@[^@]+$/.test(authority)),
    invalid
  );
  return raw;
}

export function validateGitBranchName(raw: string): string {
  check(
    typeof raw === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(raw.trim()) &&
      !/\.\.|\/\/|\/\.|\.lock(?:\/|$)|[./]$/.test(raw.trim()),
    'Git 分支名无效'
  );
  return raw.trim();
}

export function validateGitSync(raw: unknown, base: VaultGitSyncConfig): VaultGitSyncConfig {
  check(
    raw &&
      typeof raw === 'object' &&
      Object.getPrototypeOf(raw) === Object.prototype &&
      Object.keys(raw).every((k) => Object.hasOwn(base, k)),
    '同步配置字段无效'
  );
  const c = { ...base, ...raw };
  check(
    [c.enabled, c.autoPullOnStart, c.autoPushAfterSummary].every((v) => typeof v === 'boolean'),
    '同步开关无效'
  );
  check(['system', 'ssh', 'https_token'].includes(c.authMode), '认证方式无效');
  check(
    typeof c.tokenSecretRef === 'string' && /^[\w.-]{1,128}$/.test(c.tokenSecretRef),
    '密钥键名无效'
  );
  for (const v of [c.commitAuthorName, c.commitAuthorEmail]) {
    check(
      typeof v === 'string' && v.trim() && v.length <= 128 && !/[\p{Cc}\u2028\u2029]/u.test(v),
      '提交作者或邮箱无效'
    );
  }
  c.branch = validateGitBranchName(c.branch);
  if (c.enabled || c.remoteUrl !== '') validateGitRemoteUrl(c.remoteUrl, c.authMode);
  return c;
}
