import { ToolbarMenu } from './ToolbarMenu';
import { WorkdeskMaterialsDialog } from './WorkdeskMaterials';
import { AiGenerateConfirmDialog, type AiGenerateConfirmInfo } from './ConfirmDialog';
import { ProgressRing, RadarScan } from './LoadingIndicators';
import { weekStart } from '@shared/iso-week';
import type { WorkdeskGenerationConsent } from '@shared/workdesk-consent';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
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
  type ReportMode,
  type ReportKind
} from '@shared/types';
import { elapsed } from '../lib/pipeline-progress';
import {
  dismiss,
  ensurePipelineProgressSubscription,
  finish,
  getSnapshot,
  progressKey,
  reservePair, continuePair, releasePair, recordReportResult,
  show,
  start,
  subscribe,
  toggleCollapsed
} from '../lib/pipeline-progress-store';
import { IpcClientError } from '../lib/ipc-client';
import { Action, api, ipc, notify, useSpace, stamp } from './ui';

interface Props {
  kind: ReportKind;
  period: string;
  label: string;
  reportMode?: ReportMode;
  allowBoth?: boolean;
  onBothComplete?: () => void;
}
type GenerationMode = ReportMode | 'both';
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

export function ReportModePicker({ mode, select, disabled = false, compare, onCompare }: {
  mode: ReportMode;
  select: (mode: ReportMode) => void;
  disabled?: boolean;
  compare?: boolean;
  onCompare?: () => void;
}) {
  return <div className="tabs report-mode-tabs" role="group" aria-label="生成模式">
    {(['personal_review', 'work_report'] as const).map(key =>
      <button type="button" key={key} disabled={disabled}
        data-mode={key}
        aria-pressed={!compare && mode === key}
        title={key === 'work_report'
          ? disabled ? '工作汇报版需要本地或混合模式，飞书主文档仅保存个人复盘' : '精炼量化，独立保存到本地工作汇报文件'
          : '个人复盘：含信息完整度自检、时间分布与上次决策回顾'}
        onClick={() => select(key)}>{key === 'work_report' ? '工作汇报' : '个人复盘'}</button>)}
    {onCompare && <button type="button" data-mode="compare" disabled={disabled} aria-pressed={!!compare} onClick={onCompare}>对比查看</button>}
  </div>;
}

export function Generate(props: Props) {
  return <Generation key={props.kind + props.period} {...props} />;
}

