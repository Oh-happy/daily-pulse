import { expect, it, vi } from 'vitest';
import { AiRouter } from '@main/ai/router';
import { DailyPipeline, MonthlyPipeline } from '@main/pipeline';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import type { PipelineProgressEvent } from '@shared/types';

function setup() {
  const config = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  config.magpie.selectedModel = 'main';
  Object.assign(config.fallback!, { enabled: true, magpieModel: 'backup' });
  const settingsRepo = {
    getSection: (key: string, value: unknown) => (key === 'ai.config' ? config : value)
  };
  const generate = vi
    .fn()
    .mockRejectedValueOnce(new Error('HTTP 503 Bearer private_value ' + 'x'.repeat(300)));
  const aiRouter = new AiRouter(settingsRepo as never, {} as never, {
    magpieProvider: { generate } as never
  });
  const events: PipelineProgressEvent[] = [];
  const deps = {
    aiRouter,
    settingsRepo,
    onProgress: (e: PipelineProgressEvent) => events.push(e),
    vaultManager: {
      getVaultStatus: () => ({ configured: true, exists: true }),
      readRawFile: async () => null,
      writeAiZone: async () => ({ filePath: 'file', relativePath: 'file' }),
      listDocuments: async () => [],
      readDocument: async () => null
    },
    notesRepo: { listByDate: () => [], listByRange: () => [] },
    appUsageRepo: { getMonthlyStats: () => ({ totalActiveSec: 0, apps: [] }) },
    growthRepo: { listAll: () => [], replacePendingForPeriod: async () => [] },
    summaryRepo: { upsert: vi.fn() },
    collectorRegistry: {
      runAll: async () => [
        {
          collectorId: 'git',
          status: 'success',
          items: [{ title: 'test', summary: 'work' }],
          warnings: []
        },
        { collectorId: 'todo', status: 'skipped', items: [], warnings: [] }
      ]
    }
  };
  return { deps, events, generate };
}

it('reports non-skipped collectors and sanitized fallback before returning the final model', async () => {
  const { events, deps, generate } = setup();
  generate.mockResolvedValueOnce({ content: 'ok', provider: 'magpie', model: 'backup' });
  await new DailyPipeline(deps as never).run({ targetDate: '2026-12-27' });
  expect(events.find((e) => e.stage === 'building_context')?.collectors).toEqual([
    { id: 'git', label: 'Git 提交', status: 'success', itemCount: 1 }
  ]);
  const ai = events.flatMap((e) => (e.ai ? [e.ai] : []));
  expect(ai.map((a) => a.phase)).toEqual(['primary', 'fallback', 'done']);
  expect(ai[1]).toMatchObject({
    model: 'backup',
    fallbackFrom: { provider: 'magpie', model: 'main' }
  });
  expect(ai[1].fallbackFrom?.reason).toHaveLength(240);
  expect(ai[1].fallbackFrom?.reason).toContain('[REDACTED]');
  expect(JSON.stringify(events)).not.toContain('private_value');
  expect(generate.mock.calls[0][0]).not.toHaveProperty('onProgress');
});

it('reports the daily stage when both providers fail', async () => {
  const { events, deps, generate } = setup();
  generate.mockRejectedValueOnce(new Error('timeout token=private_value'));
  await expect(new DailyPipeline(deps as never).run({ targetDate: '2026-12-27' })).rejects.toThrow(
    'timeout'
  );
  expect(events.at(-2)?.ai?.phase).toBe('failed');
  expect(events.at(-1)).toMatchObject({ stage: 'failed', failedStage: 'generating' });
  expect(JSON.stringify(events)).not.toContain('private_value');
});

it('preserves monthly counts and redacts a write failure', async () => {
  const { events, deps, generate } = setup();
  generate.mockReset().mockResolvedValue({ content: 'ok', provider: 'magpie', model: 'main' });
  deps.vaultManager.writeAiZone = async () => {
    throw new Error('write failed Authorization: Bearer private_value');
  };
  await expect(new MonthlyPipeline(deps as never).run({ targetMonth: '2026-12' })).rejects.toThrow(
    'write failed'
  );
  expect(events.find((e) => e.stage === 'building_context')?.detail).toMatch(
    /0 天日报.*0 条里程碑/
  );
  expect(events.at(-1)).toMatchObject({
    stage: 'failed',
    failedStage: 'writing',
    message: expect.stringContaining('[REDACTED]')
  });
  expect(JSON.stringify(events)).not.toContain('private_value');
});

function brokenObserver(): never {
  throw new Error('HTTP 503 observer failed');
}

it.each([false, true])('keeps router success despite progress errors (fallback %s)', async (backup) => {
  const { deps, generate } = setup();
  if (!backup) generate.mockReset();
  const model = backup ? 'backup' : 'main';
  generate.mockResolvedValueOnce({ content: 'ok', provider: 'magpie', model });
  const onProgress = vi.fn(brokenObserver);
  await expect(
    deps.aiRouter.generate({ systemPrompt: '', userPrompt: '', onProgress })
  ).resolves.toMatchObject({ content: 'ok', model, fallbackUsed: backup });
  expect(generate).toHaveBeenCalledTimes(backup ? 2 : 1);
  expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'done', model }));
});

it.each([false, true])('keeps router failure despite failed notification (fallback %s)', async (backup) => {
  const { deps, generate } = setup();
  if (!backup) generate.mockReset();
  const original = new Error('provider failure');
  generate.mockRejectedValueOnce(original);
  const onProgress = vi.fn(brokenObserver);
  const result = deps.aiRouter.generate({ systemPrompt: '', userPrompt: '', onProgress });
  if (backup) await expect(result).rejects.toThrow('备用引擎失败：provider failure');
  else await expect(result).rejects.toBe(original);
  expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed' }));
});

it.each(['daily', 'monthly'])('isolates both %s observers on success and failure', async (kind) => {
  const { deps, generate } = setup();
  generate.mockReset().mockResolvedValue({ content: 'ok', provider: 'magpie', model: 'main' });
  const onProgress = vi.fn(brokenObserver);
  const globalProgress = vi.fn(brokenObserver);
  deps.onProgress = globalProgress;
  const run = () =>
    kind === 'daily'
      ? new DailyPipeline(deps as never).run({ targetDate: '2026-12-27', onProgress })
      : new MonthlyPipeline(deps as never).run({ targetMonth: '2026-12', onProgress });
  await expect(run()).resolves.toMatchObject({ filePath: 'file', modelUsed: 'main' });
  expect(globalProgress).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'completed' }));
  const original = new Error('write failure');
  deps.vaultManager.writeAiZone = async () => {
    throw original;
  };
  await expect(run()).rejects.toBe(original);
  expect(globalProgress).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'failed' }));
  expect(onProgress.mock.calls).toEqual(globalProgress.mock.calls);
});
