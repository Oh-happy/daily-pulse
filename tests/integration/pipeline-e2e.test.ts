import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import {
  AI_ZONE_END,
  AI_ZONE_START,
  MILESTONES_BLOCK_END,
  MILESTONES_BLOCK_START,
  USER_ZONE_END,
  USER_ZONE_START
} from '@shared/constants/markers';
import { ERROR_CODES, type FeishuCollectorConfig } from '@shared/types';
import type { DailyPulseApi } from '@shared/ipc/contract';

const ipcMock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  expose: vi.fn()
}));

vi.mock('electron', () => ({
  app: {
    getName: () => 'DailyPulse',
    getVersion: () => '0.1.0',
    getPath: () => os.tmpdir(),
    isPackaged: false
  },
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
  shell: { openPath: vi.fn(async () => ''), openExternal: vi.fn(async () => undefined) },
  ipcMain: {
    removeHandler: (channel: string) => {
      ipcMock.handlers.delete(channel);
    },
    handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      ipcMock.handlers.set(channel, handler);
    }
  },
  ipcRenderer: {
    invoke: (channel: string, ...args: unknown[]) => ipcMock.handlers.get(channel)!({}, ...args),
    on: vi.fn(),
    removeListener: vi.fn()
  },
  contextBridge: {
    exposeInMainWorld: ipcMock.expose
  },
  session: {
    defaultSession: { webRequest: { onHeadersReceived: vi.fn() } }
  },
  BrowserWindow: class MockBrowserWindow {}
}));

