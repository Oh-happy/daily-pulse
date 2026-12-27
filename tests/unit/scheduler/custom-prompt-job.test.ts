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
      aiRouter: { generate },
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
        readRawFile: vi.fn().mockResolvedValue(null),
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
    expect(generate.mock.calls[0][0].userPrompt).not.toContain('AKIA1234567890ABCDEF');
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