function Generation({ kind, period, label, reportMode = 'personal_review', allowBoth = false, onBothComplete }: Props) {
  const { storageReady, refresh, settings, vault, storageMode } = useSpace();
  const key = progressKey(kind, period);
  const entry = useSyncExternalStore(
    subscribe,
    () => getSnapshot(key),
    () => getSnapshot(key)
  );
  const state = entry.progress;
  const hidden = entry.hidden;
  const collapsed = entry.collapsed;
  const running = state?.status === 'running';
  const [now, setNow] = useState(Date.now);
  const [materialMode, setMaterialMode] = useState<GenerationMode | null>(null);
  const [pairWorkConsent, setPairWorkConsent] = useState<WorkdeskGenerationConsent | null>(null);
  const [confirmInfo, setConfirmInfo] = useState<AiGenerateConfirmInfo | null>(null);
  const confirmResolver = useRef<((ok: boolean) => void) | null>(null);
  const policyAvailable = !!api.workdesk?.getMaterialPolicy;
  const closeMaterials = () => { setMaterialMode(null); setPairWorkConsent(null); };
  const resolveConfirm = (ok: boolean) => {
    setConfirmInfo(null);
    const fn = confirmResolver.current;
    confirmResolver.current = null;
    fn?.(ok);
  };
  const pairPhase = entry.pairPhase;
  const retryMode = entry.reportMode;
  const busy = running || Boolean(pairPhase);

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running, state?.startedAt]);

  useEffect(() => {
    ensurePipelineProgressSubscription(refresh, api.pipeline?.onProgress);
  }, [refresh]);

  async function generate(mode: ReportMode, consent?: WorkdeskGenerationConsent): Promise<boolean> {
    const startedAt = Date.now();
    const requestSeq = start(kind, period, startedAt, mode);
    setNow(startedAt);
    try {
      const options = { reportMode: mode, ...(consent ? { workdeskConsent: consent } : {}) };
      const result =
        kind === 'daily'
          ? await ipc(api.pipeline.generateDaily({ targetDate: period, ...options }))
          : kind === 'weekly' ? await ipc(api.pipeline.generateWeekly({ targetWeek: period, ...options }))
          : kind === 'monthly' ? await ipc(api.pipeline.generateMonthly({ targetMonth: period, ...options }))
          : consent && mode === 'work_report' ? kind === 'quarterly' ? await ipc(api.pipeline.generateQuarterly({ targetQuarter: period, reportMode: 'work_report', workdeskConsent: consent }))
            : await ipc(api.pipeline.generateYearly({ targetYear: period, reportMode: 'work_report', workdeskConsent: consent }))
          : (() => { throw new Error('年度工作汇报需要确认素材'); })();
      const errors = (result.externalPushResults ?? []).filter((r) => !r.ok);
      const success = (mode === 'work_report' ? '工作汇报版已生成' : kind === 'daily' ? '个人日报已生成' : kind === 'weekly' ? '个人周总结已生成' : '个人月度复盘已生成') +
        ('feishuSyncWarning' in result && result.feishuSyncWarning ? '，飞书同步失败 · ' + result.feishuSyncWarning : '');
      recordReportResult(kind, period, requestSeq, mode, result.modelUsed, result.tokenUsage ?? null, result.generatedAt);
      finish(kind, period, requestSeq, 'completed', success);
      notify(errors.length ? success + '，推送失败 · ' + errors.map((e) => formatSafeError(e.message)).join('，') : success);
      refresh();
      return true;
    } catch (error) {
      if (error instanceof IpcClientError && error.code === 'JOB_ALREADY_RUNNING' &&
        getSnapshot(key).progress?.status === 'running') return false;
      finish(kind, period, requestSeq, 'failed', formatSafeError(error));
      return false;
    }
  }

  async function confirmRequest(mode: GenerationMode, work?: WorkdeskGenerationConsent, personal?: WorkdeskGenerationConsent) {
    const latest = policyAvailable ? await ipc(api.settings.getAll()) : settings;
    const config = latest?.['ai.config'];
    const profile = config?.profiles?.find(item => item.id === config.activeProfileId);
    const provider = profile?.provider ?? config?.activeProvider;
    const target = profile?.name ?? (provider ? providers[provider] : '当前 AI 引擎');
    const model = profile
      ? profile.provider === 'magpie' ? profile.magpie.selectedModel
        : profile.provider === 'cc_switch' ? profile.ccSwitch.model
          : profile.provider === 'cli' ? profile.cli.model : profile.api.model
      : provider === 'magpie' ? config?.magpie.selectedModel
        : provider === 'cc_switch' ? config?.ccSwitch?.model
          : provider === 'cli' ? config?.cli.model : config?.api.model;
    const backupProfile = config?.profiles?.find(p => p.id === config.fallbackProfileId);
    const backupModel = backupProfile ? backupProfile.provider === 'magpie' ? backupProfile.magpie.selectedModel
      : backupProfile.provider === 'cc_switch' ? backupProfile.ccSwitch.model
        : backupProfile.provider === 'cli' ? backupProfile.cli.model : backupProfile.api.model
      : config?.fallback?.mode === 'magpie_model' ? config.fallback.magpieModel
        : config?.fallback?.providerModelOverride;
    const backupName = backupProfile?.name ?? (config?.fallback?.mode === 'magpie_model' ? 'Magpie'
      : config?.fallback?.provider ? providers[config.fallback.provider] : '已配置的备用引擎');
    const count = (c?: WorkdeskGenerationConsent) => (c?.ids.length ?? 0) + Number(!!c?.supplement);
    return new Promise<boolean>((resolve) => {
      confirmResolver.current = resolve;
      setConfirmInfo({
        mode,
        period,
        isRegenerate: label.includes('重新'),
        engineName: target,
        rawModel: model || '',
        fallbackEnabled: Boolean(config?.fallback?.enabled),
        fallbackEngineName: backupName,
        fallbackRawModel: backupModel || '',
        workCount: count(work),
        workHasSupplement: Boolean(work?.supplement),
        personalCount: count(personal),
        personalHasSupplement: Boolean(personal?.supplement)
      });
    });
  }

  async function executePair(work: WorkdeskGenerationConsent, personal?: WorkdeskGenerationConsent) {
    if (policyAvailable && (!personal || personal.audience !== 'personal' || personal.workspaceId !== work.workspaceId ||
        personal.fromDate !== work.fromDate || personal.toDate !== work.toDate)) {
      notify('两版素材范围不一致，请重新确认。');
      return;
    }
    if (!await confirmRequest('both', work, personal)) return;
    closeMaterials();
    if (!reservePair(kind, period)) return;
    try {
      if (!await generate('work_report', work)) {
        notify('工作汇报未生成成功，个人复盘尚未开始；可单独重试。');
        return;
      }
      const [currentVault, currentSettings] = await Promise.all([
        ipc(api.markdown.getVaultStatus()), ipc(api.settings.getAll())
      ]);
      if (!currentVault.exists || currentVault.vaultPath !== vault.vaultPath ||
          (currentSettings['vault.config'].storageMode ?? 'local') !== storageMode) {
        notify('工作汇报已保存；知识库已切换，个人复盘未生成。');
        return;
      }
      continuePair(kind, period);
      if (await generate('personal_review', personal)) {
        notify('个人复盘和工作汇报均已生成');
        onBothComplete?.();
      } else {
        notify('工作汇报已保存，个人复盘生成失败；可单独重试。');
      }
    } catch (error) {
      notify('两版生成未全部完成 · ' + formatSafeError(error));
    } finally {
      releasePair(kind, period);
    }
  }

  async function run(mode: GenerationMode, consent?: WorkdeskGenerationConsent) {
    if (!storageReady || getSnapshot(key).pairPhase || getSnapshot(key).progress?.status === 'running') return;
    if (mode === 'both' && (!allowBoth || !api.workdesk)) return;
    if (!consent && (mode !== 'personal_review' || policyAvailable)) {
      if (!api.workdesk) { notify('素材中心不可用，暂不能生成。'); return; }
      setPairWorkConsent(null);
      setMaterialMode(mode);
      return;
    }
    if (mode === 'both' && consent) {
      if (consent.audience !== 'work') return;
      if (policyAvailable) {
        setPairWorkConsent(consent);
        setMaterialMode('personal_review');
        return;
      }
      return executePair(consent);
    }
    if (mode === 'both') return;
    if (mode === 'personal_review' && pairWorkConsent && consent) return executePair(pairWorkConsent, consent);
    if (consent && consent.audience !== (mode === 'work_report' ? 'work' : 'personal')) {
      notify('素材授权范围与生成版本不一致。');
      return;
    }
    if (mode === 'work_report' && !consent) return;
    if (consent && !await confirmRequest(mode, mode === 'work_report' ? consent : undefined,
      mode === 'personal_review' ? consent : undefined)) return;
    closeMaterials();
    await generate(mode, consent);
  }

  const ai = state?.ai;
  return (
    <>
      <div className="generate-split">
        <Action className="primary" disabled={!storageReady || busy || !!materialMode} run={() => run(reportMode)}>
          <Sparkles />{label}
        </Action>
        {allowBoth && <ToolbarMenu compact label="更多生成方式">
          <Action disabled={!storageReady || busy || !!materialMode || !api.workdesk} run={() => run('both')}>
            <Sparkles />一键生成两版
          </Action>
        </ToolbarMenu>}
      </div>
      {pairPhase && <small role="status">{pairPhase === 'work' ? '1/2 · 生成工作汇报' : '2/2 · 生成个人复盘'}</small>}
      {materialMode && <WorkdeskMaterialsDialog
        key={materialMode + (pairWorkConsent ? ':pair' : '')}
        initialAudience={materialMode === 'personal_review' ? 'personal' : 'work'}
        generationLabel={materialMode === 'both' ? (policyAvailable ? '确认工作素材，下一步个人素材' : '确认素材并生成两版')
          : pairWorkConsent ? '确认个人素材并生成两版' : undefined}
        day={kind === 'weekly' ? weekStart(period) : kind === 'monthly' ? period + '-01' : kind === 'yearly' || kind === 'quarterly' ? period.slice(0,4) + '-01-01' : period}
        scope={kind === 'weekly' ? 'week' : kind === 'monthly' ? 'month' : kind === 'yearly' || kind === 'quarterly' ? 'year' : 'day'}
        fixedQuarter={kind === 'quarterly' ? period.slice(-1) : undefined}
        close={closeMaterials}
        onGenerate={consent => run(materialMode, consent)} />}
      <AiGenerateConfirmDialog
        info={confirmInfo}
        onConfirm={() => resolveConfirm(true)}
        onCancel={() => resolveConfirm(false)}
        onBackToMaterials={materialMode ? () => resolveConfirm(false) : undefined}
      />
      {hidden && running && <button type="button" onClick={() => show(kind, period)}>查看进度</button>}
      {state && !hidden && (
        <div className="pipeline-panel" data-status={state.status}>
          <div className="row">
            <ProgressRing progress={state.progress} status={state.status} />
            <strong role="status">
              {kind === 'daily' ? '日报' : kind === 'weekly' ? '周报' : kind === 'yearly' ? '年报' : kind === 'quarterly' ? '季报' : '月报'} · {statuses[state.status]} {state.progress}%
            </strong>
            {collapsed && state.status === 'running' && (() => {
              const activeStep = state.steps.find(step => step.status === 'running');
              return activeStep ? <small className="muted">· {titles[activeStep.stage]}</small> : null;
            })()}
            <span className="grow">总耗时 {elapsed(state, now)}</span>
            {state.status === 'failed' && (
              <Action disabled={!storageReady || busy || !!materialMode || !retryMode} run={() => run(retryMode ?? reportMode)}>
                {retryMode === 'work_report' ? '重试工作汇报' : retryMode === 'personal_review' ? '重试个人复盘' : '重试（请选择版本）'}
              </Action>
            )}
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-label={collapsed ? '展开过程' : '折叠过程'}
              onClick={() => toggleCollapsed(kind, period)}
            >
              {collapsed ? <ChevronDown /> : <ChevronUp />}
            </button>
            <button type="button" aria-label="关闭过程" onClick={() => dismiss(kind, period)}>
              <X />
            </button>
          </div>
          <progress max={100} value={state.progress} aria-label="生成进度" />
          {!!entry.results && <div className="report-token-results" aria-label="最近生成用量">
            {(['personal_review','work_report'] as const).map(mode => {
              const result = entry.results?.[mode];
              if (!result) return null;
              const { usage } = result;
              return <small key={mode}>{mode === 'work_report' ? '工作版' : '个人版'} · {result.model} · {stamp(result.timestamp)}
                {' · 输入 Token '}{usage?.inputTokens ?? '未知'}{' / 输出 '}{usage?.outputTokens ?? '未知'}
                {usage?.totalTokens !== undefined && ' / 合计 ' + usage.totalTokens}
              </small>;
            })}
          </div>}
          {!collapsed &&
            state.steps.map((step) => {
              const Icon = icons[step.status];
              return (
                <div key={step.stage} className="pipeline-step" data-status={step.status}>
                  {step.stage === 'collecting' && step.status === 'running' ? (
                    <RadarScan size={18} active label={stepStatuses[step.status]} />
                  ) : (
                    <Icon
                      aria-label={stepStatuses[step.status]}
                      className={step.status === 'running' ? 'animate-spin' : ''}
                    />
                  )}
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
