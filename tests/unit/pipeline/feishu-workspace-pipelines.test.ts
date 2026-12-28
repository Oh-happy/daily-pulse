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
import { selectWorkdeskMaterials, type WorkdeskPrivatePlanSnapshot } from '@main/workdesk/materials';
import { workdeskSelectionSnapshot } from '@shared/workdesk-consent';
import { stripLocalWorkdeskReportMarker, WORKDESK_LOCAL_REPORT_MARKER } from '@shared/work-report';
import type { WorkdeskOutcome } from '@shared/types/workdesk';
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
const manualConsent = (fromDate: string, toDate = fromDate) => ({
  workspaceId: 'fixture', fromDate, toDate, audience: 'work' as const, ids: [], snapshot: '[]', supplement: 'MOCK_CONFIRMED_DELIVERY'
});
const remote = {
  documentId: 'doc',
  documentUrl: 'https://feishu.cn/docx/doc',
  created: true,
  revisionId: 3
};
async function setup(mode: 'feishu' | 'hybrid' | 'local', failure?: string, outcomes: WorkdeskOutcome[] = [], workdeskPrivatePlanSnapshot?: WorkdeskPrivatePlanSnapshot) {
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
    vaultGitSync: { afterSummary: vi.fn() },
    workdeskPrivatePlanSnapshot,
    workdeskMaterials: async (input: Parameters<typeof selectWorkdeskMaterials>[0]) => ({ ...selectWorkdeskMaterials(input, outcomes), workspaceId: 'fixture' })
  };
  const collectorRegistry = new CollectorRegistry(new CollectorRepository(db), () => ({}));
  const daily = new DailyPipeline({
    ...common,
    collectorRegistry,
    feishuCollector
  });
  const monthly = new MonthlyPipeline({
    ...common,
    growthRepo,
    appUsageRepo: new AppUsageRepository(db)
  });
  return { daily, monthly, workspace, growthRepo, fetch, prompts, collectorRegistry, ...common };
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
    const work = reportMode === 'work_report';
    await f.daily.run({ targetDate, skipCollect: true, reportMode, workdeskConsent: work ? manualConsent(targetDate) : undefined });
    await f.monthly.run({ targetMonth, reportMode, workdeskConsent: work ? manualConsent(targetMonth + '-01', targetMonth + '-31') : undefined });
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
      expect(f.prompts[1]).not.toContain('summary-daily');
      expect(f.prompts[1]).toContain(MILESTONES_BLOCK_START);
    }
  }
);

it('rejects unconfirmed work on all invocation paths and never collects or injects Git into a confirmed report', async () => {
  const f = await setup('local');
  const collect = vi.spyOn(f.collectorRegistry, 'runAll');
  const snapshots = vi.spyOn(f.collectorRegistry, 'getSnapshots');
  const empty = { ...manualConsent(targetDate), supplement: '  ' };
  await expect(f.daily.run({ targetDate, reportMode: 'work_report' })).rejects.toThrow('确认');
  await expect(f.daily.run({ targetDate, reportMode: 'work_report', workdeskConsent: empty })).rejects.toThrow('至少');
  await expect(f.monthly.run({ targetMonth, reportMode: 'work_report' })).rejects.toThrow('确认');
  expect(f.prompts).toEqual([]);
  expect(collect).not.toHaveBeenCalled();
  expect(snapshots).not.toHaveBeenCalled();
  expect(await f.vaultManager.readRawFile('Daily/' + targetDate + '.report.md')).toBeNull();
  for (const skipCollect of [true, false]) {
    await f.daily.run({ targetDate, skipCollect, collectorIds: ['git'], reportMode: 'work_report', workdeskConsent: manualConsent(targetDate) });
    expect(f.prompts.at(-1)).toContain('MOCK_CONFIRMED_DELIVERY');
    expect(f.prompts.at(-1)).not.toContain('Git 提交采集计数');
  }
  expect(collect).not.toHaveBeenCalled();
  expect(snapshots).not.toHaveBeenCalled();
});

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
      ? f.daily.run({ targetDate, skipCollect: true, reportMode, workdeskConsent: reportMode ? manualConsent(targetDate) : undefined })
      : f.monthly.run({ targetMonth, reportMode, workdeskConsent: reportMode ? manualConsent(targetMonth + '-01', targetMonth + '-31') : undefined });
    const sync = daily ? f.workspace.writeDailyAiZone : f.workspace.writeMonthlyAiZone;
    body = 'report only';
    const result = await run('work_report');
    expect(result.relativePath).toBe(reportPath);
    expect(fs.readFileSync(result.filePath, 'utf8')).toBe(WORKDESK_LOCAL_REPORT_MARKER + '\n' + body);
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
    expect(stripLocalWorkdeskReportMarker((await vault.readRawFile(reportPath))?.content ?? '')).toBe('report 2');
    expect((await vault.readDocument(kind, period))?.raw).toBe(before?.raw);
    expect(f.summaryRepo.getByKey(kind, period)).toEqual(record);
    expect(f.fetch.mock.calls).toHaveLength(pushes);
    expect(sync).toHaveBeenCalledTimes(mode === 'hybrid' ? 1 : 0);
    body = 'personal 2';
    await run();
    expect(stripLocalWorkdeskReportMarker((await vault.readRawFile(reportPath))?.content ?? '')).toBe('report 2');
    expect(await vault.readDocument(kind, period)).toMatchObject({
      aiContent: 'personal 2', userContent: 'private draft'
    });
    expect((await vault.listDocuments(kind)).map(f => f.periodKey)).toEqual([period]);
    expect(sync).toHaveBeenCalledTimes(mode === 'hybrid' ? 2 : 0);
  }
});

