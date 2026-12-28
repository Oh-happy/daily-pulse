import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_ZONE_START } from '@shared/constants/markers';
import { markLocalWorkdeskReport } from '@shared/work-report';
import { ERROR_CODES, type MarkdownFileChangedEvent } from '@shared/types';
import {
  DualZoneIntegrityError,
  VaultError,
  VaultManager,
  VaultWatcher,
  computeSha256,
  isValidDailyPeriodKey,
  isValidMonthlyPeriodKey,
  resolveDefaultVaultPath
} from '@main/markdown';

const tempDirs: string[] = [];

function createTempDir(prefix = 'daily-pulse-vault-'): string {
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

describe('VaultManager & VaultWatcher', () => {
  it('throws VAULT_NOT_CONFIGURED when vaultPath is null and VAULT_NOT_FOUND when deleted', async () => {
    const unconfigured = new VaultManager(() => null);
    await expect(unconfigured.ensureVaultStructure()).rejects.toMatchObject({
      code: ERROR_CODES.VAULT_NOT_CONFIGURED
    });
    expect(unconfigured.getVaultStatus().configured).toBe(false);

    const missingPath = path.join(createTempDir(), 'deleted-vault');
    const missing = new VaultManager(() => missingPath);
    await expect(missing.ensureVaultStructure()).rejects.toMatchObject({
      code: ERROR_CODES.VAULT_NOT_FOUND
    });
    expect(missing.getVaultStatus().exists).toBe(false);
  });

  it('creates vault structure and supports AI/User/Raw CRUD and document listing', async () => {
    const vaultPath = createTempDir();
    const manager = new VaultManager(() => vaultPath);

    await manager.ensureVaultStructure();
    const status = manager.getVaultStatus();
    expect(status.configured).toBe(true);
    expect(status.exists).toBe(true);
    expect(status.directories).toEqual({
      daily: true,
      monthly: true,
      plans: true,
      growth: true
    });

    const aiWrite = await manager.writeAiZone('daily', '2026-12-27', '今日 AI 总结 v1');
    expect(aiWrite.strategy).toBe('created_from_template');
    expect(aiWrite.relativePath).toBe('Daily/2026-12-27.md');

    const userWrite = await manager.writeUserZone(
      'daily',
      '2026-12-27',
      '用户反思：双区隔离真安心',
      aiWrite.sha256
    );
    expect(userWrite.sha256).not.toBe(aiWrite.sha256);

    await manager.writeAiZone('daily', '2026-12-27', '今日 AI 总结 v2');
    const doc = await manager.readDocument('daily', '2026-12-27');
    expect(doc?.aiContent).toBe('今日 AI 总结 v2');
    expect(doc?.userContent).toBe('用户反思：双区隔离真安心');

    await manager.writeAiZone('daily', '2026-12-26', '昨日总结');
    const list = await manager.listDocuments('daily');
    expect(list.map((i) => i.periodKey)).toEqual(['2026-12-27', '2026-12-26']);

    const rawSave = await manager.writeRawFile('Plans/roadmap.md', '# 路线图\n- [ ] 目标 1');
    const rawRead = await manager.readRawFile('Plans/roadmap.md');
    expect(rawRead?.sha256).toBe(rawSave.sha256);
    expect(rawRead?.content).toBe('# 路线图\n- [ ] 目标 1');
  });

  it.each([
    ['daily','2026-12-28','Daily'],
    ['weekly','2026-W53','Weekly'],
    ['monthly','2026-12','Monthly']
  ] as const)('keeps a copied/renamed local %s report out of all dual-zone entry points', async (kind,period,folder) => {
    const vault = createTempDir(), manager = new VaultManager(() => vault);
    await manager.ensureVaultStructure();
    const fixture = markLocalWorkdeskReport('FIXTURE_PRIVATE_REPORT_BODY');
    const report = await manager.writeWorkReport(kind, period, fixture);
    const ordinaryPath = path.join(vault,folder,period+'.md');
    fs.copyFileSync(report.filePath, ordinaryPath);
    // The ordinary document read and both overwrite paths must not expose raw
    // contents, including in conflict error details with mismatched hashes.
    const operations = [
      manager.readDocument(kind, period),
      manager.writeAiZone(kind,period,'new AI'),
      manager.writeAiZone(kind,period,'new AI','0'.repeat(64)),
      manager.writeUserZone(kind,period,'new human'),
      manager.writeUserZone(kind,period,'new human','0'.repeat(64))
    ].map(operation=>operation.catch(e=>e));
    for (const operation of operations) {
      const error = await operation;
      expect(error).toMatchObject({code:ERROR_CODES.WORKDESK_PRIVATE_VAULT});
      expect(JSON.stringify(error)).not.toContain('FIXTURE_PRIVATE_REPORT_BODY');
    }
    expect(fs.readFileSync(ordinaryPath,'utf8')).toBe(fixture);
    expect((await manager.readRawFile(report.relativePath))?.content).toBe(fixture);
  });

  it('backs up corrupted files to .dailypulse-backups without overwriting the original file', async () => {
    const vaultPath = createTempDir();
    const manager = new VaultManager(() => vaultPath);
    await manager.ensureVaultStructure();

    const corruptedContent = `---\ntype: daily\n---\n${AI_ZONE_START}\n用户手动删掉了 END 标记\n非常重要不能丢！`;
    const filePath = path.join(vaultPath, 'Daily', '2026-12-27.md');
    fs.writeFileSync(filePath, corruptedContent, 'utf8');

    let caught: unknown;
    try {
      await manager.writeAiZone('daily', '2026-12-27', '新 AI 内容');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(DualZoneIntegrityError);
    const integrityError = caught as DualZoneIntegrityError;
    expect(integrityError.code).toBe('UNMATCHED_START');
    expect(integrityError.backupPath).toBeTruthy();

    // Original file untouched
    expect(fs.readFileSync(filePath, 'utf8')).toBe(corruptedContent);

    // Backup contains exact original bytes
    const backupDir = path.join(vaultPath, '.dailypulse-backups');
    const backups = fs.readdirSync(backupDir);
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(backupDir, backups[0]), 'utf8')).toBe(corruptedContent);
  });

  it('blocks path traversal attempts including Windows backslashes and escaping symlinks', () => {
    const vaultPath = createTempDir();
    const outsideDir = createTempDir('daily-pulse-outside-');
    const outsideFile = path.join(outsideDir, 'secret.md');
    fs.writeFileSync(outsideFile, 'outside secret', 'utf8');

    fs.mkdirSync(path.join(vaultPath, 'Daily'), { recursive: true });
    const symlinkPath = path.join(vaultPath, 'Daily', 'escape.md');
    fs.symlinkSync(outsideFile, symlinkPath);

    const manager = new VaultManager(() => vaultPath);
    const maliciousPaths = [
      '../../etc/passwd',
      '..\\windows\\system32',
      'Daily/../../etc/hosts',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      'Daily/escape.md'
    ];

    for (const p of maliciousPaths) {
      let caught: unknown;
      try {
        manager.resolveSafePath(p);
      } catch (err) {
        caught = err;
      }
      expect(caught, `expected traversal error for ${p}`).toBeInstanceOf(VaultError);
      expect((caught as VaultError).code).toBe(ERROR_CODES.VAULT_PATH_TRAVERSAL);
    }
  });

  it('detects external modifications with expectedSha256 and throws MARKDOWN_CONFLICT', async () => {
    const vaultPath = createTempDir();
    const manager = new VaultManager(() => vaultPath);
    const created = await manager.writeAiZone('daily', '2026-12-27', 'AI 内容');

    // Simulate external Obsidian save
    const externalContent = `${(await manager.readRawFile('Daily/2026-12-27.md'))!.content}\n外部追加内容`;
    const fullPath = path.join(vaultPath, 'Daily', '2026-12-27.md');
    fs.writeFileSync(fullPath, externalContent, 'utf8');
    const expectedCurrentHash = computeSha256(externalContent);

    let conflict: unknown;
    try {
      await manager.writeUserZone('daily', '2026-12-27', '覆盖我的内容', created.sha256);
    } catch (err) {
      conflict = err;
    }
    expect(conflict).toBeInstanceOf(VaultError);
    expect((conflict as VaultError).code).toBe(ERROR_CODES.MARKDOWN_CONFLICT);
    expect((conflict as VaultError).details).toMatchObject({
      relativePath: 'Daily/2026-12-27.md',
      currentSha256: expectedCurrentHash,
      currentContent: externalContent
    });

    // External content remains intact
    expect(fs.readFileSync(fullPath, 'utf8')).toBe(externalContent);

    let rawConflict: unknown;
    try {
      await manager.writeRawFile('Daily/2026-12-27.md', 'raw overwrite', created.sha256);
    } catch (err) {
      rawConflict = err;
    }
    expect(rawConflict).toBeInstanceOf(VaultError);
    expect((rawConflict as VaultError).code).toBe(ERROR_CODES.MARKDOWN_CONFLICT);
  });

  it('emits fileChanged on external writes and suppresses self-writes via VaultWatcher', async () => {
    const vaultPath = createTempDir();
    const events: MarkdownFileChangedEvent[] = [];
    const watcher = new VaultWatcher((event) => events.push(event), { debounceMs: 80 });
    const manager = new VaultManager(
      () => vaultPath,
      (rel, sha) => watcher.recordSelfWrite(rel, sha)
    );

    await manager.ensureVaultStructure();
    watcher.start(vaultPath);

    try {
      await manager.writeAiZone('daily', '2026-12-27', 'Self write');
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(events).toHaveLength(0);

      const filePath = path.join(vaultPath, 'Daily', '2026-12-27.md');
      const externalText = fs.readFileSync(filePath, 'utf8') + '\n# Obsidian external edit';
      fs.writeFileSync(filePath, externalText, 'utf8');

      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(events.length).toBeGreaterThanOrEqual(1);
      expect(events[0].relativePath).toBe('Daily/2026-12-27.md');
      expect(events[0].sha256).toBe(computeSha256(externalText));
    } finally {
      watcher.stop();
    }
  });

  it('serializes concurrent writeAiZone and writeUserZone calls without losing user content', async () => {
    const vaultPath = createTempDir();
    const manager = new VaultManager(() => vaultPath);
    await manager.writeAiZone('daily', '2026-12-27', '初始 AI 总结');

    const latestUserText = '最终用户手写反思 #9 — 绝不可丢失';
    await Promise.all([
      manager.writeAiZone('daily', '2026-12-27', '并发 AI 更新 A'),
      manager.writeUserZone('daily', '2026-12-27', '并发用户反思 B'),
      manager.writeAiZone('daily', '2026-12-27', '并发 AI 更新 C'),
      manager.writeUserZone('daily', '2026-12-27', latestUserText),
      manager.writeAiZone('daily', '2026-12-27', '并发 AI 更新 D')
    ]);

    const doc = await manager.readDocument('daily', '2026-12-27');
    expect(doc).not.toBeNull();
    expect(doc!.aiContent).toBe('并发 AI 更新 D');
    expect(doc!.userContent).toBe(latestUserText);
  });

  it('records self-write before rename and rolls it back if rename fails', async () => {
    const vaultPath = createTempDir();
    const calls: string[] = [];
    const rollbackSpy = vi.fn(() => {
      calls.push('rollback');
    });

    const renameSpy = vi.spyOn(fs.promises, 'rename').mockImplementation(async () => {
      calls.push('rename');
      throw new Error('simulated rename failure');
    });

    try {
      const manager = new VaultManager(
        () => vaultPath,
        () => {
          calls.push('onSelfWrite');
          return rollbackSpy;
        }
      );

      await expect(manager.writeAiZone('daily', '2026-12-27', 'AI 内容')).rejects.toThrow(
        'simulated rename failure'
      );
      expect(calls).toEqual(['onSelfWrite', 'rename', 'rollback']);
      expect(rollbackSpy).toHaveBeenCalledTimes(1);
    } finally {
      renameSpy.mockRestore();
    }
  });

  it('blocks vault root paths and dangling or intermediate escaping symlinks', () => {
    const vaultPath = createTempDir();
    const outsideDir = createTempDir('daily-pulse-outside-');
    const missingOutsideFile = path.join(outsideDir, 'does-not-exist.md');
    const missingOutsideDir = path.join(outsideDir, 'missing-dir');

    fs.mkdirSync(path.join(vaultPath, 'Daily'), { recursive: true });
    fs.symlinkSync(missingOutsideFile, path.join(vaultPath, 'Daily', 'dangling-abs.md'));
    fs.symlinkSync('../../outside-missing.md', path.join(vaultPath, 'Daily', 'dangling-rel.md'));
    fs.symlinkSync(missingOutsideDir, path.join(vaultPath, 'Daily', 'dangling-dir'));

    const manager = new VaultManager(() => vaultPath);
    const blockedPaths = [
      '.',
      './',
      './.',
      'Daily/dangling-abs.md',
      'Daily/dangling-rel.md',
      'Daily/dangling-dir/note.md'
    ];

    for (const p of blockedPaths) {
      let caught: unknown;
      try {
        manager.resolveSafePath(p);
      } catch (err) {
        caught = err;
      }
      expect(caught, `expected VAULT_PATH_TRAVERSAL for ${p}`).toBeInstanceOf(VaultError);
      expect((caught as VaultError).code).toBe(ERROR_CODES.VAULT_PATH_TRAVERSAL);
    }
  });

  it('validates calendar legality for daily and monthly period keys', () => {
    const vaultPath = createTempDir();
    const manager = new VaultManager(() => vaultPath);

    expect(isValidDailyPeriodKey('2024-02-29')).toBe(true);
    expect(isValidDailyPeriodKey('2026-12-27')).toBe(true);
    expect(isValidDailyPeriodKey('2026-02-29')).toBe(false);
    expect(isValidDailyPeriodKey('2026-02-31')).toBe(false);
    expect(isValidDailyPeriodKey('2026-13-01')).toBe(false);
    expect(isValidDailyPeriodKey('2026-00-10')).toBe(false);

    expect(isValidMonthlyPeriodKey('2026-12')).toBe(true);
    expect(isValidMonthlyPeriodKey('2026-01')).toBe(true);
    expect(isValidMonthlyPeriodKey('2026-13')).toBe(false);
    expect(isValidMonthlyPeriodKey('2026-00')).toBe(false);

    for (const badDaily of ['2026-02-31', '2026-02-29', '2026-13-01']) {
      let caught: unknown;
      try {
        manager.getRelativePath('daily', badDaily);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(VaultError);
      expect((caught as VaultError).code).toBe(ERROR_CODES.INVALID_PERIOD_KEY);
    }

    for (const badMonthly of ['2026-13', '2026-00']) {
      let caught: unknown;
      try {
        manager.getRelativePath('monthly', badMonthly);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(VaultError);
      expect((caught as VaultError).code).toBe(ERROR_CODES.INVALID_PERIOD_KEY);
    }
  });

  it('clears watcher hash caches on stop() and expires self-write hashes after TTL', async () => {
    const vaultPath = createTempDir();
    const events: MarkdownFileChangedEvent[] = [];
    const watcher = new VaultWatcher((event) => events.push(event), {
      debounceMs: 30,
      selfWriteTtlMs: 80
    });

    const dailyDir = path.join(vaultPath, 'Daily');
    fs.mkdirSync(dailyDir, { recursive: true });
    const filePath = path.join(dailyDir, '2026-12-27.md');
    const contentA = '# Version A';
    const hashA = computeSha256(contentA);

    try {
      watcher.start(vaultPath);
      watcher.recordSelfWrite('Daily/2026-12-27.md', hashA);
      // Wait past TTL without triggering an OS event for the self-write
      await new Promise((resolve) => setTimeout(resolve, 140));

      fs.writeFileSync(filePath, contentA, 'utf8');
      await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 1500 });
      expect(events[0].sha256).toBe(hashA);

      // stop() must clear lastKnownHashes and selfWriteHashes
      watcher.stop();
      events.length = 0;
      watcher.start(vaultPath);
      watcher.recordSelfWrite('Daily/2026-12-27.md', hashA);
      watcher.stop();
      watcher.start(vaultPath);

      fs.writeFileSync(filePath, contentA, 'utf8');
      await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 1500 });
      expect(events[0].sha256).toBe(hashA);
    } finally {
      watcher.stop();
    }
  });
});

