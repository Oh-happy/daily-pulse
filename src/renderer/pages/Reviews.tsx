import { useWorkReport } from '../components/useWorkReport';
import { workReportLabel } from '../lib/work-report';
import { ReadingLibrary } from '../components/ReadingLibrary';
import { CategoryBreakdownBar, ReviewHeatmap } from '../components/InsightsWidgets';
import { useState, useEffect, useRef } from 'react';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, MessageSquareText } from 'lucide-react';
import { DEFAULT_HABITS_CONFIG } from '@shared/habits';
import type { GrowthMilestoneStatus, ReportMode } from '@shared/types';
import {
  Action,
  api,
  canLeave,
  ipc,
  notify,
  stamp,
  Tabs,
  useRead,
  useSpace
} from '../components/ui';
import { CloudLink, FeishuDocEditor } from '../components/FeishuDocEditor';
import { FeishuPlansBoard, FeishuArchive, TableToolbar } from '../components/FeishuPlansBoard';
import { Generate, readReportMode } from '../components/Generate';
import { MarkdownDualEditor } from '../components/Markdown';
const categories = {
  skill: '技能',
  delivery: '交付',
  breakthrough: '突破',
  habit: '习惯',
  leadership: '领导力'
};
const milestoneStatusLabels: Record<GrowthMilestoneStatus, string> = {
  pending: '待审核',
  accepted: '已采纳',
  dismissed: '已忽略'
};
type MilestoneFilter = 'all' | GrowthMilestoneStatus;
function Milestones({ month, focusId }: { month?: string; focusId?: string }) {
  const { version, refresh, storageMode } = useSpace();
  const [filter, setFilter] = useState<MilestoneFilter>(focusId ? 'all' : 'pending');
  const list = useRead(
    () => api.pipeline.listMilestones(month ? { periodKey: month } : { status: 'accepted' }),
    [month, version]
  );
  const targetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    targetRef.current?.scrollIntoView({ block: 'center' });
  }, [focusId, list]);
  const all = list ?? [];
  const counts = {
    pending: all.filter((m) => m.status === 'pending').length,
    accepted: all.filter((m) => m.status === 'accepted').length,
    dismissed: all.filter((m) => m.status === 'dismissed').length,
    all: all.length
  };
  const visible = month ? (filter === 'all' ? all : all.filter((m) => m.status === filter)) : all;
  return (
    <section>
      <div className="row">
        <h2>
          {month ? '候选成长里程碑' : '成长时间线'} · {visible.length}
        </h2>
        {month && (
          <div className="row" style={{ gap: 6 }}>
            {(
              [
                ['pending', `待审核 (${counts.pending})`],
                ['accepted', `已采纳 (${counts.accepted})`],
                ['dismissed', `已忽略 (${counts.dismissed})`],
                ['all', `全部 (${counts.all})`]
              ] as const
            ).map(([key, label]) => (
              <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {!visible.length && (
        <small>
          {month
            ? filter === 'pending'
              ? '当前月份暂无待审核的候选里程碑，可点击上方生成月度大总结提炼。'
              : '该筛选状态下暂无里程碑记录。'
            : '暂无已采纳的成长里程碑。'}
        </small>
      )}
      {visible.map((item) => (
        <div className="entry timeline" key={item.id} ref={item.id === focusId ? targetRef : undefined}>
          <div className="row">
            <small>{item.periodKey}</small>
            <em>{categories[item.category]}</em>
            <em>{milestoneStatusLabels[item.status]}</em>
            <b>{item.title}</b>
          </div>
          <p>{item.description}</p>
          {item.evidence && <small>{item.evidence}</small>}
          {month && item.status === 'pending' && (
            <div className="row">
              <Action
                className="primary"
                run={async () => {
                  const adopted = await ipc(api.pipeline.adoptMilestone(item.id));
                  refresh();
                  notify(adopted.feishuSyncWarning || '已采纳并写入成长档案');
                }}
              >
                采纳写入成长档案
              </Action>
              <Action
                run={async () => {
                  await ipc(api.pipeline.dismissMilestone(item.id));
                  refresh();
                  notify('已忽略');
                }}
              >
                忽略
              </Action>
            </div>
          )}
          {month && item.status === 'dismissed' && (
            <div className="row">
              <Action
                run={async () => {
                  const adopted = await ipc(api.pipeline.adoptMilestone(item.id));
                  refresh();
                  notify(adopted.feishuSyncWarning || '已重新采纳并写入成长档案');
                }}
              >
                重新采纳
              </Action>
            </div>
          )}
          {month && item.status === 'accepted' && (
            <small>
              已归档至 {storageMode === 'feishu' ? '飞书多维表格' : 'Growth/milestones.md'}{item.adoptedAt ? ` · ${stamp(item.adoptedAt)}` : ''}
            </small>
          )}
        </div>
      ))}
    </section>
  );
}
function shiftPeriod(period: string, monthly: boolean, delta: number): string {
  if (monthly) {
    const [y, m] = period.split('-').map(Number);
    if (!y || !m) return period;
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
  const [y, m, day] = period.split('-').map(Number);
  if (!y || !m || !day) return period;
  const d = new Date(y, m - 1, day + delta);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatPeriodLabel(period: string, monthly: boolean): string {
  if (monthly) {
    const [y, m] = period.split('-').map(Number);
    return y && m ? `${y}年${m}月` : period;
  }
  const [y, m, d] = period.split('-').map(Number);
  if (!y || !m || !d) return period;
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const wd = weekdays[new Date(y, m - 1, d).getDay()] ?? '';
  return `${y}年${m}月${d}日 · ${wd}`;
}

function Review({
  monthly = false,
  focusPeriod,
  focusSection,
  focusQuery,
  focusToken
}: {
  monthly?: boolean;
  focusPeriod?: string;
  focusSection?: string;
  focusQuery?: string;
  focusToken?: number;
}) {
  const { day, version, vault, storageMode, storageReady, openChat } = useSpace();
  const cloud = storageMode === 'feishu';
  const hybrid = storageMode === 'hybrid';
  const [period, change] = useState(focusPeriod ?? (monthly ? day.slice(0, 7) : day)),
    [tab, select] = useState(focusSection === 'roadmap' ? 2 : focusSection === 'archive' ? 1 : 0);
  const [focus, setFocus] = useState<{ query?: string; section?: string; token?: number }>({
    query: focusQuery, section: focusSection, token: focusToken
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedMode, setReportMode] = useState<ReportMode>(readReportMode);
  const reportMode = cloud ? 'personal_review' : selectedMode;
  const work = reportMode === 'work_report';
  function updateReportMode(next: ReportMode) {
    setReportMode(next);
    try {
      localStorage.setItem('dailypulse.reportMode', next);
    } catch {
      // Ignore storage errors
    }
  }
  const stepperRef = useRef<HTMLDivElement>(null);
  const handled = useRef(focusToken);
  useEffect(() => {
    if (focusToken === undefined || handled.current === focusToken) return;
    handled.current = focusToken;
    const nextTab = focusSection === 'roadmap' ? 2 : focusSection === 'archive' ? 1 : 0;
    const nextPeriod = focusPeriod ?? period;
    if ((nextTab !== tab || nextPeriod !== period) && !canLeave()) return;
    change(nextPeriod);
    select(nextTab);
    setFocus({ query: focusQuery, section: focusSection, token: focusToken });
  }, [focusPeriod, focusToken, focusSection, focusQuery, period, tab]);
  useEffect(() => {
    if (!historyOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (stepperRef.current && !stepperRef.current.contains(e.target as Node)) {
        setHistoryOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [historyOpen]);
  const milestoneId = focus.section?.startsWith('milestone:') ? focus.section.slice(10) : undefined;
  const kind = monthly ? 'monthly' : 'daily';
  const [fileVersion, refreshFiles] = useState(0);
  const report = useWorkReport(kind, period, fileVersion);
  const links = useRead(() => hybrid ? api.feishuWorkspace.listDocs(kind) :
    Promise.resolve({ ok: true as const, data: [] }), [version, kind, hybrid]);
  const dailyFiles = useRead<{ periodKey: string }[]>(
    () =>
      cloud ? api.feishuWorkspace.listDocs('daily') : vault.exists
        ? api.markdown.listFiles('daily')
        : Promise.resolve({ ok: true as const, data: [] }),
    [version, vault.exists, fileVersion, cloud]
  );
  const monthlyFiles = useRead<{ periodKey: string }[]>(
    () =>
      monthly && cloud ? api.feishuWorkspace.listDocs('monthly') : monthly && vault.exists
        ? api.markdown.listFiles('monthly')
        : Promise.resolve({ ok: true as const, data: [] }),
    [monthly, version, vault.exists, fileVersion, cloud]
  );
  const records = useRead(() => api.pipeline.listSummaries({ kind, limit: 5000 }), [kind, version]);
  const record = records?.find((r) => r.periodKey === period);
  const historyFiles = monthly ? (monthlyFiles ?? []) : (dailyFiles ?? []);
  const hasCurrentDoc = historyFiles.some((f) => f.periodKey === period) || Boolean(record);
  useEffect(
    () =>
      api.markdown.onFileChanged((e) => {
        const normalized = e.relativePath.replaceAll('\\', '/');
        if (normalized.startsWith('Daily/') || normalized.startsWith('Monthly/')) {
          refreshFiles((v) => v + 1);
        }
      }),
    []
  );
  function choose(value: string) {
    if (value && value !== period && canLeave()) {
      setFocus({});
      change(value);
      setHistoryOpen(false);
    }
  }
  const handleOpenChat = () =>
    openChat({
      scene: kind,
      key: period,
      title: period + (monthly ? ' · 月度成长' : ' · 每日总结')
    });
  return (
    <>
      <div className="review-header">
        <div className="review-header-left">
          <h1>{monthly ? '月度成长' : '每日总结'}</h1>
          {!tab && <span className="pipeline-badge">{work ? '工作汇报版' : '个人复盘版'}</span>}
          {!tab && (
            <div className="date-stepper-wrap" ref={stepperRef}>
              <div className="date-stepper">
                <button
                  type="button"
                  className="date-stepper-nav"
                  aria-label={monthly ? '上个月' : '前一天'}
                  onClick={() => choose(shiftPeriod(period, monthly, -1))}
                >
                  <ChevronLeft />
                </button>
                <button
                  type="button"
                  className="date-stepper-trigger"
                  aria-expanded={historyOpen}
                  onClick={() => setHistoryOpen((v) => !v)}
                >
                  {hasCurrentDoc && <span className="date-stepper-dot" />}
                  <span>{formatPeriodLabel(period, monthly)}</span>
                  <ChevronDown />
                </button>
                <button
                  type="button"
                  className="date-stepper-nav"
                  aria-label={monthly ? '下个月' : '后一天'}
                  onClick={() => choose(shiftPeriod(period, monthly, 1))}
                >
                  <ChevronRight />
                </button>
              </div>
              {historyOpen && (
                <div className="date-popover" role="dialog" aria-label="选择日期与历史记录">
                  <div className="date-popover-picker">
                    <Calendar />
                    <input
                      aria-label="切换周期"
                      type={monthly ? 'month' : 'date'}
                      value={period}
                      onChange={(e) => choose(e.target.value)}
                    />
                  </div>
                  <div className="date-popover-title">
                    {monthly ? '已有月报' : '历史日报'} · {historyFiles.length}
                  </div>
                  <div className="date-popover-list">
                    {!historyFiles.length && <small>暂无历史记录</small>}
                    {historyFiles.slice(0, 60).map((f) => (
                      <button
                        type="button"
                        key={f.periodKey}
                        className="date-popover-item"
                        aria-pressed={period === f.periodKey}
                        onClick={() => choose(f.periodKey)}
                      >
                        <span className="date-stepper-dot" />
                        <span>{f.periodKey}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        {!tab && (
          <div className="review-header-right">
            <div className="editorial-seg report-mode-seg" role="group" aria-label="生成模式">
              <button
                type="button"
                aria-pressed={reportMode === 'personal_review'}
                title="个人复盘：含信息完整度自检、时间分布与上次决策回顾"
                onClick={() => updateReportMode('personal_review')}
              >
                个人复盘
              </button>
              <button
                type="button"
                disabled={cloud}
                aria-pressed={work}
                title={cloud ? '工作汇报版需要本地或混合模式，飞书主文档仅保存个人复盘' : '精炼量化，独立保存到本地工作汇报文件'}
                onClick={() => updateReportMode('work_report')}
              >
                工作汇报
              </button>
            </div>
            <button
              type="button"
              className="review-chat-btn"
              disabled={!storageReady}
              onClick={handleOpenChat}
            >
              <MessageSquareText />
              AI 复盘对话
            </button>
            <Generate
              kind={kind}
              period={period}
              reportMode={reportMode}
              label={work ? workReportLabel(report) : hasCurrentDoc ? '重新生成个人复盘' : monthly ? '生成月度大总结' : '生成今日复盘'}
            />
          </div>
        )}
      </div>
      {monthly && (
        <Tabs
          items={['月度大总结', '成长里程碑档案', '未来计划路线图', '好文精读']}
          index={tab}
          set={(n) => {
            if (n !== tab && canLeave()) { setFocus({}); select(n); }
          }}
        />
      )}
      {tab === 3 ? (vault.exists ? <ReadingLibrary /> : <small>连接本地知识库后可查看好文精读。</small>) :
       !storageReady && tab === 0 ? (
        <small>连接知识库后可编辑。</small>
      ) : tab === 0 ? (
        <div className="stack">
          {monthly && (
            <MonthStats
              key={period}
              month={period}
              reviewDays={(dailyFiles ?? [])
                .map((f) => f.periodKey)
                .filter((d) => d.startsWith(period + '-'))}
            />
          )}
          {cloud ? <FeishuDocEditor key={period} period={period} kind={kind} focusQuery={focus.query} /> :
          <div className="stack">
          {hybrid && <div className="row"><small>{work ? '工作汇报仅保存在本地，不同步飞书' : '本地编辑 · 生成时同步飞书 AI 区'}</small>{!work && <CloudLink url={links?.find(x => x.periodKey === period)?.documentUrl} />}</div>}
          <MarkdownDualEditor
            key={period}
            kind={kind}
            period={period}
            workReport={work ? report : undefined}
            meta={!work && record ? record.modelUsed + ' · ' + stamp(record.generatedAt) : ''}
            focusQuery={milestoneId ? undefined : focus.query}
            focusToken={focus.token}
            onAskAi={storageReady ? handleOpenChat : undefined}
            emptyAction={(label) => (
              <Generate
                kind={kind}
                period={period}
                reportMode={reportMode}
                label={label}
              />
            )}
          />
          </div>}
          {monthly && <Milestones key={period + ':' + focus.token} month={period} focusId={milestoneId} />}
        </div>
      ) : (
        <>
          {tab === 1 && <Milestones />}
          {(hybrid || cloud) && <TableToolbar archive={tab === 1} />}
          {cloud ? (tab === 1 ? <FeishuArchive /> : <FeishuPlansBoard />) :
          vault.exists && <MarkdownDualEditor key={tab} focusQuery={focus.query} focusToken={focus.token} kind={tab === 1 ? 'milestones' : 'roadmap'} />}
        </>
      )}
    </>
  );
}
function MonthStats({ month, reviewDays }: { month: string; reviewDays: string[] }) {
  const { version, settings, openDaily } = useSpace();
  const stats = useRead(() => api.appTracker.getMonthlyStats(month), [month, version]);
  const scores = settings?.['habits.config']?.scores ?? DEFAULT_HABITS_CONFIG.scores;
  return (
    <div className="insights-two-col">
      <ReviewHeatmap onSelectDay={openDaily} month={month} reviewDays={reviewDays} scores={scores} />
      <CategoryBreakdownBar
        stats={stats}
        title={`本月专注分布 · 日报覆盖 ${reviewDays.length} 天`}
      />
    </div>
  );
}
export function Daily({
  focusPeriod,
  focusSection,
  focusQuery,
  focusToken
}: {
  focusPeriod?: string;
  focusSection?: string;
  focusQuery?: string;
  focusToken?: number;
}) {
  return <Review focusPeriod={focusPeriod} focusSection={focusSection} focusQuery={focusQuery} focusToken={focusToken} />;
}
export function Monthly({
  focusPeriod,
  focusSection,
  focusQuery,
  focusToken
}: {
  focusPeriod?: string;
  focusSection?: string;
  focusQuery?: string;
  focusToken?: number;
}) {
  return (
    <Review monthly focusPeriod={focusPeriod} focusSection={focusSection} focusQuery={focusQuery} focusToken={focusToken} />
  );
}