import { AiRouter } from '@main/ai';
import { FeishuCollector } from '@main/collectors/external';
import { NotesCollector } from '@main/collectors/notes.collector';
import { CollectorRegistry } from '@main/collectors/registry';
import { registerIpcHandlers, unregisterIpcHandlers } from '@main/ipc';
import { VaultManager, VaultWatcher, parseDualZoneMarkdown } from '@main/markdown';
import { DailyPipeline, MonthlyPipeline } from '@main/pipeline';
import {
  BUILTIN_DAILY_SUMMARY_JOB_ID,
  BUILTIN_MONTHLY_SUMMARY_JOB_ID,
  RunnerRegistry,
  SchedulerEngine
} from '@main/scheduler';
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

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-pulse-e2e-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  unregisterIpcHandlers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Daily & Monthly Summary Pipeline End-to-End', () => {
  it('runs daily summary via SchedulerEngine, preserves user zone byte-for-byte, tolerates Feishu push failure, and runs monthly growth pipeline with safe milestone adoption & rerun idempotency', async () => {
    const vaultDir = createTempDir();
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const watcher = new VaultWatcher(() => {});

    try {
      const settingsRepo = new SettingsRepository(db);
      const notesRepo = new NotesRepository(db);
      const schedulerRepo = new SchedulerRepository(db);
      const appUsageRepo = new AppUsageRepository(db);
      const summaryRepo = new SummaryRepository(db);
      const growthRepo = new GrowthRepository(db);
      const secretStore = new SecretStore(
        db,
        {
          isEncryptionAvailable: () => false,
          encryptString: (v) => Buffer.from(v),
          decryptString: (b) => b.toString('utf8')
        },
        { allowPlainFallbackForTests: true }
      );

      await settingsRepo.setSection('vault.config', {
        ...DEFAULT_APP_SETTINGS['vault.config'],
        vaultPath: vaultDir,
        autoWatch: false
      });

      const feishuConfig: FeishuCollectorConfig = {
        enabled: true,
        baseUrl: 'https://open.feishu.cn',
        authMode: 'webhook_only',
        appSecretRef: 'feishu.appSecret',
        userTokenRef: 'feishu.userToken',
        collectCalendar: false,
        collectTasks: false,
        collectDocs: false,
        webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test',
        webhookSecretRef: 'feishu.webhookSecret',
        pushDailyDigest: true
      };

      await settingsRepo.setSection('collectors.config', {
        ...DEFAULT_APP_SETTINGS['collectors.config'],
        quickNotes: { enabled: true },
        feishu: feishuConfig
      });

      const vaultManager = new VaultManager(() =>
        settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath
      );
      await vaultManager.ensureVaultStructure();

      // Pre-populate Daily/2026-12-27.md with precious user handwritten reflections.
      const userHandwritten = '## ✍️ 今日反思与总结\n\n这段手写反思必须逐字节保留！\n- 关键体会：保持专注';
      const initialDaily = [
        '---',
        'type: daily',
        'date: 2026-12-27',
        '---',
        '# 2026-12-27 每日总结',
        AI_ZONE_START,
        '旧的 AI 占位内容',
        AI_ZONE_END,
        USER_ZONE_START,
        userHandwritten,
        USER_ZONE_END,
        ''
      ].join('\n');
      fs.writeFileSync(path.join(vaultDir, 'Daily', '2026-12-27.md'), initialDaily, 'utf8');

      // Seed earlier daily doc, previous monthly doc, roadmap, quick note, and app usage stats.
      fs.writeFileSync(
        path.join(vaultDir, 'Daily', '2026-12-10.md'),
        `${AI_ZONE_START}\n完成存储层重构\n${AI_ZONE_END}\n${USER_ZONE_START}\n学会了原子落盘策略\n${USER_ZONE_END}\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(vaultDir, 'Monthly', '2026-11.md'),
        `${AI_ZONE_START}\n11月聚焦架构设计\n${AI_ZONE_END}\n${USER_ZONE_START}\n11月反思：需要更早做测试\n${USER_ZONE_END}\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(vaultDir, 'Monthly', '2026-12.md'),
        `${AI_ZONE_START}\n旧月报\n${AI_ZONE_END}\n${USER_ZONE_START}\n本月手写复盘必须保留！\n${USER_ZONE_END}\n`,
        'utf8'
      );
      fs.writeFileSync(path.join(vaultDir, 'Plans', 'roadmap.md'), '# Roadmap\n- [ ] 完成阶段4\n', 'utf8');

      await notesRepo.create({
        noteDate: '2026-12-27',
        content: '完成外部连接器与流水线联调',
        category: 'idea',
        tags: ['daily-pulse']
      });
      await appUsageRepo.recordSample('2026-12-10', 10, 'com.microsoft.vscode', 'VS Code', 'daily-pulse', 7200);
      await appUsageRepo.recordSample('2026-11-20', 10, 'com.microsoft.vscode', 'VS Code', 'daily-pulse', 3600);

      // Feishu webhook intentionally returns 500 to assert local Markdown is NOT rolled back.
      const feishuCollector = new FeishuCollector(secretStore, {
        fetch: vi.fn(async () => new Response('feishu down', { status: 500 })) as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }]
      });

      const collectorRegistry = new CollectorRegistry(
        new CollectorRepository(db),
        (id) => {
          const all = settingsRepo.getSection(
            'collectors.config',
            DEFAULT_APP_SETTINGS['collectors.config']
          );
          if (id === 'quick_notes') return all.quickNotes;
          if (id === 'feishu') return all.feishu;
          return { enabled: false };
        }
      )
        .register(new NotesCollector(notesRepo))
        .register(feishuCollector);

      let aiCallCount = 0;
      let monthlyRunNum = 0;
      const aiRouter = new AiRouter(settingsRepo, secretStore, {
        magpieProvider: {
          detect: async () => ({
            available: true,
            gatewayUrl: 'http://127.0.0.1:3425',
            source: 'gateway_json',
            models: [{ id: 'mock-model', name: 'Mock Model', provider: 'magpie' }]
          }),
          listModels: async () => [{ id: 'mock-model', name: 'Mock Model', provider: 'magpie' }],
          testConnection: async () => ({ ok: true, provider: 'magpie', message: 'ok' }),
          generate: async (req: { userPrompt: string; systemPrompt: string }) => {
            aiCallCount += 1;
            if (req.userPrompt.includes('月度') || req.systemPrompt.includes('月度')) {
              monthlyRunNum += 1;
              const items =
                monthlyRunNum === 1
                  ? [
                      {
                        title: '打通 AI 总结闭环',
                        category: 'delivery',
                        description: '实现采集->总结->双区落盘->里程碑采纳全链路',
                        evidence: '2026-12-27'
                      },
                      {
                        title: '建立测试驱动习惯',
                        category: 'habit',
                        description: '全部核心模块均有离线单测覆盖',
                        evidence: '2026-12-10 ~ 2026-12-27'
                      }
                    ]
                  : [
                      {
                        title: '打通 AI 总结闭环',
                        category: 'delivery',
                        description: '重复标题不应重复插入',
                        evidence: '2026-12-27'
                      },
                      {
                        title: '第二轮新增候选',
                        category: 'skill',
                        description: '新生成的候选里程碑',
                        evidence: '2026-12-28'
                      }
                    ];
              return {
                content: `## 本月核心成果总览\n第 ${monthlyRunNum} 次生成月报\n\n${MILESTONES_BLOCK_START}\n${JSON.stringify(items)}\n${MILESTONES_BLOCK_END}`,
                provider: 'magpie',
                model: 'mock-model',
                usage: { totalTokens: 200 }
              };
            }
            return {
              content: '## 今日核心成果\n- 已完成每日总结自动生成',
              provider: 'magpie',
              model: 'mock-model',
              usage: { totalTokens: 120 }
            };
          }
        } as never
      });

      const dailyPipeline = new DailyPipeline({
        collectorRegistry,
        aiRouter,
        vaultManager,
        settingsRepo,
        notesRepo,
        summaryRepo,
        feishuCollector
      });

      const monthlyPipeline = new MonthlyPipeline({
        aiRouter,
        vaultManager,
        appUsageRepo,
        notesRepo,
        growthRepo,
        summaryRepo
      });

      const runnerRegistry = new RunnerRegistry();
      runnerRegistry.register('daily_summary', async (ctx) => {
        const res = await dailyPipeline.run({ targetDate: ctx.periodKey, signal: ctx.signal });
        return { summaryText: `日报 ${res.relativePath}`, detail: { ...res } };
      });
      runnerRegistry.register('monthly_summary', async (ctx) => {
        const res = await monthlyPipeline.run({ targetMonth: ctx.periodKey, signal: ctx.signal });
        return { summaryText: `月报 ${res.relativePath}`, detail: { ...res } };
      });

      const schedulerEngine = new SchedulerEngine(schedulerRepo, runnerRegistry, {
        now: () => new Date('2026-12-27T12:00:00Z')
      });
      await schedulerEngine.start();

      // 1) Trigger daily summary through SchedulerEngine.
      const dailyRun = await schedulerEngine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID, {
        periodKey: '2026-12-27'
      });
      expect(dailyRun.status).toBe('success');
      expect(aiCallCount).toBe(1);

      const dailyRaw = fs.readFileSync(path.join(vaultDir, 'Daily', '2026-12-27.md'), 'utf8');
      const parsedDaily = parseDualZoneMarkdown(dailyRaw);
      expect(parsedDaily.aiContent).toContain('已完成每日总结自动生成');
      expect(parsedDaily.userContent).toBe(userHandwritten);

      // Feishu push failed, yet local Markdown & summary_records succeeded.
      const pushResults = (dailyRun.detail.externalPushResults as Array<{ target: string; ok: boolean }>) ?? [];
      expect(pushResults).toEqual([
        expect.objectContaining({ target: 'feishu', ok: false })
      ]);
      expect(summaryRepo.getByKey('daily', '2026-12-27')).toMatchObject({
        filePath: 'Daily/2026-12-27.md',
        providerUsed: 'magpie',
        modelUsed: 'mock-model'
      });

      // 2) Run monthly pipeline via SchedulerEngine.
      const monthlyRun1 = await schedulerEngine.runNow(BUILTIN_MONTHLY_SUMMARY_JOB_ID, {
        periodKey: '2026-12'
      });
      expect(monthlyRun1.status).toBe('success');

      const monthlyRaw1 = fs.readFileSync(path.join(vaultDir, 'Monthly', '2026-12.md'), 'utf8');
      const parsedMonthly1 = parseDualZoneMarkdown(monthlyRaw1);
      expect(parsedMonthly1.aiContent).toContain('第 1 次生成月报');
      expect(parsedMonthly1.aiContent).not.toContain(MILESTONES_BLOCK_START);
      expect(parsedMonthly1.userContent).toBe('本月手写复盘必须保留！');

      const pending1 = growthRepo.list({ periodKey: '2026-12' });
      expect(pending1).toHaveLength(2);
      expect(pending1.every((m) => m.status === 'pending')).toBe(true);

      // Adopt one milestone & dismiss the other.
      const toAdopt = pending1.find((m) => m.title === '打通 AI 总结闭环')!;
      const toDismiss = pending1.find((m) => m.title === '建立测试驱动习惯')!;
      await monthlyPipeline.adoptMilestone(toAdopt.id);
      await monthlyPipeline.dismissMilestone(toDismiss.id);

      const milestonesMd = fs.readFileSync(path.join(vaultDir, 'Growth', 'milestones.md'), 'utf8');
      expect(milestonesMd).toContain('打通 AI 总结闭环');
      expect(milestonesMd).toContain(`<!-- milestone-id:${toAdopt.id} -->`);

      // Rerun monthly summary: must preserve accepted & dismissed rows and deduplicate title.
      await monthlyPipeline.run({ targetMonth: '2026-12' });
      const afterRerun = growthRepo.list({ periodKey: '2026-12' });
      expect(afterRerun.find((m) => m.id === toAdopt.id)?.status).toBe('accepted');
      expect(afterRerun.find((m) => m.id === toDismiss.id)?.status).toBe('dismissed');
      const pendingAfter = afterRerun.filter((m) => m.status === 'pending');
      expect(pendingAfter.map((m) => m.title)).toEqual(['第二轮新增候选']);

      // 3) Exercise Preload <-> Main IPC round-trip and confirm zero plaintext secrets leak.
      await secretStore.setSecret('ai.apiKey', 'sk-super-secret-value-123456');
      registerIpcHandlers({
        collectorRegistry,
        aiRouter,
        dailyPipeline,
        monthlyPipeline,
        summaryRepo,
        growthRepo,
        databasePath: ':memory:',
        settingsRepo,
        notesRepo,
        secretStore,
        vaultManager,
        vaultWatcher: watcher,
        getMainWindow: () => null,
        schedulerEngine
      });

      await import('../../src/preload');
      const api: DailyPulseApi = ipcMock.expose.mock.calls[0][1];

      expect(await api.ai.detectMagpie()).toMatchObject({ ok: true, data: { available: true } });
      expect(await api.pipeline.listSummaries({ kind: 'monthly' })).toMatchObject({
        ok: true,
        data: [{ periodKey: '2026-12' }]
      });
      expect(await api.pipeline.listMilestones({ periodKey: '2026-12', status: 'accepted' })).toMatchObject({
        ok: true,
        data: [{ id: toAdopt.id }]
      });
      expect(await api.settings.hasSecret('ai.apiKey')).toEqual({ ok: true, data: true });
      const allSettings = await api.settings.getAll();
      expect(JSON.stringify(allSettings)).not.toContain('sk-super-secret-value-123456');

      // Validate rejection of plaintext apiKey field in ai.config and invalid secret key format.
      expect(
        await api.settings.updateSection('ai.config', {
          api: { apiKey: 'plaintext-not-allowed' }
        } as never)
      ).toMatchObject({ ok: false, error: { code: ERROR_CODES.INVALID_INPUT } });
      expect(await api.settings.hasSecret('bad key with spaces')).toMatchObject({
        ok: false,
        error: { code: ERROR_CODES.INVALID_INPUT }
      });

      await schedulerEngine.stop();
    } finally {
      watcher.stop();
      await db.close();
    }
  });

  it('guards against concurrent same-period pipeline runs, avoids duplicating quick_notes, blocks dismissing accepted milestones, allows undefined cli.extraArgs, and rejects user:pass URLs', async () => {
    const vaultDir = createTempDir();
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const watcher = new VaultWatcher(() => {});

    try {
      const settingsRepo = new SettingsRepository(db);
      const notesRepo = new NotesRepository(db);
      const appUsageRepo = new AppUsageRepository(db);
      const summaryRepo = new SummaryRepository(db);
      const growthRepo = new GrowthRepository(db);
      const secretStore = new SecretStore(
        db,
        {
          isEncryptionAvailable: () => false,
          encryptString: (v) => Buffer.from(v),
          decryptString: (b) => b.toString('utf8')
        },
        { allowPlainFallbackForTests: true }
      );

      await settingsRepo.setSection('vault.config', {
        ...DEFAULT_APP_SETTINGS['vault.config'],
        vaultPath: vaultDir,
        autoWatch: false
      });
      await settingsRepo.setSection('collectors.config', {
        ...DEFAULT_APP_SETTINGS['collectors.config'],
        quickNotes: { enabled: true }
      });

      const vaultManager = new VaultManager(() =>
        settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath
      );
      await vaultManager.ensureVaultStructure();
      await notesRepo.create({
        noteDate: '2026-12-27',
        content: 'UNIQUE_NOTE_MARKER_123',
        category: 'idea'
      });

      const collectorRegistry = new CollectorRegistry(
        new CollectorRepository(db),
        (id) => (id === 'quick_notes' ? { enabled: true } : { enabled: false })
      ).register(new NotesCollector(notesRepo));

      let releaseAi!: () => void;
      const aiGate = new Promise<void>((resolve) => {
        releaseAi = resolve;
      });
      let capturedDailyPrompt = '';

      const aiRouter = new AiRouter(settingsRepo, secretStore, {
        magpieProvider: {
          detect: async () => ({
            available: true,
            gatewayUrl: 'http://127.0.0.1:3425',
            source: 'gateway_json',
            models: [{ id: 'm1', name: 'M1', provider: 'magpie' }]
          }),
          listModels: async () => [{ id: 'm1', name: 'M1', provider: 'magpie' }],
          testConnection: async () => ({ ok: true, provider: 'magpie', message: 'ok' }),
          generate: async (req: { userPrompt: string }) => {
            if (!capturedDailyPrompt && req.userPrompt.includes('UNIQUE_NOTE_MARKER_123')) {
              capturedDailyPrompt = req.userPrompt;
            }
            await aiGate;
            return {
              content: '## 成果\n- ok',
              provider: 'magpie',
              model: 'm1'
            };
          }
        } as never
      });

      const dailyPipeline = new DailyPipeline({
        collectorRegistry,
        aiRouter,
        vaultManager,
        settingsRepo,
        notesRepo,
        summaryRepo
      });
      const monthlyPipeline = new MonthlyPipeline({
        aiRouter,
        vaultManager,
        appUsageRepo,
        notesRepo,
        growthRepo,
        summaryRepo
      });

      // Concurrent same-date daily runs rejected with JOB_ALREADY_RUNNING.
      const firstDaily = dailyPipeline.run({ targetDate: '2026-12-27', pushExternal: false });
      await new Promise((resolve) => setTimeout(resolve, 20));
      await expect(
        dailyPipeline.run({ targetDate: '2026-12-27', pushExternal: false })
      ).rejects.toMatchObject({ code: ERROR_CODES.JOB_ALREADY_RUNNING });

      // Concurrent same-month monthly runs rejected with JOB_ALREADY_RUNNING.
      const firstMonthly = monthlyPipeline.run({ targetMonth: '2026-12' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      await expect(
        monthlyPipeline.run({ targetMonth: '2026-12' })
      ).rejects.toMatchObject({ code: ERROR_CODES.JOB_ALREADY_RUNNING });

      releaseAi();
      await firstDaily;
      await firstMonthly;

      // quick_notes must appear only once (in user_notes, not duplicated inside collected_context).
      expect(capturedDailyPrompt.match(/UNIQUE_NOTE_MARKER_123/g)).toHaveLength(1);

      // dismissMilestone must reject already-accepted milestones.
      const created = await growthRepo.create({
        periodKey: '2026-12',
        title: '已归档里程碑',
        category: 'delivery',
        description: '描述'
      });
      await monthlyPipeline.adoptMilestone(created.id);
      await expect(monthlyPipeline.dismissMilestone(created.id)).rejects.toMatchObject({
        code: ERROR_CODES.INVALID_INPUT
      });

      // Validate cli.extraArgs: undefined accepted & URLs with user:pass@host rejected.
      registerIpcHandlers({
        collectorRegistry,
        aiRouter,
        dailyPipeline,
        monthlyPipeline,
        summaryRepo,
        growthRepo,
        databasePath: ':memory:',
        settingsRepo,
        notesRepo,
        secretStore,
        vaultManager,
        vaultWatcher: watcher,
        getMainWindow: () => null
      });

      const updateHandler = ipcMock.handlers.get('settings:updateSection')!;
      expect(
        await updateHandler({}, 'ai.config', { cli: { extraArgs: undefined } })
      ).toMatchObject({ ok: true });
      expect(
        await updateHandler({}, 'ai.config', { api: { baseUrl: 'https://user:pass@api.openai.com' } })
      ).toMatchObject({ ok: false, error: { code: ERROR_CODES.INVALID_INPUT } });
      expect(
        await updateHandler({}, 'collectors.config', {
          feishu: { webhookUrl: 'https://user:pass@open.feishu.cn/hook' }
        })
      ).toMatchObject({ ok: false, error: { code: ERROR_CODES.INVALID_INPUT } });
    } finally {
      watcher.stop();
      await db.close();
    }
  });
});