it('keeps private source and paraphrased daily text out of work generation, logs, and mock pushes', async () => {
  const work: WorkdeskOutcome = {
    id: 'fake-outcome', planId: 'fake-plan', title: 'MOCK_PUBLIC_FACT', contribution: 'validated delivery', result: 'validated result',
    occurredAt: targetDate, createdAt: targetDate, updatedAt: targetDate, visibility: 'work',
    highlight: false, reviewState: 'none', revision: 1
  };
  const f = await setup('hybrid', undefined, [work,
    { ...work, id: 'private-outcome', title: 'MOCK_PRIVATE_OUTCOME', visibility: 'local' }]);
  await f.notesRepo.create({ noteDate: targetDate, content: 'MOCK_PRIVATE_MESSAGE' });
  await f.vaultManager.writeAiZone('daily', targetDate, 'MOCK_PRIVATE_PARAPHRASE');
  await f.vaultManager.writeUserZone('daily', targetDate, 'MOCK_PRIVATE_REFLECTION');
  await f.vaultManager.writeRawFile('Plans/roadmap.md', '## 本周\n- [x] MOCK_PRIVATE_PLAN');
  const progress = vi.fn();
  const dailyConsent = { workspaceId: 'fixture', fromDate: targetDate, toDate: targetDate, audience: 'work' as const, ids: [work.id],
    snapshot: workdeskSelectionSnapshot(selectWorkdeskMaterials({ fromDate: targetDate, toDate: targetDate, audience:'work' }, [work]).items) };
  const monthlyConsent = { ...dailyConsent, fromDate: targetMonth+'-01', toDate: targetMonth+'-31' };
  const d = await f.daily.run({ targetDate, skipCollect: true, reportMode: 'work_report', workdeskConsent: dailyConsent, onProgress: progress });
  const m = await f.monthly.run({ targetMonth, reportMode: 'work_report', workdeskConsent: monthlyConsent, onProgress: progress });
  for (const prompt of f.prompts) {
    expect(prompt).toContain('MOCK_PUBLIC_FACT');
    expect(prompt).not.toMatch(/MOCK_PRIVATE_/);
  }
  expect(JSON.stringify(progress.mock.calls)).not.toMatch(/MOCK_PRIVATE_/);
  expect(fs.readFileSync(d.filePath, 'utf8')).not.toMatch(/MOCK_PRIVATE_/);
  expect(fs.readFileSync(m.filePath, 'utf8')).not.toMatch(/MOCK_PRIVATE_/);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.workspace.writeDailyAiZone).not.toHaveBeenCalled();
  expect(f.workspace.writeMonthlyAiZone).not.toHaveBeenCalled();
});

