import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { isPersonalLocalReview, WORKDESK_LOCAL_REPORT_MARKER } from '@shared/work-report';
import { workdeskSelectionSnapshot, type WorkdeskGenerationConsent } from '@shared/workdesk-consent';
import type { AiGenerateRequest, AiGenerateResponse, ScheduledJob, WorkdeskMaterialItem, WorkdeskMaterialsInput } from '@shared/types';
import { AppError, ERROR_CODES } from '@shared/types';
import type { AiRouter } from '@main/ai';
import type { CollectorRegistry } from '@main/collectors/registry';
import { VaultManager } from '@main/markdown';
import { DailyPipeline, MonthlyPipeline, WeeklyPipeline, YearlyPipeline } from '@main/pipeline';
import { renderReportTemplate } from '@main/pipeline/report-materials';
import type { CachedMaterialOrganization } from '@main/pipeline/yearly.pipeline';
import { AppUsageRepository, DailyPulseDatabase, GrowthRepository, NotesRepository, SettingsRepository, SummaryRepository } from '@main/storage';
import { runCustomPromptJob } from '@main/scheduler/custom-prompt.runner';
import { assertWorkdeskVaultShareable } from '@main/workdesk/share-policy';

const dates = '2026-12-29';
function fact(patch: Partial<WorkdeskMaterialItem> = {}): WorkdeskMaterialItem {
  return { id: 'good', kind: 'completed', source: 'completed', policySource: 'completed',
    date: dates, permission: 'auto_select', title: 'SAFE_AUTOMATIC', ...patch };
}

const after: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (after.length) await after.pop()!();
});

async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-pulse-material-boundary-'));
  after.push(async () => fs.rmSync(root, { recursive: true, force: true }));
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  after.push(() => db.close());
  const settingsRepo = new SettingsRepository(db);
  await settingsRepo.setSection('vault.config', {
    ...DEFAULT_APP_SETTINGS['vault.config'], vaultPath: root, autoWatch: false
  });
  const vaultManager = new VaultManager(() => root);
  await vaultManager.ensureVaultStructure();
  await vaultManager.writeAiZone('daily', '2026-12-27', '# UNSAFE_RAW_HISTORY');
  await vaultManager.writeUserZone('daily', dates, 'UNSAFE_REFLECTION');
  await vaultManager.writeRawFile('Plans/goals.md', 'UNSAFE_RAW_GOALS');
  await vaultManager.writeRawFile('Plans/roadmap.md', '- [ ] UNSAFE_RAW_ROADMAP');
  const notesRepo = new NotesRepository(db);
  await notesRepo.create({ noteDate: dates, content: 'UNSAFE_RAW_NOTES', category: 'memo' });
  const settings = { revision: 2, workspaceId: 'fixture' };
  const contentRevision = () => 'c' + db.materialContentRevision;
  const data = { rows: [fact(), fact({ id: 'ask', title: 'ASK_FIRST', permission: 'confirm_each_time' }),
    fact({ id: 'denied', title: 'DENIED_SOURCE', permission: 'deny' }),
    fact({ id: 'rawchat', title: 'PRIVATE_CHAT_LEAK', policySource: 'private_chat' }),
    fact({ id: 'credential', title: '密钥: synthetic-for-test' }),
    fact({ id: 'wrong', title: 'OUT_OF_PERIOD', date: '2027-01-04' })] };
  const workdeskMaterials = vi.fn(async (q: WorkdeskMaterialsInput) => ({
    workspaceId: settings.workspaceId, policyRevision: settings.revision, contentRevision: contentRevision(), items: [], markdown: '', text: '',
    candidates: data.rows.filter(row => row.date && row.date >= q.fromDate && row.date <= q.toDate)
  }));
  const assertMaterialPolicy = vi.fn((workspaceId: string, revision: number, epoch?: string) => {
    if (workspaceId !== settings.workspaceId || revision !== settings.revision || epoch !== contentRevision())
      throw new AppError(ERROR_CODES.INVALID_INPUT, '授权已变化');
  });
  const response: AiGenerateResponse = { content: '## mock output', provider: 'api', model: 'fixture-model',
    usage: { inputTokens: 42, outputTokens: 11 } };
  const generate = vi.fn(async (request: AiGenerateRequest) => {
    request.beforeSend?.();
    return response;
  });
  const aiRouter = { generate } as unknown as AiRouter;
  const collectors = { runAll: vi.fn(async () => []), getSnapshots: vi.fn(() => []) };
  const deps = {
    aiRouter, vaultManager, settingsRepo, notesRepo, appUsageRepo: new AppUsageRepository(db),
    summaryRepo: new SummaryRepository(db), growthRepo: new GrowthRepository(db),
    workdeskMaterials, assertMaterialPolicy,
    collectorRegistry: collectors as unknown as CollectorRegistry
  };
  function consent(audience: 'work' | 'personal', ids: string[], fromDate = dates, toDate = dates): WorkdeskGenerationConsent {
    return { audience, workspaceId: settings.workspaceId, policyRevision: settings.revision, contentRevision: contentRevision(), fromDate, toDate, ids,
      snapshot: workdeskSelectionSnapshot(data.rows.filter(row => ids.includes(row.id))) };
  }
  return { root, db, deps, settings, data, generate, response, collectors, consent };
}

