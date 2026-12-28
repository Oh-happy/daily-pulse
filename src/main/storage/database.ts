import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic, type SqlValue } from 'sql.js';
import { formatSafeError } from '@shared/types';
import { CURRENT_SCHEMA_VERSION, MIGRATIONS, runMigrations } from './migrations';

import { NativeStore } from './native-store';

export interface DatabaseOptions {
  engine?: 'native' | 'wasm';
  /** 磁盘文件路径；传 ':memory:' 时仅内存运行（用于单测） */
  filePath: string;
  /** 可选覆盖 sql-wasm.wasm 路径，确保打包后与单测环境均可定位 */
  wasmLocateFile?: (file: string) => string;
}

export interface PersistSyncOptions {
  /** 标记应用正在退出，阻止在途异步 persist() 覆盖最新同步快照 */
  markExiting?: boolean;
}

let defaultSqlPromise: Promise<SqlJsStatic> | null = null;
let tmpSequence = 0;

function normalizeAsarUnpacked(candidatePath: string): string {
  const segmentPattern = /([\\/])app\.asar([\\/])/;
  if (segmentPattern.test(candidatePath)) {
    const unpacked = candidatePath.replace(segmentPattern, '$1app.asar.unpacked$2');
    if (fs.existsSync(unpacked)) {
      return unpacked;
    }
  }
  if (candidatePath.includes('app.asar') && !candidatePath.includes('app.asar.unpacked')) {
    const unpacked = candidatePath.replace('app.asar', 'app.asar.unpacked');
    if (fs.existsSync(unpacked)) {
      return unpacked;
    }
  }
  return candidatePath;
}

export function resolveSqlJsWasmPath(file: string): string {
  const candidates: string[] = [];

  try {
    const req =
      typeof require === 'function'
        ? require
        : createRequire(path.join(process.cwd(), 'package.json'));
    const resolved = req.resolve(`sql.js/dist/${file}`);
    candidates.push(normalizeAsarUnpacked(resolved));
  } catch {
    // Fall through to filesystem probing below.
  }

  candidates.push(path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', file));

  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    candidates.push(
      path.join(resourcesPath, 'app.asar.unpacked', 'node_modules', 'sql.js', 'dist', file)
    );
    candidates.push(path.join(resourcesPath, 'node_modules', 'sql.js', 'dist', file));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(`Unable to locate sql.js WASM file "${file}". Checked: ${candidates.join(', ')}`);
}

function getSqlModule(wasmLocateFile?: (file: string) => string): Promise<SqlJsStatic> {
  if (wasmLocateFile) {
    return initSqlJs({ locateFile: wasmLocateFile });
  }
  if (!defaultSqlPromise) {
    defaultSqlPromise = initSqlJs({ locateFile: resolveSqlJsWasmPath }).catch((err) => {
      defaultSqlPromise = null;
      throw err;
    });
  }
  return defaultSqlPromise;
}

export function loadSqlJs(wasmLocateFile?: (file: string) => string): Promise<SqlJsStatic> {
  return getSqlModule(wasmLocateFile);
}

export interface VerifySqliteOptions {
  requireSchemaMigrations?: boolean;
  maxBytes?: number;
  wasmLocateFile?: (file: string) => string;
}

export async function verifySqliteFileIntegrity(
  filePath: string,
  options: VerifySqliteOptions = {}
): Promise<{ ok: boolean; error?: string; sizeBytes?: number }> {
  const maxBytes = options.maxBytes ?? 512 * 1024 * 1024;
  const requireSchemaMigrations = options.requireSchemaMigrations !== false;

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch (error) {
    return { ok: false, error: `无法访问 SQLite 文件：${formatSafeError(error)}` };
  }
  if (!stat.isFile()) {
    return { ok: false, error: '目标路径不是普通文件。' };
  }
  if (stat.size <= 0) {
    return { ok: false, error: 'SQLite 文件为空。' };
  }
  if (stat.size > maxBytes) {
    return {
      ok: false,
      error: `SQLite 文件过大（${stat.size} 字节，上限 ${maxBytes} 字节）。`
    };
  }

  let db: SqlJsDatabase | null = null;
  try {
    const buffer = await fs.promises.readFile(filePath);
    const SQL = await loadSqlJs(options.wasmLocateFile);
    db = new SQL.Database(new Uint8Array(buffer));

    const checkRows = db.exec('PRAGMA integrity_check;');
    const values = checkRows[0]?.values ?? [];
    if (values.length === 0 || !values.every((row) => String(row[0] ?? '').toLowerCase() === 'ok')) {
      const detail = values.map((row) => String(row[0] ?? '')).join('; ') || '空结果';
      return { ok: false, error: `SQLite 完整性校验未通过：${detail}` };
    }

    if (requireSchemaMigrations) {
      const migRows = db.exec('SELECT COUNT(*) AS cnt FROM schema_migrations;');
      const count = Number(migRows[0]?.values?.[0]?.[0] ?? 0);
      if (!Number.isFinite(count) || count < 1) {
        return { ok: false, error: 'SQLite 缺少有效的 schema_migrations 记录。' };
      }
    }

    return { ok: true, sizeBytes: stat.size };
  } catch (error) {
    return { ok: false, error: `SQLite 文件校验失败：${formatSafeError(error)}` };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error on broken database handle.
    }
  }
}

