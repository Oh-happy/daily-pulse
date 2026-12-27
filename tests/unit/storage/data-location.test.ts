import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureVaultGitIgnore } from '@main/markdown/git-sync';
import {
  DATA_SUBDIR_NAME,
  DATABASE_FILE_NAME,
  DailyPulseDatabase,
  DataLocationManager,
  POINTER_FILE_NAME,
  resolveStartupDataLocation,
  validateCustomDataDir
} from '@main/storage';
import { ERROR_CODES } from '@shared/types';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dp-data-loc-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('DataLocationManager & startup resolution', () => {
  it('defaults to defaultUserDataDir/dailypulse.sqlite and respects smoke/env override over pointer', () => {
    const defaultDir = makeTempDir('dp-default-');
    const customDir = makeTempDir('dp-custom-');
    const overrideDir = makeTempDir('dp-override-');

    const initial = resolveStartupDataLocation({ defaultUserDataDir: defaultDir });
    expect(initial.activeDataDir).toBe(path.resolve(defaultDir));
    expect(initial.databasePath).toBe(path.join(path.resolve(defaultDir), DATABASE_FILE_NAME));
    expect(initial.isCustomDataDir).toBe(false);

    fs.writeFileSync(
      path.join(defaultDir, POINTER_FILE_NAME),
      JSON.stringify({ version: 1, customDataDir: customDir, updatedAt: new Date().toISOString() })
    );

    const customResolved = resolveStartupDataLocation({ defaultUserDataDir: defaultDir });
    expect(customResolved.activeDataDir).toBe(path.resolve(customDir));
    expect(customResolved.databasePath).toBe(
      path.join(path.resolve(customDir), DATA_SUBDIR_NAME, DATABASE_FILE_NAME)
    );
    expect(customResolved.isCustomDataDir).toBe(true);

    const overridden = resolveStartupDataLocation({
      defaultUserDataDir: defaultDir,
      overrideUserDataDir: overrideDir,
      isSmokeTest: true
    });
    expect(overridden.activeDataDir).toBe(path.resolve(overrideDir));
    expect(overridden.databasePath).toBe(path.join(path.resolve(overrideDir), DATABASE_FILE_NAME));
    expect(overridden.overriddenByEnvOrFlag).toBe(true);
    expect(overridden.isCustomDataDir).toBe(false);
  });

  it('falls back safely with warning on corrupted pointer file', () => {
    const defaultDir = makeTempDir();
    fs.writeFileSync(path.join(defaultDir, POINTER_FILE_NAME), '{bad-json');
    const resolved = resolveStartupDataLocation({ defaultUserDataDir: defaultDir });
    expect(resolved.activeDataDir).toBe(path.resolve(defaultDir));
    expect(resolved.isCustomDataDir).toBe(false);
    expect(resolved.warning).toBeTruthy();
  });

  it('migrates with triple verification, creates .bak, isolates same-as-vault dir, handles switch/reset and rejects corrupted switch DB', async () => {
    const defaultDir = makeTempDir('dp-default-');
    const vaultAndDataDir = makeTempDir('dp-vault-same-');
    fs.mkdirSync(path.join(vaultAndDataDir, '.git'), { recursive: true });

    const startup = resolveStartupDataLocation({ defaultUserDataDir: defaultDir });
    const db = await DailyPulseDatabase.open({ filePath: startup.databasePath });
    try {
      const manager = new DataLocationManager({
        startup,
        database: db,
        getVaultPath: () => vaultAndDataDir,
        isVaultGitSyncEnabled: () => true,
        ensureGitIgnore: ensureVaultGitIgnore
      });

      const migrated = await manager.changeLocation({
        targetDir: vaultAndDataDir,
        mode: 'migrate'
      });
      expect(migrated.ok).toBe(true);
      expect(migrated.requiresRestart).toBe(true);
      expect(migrated.backupPath && fs.existsSync(migrated.backupPath)).toBe(true);
      expect(fs.existsSync(migrated.nextDatabasePath)).toBe(true);
      expect(migrated.nextDatabasePath).toBe(
        path.join(path.resolve(vaultAndDataDir), DATA_SUBDIR_NAME, DATABASE_FILE_NAME)
      );

      const gitignore = fs.readFileSync(path.join(vaultAndDataDir, '.gitignore'), 'utf8');
      expect(gitignore).toContain('.dailypulse-data/');
      expect(gitignore).toContain('*.sqlite*');

      // Existing target DB must block migrate unless overwriteExisting is true.
      await expect(
        manager.changeLocation({ targetDir: vaultAndDataDir, mode: 'migrate' })
      ).rejects.toMatchObject({ code: ERROR_CODES.DATA_LOCATION_TARGET_EXISTS });

      // Overwrite existing works and succeeds.
      const overwritten = await manager.changeLocation({
        targetDir: vaultAndDataDir,
        mode: 'migrate',
        overwriteExisting: true
      });
      expect(overwritten.ok).toBe(true);

      // Corrupted DB in switch target must be rejected.
      const badDir = makeTempDir('dp-bad-');
      fs.mkdirSync(path.join(badDir, DATA_SUBDIR_NAME), { recursive: true });
      fs.writeFileSync(
        path.join(badDir, DATA_SUBDIR_NAME, DATABASE_FILE_NAME),
        'definitely-not-a-sqlite-file'
      );
      await expect(
        manager.changeLocation({ targetDir: badDir, mode: 'switch' })
      ).rejects.toMatchObject({ code: ERROR_CODES.DATA_LOCATION_VERIFY_FAILED });

      // Reset restores pointer to null.
      const reset = await manager.resetLocation();
      expect(reset.ok).toBe(true);
      expect(reset.requiresRestart).toBe(false);
      expect(manager.getInfo().requiresRestart).toBe(false);
      const pointer = JSON.parse(fs.readFileSync(startup.pointerFilePath, 'utf8'));
      expect(pointer.customDataDir).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('rejects symlinks targeting .app bundles, .dailypulse-data, dangling targets, or symlinked data files/dirs', async () => {
    const base = makeTempDir('dp-sym-');
    const defaultDir = makeTempDir('dp-sym-default-');
    const outsideDir = makeTempDir('dp-sym-outside-');
    const bundleDir = path.join(base, 'Fake.app', 'Contents');
    const dataSubdirReal = path.join(base, 'parent', DATA_SUBDIR_NAME);
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.mkdirSync(dataSubdirReal, { recursive: true });

    const directLink = path.join(base, 'direct-link');
    const appLink = path.join(base, 'app-link');
    const nestedUnderAppLink = path.join(appLink, 'sub');
    const dataSubdirLink = path.join(base, 'subdir-link');
    const danglingLink = path.join(base, 'dangling-link');
    fs.symlinkSync(outsideDir, directLink);
    fs.symlinkSync(bundleDir, appLink);
    fs.symlinkSync(dataSubdirReal, dataSubdirLink);
    fs.symlinkSync(path.join(base, 'missing-target'), danglingLink);

    for (const bad of [
      directLink,
      appLink,
      nestedUnderAppLink,
      dataSubdirLink,
      path.join(dataSubdirLink, 'nested'),
      danglingLink
    ]) {
      expect(() => validateCustomDataDir(bad)).toThrowError(
        expect.objectContaining({ code: ERROR_CODES.DATA_LOCATION_INVALID })
      );
    }

    // Startup fallback when .dailypulse-data is a symlink.
    const targetWithSymSubdir = makeTempDir('dp-sym-subdir-');
    fs.symlinkSync(outsideDir, path.join(targetWithSymSubdir, DATA_SUBDIR_NAME));
    fs.writeFileSync(
      path.join(defaultDir, POINTER_FILE_NAME),
      JSON.stringify({
        version: 1,
        customDataDir: targetWithSymSubdir,
        updatedAt: new Date().toISOString()
      })
    );
    const startupFallback = resolveStartupDataLocation({ defaultUserDataDir: defaultDir });
    expect(startupFallback.isCustomDataDir).toBe(false);
    expect(startupFallback.activeDataDir).toBe(path.resolve(defaultDir));
    expect(startupFallback.warning).toBeTruthy();

    // Clean pointer and verify changeLocation rejects symlinked .dailypulse-data and dailypulse.sqlite.
    fs.unlinkSync(path.join(defaultDir, POINTER_FILE_NAME));
    const startup = resolveStartupDataLocation({ defaultUserDataDir: defaultDir });
    const db = await DailyPulseDatabase.open({ filePath: startup.databasePath });
    try {
      const manager = new DataLocationManager({
        startup,
        database: db,
        getVaultPath: () => null
      });
      await expect(
        manager.changeLocation({ targetDir: targetWithSymSubdir, mode: 'migrate' })
      ).rejects.toMatchObject({ code: ERROR_CODES.DATA_LOCATION_INVALID });
      await expect(
        manager.changeLocation({ targetDir: targetWithSymSubdir, mode: 'switch' })
      ).rejects.toMatchObject({ code: ERROR_CODES.DATA_LOCATION_INVALID });

      const targetWithSymDb = makeTempDir('dp-sym-db-');
      fs.mkdirSync(path.join(targetWithSymDb, DATA_SUBDIR_NAME), { recursive: true });
      const outsideDb = path.join(outsideDir, DATABASE_FILE_NAME);
      fs.writeFileSync(outsideDb, 'not-a-db');
      fs.symlinkSync(
        outsideDb,
        path.join(targetWithSymDb, DATA_SUBDIR_NAME, DATABASE_FILE_NAME)
      );
      await expect(
        manager.changeLocation({ targetDir: targetWithSymDb, mode: 'migrate' })
      ).rejects.toMatchObject({ code: ERROR_CODES.DATA_LOCATION_INVALID });
      await expect(
        manager.changeLocation({
          targetDir: targetWithSymDb,
          mode: 'migrate',
          overwriteExisting: true
        })
      ).rejects.toMatchObject({ code: ERROR_CODES.DATA_LOCATION_INVALID });
      await expect(
        manager.changeLocation({ targetDir: targetWithSymDb, mode: 'switch' })
      ).rejects.toMatchObject({ code: ERROR_CODES.DATA_LOCATION_INVALID });
    } finally {
      await db.close();
    }
  });

  it('handles migrateBack conflict with overwriteExisting when resetting from custom data dir', async () => {
    const defaultDir = makeTempDir('dp-reset-default-');
    const customDir = makeTempDir('dp-reset-custom-');

    const defaultDb = await DailyPulseDatabase.open({
      filePath: path.join(defaultDir, DATABASE_FILE_NAME)
    });
    await defaultDb.close();

    fs.writeFileSync(
      path.join(defaultDir, POINTER_FILE_NAME),
      JSON.stringify({ version: 1, customDataDir: customDir, updatedAt: new Date().toISOString() })
    );
    const startup = resolveStartupDataLocation({ defaultUserDataDir: defaultDir });
    expect(startup.isCustomDataDir).toBe(true);
    const customDb = await DailyPulseDatabase.open({ filePath: startup.databasePath });
    try {
      const manager = new DataLocationManager({
        startup,
        database: customDb,
        getVaultPath: () => null
      });
      await expect(
        manager.resetLocation({ migrateBack: true, overwriteExisting: false })
      ).rejects.toMatchObject({ code: ERROR_CODES.DATA_LOCATION_TARGET_EXISTS });

      const overwritten = await manager.resetLocation({
        migrateBack: true,
        overwriteExisting: true
      });
      expect(overwritten.ok).toBe(true);
      expect(overwritten.mode).toBe('migrate');
      expect(overwritten.requiresRestart).toBe(true);
      const pointer = JSON.parse(fs.readFileSync(startup.pointerFilePath, 'utf8'));
      expect(pointer.customDataDir).toBeNull();
      const files = fs.readdirSync(defaultDir);
      expect(files.some((f) => f.startsWith(`${DATABASE_FILE_NAME}.`) && f.endsWith('.bak'))).toBe(
        true
      );
    } finally {
      await customDb.close();
    }
  });
});