it('publishes goals exclusively across two managers and rejects stale edits and deletion', async () => {
  const root = createTempDir();
  const pathName = 'Plans/goals.md';
  const managers = [new VaultManager(() => root), new VaultManager(() => root)];
  const results = await Promise.allSettled(managers.map((m, i) =>
    m.writeRawFile(pathName, 'goal-' + i, undefined, { exclusiveCreate: true })));
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find(r => r.status === 'rejected')).toMatchObject({
    reason: { code: ERROR_CODES.MARKDOWN_CONFLICT }
  });
  const manager = managers[0];
  const saved = await manager.readRawFile(pathName);
  expect(saved?.content).toBe('goal-' + results.findIndex(r => r.status === 'fulfilled'));
  const file = path.join(root, pathName);
  fs.writeFileSync(file, 'external');
  await expect(manager.writeRawFile(pathName, 'draft', saved!.sha256)).rejects.toMatchObject({ code: ERROR_CODES.MARKDOWN_CONFLICT });
  expect(fs.readFileSync(file, 'utf8')).toBe('external');
  fs.unlinkSync(file);
  await expect(manager.writeRawFile(pathName, 'draft', saved!.sha256)).rejects.toMatchObject({ code: ERROR_CODES.MARKDOWN_CONFLICT });
  expect(fs.existsSync(file)).toBe(false);
});