function normalizeParams(params?: unknown[]): SqlValue[] {
  if (!params) {
    return [];
  }
  return params.map((value) => {
    if (value === undefined) {
      return null;
    }
    if (typeof value === 'boolean') {
      return value ? 1 : 0;
    }
    return value as SqlValue;
  });
}

function isNonMutatingControlSql(sql: string): boolean {
  const trimmed = sql.trimStart().toUpperCase();
  return (
    trimmed.startsWith('BEGIN') ||
    trimmed.startsWith('COMMIT') ||
    trimmed.startsWith('ROLLBACK') ||
    trimmed.startsWith('SAVEPOINT') ||
    trimmed.startsWith('RELEASE') ||
    trimmed.startsWith('PRAGMA') ||
    trimmed.startsWith('SELECT')
  );
}

export class DailyPulseDatabase {
  private readonly db: SqlJsDatabase | NativeStore;

  get native(): boolean {
    return this.db instanceof NativeStore;
  }
  private readonly filePath: string;
  private transactionDepth = 0;
  private savepointCounter = 0;
  private writeVersion = 0;
  private materialEpoch = 0;

  /** In-memory invalidation token for active material receipts.
   * Even rolled-back writes conservatively invalidate them. No persistence
   * needed: material receipts are scoped to the current process/workspace. */
  get materialContentRevision(): number { return this.materialEpoch; }
  private persistedVersion = 0;
  private dirty = false;
  private persistGeneration = 0;
  private persistInFlight: Promise<void> | null = null;
  private inFlightTargetVersion = 0;
  private persistScheduled = false;
  private exiting = false;
  private closed = false;

  private constructor(db: SqlJsDatabase | NativeStore, filePath: string) {
    this.db = db;
    this.filePath = filePath;
  }

  static async open(options: DatabaseOptions): Promise<DailyPulseDatabase> {
    if (options.engine === 'native') {
      const disk = options.filePath !== ':memory:';
      const existing = disk && fs.existsSync(options.filePath);
      if (disk) await fs.promises.mkdir(path.dirname(options.filePath), { recursive: true });
      const db = new NativeStore(options.filePath);
      const instance = new DailyPulseDatabase(db, options.filePath);
      try {
        if (instance.hasPendingMigrations()) {
          if (existing) await instance.backupBeforeSchemaMigration();
          instance.transaction(() => runMigrations(instance));
        }
        return instance;
      } catch (error) {
        db.close();
        throw error;
      }
    }
    const SQL = await getSqlModule(options.wasmLocateFile);
    const isMemory = options.filePath === ':memory:';
    const fileExisted = !isMemory && fs.existsSync(options.filePath);

    let db: SqlJsDatabase;
    let original: Buffer | undefined;
    if (fileExisted) {
      original = await fs.promises.readFile(options.filePath);
      db = new SQL.Database(new Uint8Array(original));
    } else {
      db = new SQL.Database();
    }

    const instance = new DailyPulseDatabase(db, options.filePath);
    instance.execRaw('PRAGMA foreign_keys = ON;');
    let migrated: boolean;
    try {
      const pending = instance.hasPendingMigrations();
      if (pending && original) await instance.backupBeforeSchemaMigration(original);
      migrated = pending && instance.transaction(() => runMigrations(instance));
    } catch (error) {
      db.close();
      throw error;
    }

    if (!isMemory && (!fileExisted || migrated)) {
      if (!instance.dirty) {
        instance.markDirty();
      }
      await instance.persist();
    }

    return instance;
  }

