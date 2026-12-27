import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { DailyPulseDatabase, MIGRATIONS, SettingsRepository } from '@main/storage';

const REQUIRED_TABLES = [
  'schema_migrations',
  'app_settings',
  'secrets',
  'quick_notes',
  'wechat_imports',
  'scheduled_jobs',
  'job_runs',
  'app_activity_samples',
  'collector_snapshots',
  'summary_records',
  'growth_milestones'
];

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-pulse-db-'));
  tempDirs.push(dir);
  return dir;
}

function collectYamlFiles(rootDir: string): string[] {
  const found: string[] = [];
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.git' ||
      entry.name === 'out' ||
      entry.name === 'release' ||
      entry.name === 'dist'
    ) {
      continue;
    }
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectYamlFiles(fullPath));
    } else if (/\.ya?ml$/i.test(entry.name)) {
      found.push(fullPath);
    }
  }
  return found;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('DailyPulseDatabase & SettingsRepository', () => {
  it('creates all 10 PRD v1 tables in memory mode', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const rows = db.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
      );
      const tableNames = new Set(rows.map((r) => r.name));
      for (const table of REQUIRED_TABLES) {
        expect(tableNames.has(table), `missing table ${table}`).toBe(true);
      }

      const migrationRow = db.get<{ version: number; name: string }>(
        'SELECT version, name FROM schema_migrations WHERE version = 1'
      );
      expect(migrationRow).toEqual({ version: 1, name: 'v1_initial_schema' });
    } finally {
      await db.close();
    }
  });

  it('persists writes to disk, preserves data across reopen, and runs migrations idempotently', async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, 'nested', 'dailypulse.sqlite');

    const db1 = await DailyPulseDatabase.open({ filePath: dbPath });
    const settings1 = new SettingsRepository(db1);
    await settings1.setSection('vault.config', {
      vaultPath: '/tmp/my-vault',
      autoWatch: false,
      backupBeforeRepair: true
    });
    await db1.close();

    expect(fs.existsSync(dbPath)).toBe(true);

    const db2 = await DailyPulseDatabase.open({ filePath: dbPath });
    try {
      const settings2 = new SettingsRepository(db2);
      const loaded = settings2.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
      expect(loaded).toEqual({
        storageMode: 'local',
        feishuBase: DEFAULT_APP_SETTINGS['vault.config'].feishuBase,
        gitSync: DEFAULT_APP_SETTINGS['vault.config'].gitSync,
        vaultPath: '/tmp/my-vault',
        autoWatch: false,
        backupBeforeRepair: true
      });

      const migrations = db2.all<{ version: number }>('SELECT version FROM schema_migrations');
      expect(migrations).toHaveLength(MIGRATIONS.length);

      const allSettings = settings2.getAll();
      expect(allSettings['mobileBridge.config']).toEqual({ enabled: false, port: 38420, bindMode: 'loopback' });
      expect(allSettings['system.config'].quickNoteShortcut).toBe('CommandOrControl+Shift+N');
      expect(allSettings['collectors.config'].aiSessions.localSources).toEqual(DEFAULT_APP_SETTINGS['collectors.config'].aiSessions.localSources);
      expect(allSettings['collectors.config'].aiSessions.localSources.workbuddy).toBe(true);
      expect(allSettings['collectors.config'].aiSessions.localSources.qianwen).toBe(true);
      expect(allSettings['collectors.config'].aiSessions.localSources.claudeDesktop).toBe(true);
    } finally {
      await db2.close();
    }
  });

  it('rolls back transaction on error and supports nested savepoints', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      expect(() => {
        db.transaction(() => {
          db.run(
            'INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)',
            ['tx.shouldRollback', JSON.stringify({ ok: true }), new Date().toISOString()]
          );
          throw new Error('simulated failure');
        });
      }).toThrow('simulated failure');

      const rolledBack = db.get('SELECT * FROM app_settings WHERE key = ?', ['tx.shouldRollback']);
      expect(rolledBack).toBeUndefined();

      db.transaction(() => {
        db.run(
          'INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)',
          ['tx.outer', JSON.stringify({ kept: true }), new Date().toISOString()]
        );
        expect(() => {
          db.transaction(() => {
            db.run(
              'INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)',
              ['tx.inner', JSON.stringify({ kept: false }), new Date().toISOString()]
            );
            throw new Error('inner failure');
          });
        }).toThrow('inner failure');
      });

      expect(db.get('SELECT * FROM app_settings WHERE key = ?', ['tx.outer'])).toBeDefined();
      expect(db.get('SELECT * FROM app_settings WHERE key = ?', ['tx.inner'])).toBeUndefined();
    } finally {
      await db.close();
    }
  });

  it('persists synchronously via persistSync', async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, 'sync.sqlite');

    const db1 = await DailyPulseDatabase.open({ filePath: dbPath });
    db1.run('INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)', [
      'sync.key',
      JSON.stringify({ saved: 42 }),
      new Date().toISOString()
    ]);
    db1.persistSync();
    await db1.close();

    const db2 = await DailyPulseDatabase.open({ filePath: dbPath });
    try {
      const row = db2.get<{ value_json: string }>(
        'SELECT value_json FROM app_settings WHERE key = ?',
        ['sync.key']
      );
      expect(row ? JSON.parse(row.value_json) : null).toEqual({ saved: 42 });
    } finally {
      await db2.close();
    }
  });

  it('contains zero .yml or .yaml files in repository root and src/', () => {
    const repoRoot = process.cwd();
    expect(collectYamlFiles(repoRoot)).toEqual([]);
  });

  it('coalesces db.run() followed by await db.persist() into a single disk rename', async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, 'coalesce.sqlite');
    const db = await DailyPulseDatabase.open({ filePath: dbPath });
    const renameSpy = vi.spyOn(fs.promises, 'rename');

    try {
      db.run('INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)', [
        'coalesce.k1',
        JSON.stringify({ v: 1 }),
        new Date().toISOString()
      ]);
      await db.persist();
      // Let any scheduled microtask settle.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(renameSpy).toHaveBeenCalledTimes(1);
    } finally {
      renameSpy.mockRestore();
      await db.close();
    }
  });

  it('catches background schedulePersist() failures without unhandled rejections and recovers', async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, 'recover.sqlite');
    const db = await DailyPulseDatabase.open({ filePath: dbPath });

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const originalWriteFile = fs.promises.writeFile.bind(fs.promises);
    const writeSpy = vi
      .spyOn(fs.promises, 'writeFile')
      .mockRejectedValueOnce(new Error('disk temporarily unavailable'))
      .mockImplementation(originalWriteFile);

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      db.run('INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)', [
        'recover.k1',
        JSON.stringify({ ok: true }),
        new Date().toISOString()
      ]);
      await new Promise((resolve) => setTimeout(resolve, 30));

      expect(unhandled).toHaveLength(0);
      expect(errorSpy).toHaveBeenCalled();

      await db.persist();
    } finally {
      process.off('unhandledRejection', onUnhandled);
      writeSpy.mockRestore();
      errorSpy.mockRestore();
      await db.close();
    }

    const reopened = await DailyPulseDatabase.open({ filePath: dbPath });
    try {
      const row = reopened.get<{ value_json: string }>(
        'SELECT value_json FROM app_settings WHERE key = ?',
        ['recover.k1']
      );
      expect(row ? JSON.parse(row.value_json) : null).toEqual({ ok: true });
    } finally {
      await reopened.close();
    }
  });

  it('prevents an in-flight async persist() from overwriting a newer persistSync() snapshot', async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, 'sync-guard.sqlite');
    const db = await DailyPulseDatabase.open({ filePath: dbPath });

    const originalWriteFile = fs.promises.writeFile.bind(fs.promises);
    let releaseStaleWrite!: () => void;
    let staleWriteStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      staleWriteStarted = resolve;
    });
    const gatePromise = new Promise<void>((resolve) => {
      releaseStaleWrite = resolve;
    });

    const writeSpy = vi
      .spyOn(fs.promises, 'writeFile')
      .mockImplementationOnce(async (file, data, options) => {
        await originalWriteFile(file, data, options);
        staleWriteStarted();
        await gatePromise;
      })
      .mockImplementation(originalWriteFile);

    try {
      db.run('INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)', [
        'version.key',
        JSON.stringify({ version: 'stale-v1' }),
        new Date().toISOString()
      ]);
      const inFlightPersist = db.persist();
      await startedPromise;

      db.run('INSERT OR REPLACE INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)', [
        'version.key',
        JSON.stringify({ version: 'fresh-sync-v2' }),
        new Date().toISOString()
      ]);
      db.persistSync({ markExiting: true });

      releaseStaleWrite();
      await inFlightPersist;
    } finally {
      writeSpy.mockRestore();
      await db.close();
    }

    const reopened = await DailyPulseDatabase.open({ filePath: dbPath });
    try {
      const row = reopened.get<{ value_json: string }>(
        'SELECT value_json FROM app_settings WHERE key = ?',
        ['version.key']
      );
      expect(row ? JSON.parse(row.value_json) : null).toEqual({ version: 'fresh-sync-v2' });
    } finally {
      await reopened.close();
    }
  });
});
