import { workReportPath } from '@shared/work-report';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AppError,
  ERROR_CODES,
  type DualZoneReplaceResult,
  type MarkdownDocKind,
  type MarkdownDocumentListItem,
  type ParsedDualZoneDocument,
  type RawMarkdownFile,
  type VaultStatus
} from '@shared/types';
import {
  DualZoneIntegrityError,
  computeSha256,
  parseDualZoneMarkdown,
  replaceAiZone,
  replaceUserZone
} from './dual-zone';

const DAILY_PERIOD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHLY_PERIOD_RE = /^\d{4}-\d{2}$/;
import { validWeek } from '@shared/iso-week';

const VAULT_SUBDIRS = ['Daily', 'Weekly', 'Monthly', 'Plans', 'Growth'] as const;
const BACKUP_DIR = '.dailypulse-backups';
const MAX_SYMLINK_HOPS = 40;

let writeTmpSeq = 0;

export class VaultError extends AppError {
  constructor(code: string, message: string, details?: unknown) {
    super(code, message, details);
    this.name = 'VaultError';
  }
}

export function resolveDefaultVaultPath(options?: {
  platform?: NodeJS.Platform;
  homeDir?: string;
  existsSync?: (targetPath: string) => boolean;
}): string {
  const platform = options?.platform ?? process.platform;
  const homeDir = options?.homeDir ?? os.homedir();
  const exists = options?.existsSync ?? fs.existsSync;

  if (platform === 'win32') {
    if (exists('D:\\')) {
      return path.win32.join('D:\\', 'DailyPulse');
    }
    return path.win32.join(homeDir, 'DailyPulse');
  }
  return path.posix.join(homeDir, 'DailyPulse');
}

export function isValidMonthlyPeriodKey(periodKey: string): boolean {
  if (!MONTHLY_PERIOD_RE.test(periodKey)) {
    return false;
  }
  const [yearStr, monthStr] = periodKey.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  return year >= 1000 && year <= 9999 && month >= 1 && month <= 12;
}

export function isValidDailyPeriodKey(periodKey: string): boolean {
  if (!DAILY_PERIOD_RE.test(periodKey)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = periodKey.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/');
}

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

function resolveRealPathOrDeepest(targetPath: string): string {
  const missingSegments: string[] = [];
  let current = path.resolve(targetPath);

  while (true) {
    try {
      const realCurrent = fs.realpathSync(current);
      return missingSegments.length > 0
        ? path.resolve(realCurrent, ...missingSegments.reverse())
        : realCurrent;
    } catch (error) {
      const code = getFsErrorCode(error);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        const parent = path.dirname(current);
        if (parent === current) {
          return path.resolve(targetPath);
        }
        missingSegments.push(path.basename(current));
        current = parent;
        continue;
      }
      throw new VaultError(
        ERROR_CODES.VAULT_PATH_TRAVERSAL,
        `Failed to resolve path safely: ${targetPath}`
      );
    }
  }
}

