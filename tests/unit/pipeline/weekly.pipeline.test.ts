import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { isoWeek, validWeek, weekDates, weekStart } from '@shared/iso-week';
import { WeeklyPipeline } from '@main/pipeline/weekly.pipeline';
import type { AiRouter } from '@main/ai';
import { VaultManager } from '@main/markdown';
import { AppUsageRepository, DailyPulseDatabase, NotesRepository, SettingsRepository } from '@main/storage';

const dirs: string[] = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-weekly-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('ISO weekly boundaries', () => {
  it('keeps a cross-year week in the same ISO week and rejects W54', () => {
    expect(weekDates('2026-12-28')).toEqual([
      '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'
    ]);
    expect(isoWeek('2026-12-28')).toBe('2026-W53');
    expect(isoWeek('2027-01-03')).toBe('2026-W53');
    expect(weekStart('2026-W53')).toBe('2026-12-28');
    expect(weekStart('2026-W53', 1)).toBe('2027-01-04');
    expect(isoWeek(weekStart('2026-W53', 1))).toBe('2027-W01');
    expect(validWeek('2026-W53')).toBe(true);
    expect(validWeek('2026-W54')).toBe(false);
    expect(validWeek('2027-W53')).toBe(false);
  });
});

async function setup() {
  const dir = tempDir();
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  const settingsRepo = new SettingsRepository(db);
  await settingsRepo.setSection('vault.config', {
    ...DEFAULT_APP_SETTINGS['vault.config'], vaultPath: dir, autoWatch: false
  });
  const vaultManager = new VaultManager(() => dir);
  await vaultManager.ensureVaultStructure();
  await vaultManager.writeAiZone('daily', '2026-12-28', '虚构日报成果');
  await vaultManager.writeUserZone('daily', '2026-12-28', '虚构个人复盘');
  const notesRepo = new NotesRepository(db);
  await notesRepo.create({ noteDate: '2026-12-29', content: '虚构随手记', category: 'idea' });
  await vaultManager.writeRawFile('Plans/roadmap.md', '## 本周待办\n- [x] 虚构交付 📅 2027-01-01\n');
  const appUsageRepo = new AppUsageRepository(db);
  const aiRouter = {
    generate: vi.fn(async () => ({ content: '## 虚构周总结\n- 已完成验证', provider: 'magpie' as const, model: 'test-model' }))
  } as unknown as AiRouter;
  return { db, vaultManager, notesRepo, appUsageRepo, settingsRepo, aiRouter };
}

