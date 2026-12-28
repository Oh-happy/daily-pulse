import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  LoaderCircle,
  MinusCircle,
  Sparkles,
  X
} from 'lucide-react';
import {
  formatSafeError,
  type PipelineAiProgress,
  type PipelineProgressEvent,
  type ReportMode,
  type ReportKind
} from '@shared/types';
import {
  advanceProgress,
  elapsed,
  startProgress,
  type PipelineProgress
} from '../lib/pipeline-progress';
import { IpcClientError } from '../lib/ipc-client';
import { Action, api, ipc, notify, useSpace } from './ui';

interface Props {
  kind: ReportKind;
  period: string;
  label: string;
  reportMode?: ReportMode;
}
const titles = {
  collecting: '采集数据',
  building_context: '整理上下文',
  generating: 'AI 生成',
  writing: '写入本地',
  pushing: '外部推送'
};
const stepStatuses = {
  pending: '待执行',
  running: '执行中',
  done: '已完成',
  skipped: '已跳过',
  failed: '失败'
};
const icons = {
  pending: Circle,
  running: LoaderCircle,
  done: CheckCircle2,
  skipped: MinusCircle,
  failed: AlertCircle
};
const statuses = { running: '生成中', completed: '生成完成', failed: '生成失败' };
const providers = { magpie: 'Magpie', api: 'API', cc_switch: 'CC-Switch', cli: 'CLI' };
function engine(ai: Omit<PipelineAiProgress, 'phase'>) {
  return [providers[ai.provider], ai.profileName, ai.model || '自动选择模型']
    .filter(Boolean)
    .join(' · ');
}

export function readReportMode(): ReportMode {
  try {
    return localStorage.getItem('dailypulse.reportMode') === 'work_report'
      ? 'work_report'
      : 'personal_review';
  } catch {
    return 'personal_review';
  }
}

export function persistReportMode(mode: ReportMode) {
  try {
    localStorage.setItem('dailypulse.reportMode', mode);
  } catch {
    // Storage is optional; the current view still updates.
  }
}

export function ReportModePicker({ mode, select, disabled = false }: {
  mode: ReportMode;
  select: (mode: ReportMode) => void;
  disabled?: boolean;
}) {
  return <div className="editorial-seg report-mode-seg" role="group" aria-label="生成模式">
    {(['personal_review', 'work_report'] as const).map(key =>
      <button type="button" key={key} disabled={disabled}
        aria-pressed={mode === key}
        title={key === 'work_report'
          ? disabled ? '工作汇报版需要本地或混合模式，飞书主文档仅保存个人复盘' : '精炼量化，独立保存到本地工作汇报文件'
          : '个人复盘：含信息完整度自检、时间分布与上次决策回顾'}
        onClick={() => select(key)}>{key === 'work_report' ? '工作汇报' : '个人复盘'}</button>)}
  </div>;
}

export function Generate(props: Props) {
  return <Generation key={props.kind + props.period} {...props} />;
}