it('falls back to exclusive creation on ENOTSUP and cleans temp files on success and conflict', async () => {
  const root = createTempDir();
  const manager = new VaultManager(() => root);
  const dir = path.join(root, 'Plans');
  const create = (text: string) =>
    manager.writeRawFile('Plans/goals.md', text, undefined, { exclusiveCreate: true });
  const link = vi.spyOn(fs.promises, 'link').mockRejectedValue(
    Object.assign(new Error('Hard links unavailable'), { code: 'ENOTSUP' })
  );
  try {
    const saved = await create('最初内容');
    expect(saved.sha256).toBe(computeSha256('最初内容'));
    expect(fs.readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([]);
    await expect(create('不要覆盖')).rejects.toMatchObject({ code: ERROR_CODES.MARKDOWN_CONFLICT });
    expect(fs.readFileSync(path.join(dir, 'goals.md'), 'utf8')).toBe('最初内容');
    expect(fs.readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([]);
    expect(link).toHaveBeenCalledTimes(2);
  } finally {
    link.mockRestore();
  }
});

it('resolves default Vault path to D:\\DailyPulse on Windows when D: exists, otherwise user home DailyPulse', () => {
  expect(
    resolveDefaultVaultPath({
      platform: 'win32',
      homeDir: 'C:\\Users\\Alice',
      existsSync: (p) => p === 'D:\\'
    })
  ).toBe('D:\\DailyPulse');

  expect(
    resolveDefaultVaultPath({
      platform: 'win32',
      homeDir: 'C:\\Users\\Alice',
      existsSync: () => false
    })
  ).toBe('C:\\Users\\Alice\\DailyPulse');

  expect(
    resolveDefaultVaultPath({
      platform: 'darwin',
      homeDir: '/Users/icourt-0463',
      existsSync: () => false
    })
  ).toBe('/Users/icourt-0463/DailyPulse');
});

it('prepares the home vault if the preferred Windows drive is unwritable', async () => {
  const {initializeDefaultVault} = await import('@main/markdown');
  const options = {platform:'win32' as const,homeDir:'C:\\Users\\tester',existsSync:()=>true};
  const prepare = vi.fn().mockRejectedValueOnce(new Error('EACCES')).mockResolvedValueOnce(undefined);
  expect(await initializeDefaultVault(options,prepare)).toBe('C:\\Users\\tester\\DailyPulse');
  expect(prepare.mock.calls[0][0]).toBe('D:\\DailyPulse');
  await expect(initializeDefaultVault(options,async()=>{throw new Error('EACCES')})).rejects.toThrow('EACCES');
});

it('refuses a delayed reading write after switching vaults', async () => {
  const original = createTempDir();
  let current = original;
  const manager = new VaultManager(() => current);
  const file = 'Growth/reading.md';
  const pending = manager.writeRawFile(file, 'draft', undefined, {
    exclusiveCreate: true, expectedVaultPath: original
  });
  current = createTempDir();
  await expect(pending).rejects.toMatchObject({ code: ERROR_CODES.MARKDOWN_CONFLICT });
  for (const dir of [original, current]) expect(fs.existsSync(path.join(dir, file))).toBe(false);
});
