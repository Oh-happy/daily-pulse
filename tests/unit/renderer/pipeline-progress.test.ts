import { expect, it } from 'vitest';
import type { PipelineProgressEvent, PipelineStage } from '@shared/types';
const modulePath = '../../../src/renderer/lib/pipeline-progress';
const { startProgress, advanceProgress, elapsed } = await import(modulePath);

function event(
  stage: PipelineStage,
  ms: number,
  extra: Partial<PipelineProgressEvent> = {}
): PipelineProgressEvent {
  return {
    kind: 'daily',
    periodKey: '2026-12-27',
    timestamp: new Date(ms).toISOString(),
    stage,
    message: 'test',
    progress: 10,
    ...extra
  };
}

it('tracks five stages and freezes the total and each duration', () => {
  let state = startProgress(0);
  const stages: PipelineStage[] = [
    'collecting',
    'building_context',
    'generating',
    'writing',
    'pushing',
    'completed'
  ];
  stages.forEach((stage, i) => {
    state = advanceProgress(state, event(stage, i * 1250));
  });
  expect(state.steps.map((step: { status: string }) => step.status)).toEqual(Array(5).fill('done'));
  expect(elapsed(state, 9999)).toBe('6.3 秒');
  expect(elapsed(state.steps[0], 9999)).toBe('1.3 秒');
});

it('keeps fallback metadata and the original start across updates, skips unused push', () => {
  const fallbackFrom = { provider: 'api' as const, model: 'main', reason: 'HTTP 503' };
  let state = advanceProgress(startProgress(0), event('generating', 500));
  state = advanceProgress(
    state,
    event('generating', 1500, { ai: { phase: 'fallback', provider: 'cli', fallbackFrom } })
  );
  expect(elapsed(state.steps[2], 1700)).toBe('1.2 秒');
  state = advanceProgress(
    state,
    event('generating', 1800, { ai: { phase: 'done', provider: 'cli', model: 'backup' } })
  );
  state = advanceProgress(state, event('writing', 2000));
  state = advanceProgress(state, event('completed', 2500));
  expect(state.steps[4].status).toBe('skipped');
  expect(state.ai.fallbackFrom).toEqual(fallbackFrom);
  expect(state.ai.model).toBe('backup');
});

it.each([undefined, 'writing'] as const)(
  'freezes timeout at running or explicit stage %s',
  (failedStage) => {
    const running = advanceProgress(startProgress(1000), event('generating', 2000));
    const message = '超时 ' + 'a'.repeat(400);
    const failed = advanceProgress(running, event('failed', 3000, { failedStage, message }));
    expect(failed.steps[failedStage ? 3 : 2]).toMatchObject({
      status: 'failed',
      message,
      endedAt: 3000
    });
    expect(elapsed(failed, 4500)).toBe('2.0 秒');
    expect(advanceProgress(failed, event('completed', 4000))).toBe(failed);
    expect(advanceProgress(running, event('writing', 1500))).toBe(running);
    expect(advanceProgress(running, event('collecting', 2500))).toBe(running);
  }
);

it('joins at generating and only restarts after the terminal timestamp', () => {
  const generating = event('generating', 1000);
  const joined = advanceProgress(undefined, generating);
  expect(joined.steps.map((step: { status: string }) => step.status)).toEqual([
    'done', 'done', 'running', 'pending', 'pending'
  ]);
  const finished = advanceProgress(joined, event('completed', 2000));
  expect(advanceProgress(finished, generating)).toBe(finished);
  expect(advanceProgress(finished, event('generating', 2000))).toBe(finished);
  expect(advanceProgress(finished, event('generating', 2001))).toMatchObject({
    status: 'running', startedAt: 2001
  });
});

it.each(['completed', 'failed'] as const)('accepts an equal-time %s fallback', (stage) => {
  const running = advanceProgress(startProgress(1000), event('writing', 3000));
  expect(advanceProgress(running, event(stage, running.updatedAt))).toMatchObject({
    status: stage, endedAt: 3000
  });
});
