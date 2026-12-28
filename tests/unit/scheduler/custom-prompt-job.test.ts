import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { describe, expect, it, vi } from 'vitest';
import type { ScheduledJob } from '@shared/types';
import {
  parseCustomPromptPayload,
  runCustomPromptJob
} from '@main/scheduler/custom-prompt.runner';

function makeJob(payload: Record<string, unknown>): ScheduledJob {
  return {
    id: 'job-custom-1',
    name: '周五周报',
    description: '每周五汇总本周成果',
    jobType: 'daily_summary',
    cronExpr: '0 18 * * 5',
    timezone: 'local',
    enabled: true,
    isBuiltin: false,
    catchUpPolicy: 'run_latest',
    catchUpWindowHours: 48,
    payload,
    lastScheduledPeriod: null,
    lastRunAt: null,
    lastStatus: 'idle',
    nextRunAt: null,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z'
  };
}

describe('custom prompt scheduled job runner', () => {
  it('parses valid custom prompt payloads and ignores regular jobs', () => {
    expect(parseCustomPromptPayload({})).toBeNull();
    expect(parseCustomPromptPayload({ customPrompt: '   ' })).toBeNull();
    expect(parseCustomPromptPayload({ customPrompt: '生成周报', outputTarget: 'vault_custom' })).toEqual({
      customPrompt: '生成周报',
      outputTarget: 'vault_custom'
    });
    expect(parseCustomPromptPayload({ customPrompt: '生成简报' })).toEqual({
      customPrompt: '生成简报',
      outputTarget: 'quick_note'
    });
  });

  it('scrubs context, invokes AiRouter, and saves output to quick notes or vault Custom/', async () => {
    const generate = vi.fn().mockResolvedValue({
      content: '本周完成了三项核心交付。',
      provider: 'cli',
      providerUsed: 'cli',
      model: 'claude',
      modelUsed: 'claude'
    });
    const createNote = vi.fn().mockResolvedValue({
      id: 'n-new',
      noteDate: '2026-12-28',
      content: '...',
      category: 'memo',
      tags: ['定时任务', '周五周报'],
      pinned: false,
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt: '2026-12-28T10:00:00.000Z'
    });
    const writeRawFile = vi.fn().mockResolvedValue({ sha256: 'abc', mtimeMs: 1 });
    const onNotesChanged = vi.fn();

    const baseDeps = {
      aiRouter: { generate, getPrompts: () => ({
        ...DEFAULT_APP_SETTINGS['prompts.config'], overrides: { scheduledSystem: 'CUSTOM_SCHEDULE_SYSTEM' }
      }) },
      notesRepo: {
        listByDate: () => [
          {
            id: 'n1',
            noteDate: '2026-12-28',
            content: '排查 AKIA1234567890ABCDEF 密钥泄露',
            category: 'memo' as const,
            tags: [],
            pinned: false,
            createdAt: '',
            updatedAt: ''
          }
        ],
        create: createNote
      },
      collectorRegistry: { getSnapshots: () => [] },
      vaultManager: {
        getVaultStatus: () => ({ configured: true, exists: true, vaultPath: '/tmp/v', directories: { daily: true, monthly: true, plans: true, growth: true } }),
        readRawFile: vi.fn(async (file: string) => file === 'Plans/goals.md' ? {
          content: '- 计划：周会演练 <!-- goal-plan:v1:%7BOPAQUE_PLAN_AND_TASK_IDS%7D -->',
          sha256: 'mock', mtimeMs: 0, relativePath: file
        } : null),
        writeRawFile
      },
      onNotesChanged
    };

    const noteRes = await runCustomPromptJob(baseDeps, {
      job: makeJob({ customPrompt: '帮我汇总本周成果', outputTarget: 'quick_note' }),
      periodKey: '2026-12-28',
      signal: new AbortController().signal
    });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0].systemPrompt).toMatch(/CUSTOM_SCHEDULE_SYSTEM.*不调用工具/s);
    expect(generate.mock.calls[0][0].userPrompt).not.toContain('AKIA1234567890ABCDEF');
    expect(generate.mock.calls[0][0].userPrompt).toContain('周会演练');
    expect(generate.mock.calls[0][0].userPrompt).not.toMatch(/goal-plan:v1|OPAQUE_PLAN_AND_TASK_IDS/);
    expect(createNote).toHaveBeenCalledTimes(1);
    expect(onNotesChanged).toHaveBeenCalledTimes(1);
    expect(noteRes.detail.savedTo).toBe('quick_note');

    const vaultRes = await runCustomPromptJob(baseDeps, {
      job: makeJob({ customPrompt: '帮我写周报', outputTarget: 'vault_custom' }),
      periodKey: '2026-12-28',
      signal: new AbortController().signal
    });
    expect(writeRawFile).toHaveBeenCalledWith(
      'Custom/周五周报-2026-12-28.md',
      expect.stringContaining('本周完成了三项核心交付。')
    );
    expect(vaultRes.detail.relativePath).toBe('Custom/周五周报-2026-12-28.md');
  });
});


it('custom scheduled generation cannot read private task text across workspace switch', async () => {
  let scope = 'A';
  const id = 'abcdefab-cdef-4abc-8abc-abcdefabcdef';
  const generate = vi.fn().mockResolvedValue({content:'safe output', provider:'cli', model:'mock'});
  const deps = {
    aiRouter: {generate},
    notesRepo: { listByDate: () => [], create: vi.fn().mockResolvedValue({id:'out',noteDate:'2026-12-28'}) },
    collectorRegistry: {getSnapshots:()=>[]},
    vaultManager: {
      getVaultStatus: () => ({ configured: true, exists: true, vaultPath: '/tmp/v', directories: { daily: true, monthly: true, plans: true, growth: true } }),
      readRawFile: vi.fn(async (file: string) => {
        if (file !== 'Plans/roadmap.md') return null;
        scope = 'B';
        return {content: `## PRIVATE_GROUP_A\n- [ ] PRIVATE_PLAN_A <!-- plan-id:${id.toUpperCase()} -->`, sha256: 'mock', mtimeMs: 0, relativePath: file};
      }),
      writeRawFile: vi.fn()
    },
    workdeskPrivatePlanSnapshot: () => ({workspaceId: scope, planIds: new Set(scope === 'A' ? [id] : [])})
  };
  await runCustomPromptJob(deps as unknown as Parameters<typeof runCustomPromptJob>[0], {
    job: makeJob({customPrompt:'总结', outputTarget:'quick_note'}), periodKey:'2026-12-28',signal:new AbortController().signal
  });
  expect(generate.mock.calls[0][0].userPrompt).not.toMatch(/PRIVATE_GROUP_A|PRIVATE_PLAN_A/);
});
