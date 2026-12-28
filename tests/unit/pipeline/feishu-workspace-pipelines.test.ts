import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { it, expect, vi, afterEach } from 'vitest';
import {
  DEFAULT_APP_SETTINGS as defaults,
  DEFAULT_FEISHU_CONFIG
} from '@shared/constants/defaults';
import { MILESTONES_BLOCK_START, MILESTONES_BLOCK_END } from '@shared/constants/markers';
import type { AiRouter } from '@main/ai';
import { FeishuCollector } from '@main/collectors/external';
import { CollectorRegistry } from '@main/collectors/registry';
import { VaultManager } from '@main/markdown';
import type { FeishuWorkspaceService } from '@main/feishu';
import { DailyPipeline, MonthlyPipeline } from '@main/pipeline';
import {
  AppUsageRepository,
  CollectorRepository,
  DailyPulseDatabase,
  GrowthRepository,
  NotesRepository,
  SettingsRepository,
  SummaryRepository,
  type SecretStore
} from '@main/storage';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
const targetDate = '2026-12-27',
  targetMonth = '2026-12';
const remote = {
  documentId: 'doc',
  documentUrl: 'https://feishu.cn/docx/doc',
  created: true,
  revisionId: 3
};
async function setup(mode: 'feishu' | 'hybrid' | 'local', failure?: string) {
  const vaultPath = mode !== 'feishu' ? fs.mkdtempSync(path.join(os.tmpdir(), 'dp-hybrid-')) : null;
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  cleanup.push(async () => {
    await db.close();
    if (vaultPath) fs.rmSync(vaultPath, { recursive: true, force: true });
  });
  const settingsRepo = new SettingsRepository(db),
    summaryRepo = new SummaryRepository(db),
    growthRepo = new GrowthRepository(db);
  await settingsRepo.setSection('vault.config', {
    ...defaults['vault.config'],
    storageMode: mode,
    vaultPath
  });
  await settingsRepo.setSection('collectors.config', {
    ...defaults['collectors.config'],
    feishu: {
      ...DEFAULT_FEISHU_CONFIG,
      enabled: true,
      pushDailyDigest: true,
      webhookUrl: 'https://open.feishu.cn/mock'
    }
  });
  const vaultManager = new VaultManager(() => vaultPath);
  if (vaultPath) await vaultManager.ensureVaultStructure();
  const prompts: string[] = [];
  const aiRouter = {
    getPrompts: () => defaults['prompts.config'],
    generate: async ({ systemPrompt, userPrompt }: { systemPrompt: string; userPrompt: string }) => {
      prompts.push([systemPrompt, userPrompt].join('\n'));
      return {
        provider: 'magpie',
        model: 'mock',
        content:
          prompts.length === 1
            ? 'daily-result'
            : [
                'monthly-result',
                MILESTONES_BLOCK_START,
                JSON.stringify([
                  {
                    title: 'new-growth',
                    category: 'skill',
                    description: 'detail',
                    evidence: 'proof'
                  }
                ]),
                MILESTONES_BLOCK_END
              ].join('\n')
      };
    }
  } as unknown as AiRouter;
  const sync = async () => {
    if (failure) throw new Error(failure);
    return remote;
  };
  const workspace = {
    requireReady: vi.fn(),
    context: async (kind: string) => ({ content: 'remote-' + kind }),
    listDailyByMonth: () => [{ periodKey: targetDate }],
    readDoc: async (kind: string) => ({
      exists: true,
      aiContent: 'summary-' + kind,
      userContent: 'reflection',
      extraUserContent: 'outside'
    }),
    writeDailyAiZone: vi.fn(sync),
    writeMonthlyAiZone: vi.fn(sync),
    upsertMilestone: vi.fn(sync)
  };
  const fetch = vi.fn(async (_url: unknown, _options?: RequestInit) => Response.json({ code: 0 }));
  const feishuCollector = new FeishuCollector(
    { getSecret: async () => null } as unknown as SecretStore,
    {
      fetch: fetch as typeof globalThis.fetch,
      dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }]
    }
  );
  const common = {
    aiRouter,
    vaultManager,
    settingsRepo,
    summaryRepo,
    notesRepo: new NotesRepository(db),
    feishuWorkspace: workspace as unknown as FeishuWorkspaceService,
    vaultGitSync: { afterSummary: vi.fn() }
  };
  const daily = new DailyPipeline({
    ...common,
    collectorRegistry: new CollectorRegistry(new CollectorRepository(db), () => ({})),
    feishuCollector
  });
  const monthly = new MonthlyPipeline({
    ...common,
    growthRepo,
    appUsageRepo: new AppUsageRepository(db)
  });
  return { daily, monthly, workspace, growthRepo, fetch, prompts, ...common };
}
it('runs both pipelines, pushes a linked card and adopts without any local directory', async () => {
  const f = await setup('feishu');
  const local = vi.spyOn(f.vaultManager, 'getVaultStatus');
  const d = await f.daily.run({ targetDate, skipCollect: true });
  expect(d.feishuDoc).toEqual(remote);
  expect(f.prompts[0]).toContain('remote-plans');
  expect(f.summaryRepo.getByKey('daily', targetDate)).toMatchObject({
    filePath: 'feishu://docx/doc',
    sourceStats: { feishuDoc: remote }
  });
  expect(
    JSON.parse(String(f.fetch.mock.calls[0][1]?.body)).card.elements.at(-1).actions[0].url
  ).toBe(remote.documentUrl);
  const m = await f.monthly.run({ targetMonth });
  expect(m.candidateMilestonesCount).toBe(1);
  expect(m.filePath).toBe('feishu://docx/doc');
  for (const marker of [
    'remote-plans',
    'remote-milestones',
    'summary-daily',
    'reflection',
    'outside',
    'summary-monthly'
  ])
    expect(f.prompts[1]).toContain(marker);
  const id = f.growthRepo.listAll()[0].id;
  await f.monthly.adoptMilestone(id);
  expect(f.workspace.upsertMilestone).toHaveBeenCalledOnce();
  expect(f.growthRepo.getById(id)?.status).toBe('accepted');
  expect(f.vaultGitSync.afterSummary).not.toHaveBeenCalled();
  expect(local).not.toHaveBeenCalled();
});
it('keeps milestones pending when remote adoption fails', async () => {
  const f = await setup('feishu');
  await f.daily.run({ targetDate, skipCollect: true });
  await f.monthly.run({ targetMonth });
  const id = f.growthRepo.listAll()[0].id;
  f.workspace.upsertMilestone.mockRejectedValueOnce(new Error('403'));
  await expect(f.monthly.adoptMilestone(id)).rejects.toThrow('403');
  expect(f.growthRepo.getById(id)?.status).toBe('pending');
});
it.each(['500', '429', 'offline'])('preserves local files and warns after %s', async (failure) => {
  const f = await setup('hybrid', failure);
  const d = await f.daily.run({ targetDate, skipCollect: true });
  const m = await f.monthly.run({ targetMonth });
  const adopted = await f.monthly.adoptMilestone(f.growthRepo.listAll()[0].id);
  for (const result of [d, m, adopted]) expect(result.feishuSyncWarning).toBe(failure);
  expect(fs.readFileSync(d.filePath, 'utf8')).toContain('daily-result');
  expect(fs.readFileSync(m.filePath, 'utf8')).toContain('monthly-result');
  expect((await f.vaultManager.readRawFile('Growth/milestones.md'))?.content).toContain(
    'new-growth'
  );
  expect(adopted.status).toBe('accepted');
  expect(f.vaultGitSync.afterSummary).toHaveBeenCalledTimes(2);
});