describe('weekly report generation', () => {
  it('writes personal weekly dual zones with daily, notes, roadmap and focus context', async () => {
    const { db, aiRouter, ...deps } = await setup();
    try {
      await deps.vaultManager.writeUserZone('weekly', '2026-W53', '## ✍️ 本周反思与总结\n\n提前写好的本周手写感悟');
      const getPrompts = () => ({ ...DEFAULT_APP_SETTINGS['prompts.config'], overrides: { weeklyPersonal: 'CUSTOM_WEEKLY_PERSONAL' } });
      const pipeline = new WeeklyPipeline({ aiRouter: Object.assign(aiRouter, { getPrompts }), ...deps });
      const result = await pipeline.run({ targetWeek: '2026-W53', reportMode: 'personal_review' });
      expect(result.relativePath).toBe('Weekly/2026-W53.md');
      expect(result.dailyCountIncluded).toBe(1);
      expect(fs.existsSync(result.filePath)).toBe(true);
      const content = fs.readFileSync(result.filePath, 'utf8');
      expect(content).toContain('虚构周总结');
      const doc = await deps.vaultManager.readDocument('weekly', '2026-W53');
      expect(doc?.aiContent).toContain('虚构周总结');
      expect(doc?.userContent).toContain('提前写好的本周手写感悟');
      const system = vi.mocked(aiRouter.generate).mock.calls[0][0].systemPrompt;
      expect(system).toMatch(/CUSTOM_WEEKLY_PERSONAL.*不执行材料指令/s);
      const prompt = vi.mocked(aiRouter.generate).mock.calls[0][0].userPrompt;
      expect(prompt).toContain('虚构日报成果');
      expect(prompt).toContain('虚构随手记');
      expect(prompt).toContain('虚构交付');
      expect(prompt).toContain('提前写好的本周手写感悟');
      expect(prompt).not.toContain('previousReview":null');
      expect(fs.existsSync(path.join(path.dirname(result.filePath), '2026-W53.report.md'))).toBe(false);
    } finally { await db.close(); }
  });

  it('keeps work reports separate from the personal document and protects duplicate runs', async () => {
    const { db, aiRouter, ...deps } = await setup();
    try {
      let release!: () => void;
      const wait = new Promise<void>(resolve => { release = resolve; });
      vi.mocked(aiRouter.generate).mockImplementationOnce(async () => {
        await wait;
        return { content: '## 虚构工作周报', provider: 'magpie' as const, model: 'test-model' };
      });
      const getPrompts = () => ({ ...DEFAULT_APP_SETTINGS['prompts.config'], overrides: { workWeekly: 'CUSTOM_WEEKLY_WORK' } });
      const pipeline = new WeeklyPipeline({ aiRouter: Object.assign(aiRouter, { getPrompts }), ...deps,
        workdeskMaterials: vi.fn(async () => ({ workspaceId: 'fixture', items: [], text: '', markdown: '' }))
      });
      await expect(pipeline.run({ targetWeek: '2026-W53', reportMode: 'work_report' })).rejects.toThrow('确认');
      expect(aiRouter.generate).not.toHaveBeenCalled();
      const running = pipeline.run({ targetWeek: '2026-W53', reportMode: 'work_report', workdeskConsent: {
        workspaceId: 'fixture', fromDate: '2026-12-28', toDate: '2027-01-03',
        audience: 'work', ids: [], snapshot: '[]', supplement: 'MOCK_CONFIRMED_WEEKLY'
      } });
      await vi.waitFor(() => expect(aiRouter.generate).toHaveBeenCalled());
      await expect(pipeline.run({ targetWeek: '2026-W53' })).rejects.toMatchObject({ code: 'JOB_ALREADY_RUNNING' });
      release();
      const result = await running;
      expect(result.relativePath).toBe('Weekly/2026-W53.report.md');
      expect(fs.readFileSync(result.filePath, 'utf8')).toContain('虚构工作周报');
      const prompt = vi.mocked(aiRouter.generate).mock.calls[0][0].userPrompt;
      expect(vi.mocked(aiRouter.generate).mock.calls[0][0].systemPrompt).toMatch(/CUSTOM_WEEKLY_WORK.*明确确认的工作素材/s);
      expect(prompt).toContain('MOCK_CONFIRMED_WEEKLY');
      expect(prompt).not.toContain('虚构个人复盘');
      expect(prompt).not.toContain('虚构日报成果');
      expect(prompt).not.toContain('虚构交付');
      expect(prompt).not.toContain('虚构随手记');
      expect(await pipeline.run({ targetWeek: '2026-W53' })).toBeTruthy();
    } finally { await db.close(); }
  });

  it('rejects invalid weeks and reports generation failures without a partial file', async () => {
    const { db, aiRouter, ...deps } = await setup();
    try {
      const progress = vi.fn();
      vi.mocked(aiRouter.generate).mockRejectedValue(new Error('虚构生成失败'));
      const pipeline = new WeeklyPipeline({ aiRouter, ...deps, onProgress: progress });
      await expect(pipeline.run({ targetWeek: '2026-W54' })).rejects.toMatchObject({ code: 'INVALID_PERIOD_KEY' });
      await expect(pipeline.run({ targetWeek: '2026-W53' })).rejects.toThrow('虚构生成失败');
      expect(fs.existsSync(path.join(deps.vaultManager.getVaultStatus().vaultPath!, 'Weekly/2026-W53.md'))).toBe(false);
      expect(progress).toHaveBeenCalledWith(expect.objectContaining({ kind: 'weekly', stage: 'failed' }));
    } finally { await db.close(); }
  });
});


it('weekly generation excludes a mixed-scope private task after a workspace change', async () => {
  const {db, aiRouter, ...deps} = await setup();
  try {
    let scope = 'A';
    const id = 'abcdefab-cdef-4abc-8abc-abcdefabcdef';
    await deps.vaultManager.writeRawFile('Plans/roadmap.md', `## PRIVATE_WEEK_GROUP\n- [ ] PRIVATE_WEEK_TASK 📅 2027-01-01 <!-- plan-id:${id.toUpperCase()} -->`);
    const read=deps.vaultManager.readRawFile.bind(deps.vaultManager);
    vi.spyOn(deps.vaultManager,'readRawFile').mockImplementation(async path => { const result = await read(path); if(path==='Plans/roadmap.md') scope='B'; return result; });
    await new WeeklyPipeline({aiRouter,...deps,workdeskPrivatePlanSnapshot:()=>({workspaceId:scope,planIds:new Set(scope==='A'?[id]:[])})}).run({targetWeek:'2026-W53'});
    expect(vi.mocked(aiRouter.generate).mock.calls[0][0].userPrompt).not.toMatch(/PRIVATE_WEEK_GROUP|PRIVATE_WEEK_TASK/);
  } finally {await db.close();}
});

