import fs from 'node:fs';
import type SQLite from 'libsql';
import type { SqlValue } from 'sql.js';

// Lazy loading keeps normal startup independent of the experimental binary.
export class NativeStore {
  private readonly db: SQLite.Database;

  constructor(file: string) {
    const Driver = require('libsql') as typeof SQLite;
    this.db = new Driver(file);
    try {
      this.db.exec('PRAGMA busy_timeout=750; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
      // Keep the database readable by sql.js after a clean shutdown.
      if (file !== ':memory:' && this.get<{ journal_mode: string }>('PRAGMA journal_mode=DELETE')?.journal_mode !== 'delete') {
        throw new Error('无法切换到兼容日志模式');
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  run(sql: string, params?: SqlValue[]) {
    if (params?.length) this.db.prepare(sql).run(params);
    else this.db.exec(sql);
  }

  get<T>(sql: string, params: SqlValue[] = []): T | undefined {
    const row = this.db.prepare(sql).get(params) as Record<string, unknown> | undefined;
    if (row) delete row._metadata;
    return row as T | undefined;
  }

  all<T>(sql: string, params: SqlValue[] = []): T[] {
    return this.db.prepare(sql).all(params) as T[];
  }

  snapshot(destination: string) {
    fs.closeSync(fs.openSync(destination, 'wx', 0o600));
    try {
      this.db.prepare('VACUUM INTO ?').run(destination);
      NativeStore.verify(destination);
    } catch (error) {
      fs.rmSync(destination, { force: true });
      throw error;
    }
  }

  static verify(file: string, requireSchema = false) {
    const Driver = require('libsql') as typeof SQLite;
    const check = new Driver(file);
    try {
      check.exec('PRAGMA query_only=ON');
      if (requireSchema && !check.prepare('SELECT 1 FROM schema_migrations LIMIT 1').get()) {
        throw new Error('数据库缺少迁移记录');
      }
      const rows = check.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
      if (rows.length !== 1 || rows[0].integrity_check !== 'ok') throw new Error('SQLite 完整性校验失败');
    } finally {
      check.close();
    }
  }

  close() { this.db.close(); }
}
