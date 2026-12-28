import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PromptManager, validatePromptsConfig, validatePromptUpdate } from '@main/ai/prompts';
import {
  chatSystem, customizedPrompt, dailySystem, DEFAULT_PROMPT_OVERRIDES, MAX_PROMPT_CHARS,
  monthlySystem, PROMPT_OVERRIDE_KEYS, readingPart, readingSummary, scheduleSystem, splitSystem, weeklySystem
} from '@shared/constants/prompt-library';
import { DEFAULT_DAILY_PROMPT_TEMPLATE, DEFAULT_MONTHLY_PROMPT_TEMPLATE } from '@shared/constants/defaults';
import type { PromptsConfig, PromptOverrideKey } from '@shared/types';
import { DailyPulseDatabase, SettingsRepository } from '@main/storage';

const legacy = { dailyTemplate: '旧日报用户模板', monthlyTemplate: '旧月报用户模板' };

function delayedRepo(initial: unknown = legacy) {
  let stored = initial;
  let fail = false;
  const repo = {
    getSection: () => stored,
    async setSection(_key: string, next: PromptsConfig) {
      // Unlike the real repository (which updates SQL immediately), do not publish
      // state until later, to expose any read-modify-write races.
      await new Promise(resolve => setTimeout(resolve, 1));
      if (fail) {
        fail = false;
        throw new Error('mock persist failed');
      }
      stored = structuredClone(next);
      return stored;
    }
  } as unknown as SettingsRepository;
  return { manager: new PromptManager(repo), rejectNext: () => { fail = true; } };
}

