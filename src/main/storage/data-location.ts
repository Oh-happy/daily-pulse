import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  type ChangeDataLocationInput,
  type ChangeDataLocationResult,
  type DataLocationInfo,
  type ResetDataLocationOptions
} from '@shared/types';
import { normalizePathForComparison } from '../system/smoke-guard';
import { verifySqliteFileIntegrity, type DailyPulseDatabase } from './database';

import { NativeStore } from './native-store';

async function hashFile(file: string) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function rejectSidecars(file: string) {
  if (['-wal', '-shm', '-journal'].some(suffix => fs.existsSync(file + suffix))) {
    throw new AppError(ERROR_CODES.DATA_LOCATION_VERIFY_FAILED, '目标库存在日志文件，请先关闭并通过原应用恢复数据库。');
  }
}

export const POINTER_FILE_NAME = 'storage-location.json';
export const DATA_SUBDIR_NAME = '.dailypulse-data';
export const DATABASE_FILE_NAME = 'dailypulse.sqlite';

const BLOCKED_BUNDLE_EXTENSIONS = new Set([
  '.app',
  '.bundle',
  '.pkg',
  '.workflow',
  '.action',
  '.scptd',
  '.prefpane',
  '.plugin',
  '.qlgenerator'
]);

interface StorageLocationPointer {
  version: 1;
  customDataDir: string | null;
  updatedAt: string;
}

export interface StartupDataLocationOptions {
  defaultUserDataDir: string;
  overrideUserDataDir?: string | null;
  isSmokeTest?: boolean;
}

export interface StartupDataLocation {
  defaultUserDataDir: string;
  customDataDir: string | null;
  activeDataDir: string;
  databasePath: string;
  isCustomDataDir: boolean;
  overriddenByEnvOrFlag: boolean;
  pointerFilePath: string;
  warning?: string;
}

function isInsideOrEqual(root: string, candidate: string): boolean {
  const normRoot = normalizePathForComparison(root);
  const normCandidate = normalizePathForComparison(candidate);
  if (normRoot === normCandidate) return true;
  const rel = path.relative(normRoot, normCandidate);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

export function hasBlockedBundleSegment(targetPath: string): string | null {
  const resolved = path.resolve(targetPath);
  const parsed = path.parse(resolved);
  const rest = resolved.slice(parsed.root.length);
  const segments = rest.split(path.sep).filter(Boolean);
  for (const segment of segments) {
    const ext = path.extname(segment).toLowerCase();
    if (BLOCKED_BUNDLE_EXTENSIONS.has(ext)) {
      return ext;
    }
  }
  return null;
}

function hasDataSubdirSegment(targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  const parsed = path.parse(resolved);
  const rest = resolved.slice(parsed.root.length);
  const segments = rest.split(path.sep).filter(Boolean);
  return segments.some((seg) => seg.toLowerCase() === DATA_SUBDIR_NAME.toLowerCase());
}

function assertSafeCustomDirPath(candidatePath: string): void {
  const resolved = path.resolve(candidatePath);
  const root = path.parse(resolved).root;
  if (resolved === root) {
    throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '禁止将文件系统根目录设为应用数据目录。');
  }
  const blockedExt = hasBlockedBundleSegment(resolved);
  if (blockedExt) {
    throw new AppError(
      ERROR_CODES.DATA_LOCATION_INVALID,
      `禁止选择可执行包目录（${blockedExt}）作为应用数据目录。`
    );
  }
  if (hasDataSubdirSegment(resolved)) {
    throw new AppError(
      ERROR_CODES.DATA_LOCATION_INVALID,
      `请勿选择 ${DATA_SUBDIR_NAME} 内部目录作为应用数据目录，请选择其上级目录。`
    );
  }
}

function resolveEffectiveRealPath(resolved: string): string {
  const missingSegments: string[] = [];
  let current = resolved;
  while (true) {
    const lstat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (lstat) {
      let realCurrent: string;
      try {
        realCurrent = fs.realpathSync(current);
      } catch (error) {
        throw new AppError(
          ERROR_CODES.DATA_LOCATION_INVALID,
          `目标路径包含无效或悬空符号链接：${formatSafeError(error)}`
        );
      }
      const realStat = fs.statSync(realCurrent, { throwIfNoEntry: false });
      if (!realStat || !realStat.isDirectory()) {
        throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '目标路径或其上级路径不是有效目录。');
      }
      return missingSegments.length > 0
        ? path.join(realCurrent, ...missingSegments)
        : realCurrent;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return resolved;
    }
    missingSegments.unshift(path.basename(current));
    current = parent;
  }
}