async function atomicWriteFile(
  filePath: string,
  content: string,
  beforeRename?: () => (() => void) | void,
  exclusive = false
): Promise<{ mtimeMs: number }> {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${++writeTmpSeq}.tmp`
  );
  let rollback: (() => void) | void = undefined;
  let renamed = false;

  try {
    await fs.promises.writeFile(tmpPath, content, 'utf8');
    rollback = beforeRename?.();
    if (exclusive) {
      try {
        await fs.promises.link(tmpPath, filePath);
      } catch (error) {
        const code = getFsErrorCode(error);
        if (!code || !['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(code)) {
          throw error;
        }
        // Without hard links, wx still prevents overwriting a concurrent creator.
        await fs.promises.writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' });
      }
      await fs.promises.unlink(tmpPath).catch(() => undefined);
    } else {
      await fs.promises.rename(tmpPath, filePath);
    }
    renamed = true;
    const stat = await fs.promises.stat(filePath);
    return { mtimeMs: stat.mtimeMs };
  } catch (error) {
    if (!renamed && typeof rollback === 'function') {
      try {
        rollback();
      } catch {
        // Best-effort self-write rollback.
      }
    }
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      // Best-effort temp cleanup.
    }
    throw error;
  }
}

function formatBackupTimestamp(date: Date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

export type SelfWriteHandler = (relativePath: string, sha256: string) => (() => void) | void;

export class VaultManager {
  private readonly getVaultPath: () => string | null;
  private readonly fileLocks = new Map<string, Promise<void>>();
  private onSelfWrite?: SelfWriteHandler;

  constructor(
    getVaultPath: () => string | null,
    onSelfWrite?: SelfWriteHandler,
    private readonly onCommitted?: (event: import('@shared/types').MarkdownFileChangedEvent) => void
  ) {
    this.getVaultPath = getVaultPath;
    this.onSelfWrite = onSelfWrite;
  }

  setOnSelfWrite(handler?: SelfWriteHandler): void {
    this.onSelfWrite = handler;
  }

  private normalizeLockKey(filePath: string): string {
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' || process.platform === 'darwin'
      ? resolved.toLowerCase()
      : resolved;
  }

  private async withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
    const key = this.normalizeLockKey(filePath);
    const previous = this.fileLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.fileLocks.set(key, chained);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.fileLocks.get(key) === chained) {
        this.fileLocks.delete(key);
      }
    }
  }

  private requireVaultPath(): string {
    const vaultPath = this.getVaultPath()?.trim();
    if (!vaultPath) {
      throw new VaultError(
        ERROR_CODES.VAULT_NOT_CONFIGURED,
        'Markdown Vault path is not configured.'
      );
    }
    return path.resolve(vaultPath);
  }

  private requireExistingVaultPath(): string {
    const vaultPath = this.requireVaultPath();
    if (!fs.existsSync(vaultPath)) {
      throw new VaultError(
        ERROR_CODES.VAULT_NOT_FOUND,
        `Markdown Vault directory does not exist: ${vaultPath}`
      );
    }
    const stat = fs.statSync(vaultPath);
    if (!stat.isDirectory()) {
      throw new VaultError(
        ERROR_CODES.VAULT_NOT_FOUND,
        `Markdown Vault path is not a directory: ${vaultPath}`
      );
    }
    return vaultPath;
  }

  /** 校验相对路径绝不逃逸出 vaultPath（防 ../、根目录自身与悬空/链式软链越界） */
  resolveSafePath(relativePath: string): string {
    const vaultRoot = this.requireVaultPath();

    if (relativePath.includes('\0')) {
      throw new VaultError(
        ERROR_CODES.VAULT_PATH_TRAVERSAL,
        'Invalid path containing null byte.'
      );
    }

    const normalizedInput = normalizeSlashes(relativePath).trim();
    if (
      normalizedInput.length === 0 ||
      normalizedInput.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalizedInput)
    ) {
      throw new VaultError(
        ERROR_CODES.VAULT_PATH_TRAVERSAL,
        `Path must be relative to the Vault root: ${relativePath}`
      );
    }

    const segments = normalizedInput.split('/');
    if (segments.some((segment) => segment === '..')) {
      throw new VaultError(
        ERROR_CODES.VAULT_PATH_TRAVERSAL,
        `Path traversal attempt blocked: ${relativePath}`
      );
    }

    const candidate = path.resolve(vaultRoot, normalizedInput);
    const relToVault = path.relative(vaultRoot, candidate);
    if (relToVault === '' || relToVault.startsWith('..') || path.isAbsolute(relToVault)) {
      throw new VaultError(
        ERROR_CODES.VAULT_PATH_TRAVERSAL,
        `Resolved path must stay strictly inside Vault root: ${relativePath}`
      );
    }

    if (fs.existsSync(vaultRoot)) {
      const realVaultRoot = fs.realpathSync(vaultRoot);
      const queue = segments.filter((segment) => segment.length > 0 && segment !== '.');
      let currentPath = realVaultRoot;
      let symlinkHops = 0;

      while (queue.length > 0) {
        const segment = queue.shift()!;
        const nextPath = path.resolve(currentPath, segment);
        if (!isPathInsideRoot(realVaultRoot, nextPath)) {
          throw new VaultError(
            ERROR_CODES.VAULT_PATH_TRAVERSAL,
            `Path escapes Vault root: ${relativePath}`
          );
        }

        let lstat: fs.Stats;
        try {
          lstat = fs.lstatSync(nextPath);
        } catch (error) {
          const code = getFsErrorCode(error);
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            const finalPath = queue.length > 0 ? path.resolve(nextPath, ...queue) : nextPath;
            if (!isPathInsideRoot(realVaultRoot, finalPath) || finalPath === realVaultRoot) {
              throw new VaultError(
                ERROR_CODES.VAULT_PATH_TRAVERSAL,
                `Resolved path escapes Vault root or points to Vault root: ${relativePath}`
              );
            }
            return candidate;
          }
          throw error;
        }

        if (lstat.isSymbolicLink()) {
          symlinkHops += 1;
          if (symlinkHops > MAX_SYMLINK_HOPS) {
            throw new VaultError(
              ERROR_CODES.VAULT_PATH_TRAVERSAL,
              `Too many symlink hops while resolving path: ${relativePath}`
            );
          }

          const rawTarget = fs.readlinkSync(nextPath);
          const resolvedTarget = path.resolve(path.dirname(nextPath), rawTarget);
          const canonicalLink = resolveRealPathOrDeepest(resolvedTarget);

          if (!isPathInsideRoot(realVaultRoot, canonicalLink)) {
            throw new VaultError(
              ERROR_CODES.VAULT_PATH_TRAVERSAL,
              `Symlink path escapes Vault root: ${relativePath}`
            );
          }

          const relFromRoot = path.relative(realVaultRoot, canonicalLink);
          if (relFromRoot === '') {
            if (queue.length === 0) {
              throw new VaultError(
                ERROR_CODES.VAULT_PATH_TRAVERSAL,
                `Symlink resolves to Vault root: ${relativePath}`
              );
            }
            currentPath = realVaultRoot;
          } else {
            const targetSegments = normalizeSlashes(relFromRoot)
              .split('/')
              .filter((part) => part.length > 0 && part !== '.');
            currentPath = realVaultRoot;
            queue.unshift(...targetSegments);
          }
          continue;
        }

        currentPath = nextPath;
      }

      if (currentPath === realVaultRoot) {
        throw new VaultError(
          ERROR_CODES.VAULT_PATH_TRAVERSAL,
          `Resolved path cannot point to Vault root: ${relativePath}`
        );
      }
    }

    return candidate;
  }

  async ensureVaultStructure(): Promise<void> {
    const vaultRoot = this.requireExistingVaultPath();
    for (const dirName of VAULT_SUBDIRS) {
      await fs.promises.mkdir(path.join(vaultRoot, dirName), { recursive: true });
    }
  }

  getVaultStatus(): VaultStatus {
    const rawPath = this.getVaultPath()?.trim() || null;
    if (!rawPath) {
      return {
        configured: false,
        exists: false,
        vaultPath: null,
        directories: { daily: false, monthly: false, plans: false, growth: false },
        errorCode: ERROR_CODES.VAULT_NOT_CONFIGURED,
        errorMessage: 'Markdown Vault path is not configured.'
      };
    }

    const resolvedPath = path.resolve(rawPath);
    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isDirectory()) {
      return {
        configured: true,
        exists: false,
        vaultPath: resolvedPath,
        directories: { daily: false, monthly: false, plans: false, growth: false },
        errorCode: ERROR_CODES.VAULT_NOT_FOUND,
        errorMessage: `Markdown Vault directory does not exist: ${resolvedPath}`
      };
    }

    return {
      configured: true,
      exists: true,
      vaultPath: resolvedPath,
      directories: {
        daily: fs.existsSync(path.join(resolvedPath, 'Daily')),
        monthly: fs.existsSync(path.join(resolvedPath, 'Monthly')),
        plans: fs.existsSync(path.join(resolvedPath, 'Plans')),
        growth: fs.existsSync(path.join(resolvedPath, 'Growth'))
      }
    };
  }

  getRelativePath(kind: MarkdownDocKind, periodKey?: string): string {
    switch (kind) {
      case 'daily': {
        if (!periodKey || !isValidDailyPeriodKey(periodKey)) {
          throw new VaultError(
            ERROR_CODES.INVALID_PERIOD_KEY,
            `Invalid daily periodKey (expected valid YYYY-MM-DD calendar date): ${String(periodKey)}`
          );
        }
        return `Daily/${periodKey}.md`;
      }
      case 'weekly':
        if (!periodKey || !validWeek(periodKey)) {
          throw new VaultError(ERROR_CODES.INVALID_PERIOD_KEY, '无效周次，请使用 YYYY-Www');
        }
        return `Weekly/${periodKey}.md`;
      case 'monthly': {
        if (!periodKey || !isValidMonthlyPeriodKey(periodKey)) {
          throw new VaultError(
            ERROR_CODES.INVALID_PERIOD_KEY,
            `Invalid monthly periodKey (expected valid YYYY-MM calendar month): ${String(periodKey)}`
          );
        }
        return `Monthly/${periodKey}.md`;
      }
      case 'roadmap':
        return 'Plans/roadmap.md';
      case 'milestones':
        return 'Growth/milestones.md';
    }
  }

  async readDocument(
    kind: MarkdownDocKind,
    periodKey?: string
  ): Promise<ParsedDualZoneDocument | null> {
    this.requireExistingVaultPath();
    const relativePath = this.getRelativePath(kind, periodKey);
    const filePath = this.resolveSafePath(relativePath);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const raw = await fs.promises.readFile(filePath, 'utf8');
    return parseDualZoneMarkdown(raw);
  }

  async writeAiZone(
    kind: 'daily' | 'weekly' | 'monthly',
    periodKey: string,
    aiMarkdown: string,
    expectedSha256?: string | null
  ): Promise<{
    filePath: string;
    relativePath: string;
    strategy: DualZoneReplaceResult['strategy'];
    sha256: string;
  }> {
    this.requireExistingVaultPath();
    const relativePath = normalizeSlashes(this.getRelativePath(kind, periodKey));
    const filePath = this.resolveSafePath(relativePath);

    return this.withFileLock(filePath, async () => {
      await this.ensureVaultStructure();
      const existingRaw = fs.existsSync(filePath)
        ? await fs.promises.readFile(filePath, 'utf8')
        : null;

      if (expectedSha256 !== undefined &&
          expectedSha256 !== (existingRaw === null ? null : computeSha256(existingRaw))) {
        throw new VaultError(ERROR_CODES.MARKDOWN_CONFLICT, '报告已更改，请重新打开对话。', { relativePath });
      }
      let result: DualZoneReplaceResult;
      try {
        result = replaceAiZone(existingRaw, aiMarkdown, { kind, periodKey });
      } catch (error) {
        if (error instanceof DualZoneIntegrityError && existingRaw !== null) {
          const backupPath = await this.backupCorruptedFile(relativePath, existingRaw);
          error.backupPath = backupPath;
        }
        throw error;
      }

      const sha256 = computeSha256(result.content);
      const { mtimeMs } = await atomicWriteFile(
        filePath,
        result.content,
        () => this.onSelfWrite?.(relativePath, sha256),
        expectedSha256 === null
      );
      this.onCommitted?.({ relativePath, sha256, mtimeMs });

      return {
        filePath,
        relativePath,
        strategy: result.strategy,
        sha256
      };
    });
  }

  async writeWorkReport(kind: 'daily' | 'weekly' | 'monthly', periodKey: string, content: string) {
    this.getRelativePath(kind, periodKey); // Validate the period before constructing the sibling path.
    const relativePath = workReportPath(kind, periodKey);
    const filePath = this.resolveSafePath(relativePath);
    await this.writeRawFile(relativePath, content);
    return { relativePath, filePath };
  }

  async writeUserZone(
    kind: 'daily' | 'weekly' | 'monthly',
    periodKey: string,
    userMarkdown: string,
    expectedSha256?: string
  ): Promise<{ filePath: string; sha256: string }> {
    this.requireExistingVaultPath();
    const relativePath = normalizeSlashes(this.getRelativePath(kind, periodKey));
    const filePath = this.resolveSafePath(relativePath);

    return this.withFileLock(filePath, async () => {
      await this.ensureVaultStructure();
      let existingRaw: string;
      if (fs.existsSync(filePath)) {
        existingRaw = await fs.promises.readFile(filePath, 'utf8');
        const currentSha256 = computeSha256(existingRaw);
        if (expectedSha256 !== undefined && currentSha256 !== expectedSha256) {
          throw new VaultError(
            ERROR_CODES.MARKDOWN_CONFLICT,
            `Markdown file has been modified externally: ${relativePath}`,
            {
              relativePath,
              currentSha256,
              currentContent: existingRaw
            }
          );
        }
      } else {
        if (expectedSha256 !== undefined) {
          throw new VaultError(
            ERROR_CODES.MARKDOWN_CONFLICT,
            `Markdown file no longer exists: ${relativePath}`,
            {
              relativePath,
              currentSha256: null,
              currentContent: null
            }
          );
        }
        existingRaw = replaceAiZone(null, '', { kind, periodKey }).content;
      }

      const nextContent = replaceUserZone(existingRaw, userMarkdown);
      const sha256 = computeSha256(nextContent);
      const { mtimeMs } = await atomicWriteFile(filePath, nextContent, () =>
        this.onSelfWrite?.(relativePath, sha256)
      );
      this.onCommitted?.({ relativePath, sha256, mtimeMs });

      return { filePath, sha256 };
    });
  }

  async readRawFile(relativePath: string): Promise<RawMarkdownFile | null> {
    this.requireExistingVaultPath();
    const filePath = this.resolveSafePath(relativePath);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const [content, stat] = await Promise.all([
      fs.promises.readFile(filePath, 'utf8'),
      fs.promises.stat(filePath)
    ]);
    return {
      content,
      sha256: computeSha256(content),
      mtimeMs: stat.mtimeMs
    };
  }

  async writeRawFile(
    relativePath: string,
    content: string,
    expectedSha256?: string,
    options?: { exclusiveCreate?: boolean; expectedVaultPath?: string }
  ): Promise<{ sha256: string; mtimeMs: number }> {
    const checkVault = () => {
      const current = this.getVaultPath()?.trim();
      if (options?.expectedVaultPath !== undefined &&
          (!current || path.resolve(current) !== options.expectedVaultPath))
        throw new VaultError(ERROR_CODES.MARKDOWN_CONFLICT, '知识库已切换，未保存。请切回原知识库后重试。');
    };
    checkVault();
    this.requireExistingVaultPath();
    const normalizedRel = normalizeSlashes(relativePath);
    const filePath = this.resolveSafePath(normalizedRel);

    return this.withFileLock(filePath, async () => {
      checkVault();
      await this.ensureVaultStructure();
      checkVault();
      const beforeRename = (sha: string) => {
        checkVault();
        return this.onSelfWrite?.(normalizedRel, sha);
      };
      if (options?.exclusiveCreate) {
        // 首次创建：排他创建，若外部已创建同名文件则报冲突，绝不覆盖
        const sha256 = computeSha256(content);
        try {
          const { mtimeMs } = await atomicWriteFile(filePath, content, () =>
            beforeRename(sha256), true);
          this.onCommitted?.({ relativePath: normalizedRel, sha256, mtimeMs });
          return { sha256, mtimeMs };
        } catch (error) {
          if (getFsErrorCode(error) !== 'EEXIST') throw error;
          throw new VaultError(ERROR_CODES.MARKDOWN_CONFLICT,
            'Markdown file already exists: ' + normalizedRel, { relativePath: normalizedRel });
        }
      }
      if (fs.existsSync(filePath)) {
        const existingRaw = await fs.promises.readFile(filePath, 'utf8');
        const currentSha256 = computeSha256(existingRaw);
        if (expectedSha256 !== undefined && currentSha256 !== expectedSha256) {
          throw new VaultError(
            ERROR_CODES.MARKDOWN_CONFLICT,
            `Markdown file has been modified externally: ${normalizedRel}`,
            {
              relativePath: normalizedRel,
              currentSha256,
              currentContent: existingRaw
            }
          );
        }
      } else if (expectedSha256 !== undefined) {
        throw new VaultError(
          ERROR_CODES.MARKDOWN_CONFLICT,
          `Markdown file no longer exists: ${normalizedRel}`,
          {
            relativePath: normalizedRel,
            currentSha256: null,
            currentContent: null
          }
        );
      }

      checkVault();
      const sha256 = computeSha256(content);
      const { mtimeMs } = await atomicWriteFile(filePath, content, () =>
        beforeRename(sha256)
      );
      this.onCommitted?.({ relativePath: normalizedRel, sha256, mtimeMs });

      return { sha256, mtimeMs };
    });
  }

  async listDocuments(kind: 'daily' | 'weekly' | 'monthly'): Promise<MarkdownDocumentListItem[]> {
    const vaultRoot = this.requireExistingVaultPath();
    const subdir = kind === 'daily' ? 'Daily' : kind === 'weekly' ? 'Weekly' : 'Monthly';
    const dirPath = path.join(vaultRoot, subdir);
    if (!fs.existsSync(dirPath)) {
      return [];
    }

    const validator = kind === 'daily' ? isValidDailyPeriodKey : kind === 'weekly' ? validWeek : isValidMonthlyPeriodKey;
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    const items: MarkdownDocumentListItem[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) {
        continue;
      }
      const periodKey = entry.name.slice(0, -3);
      if (!validator(periodKey)) {
        continue;
      }
      const relativePath = `${subdir}/${entry.name}`;
      const stat = await fs.promises.stat(path.join(dirPath, entry.name));
      items.push({
        periodKey,
        relativePath,
        mtimeMs: stat.mtimeMs
      });
    }

    return items.sort((a, b) => b.periodKey.localeCompare(a.periodKey));
  }

  private async backupCorruptedFile(relativePath: string, originalContent: string): Promise<string> {
    const safeName = normalizeSlashes(relativePath).replace(/[\\/]/g, '__');
    const backupRel = `${BACKUP_DIR}/${safeName}.${formatBackupTimestamp()}.bak.md`;
    const backupPath = this.resolveSafePath(backupRel);
    await atomicWriteFile(backupPath, originalContent);
    return backupPath;
  }
}

export async function initializeDefaultVault(
  options: Parameters<typeof resolveDefaultVaultPath>[0] = {},
  prepare = async (root: string) => {
    await fs.promises.mkdir(root, {recursive: true});
    await new VaultManager(() => root).ensureVaultStructure();
    // A pre-existing directory can be readable but not writable.
    const probe = await fs.promises.mkdtemp(path.join(root, '.write-test-'));
    await fs.promises.rmdir(probe);
  }
) {
  const preferred = resolveDefaultVaultPath(options);
  try {
    await prepare(preferred);
    return preferred;
  } catch (error) {
    const fallback = resolveDefaultVaultPath({...options, existsSync: () => false});
    if (fallback === preferred) throw error;
    await prepare(fallback);
    return fallback;
  }
}
