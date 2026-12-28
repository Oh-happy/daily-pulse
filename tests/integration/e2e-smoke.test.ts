import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import {
  AI_ZONE_END,
  AI_ZONE_START,
  MILESTONES_BLOCK_END,
  MILESTONES_BLOCK_START,
  USER_ZONE_END,
  USER_ZONE_START
} from '@shared/constants/markers';

const electronMock = vi.hoisted(() => {
  let loginSettings: { openAtLogin: boolean; wasOpenedAsHidden?: boolean } = {
    openAtLogin: false,
    wasOpenedAsHidden: false
  };
  return {
    getLoginItemSettings: vi.fn((_opts?: Electron.LoginItemSettingsOptions) => loginSettings),
    setLoginItemSettings: vi.fn((opts: Electron.Settings) => {
      loginSettings = { openAtLogin: Boolean(opts.openAtLogin), wasOpenedAsHidden: false };
    }),
    reset() {
      loginSettings = { openAtLogin: false, wasOpenedAsHidden: false };
      this.getLoginItemSettings.mockReset();
      this.getLoginItemSettings.mockImplementation(
        (_opts?: Electron.LoginItemSettingsOptions) => loginSettings
      );
      this.setLoginItemSettings.mockReset();
      this.setLoginItemSettings.mockImplementation((opts: Electron.Settings) => {
        loginSettings = { openAtLogin: Boolean(opts.openAtLogin), wasOpenedAsHidden: false };
      });
    },
    setLoginState(state: { openAtLogin: boolean; wasOpenedAsHidden?: boolean }) {
      loginSettings = state;
    }
  };
});

vi.mock('electron', () => ({
  app: {
    getName: () => 'DailyPulse',
    getVersion: () => '0.1.0',
    getPath: () => os.tmpdir(),
    isPackaged: true,
    getLoginItemSettings: electronMock.getLoginItemSettings,
    setLoginItemSettings: electronMock.setLoginItemSettings
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(text, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8')
  }
}));

import { AiRouter } from '@main/ai';
import { GitCollector } from '@main/collectors/git.collector';
import { NotesCollector } from '@main/collectors/notes.collector';
import { AppTrackerService } from '@main/collectors/app-tracker';
import { IcsCollector, TodoCollector } from '@main/collectors/external';
import { CollectorRegistry } from '@main/collectors/registry';
import { VaultManager, parseDualZoneMarkdown } from '@main/markdown';
import { DailyPipeline, MonthlyPipeline } from '@main/pipeline';
import { BUILTIN_DAILY_SUMMARY_JOB_ID, RunnerRegistry, SchedulerEngine } from '@main/scheduler';
import {
  AppUsageRepository,
  CollectorRepository,
  DailyPulseDatabase,
  GrowthRepository,
  NotesRepository,
  SchedulerRepository,
  SecretStore,
  SettingsRepository,
  SummaryRepository
} from '@main/storage';
import {
  AutoStartManager,
  HIDDEN_STARTUP_ARG,
  isHiddenStartup,
  validateSmokeUserDataIsolation
} from '@main/system';

const tempDirs: string[] = [];

function createTempDir(prefix = 'dp-smoke-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function xorCipher(input: Buffer, key = 0x5a): Buffer {
  return Buffer.from(input.map((byte) => byte ^ key));
}

function createReversibleSecretAdapter() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => xorCipher(Buffer.from(plainText, 'utf8')),
    decryptString: (encrypted: Buffer) => xorCipher(encrypted).toString('utf8')
  };
}

function collectForbiddenFiles(rootDir: string): { yaml: string[]; tsbuildinfo: string[] } {
  const yaml: string[] = [];
  const tsbuildinfo: string[] = [];
  const skip = new Set(['node_modules', '.git', 'out', 'release', 'dist']);

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.ya?ml$/i.test(entry.name)) {
        yaml.push(path.relative(rootDir, full));
      } else if (entry.name.endsWith('.tsbuildinfo')) {
        tsbuildinfo.push(path.relative(rootDir, full));
      }
    }
  }

  walk(rootDir);
  return { yaml, tsbuildinfo };
}