  private hasPendingMigrations(): boolean {
    if (!this.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'")) return true;
    const versions = new Set(this.all<{version:number}>('SELECT version FROM schema_migrations').map(row => row.version));
    return MIGRATIONS.some(migration => !versions.has(migration.version));
  }

  /** Preserve a verified pre-upgrade database outside the Vault (exact bytes with wasm, consistent snapshot with native). */
  private async backupBeforeSchemaMigration(original?: Buffer): Promise<void> {
    const check = this.get<{ quick_check: string }>('PRAGMA quick_check');
    if (check?.quick_check !== 'ok') throw new Error('数据升级前完整性校验失败，数据库未修改。');
    const folder = path.join(path.dirname(this.filePath), '.migration-backups');
    await fs.promises.mkdir(folder, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const directory = await fs.promises.lstat(folder);
    if (!directory.isDirectory() || directory.isSymbolicLink()) {
      throw new Error('数据迁移备份目录不可用，数据库未修改。');
    }
    const backup = path.join(folder, `${path.basename(this.filePath)}.before-schema-v${CURRENT_SCHEMA_VERSION}-${randomUUID()}.bak`);
    if (!original) {
      this.snapshot(backup);
      return;
    }
    const fd = await fs.promises.open(backup, 'wx', 0o600);
    try {
      await fd.writeFile(original);
      await fd.sync();
    } finally {
      await fd.close();
    }
    if (!(await fs.promises.readFile(backup)).equals(original)) {
      throw new Error('数据迁移备份校验失败，数据库未修改。');
    }
  }

  /** Internal helper for migrations & transaction control without auto-scheduling persists. */
  snapshot(destination: string): void {
    this.assertOpen();
    if (!(this.db instanceof NativeStore) || this.transactionDepth) throw new Error('需要事务外的原生连接');
    this.db.snapshot(destination);
  }

  execRaw(sql: string, params?: unknown[]): void {
    this.assertOpen();
    if (params && params.length > 0) {
      this.db.run(sql, normalizeParams(params));
    } else {
      this.db.run(sql);
    }
    if (/\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE(?:\s+INTO)?|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(?:main\.)?["\`\[]?(?:workdesk_outcomes|workdesk_records|workdesk_task_meta|workdesk_events|collector_snapshots|secrets)\b/i.test(sql)) {
      this.materialEpoch += 1;
    }
  }

  run(sql: string, params?: unknown[]): void {
    this.assertOpen();
    this.execRaw(sql, params);
    if (!this.native && this.transactionDepth === 0 && !isNonMutatingControlSql(sql)) {
      this.markDirty();
      this.schedulePersist();
    }
  }

  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): T | undefined {
    this.assertOpen();
    if (this.db instanceof NativeStore) return this.db.get<T>(sql, normalizeParams(params));
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(normalizeParams(params));
      if (!stmt.step()) {
        return undefined;
      }
      return stmt.getAsObject() as T;
    } finally {
      stmt.free();
    }
  }

  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[] {
    this.assertOpen();
    if (this.db instanceof NativeStore) return this.db.all<T>(sql, normalizeParams(params));
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(normalizeParams(params));
      const rows: T[] = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  transaction<T>(fn: () => T): T {
    this.assertOpen();
    const depth = this.transactionDepth;
    const savepointName = `sp_${++this.savepointCounter}`;

    if (depth === 0) {
      this.execRaw('BEGIN');
    } else {
      this.execRaw(`SAVEPOINT ${savepointName}`);
    }

    this.transactionDepth += 1;
    let succeeded = false;
    try {
      const result = fn();
      if (depth === 0) {
        this.execRaw('COMMIT');
      } else {
        this.execRaw(`RELEASE SAVEPOINT ${savepointName}`);
      }
      succeeded = true;
      return result;
    } catch (error) {
      if (depth === 0) {
        try {
          this.execRaw('ROLLBACK');
        } catch {
          // Ignore rollback failure if SQLite already rolled back.
        }
      } else {
        try {
          this.execRaw(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          this.execRaw(`RELEASE SAVEPOINT ${savepointName}`);
        } catch {
          // Ignore savepoint rollback failure.
        }
      }
      throw error;
    } finally {
      this.transactionDepth = depth;
      if (!this.native && succeeded && depth === 0) {
        this.markDirty();
        this.schedulePersist();
      }
    }
  }

  /** 将内存数据库原子写入 filePath（.tmp + rename），支持 dirty 去重合并；':memory:' 时为 no-op */
  persist(): Promise<void> {
    if (this.db instanceof NativeStore) return Promise.resolve();
    const wasm = this.db;
    if (this.closed || this.exiting || this.filePath === ':memory:') {
      return Promise.resolve();
    }
    this.persistScheduled = false;

    if (!this.dirty || this.persistedVersion >= this.writeVersion) {
      return this.persistInFlight ?? Promise.resolve();
    }
    if (this.persistInFlight && this.inFlightTargetVersion >= this.writeVersion) {
      return this.persistInFlight;
    }

    const previous = this.persistInFlight ?? Promise.resolve();
    const flushPromise = previous
      .catch(() => {
        // Keep the internal chain settled so future persists still execute,
        // while callers awaiting `flushPromise` still receive any error.
      })
      .then(async () => {
        while (
          !this.closed &&
          !this.exiting &&
          this.dirty &&
          this.persistedVersion < this.writeVersion
        ) {
          const targetVersion = this.writeVersion;
          const generation = this.persistGeneration;
          this.inFlightTargetVersion = targetVersion;

          const data = Buffer.from(wasm.export());
          const dir = path.dirname(this.filePath);
          await fs.promises.mkdir(dir, { recursive: true });
          if (this.closed || this.exiting || this.persistGeneration !== generation) {
            return;
          }

          const tmpPath = `${this.filePath}.${process.pid}.${++tmpSequence}.tmp`;
          try {
            await fs.promises.writeFile(tmpPath, data);
            if (this.closed || this.exiting || this.persistGeneration !== generation) {
              try {
                await fs.promises.unlink(tmpPath);
              } catch {
                // Best-effort cleanup of stale temp file.
              }
              return;
            }
            await fs.promises.rename(tmpPath, this.filePath);
          } catch (error) {
            try {
              await fs.promises.unlink(tmpPath);
            } catch {
              // Best-effort cleanup of temp file.
            }
            throw error;
          }

          if (this.persistGeneration === generation) {
            this.persistedVersion = Math.max(this.persistedVersion, targetVersion);
            if (this.persistedVersion >= this.writeVersion) {
              this.dirty = false;
            }
          }
        }
      });

    this.persistInFlight = flushPromise;
    const clearInFlight = () => {
      if (this.persistInFlight === flushPromise) {
        this.persistInFlight = null;
        this.inFlightTargetVersion = 0;
      }
    };
    flushPromise.then(clearInFlight, clearInFlight);

    return flushPromise;
  }

  /** 同步落盘，用于 Electron before-quit 钩子，并推进写代数防止在途异步写回滚 */
  persistSync(options?: PersistSyncOptions): void {
    if (this.db instanceof NativeStore) return;
    if (this.closed || this.filePath === ':memory:') {
      return;
    }
    if (options?.markExiting) {
      this.exiting = true;
    }
    this.persistGeneration += 1;
    this.persistScheduled = false;

    if (!this.dirty && this.persistedVersion >= this.writeVersion && fs.existsSync(this.filePath)) {
      return;
    }

    const targetVersion = this.writeVersion;
    const data = Buffer.from(this.db.export());
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${++tmpSequence}.tmp`;
    try {
      fs.writeFileSync(tmpPath, data);
      fs.renameSync(tmpPath, this.filePath);
    } catch (error) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Best-effort cleanup.
      }
      throw error;
    }

    this.persistedVersion = Math.max(this.persistedVersion, targetVersion);
    if (this.persistedVersion >= this.writeVersion) {
      this.dirty = false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.persistScheduled = false;
    if (this.persistInFlight) {
      await this.persistInFlight.catch(() => {
        // Best-effort drain before final flush.
      });
    }
    if (this.dirty && !this.exiting) {
      await this.persist();
    }
    this.closed = true;
    this.db.close();
  }

  private markDirty(): void {
    this.writeVersion += 1;
    this.dirty = true;
  }

  private schedulePersist(): void {
    if (this.closed || this.exiting || this.filePath === ':memory:' || this.persistScheduled) {
      return;
    }
    this.persistScheduled = true;
    queueMicrotask(() => {
      if (!this.persistScheduled || this.closed || this.exiting) {
        return;
      }
      this.persistScheduled = false;
      void this.persist().catch((error) => {
        console.error('[DailyPulseDatabase] Background persist failed:', error);
      });
    });
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('DailyPulseDatabase is already closed.');
    }
  }
}