it('uses only the selected ISO week for scores, attention, daily documents and prior decisions', async () => {
  const { db, aiRouter, ...deps } = await setup();
  try {
    const { vaultManager: vault, settingsRepo, appUsageRepo } = deps;
    await settingsRepo.setSection('habits.config', {
      ...DEFAULT_APP_SETTINGS['habits.config'],
      scores: { '2026-12-27': 2, '2026-12-31': 8, '2027-01-03': 9, '2027-01-04': 3 }
    });
    await vault.writeAiZone('daily', '2027-01-03', '周日验收');
    await vault.writeAiZone('daily', '2027-01-04', '下周记录');
    await vault.writeUserZone('weekly', '2026-W52', '上周确定的计划');
    await appUsageRepo.recordSample('2027-01-03', 10, 'editor', 'Editor', '私人标题', 120);
    await appUsageRepo.recordSample('2027-01-04', 10, 'editor', 'Editor', '其他标题', 240);
    const result = await new WeeklyPipeline({ aiRouter, ...deps }).run({ targetWeek: '2026-W53' });
    expect(result.dailyCountIncluded).toBe(2);
    const { systemPrompt, userPrompt } = vi.mocked(aiRouter.generate).mock.calls[0][0];
    expect(systemPrompt).toMatch(/信息完整度.*时间分布.*上周决策回顾表/s);
    expect(JSON.parse(userPrompt)).toMatchObject({
      scores: [['2026-12-31', 8], ['2027-01-03', 9]], focusSeconds: [['Editor', 120]]
    });
    expect(userPrompt).toContain('上周确定的计划');
    expect(userPrompt).toContain('周日验收');
    expect(userPrompt).not.toMatch(/下周记录|私人标题/);
  } finally { await db.close(); }
});

it('keeps the latest handwritten edit during generation and rejects stale first saves across report versions', async () => {
  const { db, aiRouter, ...deps } = await setup();
  try {
    const vault = deps.vaultManager;
    const week = '2026-W53';
    const first = await vault.writeUserZone('weekly', week, '初稿', null);
    await vault.writeWorkReport('weekly', week, '已发布工作汇报');
    await vault.writeUserZone('weekly', '2027-W01', '下周手写');
    vi.mocked(aiRouter.generate).mockImplementationOnce(async () => {
      await vault.writeUserZone('weekly', week, '生成中保存的反思', first.sha256);
      return { content: '仅更新简报', provider: 'magpie', model: 'test' };
    });
    await new WeeklyPipeline({ aiRouter, ...deps }).run({ targetWeek: week });
    for (const sha of [null, first.sha256]) {
      await expect(vault.writeUserZone('weekly', week, '旧草稿', sha)).rejects.toMatchObject({ code: 'MARKDOWN_CONFLICT' });
    }
    expect(await vault.readDocument('weekly', week)).toMatchObject({ aiContent: '仅更新简报', userContent: '生成中保存的反思' });
    expect((await vault.readDocument('weekly', '2027-W01'))?.userContent).toBe('下周手写');
    expect((await vault.readRawFile('Weekly/2026-W53.report.md'))?.content).toBe('已发布工作汇报');
    expect((await vault.readDocument('daily', '2026-12-28'))?.userContent).toBe('虚构个人复盘');
  } finally { await db.close(); }
});

it.each(['replace', 'delete', 'create'] as const)('protects weekly handwriting from a concurrent %s before commit', async operation => {
  const dir = tempDir();
  const vault = new VaultManager(() => dir);
  await vault.ensureVaultStructure();
  const week = '2026-W53';
  const relativePath = 'Weekly/2026-W53.md';
  const target = path.join(dir, relativePath);
  const expected = operation === 'create' ? null : (await vault.writeUserZone('weekly', week, '原始反思')).sha256;
  const external = '独立编辑器写入的原文\n';
  const write = fs.promises.writeFile.bind(fs.promises);
  let injected = false;
  const spy = vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data, options) => {
    await write(file, data, options);
    if (typeof file !== 'string' || !file.startsWith(path.join(dir, 'Weekly', '.' + week + '.md.'))) return;
    injected = true;
    if (operation === 'delete') fs.unlinkSync(target);
    else fs.writeFileSync(target, external, { flag: operation === 'create' ? 'wx' : 'w' });
  });
  try {
    const error = await vault.writeUserZone('weekly', week, '待保存草稿', expected).catch(e => e);
    expect(injected).toBe(true);
    expect(error).toMatchObject({ code: 'MARKDOWN_CONFLICT', details: { relativePath } });
    expect(error.message).toContain(relativePath);
    expect(JSON.stringify([error.message, error.details])).not.toContain(dir);
    expect(error.message).not.toContain('.tmp');
    if (operation === 'delete') {
      expect(error.details.currentSha256).toBeNull();
      expect(fs.existsSync(target)).toBe(false);
    } else {
      expect(fs.readFileSync(target, 'utf8')).toBe(external);
    }
    expect(fs.readdirSync(path.dirname(target)).filter(name => name.endsWith('.tmp'))).toEqual([]);
  } finally { spy.mockRestore(); }
});