it('rejects a racing first milestone creation without accepting the milestone', async () => {
  const f = await setup('hybrid');
  await f.daily.run({ targetDate, skipCollect: true });
  await f.monthly.run({ targetMonth });
  const id = f.growthRepo.listAll()[0].id;
  const write = f.vaultManager.writeRawFile.bind(f.vaultManager);
  vi.spyOn(f.vaultManager, 'writeRawFile').mockImplementationOnce(async (...args) => {
    await write(args[0], 'concurrent');
    return write(...args);
  });
  await expect(f.monthly.adoptMilestone(id)).rejects.toMatchObject({ code: 'MARKDOWN_CONFLICT' });
  expect((await f.vaultManager.readRawFile('Growth/milestones.md'))?.content).toBe('concurrent');
  expect(f.growthRepo.getById(id)?.status).toBe('pending');
});

it.each([undefined, 'personal_review', 'work_report'] as const)(
  'sends mode-specific daily and monthly prompts for %s', async (reportMode) => {
    const f = await setup(reportMode === 'work_report' ? 'hybrid' : 'feishu');
    if (reportMode === 'work_report') await f.vaultManager.writeAiZone('daily', targetDate, 'summary-daily');
    await f.settingsRepo.setSection('habits.config', { items: [], scores: { [targetDate]: 9 }, moods: { [targetDate]: '忙碌' } });
    await f.daily.run({ targetDate, skipCollect: true, reportMode });
    await f.monthly.run({ targetMonth, reportMode });
    expect(f.prompts).toHaveLength(2);
    for (const prompt of f.prompts) {
      if (reportMode === 'work_report') {
        for (const term of ['工作汇报', '精炼', '量化', '不编造指标']) expect(prompt).toContain(term);
        expect(prompt).not.toMatch(/个人复盘|成长教练|时间与?精力|信息完整度|状态分|状态评分|手写反思|决策与计划回顾|卡点|reflection/);
      } else {
        for (const term of ['个人复盘', '信息完整度', '时间与精力分布', '决策与计划回顾', '事实依据', '卡点', '状态分']) {
          expect(prompt).toContain(term);
        }
        expect(prompt).not.toContain('工作汇报');
      }
    }
    if (reportMode !== 'work_report') {
      expect(f.prompts[0]).toContain('状态评分：9/10');
      expect(f.prompts[0]).toContain('今日自评情绪：忙碌');
      expect(f.prompts[1]).toContain('平均状态分：9.0/10');
    } else {
      expect(f.prompts[0]).toContain('明日重点');
      expect(f.prompts[0]).not.toContain('忙碌');
      expect(f.prompts[1]).toContain('下月规划');
      expect(f.prompts[1]).toContain('summary-daily');
      expect(f.prompts[1]).toContain(MILESTONES_BLOCK_START);
    }
  }
);