describe('editable prompt registry', () => {
  it('exposes every exact existing runtime system default, with no work-data interpolation', () => {
    expect(PROMPT_OVERRIDE_KEYS).toHaveLength(14);
    expect(new Set(PROMPT_OVERRIDE_KEYS).size).toBe(14);
    expect(DEFAULT_PROMPT_OVERRIDES).toEqual({
      weeklyPersonal: weeklySystem(false), workDaily: dailySystem(true), workWeekly: weeklySystem(true),
      workMonthly: monthlySystem(true),
      chatDaily: chatSystem('daily'), chatWeekly: chatSystem('weekly'), chatMonthly: chatSystem('monthly'),
      chatGoal: chatSystem('goal'), chatBrowser: chatSystem('browser'), chatGlobal: chatSystem('global'),
      readingPart, readingSummary, captureSplit: splitSystem, scheduledSystem: scheduleSystem
    });
    expect(DEFAULT_PROMPT_OVERRIDES.workDaily).not.toContain('{{work_facts}}');
    expect(DEFAULT_PROMPT_OVERRIDES.workMonthly).not.toContain('{{work_facts}}');
    for (const key of PROMPT_OVERRIDE_KEYS) {
      expect(customizedPrompt(undefined, key)).toBe(DEFAULT_PROMPT_OVERRIDES[key]);
      expect(customizedPrompt(legacy, key)).toBe(DEFAULT_PROMPT_OVERRIDES[key]);
      expect(customizedPrompt({ ...legacy, overrides: { [key]: '用户模板' } }, key)).toBe('用户模板');
    }
  });
  it('maintains legacy templates when loading, and drops only malformed or default-equivalent overrides', () => {
    const { manager } = delayedRepo({
      ...legacy, overrides: { workDaily: '我的项目汇报', workMonthly: '', captureSplit: DEFAULT_PROMPT_OVERRIDES.captureSplit,
        chatWeekly: 5, nonexistent: 'ignored' }
    });
    expect(manager.getPrompts()).toEqual({ ...legacy, overrides: { workDaily: '我的项目汇报' } });
    expect(customizedPrompt(manager.getPrompts(), 'workMonthly')).toBe(monthlySystem(true));
    expect(delayedRepo({ dailyTemplate: '  ', monthlyTemplate: null, overrides: null }).manager.getPrompts())
      .toEqual({ dailyTemplate: DEFAULT_DAILY_PROMPT_TEMPLATE, monthlyTemplate: DEFAULT_MONTHLY_PROMPT_TEMPLATE, overrides: {} });
  });
  it('serializes sparse updates, preserves independent edits, and resets a single override', async () => {
    const { manager } = delayedRepo();
    await Promise.all([
      manager.savePrompts({ overrides: { chatGlobal: 'global style' } }),
      manager.savePrompts({ overrides: { workWeekly: 'weekly style' } }),
      manager.savePrompts({ dailyTemplate: 'today style' })
    ]);
    expect(manager.getPrompts()).toEqual({
      dailyTemplate: 'today style', monthlyTemplate: legacy.monthlyTemplate,
      overrides: { chatGlobal: 'global style', workWeekly: 'weekly style' }
    });
    await manager.savePrompts({ overrides: { chatGlobal: DEFAULT_PROMPT_OVERRIDES.chatGlobal } });
    expect(manager.getPrompts().overrides).toEqual({ workWeekly: 'weekly style' });
    expect(customizedPrompt(manager.getPrompts(), 'chatGlobal')).toBe(chatSystem('global'));
    await manager.resetPrompts();
    expect(manager.getPrompts()).toEqual({
      dailyTemplate: DEFAULT_DAILY_PROMPT_TEMPLATE, monthlyTemplate: DEFAULT_MONTHLY_PROMPT_TEMPLATE, overrides: {}
    });
  });
  it('permits later writes after persistence rejection and orders reset relative to edits', async () => {
    const { manager, rejectNext } = delayedRepo();
    rejectNext();
    const failed = manager.savePrompts({ overrides: { workDaily: 'failure' } });
    const succeeded = manager.savePrompts({ overrides: { workWeekly: 'success' } });
    await expect(failed).rejects.toThrow('mock persist');
    await succeeded;
    await Promise.all([
      manager.resetPrompts(),
      manager.savePrompts({ overrides: { readingPart: 'after reset' } })
    ]);
    expect(manager.getPrompts().overrides).toEqual({ readingPart: 'after reset' });
  });
  it.each([
    { overrides: { bogus: 'x' } },
    { overrides: { workDaily: '' } },
    { overrides: { workDaily: '   ' } },
    { overrides: { workDaily: null } },
    { overrides: { workDaily: 'a'.repeat(MAX_PROMPT_CHARS + 1) } },
    { overrides: { workDaily: 'a\0b' } },
    { overrides: [] },
    { overrides: null },
    JSON.parse('{"overrides":{"__proto__":"x"}}'),
    { monthlyTemplate: '' },
    { dailyTemplate: 5 },
    { wrongKey: 'x' }
  ])('rejects malformed, unknown or blank inputs before persistence (case %#)', value => {
    expect(() => validatePromptUpdate(value)).toThrow();
  });
  it('accepts sparse valid changes and still requires a complete legacy config in generic settings replacement', () => {
    expect(validatePromptUpdate({ overrides: { workDaily: '  自定义\n  ' } })).toEqual({ overrides: { workDaily: '  自定义\n  ' } });
    expect(validatePromptUpdate({ dailyTemplate: 'one' })).toEqual({ dailyTemplate: 'one' });
    expect(() => validatePromptsConfig({ dailyTemplate: 'one' })).toThrow();
    expect(validatePromptsConfig(legacy)).toEqual({ ...legacy, overrides: {} });
  });
  it('retains all 16 editable entries across actual SQLite close/reopen without a migration', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dp-prompts-'));
    const dbPath = path.join(root, 'db');
    let database: DailyPulseDatabase | undefined;
    try {
      database = await DailyPulseDatabase.open({ filePath: dbPath });
      let repo = new SettingsRepository(database);
      await repo.setSection('prompts.config', legacy);
      let manager = new PromptManager(repo);
      await Promise.all(PROMPT_OVERRIDE_KEYS.map(key => manager.savePrompts({ overrides: { [key]: 'custom-' + key } })));
      await database.close();
      database = undefined;
      database = await DailyPulseDatabase.open({ filePath: dbPath });
      repo = new SettingsRepository(database);
      manager = new PromptManager(repo);
      expect(manager.getPrompts().dailyTemplate).toBe(legacy.dailyTemplate);
      expect(manager.getPrompts().monthlyTemplate).toBe(legacy.monthlyTemplate);
      expect(manager.getPrompts().overrides).toEqual(Object.fromEntries(PROMPT_OVERRIDE_KEYS.map(key => [key, 'custom-' + key])) as Record<PromptOverrideKey, string>);
    } finally {
      await database?.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