beforeEach(() => {
  electronMock.reset();
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Task 6 End-to-End Smoke Integration Tests', () => {
  it('1. persists SQLite settings, quick notes, and encrypted secrets across disk reopen', async () => {
    const tmpDir = createTempDir('dp-smoke-db-');
    const dbPath = path.join(tmpDir, 'dailypulse.sqlite');
    const secretValue = 'sk-dailypulse-test-secret-987654321';

    const db1 = await DailyPulseDatabase.open({ filePath: dbPath });
    const settings1 = new SettingsRepository(db1);
    const notes1 = new NotesRepository(db1);
    const secrets1 = new SecretStore(db1, createReversibleSecretAdapter());

    await settings1.setSection('vault.config', {
      vaultPath: path.join(tmpDir, 'vault'),
      autoWatch: false,
      backupBeforeRepair: true
    });
    await settings1.setSection('system.config', {
      ...DEFAULT_APP_SETTINGS['system.config'],
      minimizeToTray: false,
      autoStart: true
    });
    const note = await notes1.create({
      noteDate: '2026-12-27',
      content: '端到端持久化验证 🚀',
      category: 'idea',
      tags: ['smoke']
    });
    await secrets1.setSecret('ai.apiKey', secretValue);

    const rawRow = db1.get<{ encrypted_base64: string; encryption_mode: string }>(
      'SELECT encrypted_base64, encryption_mode FROM secrets WHERE secret_key = ?',
      ['ai.apiKey']
    );
    expect(rawRow?.encryption_mode).toBe('safe_storage');
    expect(rawRow?.encrypted_base64).toBeDefined();
    expect(rawRow?.encrypted_base64).not.toContain(secretValue);
    expect(Buffer.from(rawRow!.encrypted_base64, 'base64').toString('utf8')).not.toContain(
      secretValue
    );

    await db1.persist();
    await db1.close();

    const db2 = await DailyPulseDatabase.open({ filePath: dbPath });
    try {
      const settings2 = new SettingsRepository(db2);
      const notes2 = new NotesRepository(db2);
      const secrets2 = new SecretStore(db2, createReversibleSecretAdapter());

      expect(
        settings2.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath
      ).toBe(path.join(tmpDir, 'vault'));
      expect(
        settings2.getSection('system.config', DEFAULT_APP_SETTINGS['system.config']).autoStart
      ).toBe(true);
      const loadedNotes = notes2.listByDate('2026-12-27');
      expect(loadedNotes).toHaveLength(1);
      expect(loadedNotes[0].id).toBe(note.id);
      expect(loadedNotes[0].content).toBe('端到端持久化验证 🚀');
      expect(await secrets2.getSecret('ai.apiKey')).toBe(secretValue);
    } finally {
      await db2.close();
    }
  });

  it('2. collects from real temp git repo, quick notes, app usage samples, offline ICS, and markdown TODO', async () => {
    const tmpDir = createTempDir('dp-smoke-collect-');
    const repoDir = path.join(tmpDir, 'sample-repo');
    const todoFile = path.join(tmpDir, 'TODO.md');
    const targetDate = '2026-12-27';

    fs.mkdirSync(repoDir, { recursive: true });
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Smoke Tester'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'smoke@example.com'], {
      cwd: repoDir,
      stdio: 'ignore'
    });
    fs.writeFileSync(path.join(repoDir, 'index.ts'), 'export const pulse = true;\n', 'utf8');
    execFileSync('git', ['add', 'index.ts'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: initial pulse commit'], {
      cwd: repoDir,
      stdio: 'ignore',
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: formatLocalGitIso(2026, 12, 27, 10, 15, 0),
        GIT_COMMITTER_DATE: formatLocalGitIso(2026, 12, 27, 10, 15, 0)
      }
    });

    fs.writeFileSync(todoFile, '# Tasks\n- [x] 完成跨平台打包配置\n- [ ] 补全文档说明\n', 'utf8');

    const icsPayload = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//DailyPulse//Smoke//CN',
      'BEGIN:VEVENT',
      'UID:evt-smoke-1',
      'SUMMARY:DailyPulse 验收评审会',
      'DTSTART:20261227T100000',
      'DTEND:20261227T110000',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');

    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const notesRepo = new NotesRepository(db);
      const appUsageRepo = new AppUsageRepository(db);
      const collectorRepo = new CollectorRepository(db);
      const secretStore = new SecretStore(db, createReversibleSecretAdapter());

      await notesRepo.create({
        noteDate: targetDate,
        content: '记录多源采集验证结果',
        category: 'memo'
      });
      await appUsageRepo.recordSample(
        targetDate,
        10,
        'com.microsoft.vscode',
        'VS Code',
        'daily-pulse',
        1800
      );

      const appTracker = new AppTrackerService(
        appUsageRepo,
        {
          sample: async () => {
            throw new Error('not used');
          },
          scanApps: async () => [],
          checkPermission: async () => ({ granted: true, needsAccessibility: false })
        },
        () => 0,
        DEFAULT_APP_SETTINGS['collectors.config'].appTracker
      );

      const icsCollector = new IcsCollector({
        fetch: vi.fn(
          async () => new Response(icsPayload, { status: 200 })
        ) as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }]
      });

      const todoCollector = new TodoCollector(secretStore);

      const registry = new CollectorRegistry(collectorRepo, (id) => {
        switch (id) {
          case 'git':
            return {
              ...DEFAULT_APP_SETTINGS['collectors.config'].git,
              enabled: true,
              repoPaths: [repoDir],
              authorFilters: ['smoke@example.com']
            };
          case 'quick_notes':
            return { enabled: true };
          case 'app_tracker':
            return { ...DEFAULT_APP_SETTINGS['collectors.config'].appTracker, enabled: true };
          case 'ics':
            return {
              enabled: true,
              timeoutMs: 5000,
              feeds: [
                { id: 'cal1', name: 'Work', url: 'https://example.com/cal.ics', enabled: true }
              ]
            };
          case 'todo':
            return {
              ...DEFAULT_APP_SETTINGS['collectors.config'].todo,
              enabled: true,
              markdownFiles: [todoFile]
            };
          default:
            return { enabled: false };
        }
      })
        .register(new GitCollector())
        .register(new NotesCollector(notesRepo))
        .register(appTracker)
        .register(icsCollector)
        .register(todoCollector);

      const results = await registry.runAll(targetDate);
      expect(results).toHaveLength(5);
      for (const res of results) {
        expect(res.status, `collector ${res.collectorId} failed: ${res.warnings.join('; ')}`).toBe(
          'success'
        );
        expect(res.items.length, `collector ${res.collectorId} returned 0 items`).toBeGreaterThan(
          0
        );
      }

      const snapshots = registry.getSnapshots(targetDate);
      expect(snapshots).toHaveLength(5);
      expect(snapshots.reduce((sum, item) => sum + item.items.length, 0)).toBeGreaterThanOrEqual(5);
    } finally {
      await db.close();
    }
  });

  it('3. preserves handwritten user zone byte-for-byte with emojis and $1/$& tokens across SchedulerEngine daily reruns', async () => {
    const vaultDir = createTempDir('dp-smoke-vault-daily-');
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const settingsRepo = new SettingsRepository(db);
      const notesRepo = new NotesRepository(db);
      const schedulerRepo = new SchedulerRepository(db);
      const summaryRepo = new SummaryRepository(db);
      const secretStore = new SecretStore(db, createReversibleSecretAdapter());

      await settingsRepo.setSection('vault.config', {
        vaultPath: vaultDir,
        autoWatch: false,
        backupBeforeRepair: true
      });
      await settingsRepo.setSection('collectors.config', {
        ...DEFAULT_APP_SETTINGS['collectors.config'],
        quickNotes: { enabled: true }
      });

      const vaultManager = new VaultManager(
        () =>
          settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath
      );
      await vaultManager.ensureVaultStructure();

      const trickyUser = [
        '## ✍️ 今日反思与计划',
        '- 情绪与里程碑：🚀✨🎯 全部核心功能顺利收敛！',
        "- 特殊符号保护测试：$1 / $& / $$ / $` / $' / \\1",
        '- 明日计划：整理发布说明与打包清单'
      ].join('\n');

      const initialDoc = [
        '---',
        'type: daily',
        'date: 2026-12-27',
        '---',
        '# 自定义标题不可变动 ✨',
        AI_ZONE_START,
        '初始占位内容',
        AI_ZONE_END,
        USER_ZONE_START,
        trickyUser,
        USER_ZONE_END,
        '尾部自定义备注 $& 保留'
      ].join('\n');

      const dailyPath = path.join(vaultDir, 'Daily', '2026-12-27.md');
      fs.writeFileSync(dailyPath, initialDoc, 'utf8');
      const beforeParsed = parseDualZoneMarkdown(initialDoc);

      let genCount = 0;
      const routing = {
        primaryProvider: 'magpie',
        primaryModel: 'main',
        providerUsed: 'magpie',
        modelUsed: 'mock-fast',
        fallbackUsed: true,
        fallbackReason: 'HTTP 503'
      };
      await settingsRepo.setSection('ai.config', {
        magpie: { selectedModel: 'main' },
        fallback: { enabled: true, mode: 'magpie_model', magpieModel: routing.modelUsed }
      });
      const aiRouter = new AiRouter(settingsRepo, secretStore, {
        magpieProvider: {
          // Simulate a transient failure on every primary call.
          detect: async () => ({
            available: true,
            gatewayUrl: 'http://127.0.0.1:3425',
            source: 'gateway_json',
            models: [{ id: 'mock-fast', name: 'Mock Fast', provider: 'magpie' }]
          }),
          listModels: async () => [{ id: 'mock-fast', name: 'Mock Fast', provider: 'magpie' }],
          testConnection: async () => ({ ok: true, provider: 'magpie', message: 'ok' }),
          generate: async (request: { model?: string }) => {
            if (!request.model) throw new Error('HTTP 503');
            genCount += 1;
            return {
              content: `## 今日核心成果\n- 第 ${genCount} 次 AI 自动汇总生成，含特殊符号 $1/$&`,
              provider: 'magpie',
              model: 'mock-fast'
            };
          }
        } as never
      });

      const collectorRegistry = new CollectorRegistry(new CollectorRepository(db), (id) =>
        id === 'quick_notes' ? { enabled: true } : { enabled: false }
      ).register(new NotesCollector(notesRepo));

      const dailyPipeline = new DailyPipeline({
        vaultGitSync: {
          afterSummary: async (reason) => {
            expect(reason).toBe('daily:2026-12-27');
            return { ok: false, outcome: 'conflict', message: 'conflict' };
          }
        },
        collectorRegistry,
        aiRouter,
        vaultManager,
        settingsRepo,
        notesRepo,
        summaryRepo
      });

      const runnerRegistry = new RunnerRegistry();
      runnerRegistry.register('daily_summary', async (ctx) => {
        const res = await dailyPipeline.run({
          targetDate: ctx.periodKey,
          pushExternal: false,
          signal: ctx.signal
        });
        return { summaryText: `日报 ${res.relativePath}`, detail: { ...res } };
      });

      const engine = new SchedulerEngine(schedulerRepo, runnerRegistry, {
        now: () => new Date('2026-12-27T12:00:00Z')
      });
      await engine.start();

      const run1 = await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID, { periodKey: '2026-12-27' });
      const run2 = await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID, { periodKey: '2026-12-27' });
      expect(run1.status).toBe('success');
      expect(run2.status).toBe('success');
      expect(run2.detail).toMatchObject({
        ...routing,
        vaultSyncResult: { ok: false, outcome: 'conflict' }
      });
      expect(summaryRepo.getByKey('daily', '2026-12-27')).toMatchObject({
        ...routing,
        sourceStats: { aiRouting: routing }
      });

      const afterRaw = fs.readFileSync(dailyPath, 'utf8');
      const afterParsed = parseDualZoneMarkdown(afterRaw);

      expect(afterParsed.aiContent).toContain('第 2 次 AI 自动汇总生成');
      expect(
        Buffer.compare(
          Buffer.from(afterParsed.prefixBeforeAi, 'utf8'),
          Buffer.from(beforeParsed.prefixBeforeAi, 'utf8')
        )
      ).toBe(0);
      expect(
        Buffer.compare(
          Buffer.from(afterParsed.userContent, 'utf8'),
          Buffer.from(beforeParsed.userContent, 'utf8')
        )
      ).toBe(0);
      expect(
        Buffer.compare(
          Buffer.from(afterParsed.suffixAfterAi, 'utf8'),
          Buffer.from(beforeParsed.suffixAfterAi, 'utf8')
        )
      ).toBe(0);

      expect(await engine.listRuns({ jobId: BUILTIN_DAILY_SUMMARY_JOB_ID })).toHaveLength(2);
      expect(summaryRepo.getByKey('daily', '2026-12-27')).toMatchObject({
        providerUsed: 'magpie',
        modelUsed: 'mock-fast'
      });

      await engine.stop();
    } finally {
      await db.close();
    }
  });

  it('4. catches up exactly one missed daily period after wake and does not duplicate on subsequent check', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const schedulerRepo = new SchedulerRepository(db);
      const runnerRegistry = new RunnerRegistry();
      const firedPeriods: string[] = [];
      runnerRegistry.register('daily_summary', async (ctx) => {
        firedPeriods.push(ctx.periodKey);
        return { summaryText: `catch-up ${ctx.periodKey}`, detail: {} };
      });

      const wakeTime = new Date(2026, 11, 27, 9, 0, 0);
      const engine = new SchedulerEngine(schedulerRepo, runnerRegistry, {
        now: () => wakeTime
      });
      await engine.start();

      // Backdate job creation to 2026-12-25 so 2026-12-26 21:00 counts as missed.
      const createdAt = new Date(2026, 11, 25, 8, 0, 0).toISOString();
      db.run(
        'UPDATE scheduled_jobs SET created_at = ?, last_scheduled_period = NULL, last_run_at = NULL WHERE id = ?',
        [createdAt, BUILTIN_DAILY_SUMMARY_JOB_ID]
      );
      db.run('DELETE FROM job_runs');

      const firstCatchUp = await engine.checkAndRunCatchUps();
      expect(firstCatchUp).toHaveLength(1);
      expect(firstCatchUp[0]).toMatchObject({
        jobId: BUILTIN_DAILY_SUMMARY_JOB_ID,
        triggerType: 'catch_up',
        periodKey: '2026-12-26',
        status: 'success'
      });

      const secondCatchUp = await engine.checkAndRunCatchUps();
      expect(secondCatchUp).toEqual([]);
      expect(firedPeriods).toEqual(['2026-12-26']);

      await engine.stop();
    } finally {
      await db.close();
    }
  });

  it('5. runs MonthlyPipeline with daily/prev-month/app-usage context and adopts milestones idempotently', async () => {
    const vaultDir = createTempDir('dp-smoke-vault-monthly-');
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const settingsRepo = new SettingsRepository(db);
      const notesRepo = new NotesRepository(db);
      const appUsageRepo = new AppUsageRepository(db);
      const growthRepo = new GrowthRepository(db);
      const summaryRepo = new SummaryRepository(db);
      const secretStore = new SecretStore(db, createReversibleSecretAdapter());

      await settingsRepo.setSection('vault.config', {
        vaultPath: vaultDir,
        autoWatch: false,
        backupBeforeRepair: true
      });
      const vaultManager = new VaultManager(
        () =>
          settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath
      );
      await vaultManager.ensureVaultStructure();

      fs.writeFileSync(
        path.join(vaultDir, 'Daily', '2026-12-12.md'),
        `${AI_ZONE_START}\n完成存储层与双区引擎\n${AI_ZONE_END}\n${USER_ZONE_START}\n学会了原子落盘\n${USER_ZONE_END}\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(vaultDir, 'Daily', '2026-12-27.md'),
        `${AI_ZONE_START}\n完成跨平台打包与验收\n${AI_ZONE_END}\n${USER_ZONE_START}\n坚持端到端验证\n${USER_ZONE_END}\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(vaultDir, 'Monthly', '2026-11.md'),
        `${AI_ZONE_START}\n11月聚焦需求设计\n${AI_ZONE_END}\n${USER_ZONE_START}\n准备开始工程落地\n${USER_ZONE_END}\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(vaultDir, 'Plans', 'roadmap.md'),
        '# Roadmap\n- [x] 完成 v1.0 打包\n',
        'utf8'
      );
      await appUsageRepo.recordSample(
        '2026-12-27',
        14,
        'com.microsoft.vscode',
        'VS Code',
        'daily-pulse',
        5400
      );

      const routing = {
        primaryProvider: 'magpie',
        primaryModel: 'main',
        providerUsed: 'magpie',
        modelUsed: 'mock-monthly',
        fallbackUsed: true,
        fallbackReason: 'HTTP 503'
      };
      await settingsRepo.setSection('ai.config', {
        magpie: { selectedModel: 'main' },
        fallback: { enabled: true, mode: 'magpie_model', magpieModel: routing.modelUsed }
      });
      const aiRouter = new AiRouter(settingsRepo, secretStore, {
        magpieProvider: {
          detect: async () => ({
            available: true,
            gatewayUrl: 'http://127.0.0.1:3425',
            source: 'gateway_json',
            models: [{ id: 'mock-monthly', name: 'Mock Monthly', provider: 'magpie' }]
          }),
          listModels: async () => [
            { id: 'mock-monthly', name: 'Mock Monthly', provider: 'magpie' }
          ],
          testConnection: async () => ({ ok: true, provider: 'magpie', message: 'ok' }),
          generate: async (request: { model?: string }) => {
            if (!request.model) throw new Error('HTTP 503');
            return {
              content: [
                '## 本月核心成果总览',
                '- 完成 DailyPulse 六阶段闭环交付',
                '',
                MILESTONES_BLOCK_START,
                JSON.stringify([
                  {
                    title: '交付跨平台桌面应用 DailyPulse v0.1',
                    category: 'delivery',
                    description: '零原生依赖实现 macOS + Windows 打包与双区无损保护',
                    evidence: '2026-12-12 ~ 2026-12-27'
                  }
                ]),
                MILESTONES_BLOCK_END
              ].join('\n'),
              provider: 'magpie',
              model: 'mock-monthly'
            };
          }
        } as never
      });

      const monthlyPipeline = new MonthlyPipeline({
        vaultGitSync: {
          afterSummary: async (reason) => {
            expect(reason).toBe('monthly:2026-12');
            return { ok: false, outcome: 'error', message: 'offline' };
          }
        },
        aiRouter,
        vaultManager,
        appUsageRepo,
        notesRepo,
        growthRepo,
        summaryRepo
      });

      const res = await monthlyPipeline.run({ targetMonth: '2026-12' });
      expect(res).toMatchObject({ ...routing, vaultSyncResult: { ok: false, outcome: 'error' } });
      expect(summaryRepo.getByKey('monthly', '2026-12')).toMatchObject({
        ...routing,
        sourceStats: { aiRouting: routing }
      });
      expect(res.dailyCountIncluded).toBe(2);
      expect(res.hasPreviousMonthComparison).toBe(true);
      expect(res.candidateMilestonesCount).toBe(1);

      const monthlyDoc = parseDualZoneMarkdown(
        fs.readFileSync(path.join(vaultDir, 'Monthly', '2026-12.md'), 'utf8')
      );
      expect(monthlyDoc.aiContent).toContain('完成 DailyPulse 六阶段闭环交付');
      expect(monthlyDoc.aiContent).not.toContain(MILESTONES_BLOCK_START);

      const candidate = growthRepo.list({ periodKey: '2026-12' })[0];
      expect(candidate).toBeDefined();

      const adopted1 = await monthlyPipeline.adoptMilestone(candidate.id);
      const md1 = fs.readFileSync(path.join(vaultDir, 'Growth', 'milestones.md'), 'utf8');
      const adopted2 = await monthlyPipeline.adoptMilestone(candidate.id);
      const md2 = fs.readFileSync(path.join(vaultDir, 'Growth', 'milestones.md'), 'utf8');

      expect(adopted1.status).toBe('accepted');
      expect(adopted2.status).toBe('accepted');
      expect(md2).toBe(md1);
      expect(md2).toContain('交付跨平台桌面应用 DailyPulse v0.1');
      const marker = `<!-- milestone-id:${candidate.id} -->`;
      expect(md2.split(marker).length - 1).toBe(1);
    } finally {
      await db.close();
    }
  });

  it('6. enforces packaging config, valid binary icons, Windows --hidden autostart, and zero YAML/tsbuildinfo rules', async () => {
    const repoRoot = process.cwd();
    const forbidden = collectForbiddenFiles(repoRoot);
    expect(forbidden.yaml).toEqual([]);
    expect(forbidden.tsbuildinfo).toEqual([]);

    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      name: string;
      version: string;
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      build: {
        appId: string;
        productName: string;
        directories: { buildResources: string; output: string };
        files: string[];
        asar: boolean;
        asarUnpack: string[];
        extraResources: Array<{ from: string; to: string }>;
        dmg: { artifactName: string };
        mac: { icon: string; target: Array<{ target: string; arch: string[] }> };
        win: {
          icon: string;
          artifactName?: string;
          target: Array<{ target: string; arch: string[] }>;
        };
        nsis: { artifactName: string };
        portable: { artifactName: string };
      };
    };

    expect(pkg.scripts['package:dir']).toBeTruthy();
    expect(pkg.scripts['pack:dir']).toBeTruthy();
    expect(pkg.scripts['package:mac']).toBeTruthy();
    expect(pkg.scripts['package:win']).toBeTruthy();
    expect(pkg.scripts['package:mac:arm64']).toContain('--arm64');
    expect(pkg.scripts['package:win:cross']).toContain('--x64 -c.win.signAndEditExecutable=false');
    expect(pkg.scripts['e2e:verify']).toBeTruthy();

    expect(pkg.build.appId).toBe('com.dailypulse.desktop');
    expect(pkg.build.productName).toBe('DailyPulse');
    expect(pkg.build.asar).toBe(true);
    expect(pkg.build.files).toEqual([
      'out/main/**/*',
      'out/preload/**/*',
      'out/renderer/**/*',
      'out/mobile/**/*',
      'package.json',
      '!node_modules/@libsql/**/*',
      'node_modules/sql.js/dist/sql-wasm.js',
      'node_modules/sql.js/dist/sql-wasm.wasm',
      '!node_modules/sql.js/dist/*.zip',
      '!node_modules/sql.js/dist/*debug*',
      '!node_modules/sql.js/dist/*-asm*',
      '!node_modules/sql.js/dist/*worker*',
      '!node_modules/sql.js/dist/*browser*',
      '!node_modules/sql.js/dist/*inline*'
    ]);
    expect(pkg.build.files).not.toContain('out/**/*');
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['croner', 'libsql', 'sql.js']);
    expect(pkg.devDependencies).toHaveProperty('react');
    expect(pkg.devDependencies).toHaveProperty('react-dom');
    expect(pkg.devDependencies).toHaveProperty('lucide-react');

    expect(pkg.build.asarUnpack).toContain('node_modules/sql.js/dist/sql-wasm.wasm');
    expect(pkg.build.extraResources).toEqual(
      expect.arrayContaining([expect.objectContaining({ from: 'resources', to: 'resources' })])
    );

    expect(pkg.build.mac.icon).toBe('resources/icon.icns');
    expect(pkg.build.mac.target).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: 'dmg', arch: expect.arrayContaining(['arm64', 'x64']) }),
        expect.objectContaining({ target: 'zip', arch: expect.arrayContaining(['arm64', 'x64']) })
      ])
    );

    expect(pkg.build.win.icon).toBe('resources/icon.ico');
    expect(pkg.build.win.artifactName).toBeUndefined();
    expect(pkg.build.win.target).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: 'nsis', arch: ['x64'] }),
        expect.objectContaining({ target: 'portable', arch: ['x64'] })
      ])
    );

    const req = createRequire(import.meta.url);
    const { expandMacro } = req('app-builder-lib/out/util/macroExpander') as {
      expandMacro: (
        pattern: string,
        arch: string | null,
        appInfo: Record<string, unknown>,
        extra?: Record<string, unknown>,
        isProductNameSanitized?: boolean
      ) => string;
    };
    const appInfo = {
      productName: pkg.build.productName,
      sanitizedProductName: pkg.build.productName,
      name: pkg.name,
      version: pkg.version,
      channel: 'latest'
    };

    const outputDir = expandMacro(pkg.build.directories.output, null, appInfo);
    const dmgArm64 = expandMacro(pkg.build.dmg.artifactName, 'arm64', appInfo, { ext: 'dmg' });
    const dmgX64 = expandMacro(pkg.build.dmg.artifactName, 'x64', appInfo, { ext: 'dmg' });
    const nsisArtifact = expandMacro(pkg.build.nsis.artifactName, 'x64', appInfo, { ext: 'exe' });
    const portableArtifact = expandMacro(pkg.build.portable.artifactName, 'x64', appInfo, {
      ext: 'exe'
    });

    expect(outputDir).toBe(`release/${pkg.version}`);
    expect(dmgArm64).toBe(`DailyPulse-${pkg.version}-arm64.dmg`);
    expect(dmgX64).toBe(`DailyPulse-${pkg.version}-x64.dmg`);
    expect(nsisArtifact).toBe(`DailyPulse-${pkg.version}-x64-setup.exe`);
    expect(portableArtifact).toBe(`DailyPulse-${pkg.version}-x64-portable.exe`);
    expect(nsisArtifact).not.toBe(portableArtifact);
    for (const expanded of [outputDir, dmgArm64, dmgX64, nsisArtifact, portableArtifact]) {
      expect(expanded).not.toContain('${');
      expect(expanded).not.toContain('}');
    }
    expect(() =>
      expandMacro('DailyPulse-${version}-${arch}-${target}.${ext}', 'x64', appInfo, { ext: 'exe' })
    ).toThrow(/target/);

    // Smoke-test userData isolation guard verification.
    const defaultUserData = createTempDir('dp-smoke-default-ud-');
    const isolatedUserData = createTempDir('dp-smoke-isolated-ud-');
    expect(validateSmokeUserDataIsolation(null, defaultUserData).ok).toBe(false);
    expect(validateSmokeUserDataIsolation('   ', defaultUserData).ok).toBe(false);
    expect(validateSmokeUserDataIsolation(defaultUserData, defaultUserData).ok).toBe(false);
    expect(
      validateSmokeUserDataIsolation(`${defaultUserData}${path.sep}`, defaultUserData).ok
    ).toBe(false);
    const symlinkDir = path.join(createTempDir('dp-smoke-link-parent-'), 'alias');
    fs.symlinkSync(defaultUserData, symlinkDir);
    expect(validateSmokeUserDataIsolation(symlinkDir, defaultUserData).ok).toBe(false);
    expect(validateSmokeUserDataIsolation(isolatedUserData, defaultUserData)).toMatchObject({
      ok: true,
      overrideDir: path.resolve(isolatedUserData)
    });

    // Binary magic-byte validation for generated & tray icon files.
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const icoSig = Buffer.from([0x00, 0x00, 0x01, 0x00]);
    const icnsSig = Buffer.from('icns', 'ascii');

    for (const pngFile of [
      'resources/icon.png',
      'resources/tray-icon.png',
      'resources/tray-iconTemplate.png',
      'resources/tray-iconTemplate@2x.png'
    ]) {
      const header = fs.readFileSync(path.join(repoRoot, pngFile)).subarray(0, 4);
      expect(header.equals(pngSig), `${pngFile} is not a valid PNG`).toBe(true);
    }
    expect(
      fs.readFileSync(path.join(repoRoot, 'resources/icon.icns')).subarray(0, 4).equals(icnsSig)
    ).toBe(true);
    for (const icoFile of ['resources/icon.ico', 'resources/tray.ico']) {
      const header = fs.readFileSync(path.join(repoRoot, icoFile)).subarray(0, 4);
      expect(header.equals(icoSig), `${icoFile} is not a valid ICO`).toBe(true);
    }

    // Windows --hidden and Portable autostart regression test.
    const originalPortableEnv = process.env.PORTABLE_EXECUTABLE_FILE;
    delete process.env.PORTABLE_EXECUTABLE_FILE;
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const winAutoStart = new AutoStartManager(new SettingsRepository(db), 'win32');
      const status = await winAutoStart.setEnabled(true);
      expect(status).toMatchObject({ enabled: true, isPackaged: true, appliedToOs: true });
      expect(winAutoStart.getStatus()).toEqual(status);
      expect(electronMock.setLoginItemSettings).toHaveBeenCalledWith({
        openAtLogin: true,
        openAsHidden: true,
        args: [HIDDEN_STARTUP_ARG]
      });
      expect(electronMock.getLoginItemSettings).toHaveBeenCalledWith({
        args: [HIDDEN_STARTUP_ARG]
      });

      electronMock.reset();
      const portableExe = 'D:\\Tools\\DailyPulse-0.1.0-x64-portable.exe';
      process.env.PORTABLE_EXECUTABLE_FILE = portableExe;
      const portableStatus = await winAutoStart.setEnabled(true);
      expect(portableStatus).toMatchObject({ enabled: true, isPackaged: true, appliedToOs: true });
      expect(winAutoStart.getStatus()).toEqual(portableStatus);
      expect(electronMock.setLoginItemSettings).toHaveBeenCalledWith({
        openAtLogin: true,
        openAsHidden: true,
        args: [HIDDEN_STARTUP_ARG],
        path: portableExe
      });
      expect(electronMock.getLoginItemSettings).toHaveBeenCalledWith({
        args: [HIDDEN_STARTUP_ARG],
        path: portableExe
      });

      // Verify applyOsSetting() and getStatus() agree when a legacy entry lacks --hidden.
      electronMock.getLoginItemSettings.mockImplementation(
        (opts?: Electron.LoginItemSettingsOptions) => {
          const hasHidden = Array.isArray(opts?.args) && opts.args.includes(HIDDEN_STARTUP_ARG);
          return { openAtLogin: !hasHidden, wasOpenedAsHidden: false };
        }
      );
      const appliedLegacy = winAutoStart.applyOsSetting(false);
      expect(appliedLegacy.enabled).toBe(true);
      expect(winAutoStart.getStatus()).toEqual(appliedLegacy);

      electronMock.reset();
      expect(isHiddenStartup(['DailyPulse.exe', '--hidden'], 'win32')).toBe(true);
      expect(isHiddenStartup(['DailyPulse.exe'], 'win32')).toBe(false);

      electronMock.setLoginState({ openAtLogin: true, wasOpenedAsHidden: true });
      expect(isHiddenStartup(['DailyPulse'], 'darwin')).toBe(true);
      electronMock.setLoginState({ openAtLogin: true, wasOpenedAsHidden: false });
      expect(isHiddenStartup(['DailyPulse'], 'darwin')).toBe(false);
    } finally {
      if (originalPortableEnv === undefined) {
        delete process.env.PORTABLE_EXECUTABLE_FILE;
      } else {
        process.env.PORTABLE_EXECUTABLE_FILE = originalPortableEnv;
      }
      await db.close();
    }
  });
});

function formatLocalGitIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
) {
  const offset = -new Date(year, month - 1, day, hour, minute, second).getTimezoneOffset();
  const pad = (v: number) => String(v).padStart(2, '0');
  return (
    [year, pad(month), pad(day)].join('-') +
    'T' +
    [hour, minute, second].map(pad).join(':') +
    (offset < 0 ? '-' : '+') +
    pad(Math.floor(Math.abs(offset) / 60)) +
    ':' +
    pad(Math.abs(offset) % 60)
  );
}