function Generation({ kind, period, label, reportMode }: Props) {
  const { storageReady, refresh } = useSpace();
  const [state, setState] = useState<PipelineProgress>();
  const [hidden, setHidden] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const current = useRef<PipelineProgress | undefined>(undefined);
  const request = useRef(0);
  const mounted = useRef(false);
  const running = state?.status === 'running';
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);

  function begin(progress: PipelineProgress) {
    request.current++;
    current.current = progress;
    setState(progress);
    setNow(progress.startedAt);
    setCollapsed(false);
    setHidden(false);
  }

  function receive(event: PipelineProgressEvent) {
    const previous = current.current;
    const next = advanceProgress(previous, event);
    if (!next || next === previous) return;
    if (previous?.status !== 'running') {
      begin(next);
      return;
    }
    current.current = next;
    setState(next);
    if (next.status === 'completed') refresh();
  }

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = api.pipeline.onProgress((event) => {
      if (event.kind !== kind || event.periodKey !== period) return;
      if (event.stage === 'completed' && current.current?.status !== 'running') {
        refresh();
        return;
      }
      receive(event);
    });
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, [kind, period]);

  async function run() {
    begin(startProgress(Date.now()));
    const id = request.current;
    function finish(stage: 'completed' | 'failed', message: string) {
      const event: PipelineProgressEvent = {
        kind,
        periodKey: period,
        stage,
        message,
        progress: 100,
        timestamp: new Date(Math.max(Date.now(), current.current?.updatedAt ?? 0)).toISOString()
      };
      receive(event);
    }
    try {
      const result =
        kind === 'daily'
          ? await ipc(api.pipeline.generateDaily({ targetDate: period, reportMode }))
          : kind === 'weekly' ? await ipc(api.pipeline.generateWeekly({ targetWeek: period, reportMode }))
          : await ipc(api.pipeline.generateMonthly({ targetMonth: period, reportMode }));
      if (!mounted.current || id !== request.current) return;
      const errors = (result.externalPushResults ?? []).filter((r) => !r.ok);
      const success = (reportMode === 'work_report' ? '工作汇报版已生成' : kind === 'daily' ? '日报已生成' : kind === 'weekly' ? '周总结已生成' : '月度复盘已生成') +
        (result.feishuSyncWarning ? '，飞书同步失败 · ' + result.feishuSyncWarning : '');
      finish('completed', success);
      notify(
        errors.length
          ? success + '，推送失败 · ' + errors.map((e) => formatSafeError(e.message)).join('，')
          : success
      );
    } catch (error) {
      if (!mounted.current || id !== request.current) return;
      if (
        error instanceof IpcClientError &&
        error.code === 'JOB_ALREADY_RUNNING' &&
        current.current?.status === 'running'
      ) {
        return;
      }
      finish('failed', formatSafeError(error));
    }
  }

  const ai = state?.ai;
  return (
    <>
      <Action className="primary" disabled={!storageReady || running} run={run}>
        <Sparkles />
        {label}
      </Action>
      {hidden && running && <button type="button" onClick={() => setHidden(false)}>查看进度</button>}
      {state && !hidden && (
        <div className="pipeline-panel" data-status={state.status}>
          <div className="row">
            <strong role="status">
              {kind === 'daily' ? '日报' : kind === 'weekly' ? '周报' : '月报'} · {statuses[state.status]} {state.progress}%
            </strong>
            <span className="grow">总耗时 {elapsed(state, now)}</span>
            {state.status === 'failed' && (
              <Action disabled={!storageReady} run={run}>
                重试
              </Action>
            )}
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-label={collapsed ? '展开过程' : '折叠过程'}
              onClick={() => setCollapsed(!collapsed)}
            >
              {collapsed ? <ChevronDown /> : <ChevronUp />}
            </button>
            <button type="button" aria-label="关闭过程" onClick={() => setHidden(true)}>
              <X />
            </button>
          </div>
          <progress max={100} value={state.progress} aria-label="生成进度" />
          {!collapsed &&
            state.steps.map((step) => {
              const Icon = icons[step.status];
              return (
                <div key={step.stage} className="pipeline-step" data-status={step.status}>
                  <Icon
                    aria-label={stepStatuses[step.status]}
                    className={step.status === 'running' ? 'animate-spin' : ''}
                  />
                  <b>{titles[step.stage]}</b>
                  <div>
                    <div>{step.message}</div>
                    {step.stage === 'collecting' &&
                      state.collectors?.map((c) => (
                        <span className="pipeline-badge" data-status={c.status} key={c.id}>
                          {c.label} {c.itemCount} 条
                          {c.status === 'failed'
                            ? ' · 失败'
                            : c.status === 'partial'
                              ? ' · 部分成功'
                              : ''}
                        </span>
                      ))}
                    {step.stage === 'generating' && ai && (
                      <>
                        <div>{engine(ai)}</div>
                        {ai.fallbackFrom && (
                          <div className="pipeline-fallback">
                            主引擎 {engine(ai.fallbackFrom)} 失败：{ai.fallbackFrom.reason}
                            <br />→ 自动切换备用模型 {engine(ai)}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                  <span>{elapsed(step, now)}</span>
                </div>
              );
            })}
        </div>
      )}
    </>
  );
}