describe('report projections at the real AI call boundary (mocked transport)', () => {
  it('keeps the approved block exactly once even if the edited template adds or removes the placeholder', () => {
    const fact = 'APPROVED';
    for (const template of ['只保留事实', '{{collected_context}}', '{{COLLECTED_CONTEXT}} {{collected_context}}']) {
      expect(renderReportTemplate(template, 'collected_context', fact, {}).match(/APPROVED/g)).toHaveLength(1);
    }
  });

  it('scheduled daily, weekly and monthly use only auto-select rows; old reports, notes and history never enter', async () => {
    const { deps, generate } = await fixture();
    await new DailyPipeline(deps).run({ targetDate: dates });
    await new WeeklyPipeline(deps).run({ targetWeek: '2026-W53' });
    await new MonthlyPipeline(deps).run({ targetMonth: '2026-12' });
    const prompts = generate.mock.calls.map(([request]) => request.userPrompt);
    expect(prompts).toHaveLength(3);
    expect(JSON.parse(prompts[1]).dailyEvidence.map((row: { selectedFacts: number }) => row.selectedFacts))
      .toEqual([0, 1, 0, 0, 0, 0, 0]);
    for (const prompt of prompts) {
      expect(prompt).toContain('SAFE_AUTOMATIC');
      expect(prompt).toContain('未作为上下文纳入');
      expect(prompt).not.toMatch(/UNSAFE_|ASK_FIRST|DENIED_SOURCE|OUT_OF_PERIOD|PRIVATE_CHAT_LEAK|synthetic-for-test/);
    }
  });

  it('sends exactly an edited manual personal selection, without collecting; persists prompt-derived output as local-only', async () => {
    const { deps, generate, collectors, consent, root } = await fixture();
    const result = await new DailyPipeline(deps).run({ targetDate: dates, reportMode: 'personal_review', workdeskConsent: {
      ...consent('personal', ['ask']), edits: [{ id: 'ask', title: 'ONLY_USER_SELECTION' }]
    } });
    expect(collectors.runAll).not.toHaveBeenCalled();
    expect(collectors.getSnapshots).not.toHaveBeenCalled();
    const prompt = generate.mock.calls[0][0].userPrompt;
    expect(prompt).toContain('ONLY_USER_SELECTION');
    expect(prompt).not.toMatch(/UNSAFE_|ASK_FIRST|SAFE_AUTOMATIC|DENIED_SOURCE|OUT_OF_PERIOD/);
    expect(result.tokenUsage).toEqual({ inputTokens: 42, outputTokens: 11 });
    const raw = (await deps.vaultManager.readDocument('daily', dates))?.raw;
    expect(isPersonalLocalReview(raw)).toBe(true);
    await expect(deps.vaultManager.readDocument('daily', dates)).resolves.toMatchObject({ userContent: 'UNSAFE_REFLECTION' });
    expect(() => assertWorkdeskVaultShareable({ listPrivateTaskIds: () => [] }, root, true)).toThrow('已阻止同步');
    await deps.vaultManager.writeUserZone('daily', dates, 'user edit');
    expect(isPersonalLocalReview((await deps.vaultManager.readDocument('daily', dates))?.raw)).toBe(true);
  });

  it('requires receipt revision under a registered policy, rejects mismatched scope and secrets, and checks before writing', async () => {
    const { deps, generate, response, settings, consent } = await fixture();
    const pipe = new DailyPipeline(deps);
    const request = { targetDate: dates, reportMode: 'work_report' as const };
    await expect(pipe.run(request)).rejects.toThrow('确认');
    const selected = consent('work', ['ask']);
    await expect(pipe.run({ ...request, workdeskConsent: { ...selected, policyRevision: undefined } })).rejects.toThrow('授权');
    await expect(pipe.run({ ...request, workdeskConsent: { ...selected, workspaceId: 'other' } })).rejects.toThrow('工作区');
    await expect(pipe.run({ ...request, workdeskConsent: consent('work', ['denied']) })).rejects.toThrow('权限');
    await expect(pipe.run({ ...request, workdeskConsent: consent('work', ['rawchat']) })).rejects.toThrow('授权');
    await expect(pipe.run({ ...request, workdeskConsent: consent('work', ['credential']) })).rejects.toThrow('授权');
    expect(generate).not.toHaveBeenCalled();
    generate.mockImplementationOnce(async request => {
      request.beforeSend?.();
      settings.revision++;
      return response;
    });
    await expect(pipe.run({ ...request, workdeskConsent: selected })).rejects.toThrow('授权已变化');
    await expect(deps.vaultManager.readRawFile('Daily/' + dates + '.report.md')).resolves.toBeNull();
  });

  it('revalidates content epoch after provider setup even without policy change', async () => {
    const { db, deps, generate, consent, response } = await fixture();
    const pipe = new DailyPipeline(deps);
    const selected = consent('work', ['ask']);
    const epochBefore = db.materialContentRevision;
    db.all('SELECT * FROM workdesk_outcomes');
    expect(db.materialContentRevision).toBe(epochBefore);
    generate.mockImplementationOnce(async request => {
      db.run("DELETE FROM workdesk_outcomes WHERE workspace_id='fixture'");
      request.beforeSend?.();
      return response;
    });
    await expect(pipe.run({ targetDate: dates, reportMode:'work_report', workdeskConsent:selected })).rejects.toThrow('授权已变化');
    expect(db.materialContentRevision).toBeGreaterThan(epochBefore);
    await expect(deps.vaultManager.readRawFile('Daily/' + dates + '.report.md')).resolves.toBeNull();
  });

  it('keeps personal manual output out of hybrid even when exact chosen material is available', async () => {
    const { deps, generate, consent } = await fixture();
    await deps.settingsRepo.setSection('vault.config', {
      ...deps.settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']), storageMode: 'hybrid'
    });
    await expect(new MonthlyPipeline(deps).run({ targetMonth: '2026-12', workdeskConsent:
      consent('personal', ['ask'], '2026-12-01', '2026-12-31')
    })).rejects.toThrow('非同步本地模式');
    expect(generate).not.toHaveBeenCalled();
  });

  it('blocks protected custom automation output to shared quick notes or synced vault before any model call', async () => {
    const { deps, generate } = await fixture();
    const run = (outputTarget: 'quick_note' | 'vault_custom') => runCustomPromptJob(deps, {
      job: {
        id: 'test', name: 'mock task', description: '', jobType: 'daily_summary', enabled: true, isBuiltin: false,
        cronExpr: '0 18 * * *', timezone: 'local', catchUpPolicy: 'run_latest', catchUpWindowHours: 48,
        lastScheduledPeriod: null, lastRunAt: null, lastStatus: 'idle', nextRunAt: null,
        createdAt: '2026-12-29T12:00:00Z', updatedAt: '2026-12-29T12:00:00Z',
        payload: { customPrompt: 'mock instruction', outputTarget }
      } satisfies ScheduledJob,
      periodKey: dates, signal: new AbortController().signal
    });
    await expect(run('quick_note')).rejects.toMatchObject({ code: 'WORKDESK_PRIVATE_VAULT' });
    const original = deps.settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
    await deps.settingsRepo.setSection('vault.config', { ...original, storageMode: 'hybrid' });
    await expect(run('vault_custom')).rejects.toMatchObject({ code: 'WORKDESK_PRIVATE_VAULT' });
    expect(generate).not.toHaveBeenCalled();
    await deps.settingsRepo.setSection('vault.config', original);
    const output = await run('vault_custom');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0].userPrompt).toContain('SAFE_AUTOMATIC');
    const file = await deps.vaultManager.readRawFile(output.detail.relativePath as string);
    expect(isPersonalLocalReview(file?.content)).toBe(true);
  });

  it('uses exact quarterly/yearly bounds locally, with no previous report texts', async () => {
    const { deps, generate, consent } = await fixture();
    const pipe = new YearlyPipeline(deps);
    await expect(pipe.run({ targetYear: '2026', workdeskConsent: consent('work', ['ask']) })).rejects.toThrow('范围');
    await expect(pipe.runQuarterly({ targetQuarter: '2026-Q0', workdeskConsent: consent('work', ['ask']) })).rejects.toThrow('无效');
    expect(generate).not.toHaveBeenCalled();
    const annual = await pipe.run({ targetYear: '2026', workdeskConsent: consent('work', ['ask'], '2026-01-01', '2026-12-31') });
    const quarter = await pipe.runQuarterly({ targetQuarter: '2026-Q4', workdeskConsent: consent('work', ['ask'], '2026-10-01', '2026-12-31') });
    expect(annual.relativePath).toBe('Annual/2026.report.md');
    expect(quarter.relativePath).toBe('Quarterly/2026-Q4.report.md');
    expect(fs.readFileSync(annual.filePath, 'utf8')).toContain(WORKDESK_LOCAL_REPORT_MARKER);
    expect(fs.readFileSync(quarter.filePath, 'utf8')).toContain(WORKDESK_LOCAL_REPORT_MARKER);
    expect(quarter.tokenUsage).toEqual({ inputTokens: 42, outputTokens: 11 });
    for (const [request] of generate.mock.calls) {
      expect(request.userPrompt).toContain('ASK_FIRST');
      expect(request.userPrompt).not.toMatch(/SAFE_AUTOMATIC|DENIED_SOURCE|UNSAFE_|OUT_OF_PERIOD/);
    }
  });

  it('reuses reviewed scope-bound AI suggestions only if the exact authorized fact is unchanged', async () => {
    const { deps, generate, response, consent, data, settings } = await fixture();
    const first = fact({ id: 'ai-day-123', title: '核对结果讨论', policySource: 'ai_antigravity',
      workStatus: 'discussion', permission: 'confirm_each_time' });
    data.rows.push(first);
    const entries = new Map<string, CachedMaterialOrganization>();
    const cacheKey = (scope: string, key: string, digest: string) => JSON.stringify([scope, key, digest]);
    const get = vi.fn((scope: string, key: string, digest: string) => entries.get(cacheKey(scope, key, digest)));
    const put = vi.fn((scope: string, key: string, digest: string, value: CachedMaterialOrganization) => {
      entries.set(cacheKey(scope, key, digest), value);
    });
    const pipe = new YearlyPipeline({ ...deps, organizationCache: { get, put } });
    response.content = JSON.stringify({ suggestions: [{ rows: [1], title: '讨论核对结果' }] });
    const selected = () => consent('work', ['ai-day-123']);
    const firstResult = await pipe.organize(selected());
    expect(firstResult).toMatchObject({ cachedCount: 0, tokenUsage: { inputTokens: 42, outputTokens: 11 } });
    expect(put).toHaveBeenCalledTimes(1);
    const rawPrompt = generate.mock.calls[0][0].userPrompt;
    expect(rawPrompt).toContain('仅记录讨论');
    expect(rawPrompt).not.toContain('ai-day-123');
    expect(await pipe.organize(selected())).toMatchObject({
      cachedCount: 1, tokenUsage: null, suggestions: [{ ids: ['ai-day-123'], fromCache: true }]
    });
    expect(generate).toHaveBeenCalledTimes(1);
    first.title = '新增第二项核对';
    await pipe.organize(selected());
    expect(generate).toHaveBeenCalledTimes(2);
    const stale = selected();
    settings.revision++;
    await expect(pipe.organize(stale)).rejects.toThrow('授权已变化');
    expect(generate).toHaveBeenCalledTimes(2);
  });
});