function assertNotSymlink(targetPath: string, expectedKind: 'dir' | 'file', label: string): void {
  const lstat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (!lstat) return;
  if (lstat.isSymbolicLink()) {
    throw new AppError(
      ERROR_CODES.DATA_LOCATION_INVALID,
      `禁止使用符号链接作为应用数据${expectedKind === 'dir' ? '目录' : '文件'}（${label}）。`
    );
  }
  if (expectedKind === 'dir' && !lstat.isDirectory()) {
    throw new AppError(
      ERROR_CODES.DATA_LOCATION_INVALID,
      `应用数据目录路径已存在且不是目录（${label}）。`
    );
  }
  if (expectedKind === 'file' && !lstat.isFile()) {
    throw new AppError(
      ERROR_CODES.DATA_LOCATION_INVALID,
      `数据库文件路径已存在且不是普通文件（${label}）。`
    );
  }
}

export function validateCustomDataDir(targetDir: unknown): string {
  if (typeof targetDir !== 'string' || !targetDir.trim() || targetDir.includes('\0')) {
    throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '目标数据目录必须为非空有效路径。');
  }
  const trimmed = targetDir.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '目标数据目录必须为绝对路径。');
  }
  const resolved = path.resolve(trimmed);
  assertSafeCustomDirPath(resolved);

  const lstat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (lstat?.isSymbolicLink()) {
    throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '禁止选择符号链接作为应用数据目录。');
  }
  if (lstat && !lstat.isDirectory()) {
    throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '目标路径已存在且不是目录。');
  }

  const effectiveRealPath = resolveEffectiveRealPath(resolved);
  assertSafeCustomDirPath(effectiveRealPath);
  return resolved;
}

function formatBackupTimestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function readPointerFile(pointerFilePath: string): {
  pointer: StorageLocationPointer | null;
  warning?: string;
} {
  if (!fs.existsSync(pointerFilePath)) {
    return { pointer: null };
  }
  try {
    const raw = fs.readFileSync(pointerFilePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        pointer: null,
        warning: `存储位置指针文件 ${POINTER_FILE_NAME} 格式无效，已回退到系统默认目录。`
      };
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.customDataDir === null || obj.customDataDir === undefined || obj.customDataDir === '') {
      return {
        pointer: {
          version: 1,
          customDataDir: null,
          updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString()
        }
      };
    }
    if (typeof obj.customDataDir !== 'string') {
      return {
        pointer: null,
        warning: `存储位置指针文件 ${POINTER_FILE_NAME} 中的 customDataDir 无效，已回退到系统默认目录。`
      };
    }
    return {
      pointer: {
        version: 1,
        customDataDir: obj.customDataDir,
        updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString()
      }
    };
  } catch (error) {
    return {
      pointer: null,
      warning: `读取 ${POINTER_FILE_NAME} 失败（${formatSafeError(error)}），已回退到系统默认目录。`
    };
  }
}

