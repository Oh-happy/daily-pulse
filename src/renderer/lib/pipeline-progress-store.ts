import type { PipelineProgressEvent, ReportKind, ReportMode, ReportTokenUsage } from '@shared/types';
import { advanceProgress, startProgress, type PipelineProgress } from './pipeline-progress';

export interface PipelineProgressEntry {
  progress?: PipelineProgress;
  hidden: boolean;
  collapsed: boolean;
  requestSeq: number;
  pairPhase?: 'work' | 'personal';
  reportMode?: ReportMode;
  results?: Partial<Record<ReportMode, {model: string; usage: ReportTokenUsage; timestamp: string}>>;
}

type ProgressListener = () => void;
type CompletedCallback = (event: PipelineProgressEvent) => void;
type SubscribeApi = (listener: (event: PipelineProgressEvent) => void) => () => void;

const EMPTY_ENTRY: PipelineProgressEntry = Object.freeze({
  hidden: false,
  collapsed: true,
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

export function reservePair(kind: ReportKind, period: string): boolean {
  const key = progressKey(kind, period);
  const prev = getSnapshot(key);
  if (prev.pairPhase || prev.progress?.status === 'running') return false;
  entries.set(key, { ...prev, pairPhase: 'work' });
  emit();
  return true;
}

export function continuePair(kind: ReportKind, period: string): void {
  const key = progressKey(kind, period);
  const prev = getSnapshot(key);
  if (!prev.pairPhase) return;
  entries.set(key, { ...prev, pairPhase: 'personal' });
  emit();
}

export function releasePair(kind: ReportKind, period: string): void {
  const key = progressKey(kind, period);
  const prev = getSnapshot(key);
  if (!prev.pairPhase) return;
  entries.set(key, { ...prev, pairPhase: undefined });
  emit();
}

export function start(kind: ReportKind, period: string, now = Date.now(), reportMode?: ReportMode): number {
  const key = progressKey(kind, period);
  const prev = entries.get(key);
  const requestSeq = (prev?.requestSeq ?? 0) + 1;
  entries.set(key, {
    progress: startProgress(now),
    hidden: false,
    collapsed: true,
    requestSeq,
    ...(prev?.pairPhase ? { pairPhase: prev.pairPhase } : {}),
    ...(reportMode ? { reportMode } : {}),
    ...(prev?.results ? { results: prev.results } : {})
  });
  emit();
  return requestSeq;
}

/** The actual provider-returned usage, not an estimate. Keep both versions separate. */
export function recordReportResult(kind: ReportKind, period: string, seq: number, mode: ReportMode,
  model: string, usage: ReportTokenUsage, timestamp: string): void {
  const key = progressKey(kind, period);
  const prev = getSnapshot(key);
  if (prev.requestSeq !== seq) return;
  entries.set(key, { ...prev, results: { ...prev.results, [mode]: { model, usage, timestamp } } });
  emit();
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
      collapsed: true,
      requestSeq: (prev?.requestSeq ?? 0) + 1,
      ...(prev?.pairPhase ? { pairPhase: prev.pairPhase } : {}),
      ...(prev?.results ? { results: prev.results } : {})
    });
  } else {
    entries.set(key, {
      ...prev,
      progress: next,
      collapsed: next.status === 'failed' ? false : prev.collapsed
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
    progress: next,
    collapsed: stage === 'failed' ? false : prev.collapsed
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