it('rejects work reports in Feishu-only mode before generation or remote writes', async () => {
  const f = await setup('feishu');
  await expect(f.daily.run({ targetDate, reportMode: 'work_report' })).rejects.toThrow('本地或混合');
  await expect(f.monthly.run({ targetMonth, reportMode: 'work_report' })).rejects.toThrow('本地或混合');
  expect(f.prompts).toHaveLength(0);
  expect(f.workspace.requireReady).not.toHaveBeenCalled();
  expect(f.workspace.writeDailyAiZone).not.toHaveBeenCalled();
  expect(f.workspace.writeMonthlyAiZone).not.toHaveBeenCalled();
});

it.each(['local', 'hybrid'] as const)('keeps both report versions independent in %s', async mode => {
  const f = await setup(mode);
  const vault = f.vaultManager;
  let body = 'report only';
  vi.spyOn(f.aiRouter, 'generate').mockImplementation(async () => ({
    provider: 'magpie', model: 'mock', content: body
  }));
  for (const kind of ['daily', 'monthly'] as const) {
    const daily = kind === 'daily';
    const period = daily ? targetDate : targetMonth;
    const reportPath = (daily ? 'Daily/' : 'Monthly/') + period + '.report.md';
    const run = (reportMode?: 'work_report') => daily
      ? f.daily.run({ targetDate, skipCollect: true, reportMode })
      : f.monthly.run({ targetMonth, reportMode });
    const sync = daily ? f.workspace.writeDailyAiZone : f.workspace.writeMonthlyAiZone;
    body = 'report only';
    const result = await run('work_report');
    expect(result.relativePath).toBe(reportPath);
    expect(fs.readFileSync(result.filePath, 'utf8')).toBe(body);
    expect(await vault.readDocument(kind, period)).toBeNull();
    expect(await vault.listDocuments(kind)).toEqual([]);
    expect(sync).not.toHaveBeenCalled();
    body = 'personal 1';
    await run();
    await vault.writeUserZone(kind, period, 'private draft');
    const before = await vault.readDocument(kind, period);
    const record = f.summaryRepo.getByKey(kind, period);
    const pushes = f.fetch.mock.calls.length;
    body = 'report 2';
    if (!daily) body += '\n' + MILESTONES_BLOCK_START + '\n[]\n' + MILESTONES_BLOCK_END;
    await run('work_report');
    expect((await vault.readRawFile(reportPath))?.content).toBe('report 2');
    expect((await vault.readDocument(kind, period))?.raw).toBe(before?.raw);
    expect(f.summaryRepo.getByKey(kind, period)).toEqual(record);
    expect(f.fetch.mock.calls).toHaveLength(pushes);
    expect(sync).toHaveBeenCalledTimes(mode === 'hybrid' ? 1 : 0);
    body = 'personal 2';
    await run();
    expect((await vault.readRawFile(reportPath))?.content).toBe('report 2');
    expect(await vault.readDocument(kind, period)).toMatchObject({
      aiContent: 'personal 2', userContent: 'private draft'
    });
    expect((await vault.listDocuments(kind)).map(f => f.periodKey)).toEqual([period]);
    expect(sync).toHaveBeenCalledTimes(mode === 'hybrid' ? 2 : 0);
  }
});
