import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PipelineProgressEvent, PipelineStage, ReportKind } from '@shared/types';

vi.mock('../../../src/renderer/components/ui', () => ({
  Action: ({
    children,
    className,
    disabled
  }: {
    children: React.ReactNode;
    className?: string;
    disabled?: boolean;
  }) => React.createElement('button', { type: 'button', className, disabled }, children),
  api: { pipeline: {} },
  ipc: vi.fn(),
  notify: vi.fn(),
  useSpace: () => ({ storageReady: true, refresh: vi.fn() })
}));

const storePath = '../../../src/renderer/lib/pipeline-progress-store';
const {
  dismiss,
  ensurePipelineProgressSubscription,
  finish,
  getSnapshot,
  progressKey,
  reservePair, continuePair, releasePair,
  resetStoreForTests,
  show,
  start,
  subscribe,
  toggleCollapsed
} = await import(storePath);

const generatePath = '../../../src/renderer/components/Generate';
const { Generate } = await import(generatePath);

function makeEvent(
  kind: ReportKind,
  periodKey: string,
  stage: PipelineStage,
  ms: number,
  extra: Partial<PipelineProgressEvent> = {}
): PipelineProgressEvent {
  return {
    kind,
    periodKey,
    stage,
    message: `${stage}-msg`,
    progress: stage === 'completed' ? 100 : 40,
    timestamp: new Date(ms).toISOString(),
    ...extra
  };
}

