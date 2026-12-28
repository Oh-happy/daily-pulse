import type { PipelineProgressEvent, ReportKind } from '@shared/types';
import { advanceProgress, startProgress, type PipelineProgress } from './pipeline-progress';

export interface PipelineProgressEntry {
  progress?: PipelineProgress;
  hidden: boolean;
  collapsed: boolean;
  requestSeq: number;
}

type ProgressListener = () => void;
type CompletedCallback = (event: PipelineProgressEvent) => void;
type SubscribeApi = (listener: (event: PipelineProgressEvent) => void) => () => void;

const EMPTY_ENTRY: PipelineProgressEntry = Object.freeze({
  hidden: false,
  collapsed: false,
  requestSeq: 0
});

const entries = new Map<string, PipelineProgressEntry>();
const listeners = new Set<ProgressListener>();

let subscribed = false;
let unsubscribeIpc: (() => void) | null = null;
let onCompletedCallback: CompletedCallback | undefined;

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

export function progressKey(kind: ReportKind, period: string): string {
  return `${kind}:${period}`;
}

export function getSnapshot(key: string): PipelineProgressEntry {
  return entries.get(key) ?? EMPTY_ENTRY;
}

export function subscribe(listener: ProgressListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function start(kind: ReportKind, period: string, now = Date.now()): number {
  const key = progressKey(kind, period);
  const prev = entries.get(key);
  const requestSeq = (prev?.requestSeq ?? 0) + 1;
  entries.set(key, {
    progress: startProgress(now),
    hidden: false,
    collapsed: false,
    requestSeq
  });
  emit();
  return requestSeq;
}

export function dismiss(kind: ReportKind, period: string): void {
  const key = progressKey(kind, period);
  const prev = entries.get(key);
  if (!prev?.progress || prev.hidden) return;
  entries.set(key, { ...prev, hidden: true });
  emit();
}

export function show(kind: ReportKind, period: string): void {
  const key = progressKey(kind, period);
  const prev = entries.get(key);
  if (!prev?.progress || !prev.hidden) return;
  entries.set(key, { ...prev, hidden: false });
  emit();
}

export function toggleCollapsed(kind: ReportKind, period: string): void {
  const key = progressKey(kind, period);
  const prev = entries.get(key);
  if (!prev?.progress) return;
  entries.set(key, { ...prev, collapsed: !prev.collapsed });
  emit();
}

function receiveEvent(event: PipelineProgressEvent): void {
  const key = progressKey(event.kind, event.periodKey);
  const prev = entries.get(key);
  if (event.stage === 'completed' && prev?.progress?.status !== 'running') {
    onCompletedCallback?.(event);
    return;
  }
  const next = advanceProgress(prev?.progress, event);
  if (!next || next === prev?.progress) return;
  if (prev?.progress?.status !== 'running') {
    entries.set(key, {
      progress: next,
      hidden: false,
      collapsed: false,
      requestSeq: (prev?.requestSeq ?? 0) + 1
    });
  } else {
    entries.set(key, {
      ...prev,
      progress: next
    });
  }
  emit();
  if (next.status === 'completed') {
    onCompletedCallback?.(event);
  }
}

export function finish(
  kind: ReportKind,
  period: string,
  requestSeq: number,
  stage: 'completed' | 'failed',
  message: string
): void {
  const key = progressKey(kind, period);
  const prev = entries.get(key);
  if (!prev || prev.requestSeq !== requestSeq || prev.progress?.status !== 'running') return;
  const event: PipelineProgressEvent = {
    kind,
    periodKey: period,
    stage,
    message,
    progress: 100,
    timestamp: new Date(Math.max(Date.now(), prev.progress.updatedAt)).toISOString()
  };
  const next = advanceProgress(prev.progress, event);
  if (!next || next === prev.progress) return;
  entries.set(key, {
    ...prev,
    progress: next
  });
  emit();
  if (next.status === 'completed') {
    onCompletedCallback?.(event);
  }
}

export function ensurePipelineProgressSubscription(
  onCompleted?: CompletedCallback,
  subscribeApi?: SubscribeApi
): void {
  if (onCompleted) {
    onCompletedCallback = onCompleted;
  }
  if (subscribed) return;
  const source =
    subscribeApi ??
    (typeof window !== 'undefined' ? window.dailyPulse?.pipeline?.onProgress : undefined);
  if (typeof source !== 'function') return;
  subscribed = true;
  unsubscribeIpc = source(receiveEvent);
}

export function resetStoreForTests(): void {
  entries.clear();
  listeners.clear();
  unsubscribeIpc?.();
  unsubscribeIpc = null;
  subscribed = false;
  onCompletedCallback = undefined;
}