async function writePointerFileAtomic(
  pointerFilePath: string,
  customDataDir: string | null
): Promise<void> {
  const dir = path.dirname(pointerFilePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const payload: StorageLocationPointer = {
    version: 1,
    customDataDir,
    updatedAt: new Date().toISOString()
  };
  const tmpPath = `${pointerFilePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.promises.writeFile(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    await fs.promises.rename(tmpPath, pointerFilePath);
  } catch (error) {
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export function resolveStartupDataLocation(
  options: StartupDataLocationOptions
): StartupDataLocation {
  const defaultUserDataDir = path.resolve(options.defaultUserDataDir);
  const pointerFilePath = path.join(defaultUserDataDir, POINTER_FILE_NAME);
  const overrideDir = options.overrideUserDataDir?.trim()
    ? path.resolve(options.overrideUserDataDir.trim())
    : null;

  if (overrideDir || options.isSmokeTest) {
    const activeDataDir = overrideDir ?? defaultUserDataDir;
    return {
      defaultUserDataDir,
      customDataDir: null,
      activeDataDir,
      databasePath: path.join(activeDataDir, DATABASE_FILE_NAME),
      isCustomDataDir: false,
      overriddenByEnvOrFlag: true,
      pointerFilePath
    };
  }

  const { pointer, warning } = readPointerFile(pointerFilePath);
  if (!pointer || !pointer.customDataDir) {
    return {
      defaultUserDataDir,
      customDataDir: null,
      activeDataDir: defaultUserDataDir,
      databasePath: path.join(defaultUserDataDir, DATABASE_FILE_NAME),
      isCustomDataDir: false,
      overriddenByEnvOrFlag: false,
      pointerFilePath,
      warning
    };
  }

  try {
    const validatedDir = validateCustomDataDir(pointer.customDataDir);
    const dataSubdir = path.join(validatedDir, DATA_SUBDIR_NAME);
    assertNotSymlink(dataSubdir, 'dir', DATA_SUBDIR_NAME);
    fs.mkdirSync(dataSubdir, { recursive: true });
    assertNotSymlink(dataSubdir, 'dir', DATA_SUBDIR_NAME);
    if (!isInsideOrEqual(fs.realpathSync(validatedDir), fs.realpathSync(dataSubdir))) {
      throw new AppError(
        ERROR_CODES.DATA_LOCATION_INVALID,
        `数据子目录 ${DATA_SUBDIR_NAME} 真实路径越界。`
      );
    }
    fs.accessSync(dataSubdir, fs.constants.W_OK);
    const databasePath = path.join(dataSubdir, DATABASE_FILE_NAME);
    assertNotSymlink(databasePath, 'file', DATABASE_FILE_NAME);
    return {
      defaultUserDataDir,
      customDataDir: validatedDir,
      activeDataDir: validatedDir,
      databasePath,
      isCustomDataDir: true,
      overriddenByEnvOrFlag: false,
      pointerFilePath
    };
  } catch (error) {
    return {
      defaultUserDataDir,
      customDataDir: pointer.customDataDir,
      activeDataDir: defaultUserDataDir,
      databasePath: path.join(defaultUserDataDir, DATABASE_FILE_NAME),
      isCustomDataDir: false,
      overriddenByEnvOrFlag: false,
      pointerFilePath,
      warning: `自定义应用数据目录不可访问（${pointer.customDataDir}：${formatSafeError(error)}），已临时回退到系统默认目录。`
    };
  }
}

export interface DataLocationManagerDeps {
  startup: StartupDataLocation;
  database: DailyPulseDatabase;
  getVaultPath: () => string | null;
  isVaultGitSyncEnabled?: () => boolean;
  ensureGitIgnore?: (vaultDir: string) => void;
}

export class DataLocationManager {
  private readonly deps: DataLocationManagerDeps;
  private inFlight = false;
  private pendingCustomDataDir: string | null;
  private requiresRestart = false;

  constructor(deps: DataLocationManagerDeps) {
    this.deps = deps;
    this.pendingCustomDataDir = deps.startup.customDataDir;
  }

  getInfo(): DataLocationInfo {
    const { startup, getVaultPath } = this.deps;
    const vaultPath = getVaultPath()?.trim() || null;
    const isSameAsVault = Boolean(
      vaultPath &&
        normalizePathForComparison(startup.activeDataDir) === normalizePathForComparison(vaultPath)
    );
    let databaseSizeBytes = 0;
    try {
      const stat = fs.statSync(startup.databasePath);
      if (stat.isFile()) {
        databaseSizeBytes = stat.size;
      }
    } catch {
      databaseSizeBytes = 0;
    }

    return {
      defaultUserDataDir: startup.defaultUserDataDir,
      customDataDir: startup.customDataDir,
      activeDataDir: startup.activeDataDir,
      activeDatabasePath: startup.databasePath,
      databaseSizeBytes,
      pendingCustomDataDir: this.pendingCustomDataDir,
      requiresRestart: this.requiresRestart,
      isSameAsVault,
      overriddenByEnvOrFlag: startup.overriddenByEnvOrFlag,
      pointerFilePath: startup.pointerFilePath,
      warning: startup.warning
    };
  }

  private assertMutable(): void {
    if (this.deps.startup.overriddenByEnvOrFlag) {
      throw new AppError(
        ERROR_CODES.DATA_LOCATION_INVALID,
        '当前运行在环境变量或命令行覆写 userData 模式下，不允许修改应用数据目录。'
      );
    }
  }

  private maybeEnsureVaultIgnore(targetDir: string): void {
    const vaultPath = this.deps.getVaultPath()?.trim();
    if (!vaultPath || !this.deps.ensureGitIgnore) return;
    try {
      const vaultExists = fs.statSync(vaultPath, { throwIfNoEntry: false })?.isDirectory();
      if (!vaultExists) return;
      const related =
        isInsideOrEqual(vaultPath, targetDir) || isInsideOrEqual(targetDir, vaultPath);
      const hasGit = fs.existsSync(path.join(vaultPath, '.git'));
      const syncEnabled = this.deps.isVaultGitSyncEnabled?.() === true;
      if (related && (hasGit || syncEnabled)) {
        this.deps.ensureGitIgnore(vaultPath);
      }
    } catch {
      // Non-fatal: VaultGitSyncService.prepare() will also ensure .gitignore rules.
    }
  }

  private async copyAndVerifyDatabase(
    srcDbPath: string,
    nextDbPath: string,
    overwriteExisting: boolean
  ): Promise<{ bytesCopied: number; sha256: string; backupPath?: string; existingDatabaseFound: boolean }> {
    this.deps.database.persistSync();
    if (!fs.existsSync(srcDbPath)) {
      throw new AppError(ERROR_CODES.DATA_LOCATION_VERIFY_FAILED, '当前数据库文件不存在，无法迁移。');
    }

    const nextDir = path.dirname(nextDbPath);
    assertNotSymlink(nextDir, 'dir', path.basename(nextDir) || nextDir);
    await fs.promises.mkdir(nextDir, { recursive: true });
    assertNotSymlink(nextDir, 'dir', path.basename(nextDir) || nextDir);
    await fs.promises.access(nextDir, fs.constants.W_OK);

    assertNotSymlink(nextDbPath, 'file', DATABASE_FILE_NAME);
    const existingDatabaseFound = fs.lstatSync(nextDbPath, { throwIfNoEntry: false }) !== undefined;
    if (existingDatabaseFound && !overwriteExisting) {
      throw new AppError(
        ERROR_CODES.DATA_LOCATION_TARGET_EXISTS,
        `目标目录已存在数据库文件（${nextDbPath}），请选择直接切换到已有数据或确认备份并覆盖。`
      );
    }

    rejectSidecars(nextDbPath);
    const timestamp = formatBackupTimestamp();
    if (existingDatabaseFound && overwriteExisting) {
      const targetBakPath = `${nextDbPath}.${timestamp}.bak`;
      await fs.promises.copyFile(nextDbPath, targetBakPath);
    }

    if (this.deps.database.native) {
      const backupPath = srcDbPath + '.migrated-' + crypto.randomUUID() + '.bak';
      const stage = nextDbPath + '.' + crypto.randomUUID() + '.tmp';
      this.deps.database.snapshot(backupPath);
      try {
        await fs.promises.copyFile(backupPath, stage, fs.constants.COPYFILE_EXCL);
        const sha256 = await hashFile(backupPath);
        if (sha256 !== await hashFile(stage)) throw new AppError(ERROR_CODES.DATA_LOCATION_VERIFY_FAILED, '数据库摘要不一致');
        NativeStore.verify(stage, true);
        const bytesCopied = (await fs.promises.stat(stage)).size;
        rejectSidecars(nextDbPath);
        await fs.promises.rename(stage, nextDbPath);
        return { bytesCopied, sha256, backupPath, existingDatabaseFound };
      } finally {
        await fs.promises.rm(stage, { force: true });
      }
    }

    const srcBytes = await fs.promises.readFile(srcDbPath);
    const srcSize = srcBytes.byteLength;
    const srcSha256 = crypto.createHash('sha256').update(srcBytes).digest('hex');

    const tmpPath = `${nextDbPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fs.promises.writeFile(tmpPath, srcBytes);
      const tmpStat = await fs.promises.stat(tmpPath);
      if (tmpStat.size !== srcSize) {
        throw new AppError(
          ERROR_CODES.DATA_LOCATION_VERIFY_FAILED,
          `迁移校验失败：目标文件大小不一致（${tmpStat.size} !== ${srcSize}）。`
        );
      }

      const tmpBytes = await fs.promises.readFile(tmpPath);
      const tmpSha256 = crypto.createHash('sha256').update(tmpBytes).digest('hex');
      if (tmpSha256 !== srcSha256) {
        throw new AppError(
          ERROR_CODES.DATA_LOCATION_VERIFY_FAILED,
          '迁移校验失败：目标文件 SHA-256 摘要不一致。'
        );
      }

      const integrity = await verifySqliteFileIntegrity(tmpPath, {
        requireSchemaMigrations: true
      });
      if (!integrity.ok) {
        throw new AppError(
          ERROR_CODES.DATA_LOCATION_VERIFY_FAILED,
          integrity.error ?? '迁移校验失败：目标 SQLite 文件损坏。'
        );
      }

      await fs.promises.rename(tmpPath, nextDbPath);
    } catch (error) {
      await fs.promises.unlink(tmpPath).catch(() => {});
      throw error;
    }

    const backupPath = `${srcDbPath}.migrated-${timestamp}.bak`;
    await fs.promises.copyFile(srcDbPath, backupPath);

    return {
      bytesCopied: srcSize,
      sha256: srcSha256,
      backupPath,
      existingDatabaseFound
    };
  }

  async changeLocation(input: ChangeDataLocationInput): Promise<ChangeDataLocationResult> {
    if (this.inFlight) {
      throw new AppError(ERROR_CODES.DATA_LOCATION_BUSY, '正在迁移或切换应用数据目录，请稍后重试。');
    }
    this.inFlight = true;
    try {
      this.assertMutable();
      if (!input || typeof input !== 'object') {
        throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '请求参数无效。');
      }
      if (input.mode !== 'migrate' && input.mode !== 'switch') {
        throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '不支持的变更模式。');
      }

      const targetDir = validateCustomDataDir(input.targetDir);
      if (
        normalizePathForComparison(targetDir) ===
        normalizePathForComparison(this.deps.startup.defaultUserDataDir)
      ) {
        throw new AppError(
          ERROR_CODES.DATA_LOCATION_INVALID,
          '该目录为系统默认目录，如需恢复默认请点击「恢复系统默认位置」。'
        );
      }

      const nextDataSubdir = path.join(targetDir, DATA_SUBDIR_NAME);
      const nextDbPath = path.join(nextDataSubdir, DATABASE_FILE_NAME);
      const activeDbPath = this.deps.startup.databasePath;
      if (
        normalizePathForComparison(nextDbPath) === normalizePathForComparison(activeDbPath)
      ) {
        throw new AppError(ERROR_CODES.DATA_LOCATION_INVALID, '目标目录与当前生效目录相同。');
      }

      try {
        assertNotSymlink(nextDataSubdir, 'dir', DATA_SUBDIR_NAME);
        await fs.promises.mkdir(nextDataSubdir, { recursive: true });
        assertNotSymlink(nextDataSubdir, 'dir', DATA_SUBDIR_NAME);
        if (!isInsideOrEqual(fs.realpathSync(targetDir), fs.realpathSync(nextDataSubdir))) {
          throw new AppError(
            ERROR_CODES.DATA_LOCATION_INVALID,
            `数据子目录 ${DATA_SUBDIR_NAME} 真实路径越界。`
          );
        }
        await fs.promises.access(nextDataSubdir, fs.constants.W_OK);
        assertNotSymlink(nextDbPath, 'file', DATABASE_FILE_NAME);
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        throw new AppError(
          ERROR_CODES.DATA_LOCATION_INVALID,
          `无法创建或写入目标数据目录：${formatSafeError(error)}`
        );
      }

      if (input.mode === 'migrate') {
        const copied = await this.copyAndVerifyDatabase(
          activeDbPath,
          nextDbPath,
          input.overwriteExisting === true
        );
        await writePointerFileAtomic(this.deps.startup.pointerFilePath, targetDir);
        this.maybeEnsureVaultIgnore(targetDir);
        this.pendingCustomDataDir = targetDir;
        this.requiresRestart = true;
        return {
          ok: true,
          mode: 'migrate',
          requiresRestart: true,
          activeDatabasePath: activeDbPath,
          nextDatabasePath: nextDbPath,
          backupPath: copied.backupPath,
          existingDatabaseFound: copied.existingDatabaseFound,
          bytesCopied: copied.bytesCopied,
          sha256: copied.sha256,
          message: '应用数据已安全迁移并通过完整性校验，请重启应用以生效。'
        };
      }

      // mode === 'switch'
      this.deps.database.persistSync();
      const existingDatabaseFound = fs.existsSync(nextDbPath);
      rejectSidecars(nextDbPath);
      if (existingDatabaseFound && this.deps.database.native) {
        NativeStore.verify(nextDbPath, true);
      } else if (existingDatabaseFound) {
        const integrity = await verifySqliteFileIntegrity(nextDbPath, {
          requireSchemaMigrations: true
        });
        if (!integrity.ok) {
          throw new AppError(
            ERROR_CODES.DATA_LOCATION_VERIFY_FAILED,
            `目标目录中的现有数据库无法通过完整性校验，已拒绝切换：${integrity.error ?? '未知错误'}`
          );
        }
      }

      await writePointerFileAtomic(this.deps.startup.pointerFilePath, targetDir);
      this.maybeEnsureVaultIgnore(targetDir);
      this.pendingCustomDataDir = targetDir;
      this.requiresRestart = true;
      return {
        ok: true,
        mode: 'switch',
        requiresRestart: true,
        activeDatabasePath: activeDbPath,
        nextDatabasePath: nextDbPath,
        existingDatabaseFound,
        message: existingDatabaseFound
          ? '已校验并指向目标目录的已有数据库，请重启应用生效。'
          : '已指向新空数据目录（重启后将初始化全新数据库），请重启应用生效。'
      };
    } finally {
      this.inFlight = false;
    }
  }

  async resetLocation(options: ResetDataLocationOptions = {}): Promise<ChangeDataLocationResult> {
    if (this.inFlight) {
      throw new AppError(ERROR_CODES.DATA_LOCATION_BUSY, '正在迁移或切换应用数据目录，请稍后重试。');
    }
    this.inFlight = true;
    try {
      this.assertMutable();
      const activeDbPath = this.deps.startup.databasePath;
      const defaultDbPath = path.join(this.deps.startup.defaultUserDataDir, DATABASE_FILE_NAME);
      const isAlreadyDefault =
        normalizePathForComparison(activeDbPath) === normalizePathForComparison(defaultDbPath);

      if (options.migrateBack === true && !isAlreadyDefault) {
        const copied = await this.copyAndVerifyDatabase(
          activeDbPath,
          defaultDbPath,
          options.overwriteExisting === true
        );
        await writePointerFileAtomic(this.deps.startup.pointerFilePath, null);
        this.pendingCustomDataDir = null;
        this.requiresRestart = true;
        return {
          ok: true,
          mode: 'migrate',
          requiresRestart: true,
          activeDatabasePath: activeDbPath,
          nextDatabasePath: defaultDbPath,
          backupPath: copied.backupPath,
          existingDatabaseFound: copied.existingDatabaseFound,
          bytesCopied: copied.bytesCopied,
          sha256: copied.sha256,
          message: '已将数据库安全迁移回系统默认目录，请重启应用以生效。'
        };
      }

      await writePointerFileAtomic(this.deps.startup.pointerFilePath, null);
      const hadPendingCustom = Boolean(this.pendingCustomDataDir);
      const needsRestart = !isAlreadyDefault;
      this.pendingCustomDataDir = null;
      this.requiresRestart = needsRestart;
      return {
        ok: true,
        mode: 'switch',
        requiresRestart: needsRestart,
        activeDatabasePath: activeDbPath,
        nextDatabasePath: defaultDbPath,
        existingDatabaseFound: fs.existsSync(defaultDbPath),
        message: needsRestart
          ? '已恢复指向系统默认数据目录，请重启应用生效。'
          : hadPendingCustom
            ? '已取消待生效的数据目录变更，继续使用系统默认数据目录（无需重启）。'
            : '当前已使用系统默认数据目录。'
      };
    } finally {
      this.inFlight = false;
    }
  }
}