describe('pipeline progress store', () => {
  beforeEach(() => {
    resetStoreForTests();
  });

  afterEach(() => {
    resetStoreForTests();
  });

  it('registers the global IPC listener only once across StrictMode-style repeated calls and invokes latest onCompleted', () => {
    let listener: ((event: PipelineProgressEvent) => void) | undefined;
    const unsubscribe = vi.fn();
    const subscribeApi = vi.fn((cb: (event: PipelineProgressEvent) => void) => {
      listener = cb;
      return unsubscribe;
    });
    const firstCompleted = vi.fn();
    const secondCompleted = vi.fn();

    ensurePipelineProgressSubscription(firstCompleted, subscribeApi);
    ensurePipelineProgressSubscription(secondCompleted, subscribeApi);

    expect(subscribeApi).toHaveBeenCalledTimes(1);
    expect(unsubscribe).not.toHaveBeenCalled();

    listener?.(makeEvent('daily', '2026-12-28', 'collecting', 1000, { progress: 15 }));
    listener?.(makeEvent('daily', '2026-12-28', 'completed', 2000));

    expect(firstCompleted).not.toHaveBeenCalled();
    expect(secondCompleted).toHaveBeenCalledTimes(1);
  });

  it('persists running, completed, failed, and collapsed progress across component unmount and remount', () => {
    const seq = start('daily', '2026-12-28', 1000);
    let listener: ((event: PipelineProgressEvent) => void) | undefined;
    ensurePipelineProgressSubscription(vi.fn(), (cb: (event: PipelineProgressEvent) => void) => {
      listener = cb;
      return () => {};
    });

    listener?.(makeEvent('daily', '2026-12-28', 'generating', 2500, { progress: 65, message: 'AI 思考中' }));

    const runningHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'daily', period: '2026-12-28', label: '生成今日日报' })
    );
    expect(runningHtml).toContain('data-status="running"');
    expect(runningHtml).toContain('日报 · 生成中 65%');
    expect(runningHtml).toContain('AI 生成');
    expect(runningHtml).toContain('aria-expanded="false"');
    expect(runningHtml).toContain('disabled=""');
    expect(runningHtml).not.toContain('AI 思考中');

    toggleCollapsed('daily', '2026-12-28');
    const expandedHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'daily', period: '2026-12-28', label: '生成今日日报' })
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('AI 思考中');

    finish('daily', '2026-12-28', seq, 'completed', '日报已生成');
    const completedHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'daily', period: '2026-12-28', label: '生成今日日报' })
    );
    expect(completedHtml).toContain('data-status="completed"');
    expect(completedHtml).toContain('日报 · 生成完成 100%');

    const failedSeq = start('daily', '2026-12-28', 5000);
    finish('daily', '2026-12-28', failedSeq, 'failed', '模型连接超时');
    const failedHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'daily', period: '2026-12-28', label: '生成今日日报' })
    );
    expect(failedHtml).toContain('data-status="failed"');
    expect(failedHtml).toContain('日报 · 生成失败 0%');
    expect(failedHtml).toContain('模型连接超时');
    expect(failedHtml).toContain('重试');
  });

  it('continues advancing background events with no active UI subscribers and shows latest state on remount', () => {
    let listener: ((event: PipelineProgressEvent) => void) | undefined;
    const onCompleted = vi.fn();
    ensurePipelineProgressSubscription(onCompleted, (cb: (event: PipelineProgressEvent) => void) => {
      listener = cb;
      return () => {};
    });

    const seq = start('daily', '2026-12-28', 1000);
    const uiListener = vi.fn();
    const unsubUi = subscribe(uiListener);
    // Simulate navigating away from Reviews page.
    unsubUi();

    listener?.(makeEvent('daily', '2026-12-28', 'collecting', 1500, { progress: 20, message: '采集中' }));
    listener?.(makeEvent('daily', '2026-12-28', 'writing', 3000, { progress: 85, message: '写入本地中' }));
    expect(uiListener).not.toHaveBeenCalled();

    const midHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'daily', period: '2026-12-28', label: '生成今日日报' })
    );
    expect(midHtml).toContain('日报 · 生成中 85%');
    expect(midHtml).toContain('写入本地');
    toggleCollapsed('daily', '2026-12-28');
    const midExpandedHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'daily', period: '2026-12-28', label: '生成今日日报' })
    );
    expect(midExpandedHtml).toContain('写入本地中');

    // Background completion event arrives before finish(); duplicate finish must not double-notify.
    listener?.(makeEvent('daily', '2026-12-28', 'completed', 4000, { progress: 100, message: '已完成' }));
    finish('daily', '2026-12-28', seq, 'completed', '日报已生成');
    expect(onCompleted).toHaveBeenCalledTimes(1);

    const doneHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'daily', period: '2026-12-28', label: '生成今日日报' })
    );
    expect(doneHtml).toContain('日报 · 生成完成 100%');
  });

  it('supports dismiss, show, restart, and ignores stale finish calls', () => {
    const seq1 = start('daily', '2026-12-28', 1000);
    dismiss('daily', '2026-12-28');

    const hiddenRunningHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'daily', period: '2026-12-28', label: '生成今日日报' })
    );
    expect(hiddenRunningHtml).toContain('查看进度');
    expect(hiddenRunningHtml).not.toContain('pipeline-panel');

    show('daily', '2026-12-28');
    const restoredHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'daily', period: '2026-12-28', label: '生成今日日报' })
    );
    expect(restoredHtml).toContain('pipeline-panel');
    expect(restoredHtml).not.toContain('查看进度');

    // Closing a finished panel keeps it hidden until a fresh start.
    finish('daily', '2026-12-28', seq1, 'failed', '首次失败');
    dismiss('daily', '2026-12-28');
    const hiddenFailedHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'daily', period: '2026-12-28', label: '生成今日日报' })
    );
    expect(hiddenFailedHtml).not.toContain('pipeline-panel');
    expect(hiddenFailedHtml).not.toContain('查看进度');

    const seq2 = start('daily', '2026-12-28', 3000);
    expect(seq2).toBeGreaterThan(seq1);
    finish('daily', '2026-12-28', seq1, 'failed', '过期失败不应覆盖');
    const restarted = getSnapshot(progressKey('daily', '2026-12-28'));
    expect(restarted.hidden).toBe(false);
    expect(restarted.collapsed).toBe(true);
    expect(restarted.progress?.status).toBe('running');
  });

  it('reserves both versions across remounts and releases after the second attempt', () => {
    const period = '2026-12-28';
    expect(reservePair('daily', period)).toBe(true);
    expect(reservePair('daily', period)).toBe(false);
    const work = start('daily', period, 1000, 'work_report');
    finish('daily', period, work, 'completed', '工作汇报已保存');
    expect(getSnapshot(progressKey('daily', period))).toMatchObject({ pairPhase: 'work', reportMode: 'work_report' });
    expect(reservePair('daily', period)).toBe(false);
    continuePair('daily', period);
    const personal = start('daily', period, 3000, 'personal_review');
    finish('daily', period, personal, 'failed', '个人复盘失败');
    releasePair('daily', period);
    expect(getSnapshot(progressKey('daily', period))).toMatchObject({ reportMode: 'personal_review', progress: { status: 'failed' } });
    expect(getSnapshot(progressKey('daily', period)).pairPhase).toBeUndefined();
    expect(reservePair('daily', period)).toBe(true);
  });

  it('isolates progress, collapse, dismiss, and failure across different kinds and periods', () => {
    const dailySeq = start('daily', '2026-12-28', 1000);
    const weeklySeq = start('weekly', '2026-W53', 1000);
    start('monthly', '2026-12', 1000);

    toggleCollapsed('daily', '2026-12-28');
    dismiss('monthly', '2026-12');
    finish('daily', '2026-12-28', dailySeq, 'failed', '日报失败');
    finish('weekly', '2026-W53', weeklySeq, 'completed', '周报完成');

    expect(getSnapshot(progressKey('daily', '2026-12-28'))).toMatchObject({
      hidden: false,
      collapsed: false,
      progress: { status: 'failed' }
    });
    expect(getSnapshot(progressKey('weekly', '2026-W53'))).toMatchObject({
      hidden: false,
      collapsed: true,
      progress: { status: 'completed' }
    });
    expect(getSnapshot(progressKey('monthly', '2026-12'))).toMatchObject({
      hidden: true,
      collapsed: true,
      progress: { status: 'running' }
    });

    const weeklyHtml = renderToStaticMarkup(
      React.createElement(Generate, { kind: 'weekly', period: '2026-W53', label: '生成本周总结' })
    );
    expect(weeklyHtml).toContain('周报 · 生成完成 100%');
    expect(weeklyHtml).not.toContain('日报失败');
  });
});