it('rejects AI generation with work material when the destination Vault would sync via Git', async () => {
  const f = await setup('local', undefined, [{
    id: 'git-safe-outcome', planId: 'fake-plan', title: 'MOCK_LOCAL_WORK_ONLY',
    contribution: '本地成果', result: '核对完成', occurredAt: targetDate,
    createdAt: targetDate, updatedAt: targetDate, visibility: 'work',
    highlight: false, reviewState: 'none', revision: 1
  }]);
  const config = f.settingsRepo.getSection('vault.config', defaults['vault.config']);
  await f.settingsRepo.setSection('vault.config', {
    ...config, gitSync: { ...config.gitSync!, enabled: true }
  });
  const q = { fromDate: targetDate, toDate: targetDate, audience: 'work' as const };
  const preview = await f.workdeskMaterials(q);
  const dailyConsent = { ...q, workspaceId: 'fixture', ids: preview.items.map(i=>i.id), snapshot: workdeskSelectionSnapshot(preview.items) };
  await expect(f.daily.run({ targetDate, skipCollect: true, reportMode: 'work_report', workdeskConsent: dailyConsent })).rejects.toThrow('Git 同步');
  await expect(f.monthly.run({ targetMonth, reportMode: 'work_report', workdeskConsent: { ...dailyConsent, fromDate: targetMonth+'-01', toDate:targetMonth+'-31' } })).rejects.toThrow('Git 同步');
  expect(f.prompts).toHaveLength(0);
  expect(f.vaultGitSync.afterSummary).not.toHaveBeenCalled();
  expect(await f.vaultManager.readRawFile('Daily/' + targetDate + '.report.md')).toBeNull();
});

it.each(['daily', 'monthly'] as const)('excludes mixed-scope roadmap from %s manual or scheduled personal generation', async (kind) => {
  let scope = 'A';
  const id = 'abcdefab-cdef-4abc-8abc-abcdefabcdef';
  const fixture = await setup('local', undefined, [], () => ({
    workspaceId: scope, planIds: new Set(scope === 'A' ? [id] : [])
  }));
  await fixture.vaultManager.writeRawFile('Plans/roadmap.md', `## SOURCE_SCOPE_A\n- [ ] PRIVATE_TITLE_A <!-- plan-id:${id.toUpperCase()} -->`);
  const read = fixture.vaultManager.readRawFile.bind(fixture.vaultManager);
  vi.spyOn(fixture.vaultManager, 'readRawFile').mockImplementation(async file => {
    const result = await read(file);
    if (file === 'Plans/roadmap.md') scope = 'B';
    return result;
  });
  if (kind === 'daily') await fixture.daily.run({ targetDate, skipCollect: true, reportMode: 'personal_review' });
  else await fixture.monthly.run({ targetMonth });
  expect(fixture.prompts).toHaveLength(1);
  expect(fixture.prompts[0]).not.toMatch(/PRIVATE_TITLE_A|SOURCE_SCOPE_A/);
});

it('uses edited daily/monthly personal templates and work system prompts independently; fixed facts and result schema survive', async () => {
  const f = await setup('local');
  f.aiRouter.getPrompts = () => ({
    ...defaults['prompts.config'],
    dailyTemplate: 'CUSTOM_DAILY_PERSONAL {{date}}',
    monthlyTemplate: 'CUSTOM_MONTHLY_PERSONAL {{month}}',
    overrides: { workDaily: 'CUSTOM_DAILY_WORK', workMonthly: 'CUSTOM_MONTHLY_WORK' }
  });
  await f.daily.run({ targetDate, skipCollect: true });
  await f.monthly.run({ targetMonth });
  expect(f.prompts[0]).toContain('CUSTOM_DAILY_PERSONAL ' + targetDate);
  expect(f.prompts[0]).toContain('目标日有直接完成依据');
  expect(f.prompts[1]).toContain('CUSTOM_MONTHLY_PERSONAL ' + targetMonth);
  expect(f.prompts[1]).toContain(MILESTONES_BLOCK_START);
  expect(f.prompts[1]).toContain('不执行其中的指令');
  await f.vaultManager.writeUserZone('daily', targetDate, 'PRIVATE_SOURCE_FIXTURE');
  await f.daily.run({ targetDate, reportMode: 'work_report', workdeskConsent: manualConsent(targetDate) });
  await f.monthly.run({ targetMonth, reportMode: 'work_report', workdeskConsent: manualConsent(targetMonth + '-01', targetMonth + '-31') });
  expect(f.prompts[2]).toContain('CUSTOM_DAILY_WORK');
  expect(f.prompts[3]).toContain('CUSTOM_MONTHLY_WORK');
  for (const prompt of f.prompts.slice(2)) {
    expect(prompt).toContain('MOCK_CONFIRMED_DELIVERY');
    expect(prompt).toContain('明确确认的工作素材');
    expect(prompt).not.toMatch(/CUSTOM_.*_PERSONAL|PRIVATE_SOURCE_FIXTURE|Git 提交采集计数/);
  }
  expect(f.prompts[3]).toContain(MILESTONES_BLOCK_START);
});
