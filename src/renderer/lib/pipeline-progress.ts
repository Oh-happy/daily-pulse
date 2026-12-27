import { formatSafeError, type PipelineProgressEvent } from '@shared/types';

const stages = ['collecting', 'building_context', 'generating', 'writing', 'pushing'] as const;
type Step = {
  stage: (typeof stages)[number];
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  startedAt?: number;
  endedAt?: number;
  message: string;
};

export interface PipelineProgress {
  steps: Step[];
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  status: 'running' | 'completed' | 'failed';
  progress: number;
  collectors?: PipelineProgressEvent['collectors'];
  ai?: PipelineProgressEvent['ai'];
}

export function startProgress(now: number): PipelineProgress {
  return {
    steps: stages.map((stage) =>
      stage === 'collecting'
        ? { stage, status: 'running', startedAt: now, message: '准备采集' }
        : { stage, status: 'pending', message: '等待执行' }
    ),
    startedAt: now,
    updatedAt: now,
    status: 'running',
    progress: 0
  };
}

export function advanceProgress(
  state: PipelineProgress,
  event: PipelineProgressEvent
): PipelineProgress;
export function advanceProgress(
  state: PipelineProgress | undefined,
  event: PipelineProgressEvent
): PipelineProgress | undefined;
export function advanceProgress(
  state: PipelineProgress | undefined,
  event: PipelineProgressEvent
): PipelineProgress | undefined {
  const now = Date.parse(event.timestamp);
  if (!Number.isFinite(now)) return state;
  if (state?.status !== 'running') {
    if (now <= (state?.updatedAt ?? 0) || !stages.some((stage) => stage === event.stage)) {
      return state;
    }
    state = startProgress(now);
  }
  if (now < state.updatedAt) return state;
  const { stage, ai } = event;
  const failed = stage === 'failed';
  const completed = stage === 'completed';
  const running = state.steps.findIndex((step) => step.status === 'running');
  const target = state.steps.findIndex(
    (step) => step.stage === (failed ? event.failedStage : stage)
  );
  const index = completed ? stages.length : target < 0 ? running : target;
  if (!failed && index < running) return state;

  const steps = state.steps.map((step, i): Step => {
    if (i === index) {
      return {
        ...step,
        status: failed ? 'failed' : 'running',
        startedAt: step.startedAt ?? now,
        endedAt: failed ? now : undefined,
        message: failed ? formatSafeError(event.detail || event.message) : event.detail || event.message
      };
    }
    if (step.status === 'running') {
      return {
        ...step,
        status: 'done',
        endedAt: now,
        message:
          step.message.startsWith('正在') || step.message === '准备采集' ? '已完成' : step.message
      };
    }
    if (step.status === 'pending' && i < index) {
      return step.stage === 'pushing'
        ? { ...step, status: 'skipped', message: '未启用外部推送' }
        : { ...step, status: 'done', endedAt: now, message: '已完成' };
    }
    return step;
  });
  return {
    ...state,
    steps,
    updatedAt: now,
    endedAt: failed || completed ? now : undefined,
    status: failed ? 'failed' : completed ? 'completed' : 'running',
    progress: completed ? 100 : failed ? state.progress : Math.max(state.progress, event.progress),
    collectors: event.collectors ?? state.collectors,
    ai: ai ? { ...ai, fallbackFrom: ai.fallbackFrom ?? state.ai?.fallbackFrom } : state.ai
  };
}

export function elapsed(time: { startedAt?: number; endedAt?: number }, now: number) {
  if (time.startedAt === undefined) return '—';
  return (Math.max(0, (time.endedAt ?? now) - time.startedAt) / 1000).toFixed(1) + ' 秒';
}
