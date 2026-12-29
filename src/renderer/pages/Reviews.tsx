import { MILESTONES_PATH, mergeTimelineMilestones } from '@shared/milestones-markdown';
import { parseReadingMarkdown, READING_PATH } from '@shared/reading';
import { parseGoalsMarkdown, GOAL_HORIZON_HEADINGS } from '../lib/goals';
import { computeGoalTaskProgress, computePlanTaskProgress, linkedPlanTasks } from '../lib/goal-task-links';
import { tasks } from '../lib/roadmap';
import { taskStats } from '../lib/overview';
import { growthTab, inPeriod, periodDays, reviewTarget, scoreSummary, weekDates, type ReviewScope } from '../lib/review-periods';
import { isoWeek, weekStart, weekLabel, validWeek } from '@shared/iso-week';
import { YearCalendar, useReviewDays } from '../components/TaskOverview';
import { useWorkReport } from '../components/useWorkReport';
import { workReportLabel } from '../lib/work-report';
import { ReadingLibrary } from '../components/ReadingLibrary';
import { CategoryBreakdownBar, ReviewHeatmap } from '../components/InsightsWidgets';
import { useState, useEffect, useRef } from 'react';
import { Activity, ArrowUpRight, BookOpen, Flag, Calendar, ChevronDown, ChevronLeft, ChevronRight, MessageSquareText, RefreshCw, TrendingUp } from 'lucide-react';
import { DEFAULT_HABITS_CONFIG, isDailyScore } from '@shared/habits';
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
import { FeishuArchive, TableToolbar } from '../components/FeishuPlansBoard';
import { Generate, persistReportMode, readReportMode, ReportModePicker } from '../components/Generate';
import { ManualMilestoneForm } from '../components/ManualMilestoneForm';
import { MarkdownDualEditor, Markdown } from '../components/Markdown';
import { joinVaultPath } from '../lib/editor-state';
import { ReflectionTriggerButton } from '../components/ReflectionModal';
import { ReflectionArchive } from '../components/ReflectionArchive';
import { CollectedEvidenceButton } from '../components/CollectedEvidence';
import { WorkdeskMaterialsButton } from '../components/WorkdeskMaterials';
import { WorkdeskHighlights, dedupeOutcomeHighlights } from '../components/WorkdeskHighlights';
import { WorkdeskOutcomeManagerButton } from '../components/OutcomeManager';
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
  const { day: today, vault, version, refresh, storageMode } = useSpace();
  const [filter, setFilter] = useState<MilestoneFilter>(focusId ? 'all' : 'pending');
  const [adding, setAdding] = useState(false);
  const [fileTick, setFileTick] = useState(0);
  const localArchive = !month && vault.exists && storageMode !== 'feishu';
  const list = useRead(
    () => api.pipeline.listMilestones(month ? { periodKey: month } : { status: 'accepted' }),
    [month, version]
  );
  const mdFile = useRead(
    () =>
      localArchive
        ? api.markdown.readRawFile(MILESTONES_PATH)
        : Promise.resolve({ ok: true as const, data: null }),
    [localArchive, vault.vaultPath, version, fileTick]
  );
  useEffect(() => {
    if (!localArchive) return;
    return api.markdown.onFileChanged((e) => {
      if (e.relativePath.replaceAll('\\', '/') === MILESTONES_PATH) {
        setFileTick((n) => n + 1);
      }
    });
  }, [localArchive]);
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
  const timelineItems = !month ? mergeTimelineMilestones(all, mdFile?.content ?? '') : [];
  return (
    <section className="growth-milestones-card">
      <div className="row milestone-head">
        <h2>
          {month ? `${month} 候选成长里程碑 · ${visible.length}` : `成长时间线 · ${timelineItems.length}`}
        </h2>
        {month ? (
          <div className="row growth-milestone-filters" style={{ gap: 6 }}>
            {(
              [
                ['pending', `待审核 (${counts.pending})`],
                ['accepted', `已采纳 (${counts.accepted})`],
                ['dismissed', `已忽略 (${counts.dismissed})`],
                ['all', `全部 (${counts.all})`]
              ] as const
            ).map(([key, label]) => (
              <button key={key} data-filter={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {label}
              </button>
            ))}
          </div>
        ) : (
          localArchive && (
            <button
              type="button"
              className={adding ? undefined : 'primary'}
              onClick={() => setAdding((v) => !v)}
            >
              {adding ? '收起表单' : '＋ 记录成长里程碑'}
            </button>
          )
        )}
      </div>
      {!month && localArchive && adding && (
        <ManualMilestoneForm
          defaultDate={today}
          onCancel={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            setFileTick((n) => n + 1);
            refresh();
          }}
        />
      )}
      {month ? (
        <>
          {!visible.length && (
            <small>
              {filter === 'pending'
                ? '当前月份暂无待审核的候选里程碑，可在复盘总结中生成月报提炼。'
                : '该筛选状态下暂无里程碑记录。'}
            </small>
          )}
          {visible.map((item) => (
            <div className="entry timeline" data-milestone-focus={item.id === focusId} key={item.id} ref={item.id === focusId ? targetRef : undefined}>
              <div className="row">
                <small>{item.periodKey}</small>
                <em>{categories[item.category]}</em>
                <em>{milestoneStatusLabels[item.status]}</em>
                <b>{item.title}</b>
              </div>
              <p>{item.description}</p>
              {item.evidence && <small>{item.evidence}</small>}
              {item.status === 'pending' && (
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
              {item.status === 'dismissed' && (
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
              {item.status === 'accepted' && (
                <small>
                  已归档至 {storageMode === 'feishu' ? '飞书多维表格' : 'Growth/milestones.md'}{item.adoptedAt ? ` · ${stamp(item.adoptedAt)}` : ''}
                </small>
              )}
            </div>
          ))}
        </>
      ) : (
        <>
          {!timelineItems.length && (
            <small>暂无成长里程碑，可点击右上角「＋ 记录成长里程碑」开始记录。</small>
          )}
          {timelineItems.map((item) => {
            const dateText =
              item.adoptedDate && item.periodKey && !item.adoptedDate.startsWith(item.periodKey)
                ? `${item.periodKey} · ${item.adoptedDate}`
                : item.adoptedDate || item.periodKey;
            return (
              <div
                className="entry timeline"
                data-milestone-focus={item.id === focusId}
                key={item.id}
                ref={item.id === focusId ? targetRef : undefined}
              >
                <div className="row">
                  {dateText && <small>{dateText}</small>}
                  <em>{item.categoryLabel}</em>
                  {item.statusLabel && <em>{item.statusLabel}</em>}
                  <b>{item.title}</b>
                </div>
                {item.description && <p className="milestone-desc">{item.description}</p>}
                {item.evidence && <small>{item.evidence}</small>}
              </div>
            );
          })}
        </>
      )}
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

type Target = { focusPeriod?: string; focusSection?: string; focusQuery?: string; focusToken?: number };
type Picker = { scope: ReviewScope; select: (scope: ReviewScope) => void };
function PeriodPicker({ scope, select }: Picker) {
  return <div className="editorial-seg" role="group" aria-label="时间范围">
    {(['day', 'week', 'month', 'year'] as const).map((value, i) =>
      <button key={value} aria-pressed={scope === value} onClick={() => select(value)}>{['日','周','月','年'][i]}</button>)}
  </div>;
}

function Report({ period, scope, select, choose, query, token }: Picker & {
  period: string; choose: (value: string) => void; query?: string; token?: number;
}) {
  const monthly = scope === 'month';
  const { version, vault, storageMode, storageReady, openChat, refresh } = useSpace();
  const cloud = storageMode === 'feishu';
  const hybrid = storageMode === 'hybrid';
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => setHistoryOpen(false), [token]);
  const [selectedMode, setReportMode] = useState<ReportMode>(() => query !== undefined ? 'personal_review' : readReportMode());
  useEffect(() => { if (query !== undefined) setReportMode('personal_review'); }, [query, token]);
  const reportMode = cloud ? 'personal_review' : selectedMode;
  const [compare, setCompare] = useState(false);
  useEffect(() => setCompare(false), [token, cloud]);
  const work = !compare && reportMode === 'work_report';
  function updateReportMode(next: ReportMode) {
    setCompare(false);
    setReportMode(next);
    persistReportMode(next);
  }
  const stepperRef = useRef<HTMLDivElement>(null);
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
        if (normalized.startsWith('Daily/') || normalized.startsWith('Weekly/') || normalized.startsWith('Monthly/')) {
          refreshFiles((v) => v + 1);
        }
      }),
    []
  );
  const handleOpenChat = () =>
    openChat({
      scene: kind,
      key: period,
      title: period + (monthly ? ' · 月报' : ' · 日报')
    });
  return (
    <>
      <div className="review-header review-top-bar">
        <div className="review-header-left">
          <h1>复盘总结</h1>
          <PeriodPicker scope={scope} select={select} />
        </div>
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
      </div>

      <div className="review-control-card" data-mode={work ? 'work_report' : 'personal_review'}>
        <div className="review-control-primary">
          <ReportModePicker mode={reportMode} select={updateReportMode} disabled={cloud} compare={compare} onCompare={cloud ? undefined : () => setCompare(true)} />
          <div className="review-control-generate">
            <Generate
              kind={kind}
              period={period}
              reportMode={reportMode}
              allowBoth={!cloud && vault.exists}
              onBothComplete={() => setCompare(true)}
              label={reportMode === 'work_report' ? workReportLabel(report) : hasCurrentDoc ? '重新生成个人复盘' : '生成个人复盘'}
            />
          </div>
        </div>
        <div className="review-control-secondary">
          <div className="review-control-sources">
            <WorkdeskMaterialsButton day={monthly ? period + '-01' : period} scope={scope} mode={reportMode} />
            {!monthly && (
              <Action
                run={async () => {
                  const r = await ipc(api.collectors.runAll(period));
                  const total = r.reduce((sum, i) => sum + i.items.length, 0);
                  const failed = r.filter((i) => i.status === 'failed').length;
                  refresh();
                  notify(
                    failed
                      ? `已采集 ${period} 数据 ${total} 条（${failed} 个数据源失败）`
                      : `已采集 ${period} 数据，共 ${total} 条`
                  );
                }}
              >
                <RefreshCw />
                重新采集
              </Action>
            )}
            {!monthly && !work && <CollectedEvidenceButton day={period} />}
          </div>
          {!work && (
            <div className="review-control-assist">
              {!cloud && vault.exists && (
                <ReflectionTriggerButton kind={kind} period={period} fileVersion={fileVersion} />
              )}
              <button
                type="button"
                className="review-chat-btn"
                disabled={!storageReady}
                onClick={handleOpenChat}
              >
                <MessageSquareText />
                AI 复盘对话
              </button>
            </div>
          )}
        </div>
      </div>
      {!storageReady ? (
        <small>连接知识库后可编辑。</small>
      ) : (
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
          {cloud ? <FeishuDocEditor key={period} period={period} kind={kind} focusQuery={query} /> :
          <div className="stack">
          {hybrid && <div className="row"><small>个人复盘同步飞书 AI 区 · 工作汇报仅保存在本地</small><CloudLink url={links?.find(x => x.periodKey === period)?.documentUrl} /></div>}
          <MarkdownDualEditor
            key={period}
            kind={kind}
            period={period}
            workReport={report}
            activeReportMode={reportMode}
            meta={record ? record.modelUsed + ' · ' + stamp(record.generatedAt) : ''}
            focusQuery={query}
            focusToken={token}
            compareReports={compare && !cloud}
            compactReportTools
          />
          </div>}
        </div>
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

function useLocalText(path: string) {
  const { vault, storageMode, version } = useSpace();
  const available = vault.exists && (storageMode !== 'feishu' || path === READING_PATH);
  const [fileTick, setFileTick] = useState(0);
  useEffect(() => {
    if (!available) return;
    return api.markdown.onFileChanged(event => {
      if (event.relativePath.replaceAll('\\', '/') === path) setFileTick(n => n + 1);
    });
  }, [path, available, vault.vaultPath]);
  const key = JSON.stringify([storageMode, vault.vaultPath, path]);
  const file = useRead(async () => ({
    ok: true as const,
    data: { key, content: available ? (await ipc(api.markdown.readRawFile(path)))?.content ?? '' : '' }
  }), [key, available, version, fileTick]);
  return available && file?.key === key ? file.content : undefined;
}

function WeekReview({ day, select, choose, fromArchive }: Picker & { day: string; fromArchive: boolean; choose: (date: string) => void }) {
  const { day: today, settings, openDaily, vault, storageMode, openChat, version, storageReady } = useSpace();
  const week = isoWeek(day);
  const [selectedMode, setReportMode] = useState<ReportMode>(() => fromArchive ? 'personal_review' : readReportMode());
  const reportMode = storageMode === 'feishu' ? 'personal_review' : selectedMode;
  const [compare, setCompare] = useState(false);
  const available = vault.exists && storageMode !== 'feishu' && storageReady;
  const [revision, bump] = useState(0);
  useEffect(() => api.markdown.onFileChanged(event => {
    if (event.relativePath.replaceAll('\\', '/').startsWith('Weekly/')) bump(v => v + 1);
  }), []);
  const report = useWorkReport('weekly', week, revision);
  const files = useRead(() => available ? api.markdown.listFiles('weekly')
    : Promise.resolve({ ok: true as const, data: [] }), [available, version, revision]);
  const weeks = new Set([isoWeek(today), ...(files ?? []).map(f => f.periodKey)]);
  for (let offset = -26; offset <= 26; offset++) weeks.add(isoWeek(weekStart(week, offset)));
  const dates = weekDates(day);
  const reviews = new Set(useReviewDays());
  const scores = settings['habits.config']?.scores ?? {};
  const stats = scoreSummary(scores, day, 'week');
  const usage = useRead(() => api.appTracker.getWeeklyStats(week), [week, version]);
  const roadmap = useLocalText('Plans/roadmap.md');
  const { due, completed } = taskStats(tasks(roadmap ?? ''), day, 'week');
  return <>
    <div className="review-header review-toolbar">
      <div className="review-header-left">
        <h1>复盘总结</h1>
        <PeriodPicker scope="week" select={select} />
        <ReportModePicker mode={reportMode} disabled={!available} compare={compare}
          onCompare={available ? () => setCompare(true) : undefined}
          select={next => { setCompare(false); setReportMode(next); persistReportMode(next); }} />
        <div className="date-stepper weekly-stepper">
          <button className="date-stepper-nav" aria-label="上周" onClick={() => choose(weekStart(week, -1))}><ChevronLeft /></button>
          <select className="date-stepper-trigger" aria-label="选择周次" value={week}
            onChange={event => choose(weekStart(event.target.value))}>
            {[...weeks].filter(validWeek).sort().reverse().map(key =>
              <option key={key} value={key}>{weekLabel(key)}</option>)}
          </select>
          <button className="date-stepper-nav" aria-label="下周" onClick={() => choose(weekStart(week, 1))}><ChevronRight /></button>
        </div>
        {isoWeek(today) !== week && <button onClick={() => choose(today)}>本周</button>}
      </div>
      <div className="review-header-right">
        <WorkdeskMaterialsButton day={day} scope="week" mode={reportMode} />
        {available && <>
          {(compare || reportMode === 'personal_review') && <ReflectionTriggerButton kind="weekly" period={week} fileVersion={revision} />}
          {(compare || reportMode === 'personal_review') && <button className="review-chat-btn"
            onClick={() => openChat({ scene: 'weekly', key: week, title: weekLabel(week) + ' · 周总结' })}>
            <MessageSquareText />AI 复盘对话
          </button>}
          <Generate kind="weekly" period={week} reportMode={reportMode} allowBoth onBothComplete={() => setCompare(true)}
            label={reportMode === 'work_report' ? workReportLabel(report) : '生成本周总结'} />
        </>}
      </div>
    </div>
    <div className="insights-two-col weekly-insights">
      <section className="insight-card">
        <div className="insight-card-head"><b>日报覆盖 {dates.filter(date => reviews.has(date)).length}/7 天</b>
          <small>状态均分 {stats.average} · 已评 {stats.count} 天</small></div>
        <div className="week-coverage">
          {dates.map((date, i) => {
            const score = scores[date];
            const covered = reviews.has(date);
            const label = date + (covered ? ' · 已复盘' : ' · 未生成') + (isDailyScore(date, score) ? ' · 状态 ' + score + ' 分' : '');
            return <button key={date} title={label} aria-label={label}
              data-level={!covered ? 0 : !isDailyScore(date, score) ? 1 : score >= 8 ? 3 : score >= 5 ? 2 : 1}
              onClick={() => openDaily?.(date)}>
              <span>周{'一二三四五六日'[i]}</span><b>{date.slice(8)}</b>
            </button>;
          })}
        </div>
        <small>绿色越深表示已复盘日的状态分越高 · {roadmap === undefined ? '暂无待办数据' :
          `本周截止 ${due.length} 项，已完成 ${completed} 项`}</small>
      </section>
      {usage?.apps.some(app => app.totalDurationSec > 0)
        ? <CategoryBreakdownBar stats={usage} title="本周专注分布" />
        : <section className="insight-card"><b>本周专注分布</b>
            <small>本周暂无应用活跃时长记录。</small></section>}
    </div>
    {available ? <MarkdownDualEditor kind="weekly" period={week} workReport={report}
      activeReportMode={reportMode} compareReports={compare} compactReportTools /> :
      <small>连接本地或混合知识库后可生成并编辑 Weekly/{week}.md 周总结。</small>}
  </>;
}

function PeriodWorkReport({ year }: {year: string}) {
  const { vault, storageMode, storageReady } = useSpace();
  const [quarter, setQuarter] = useState('');
  const kind = quarter ? 'quarterly' as const : 'yearly' as const;
  const period = quarter ? year + '-Q' + quarter : year;
  const report = useWorkReport(kind, period);
  const available = vault.exists && storageMode !== 'feishu' && storageReady;
  return <section className="stack annual-work-report">
    <div className="row"><div className="grow"><h2>{quarter ? year+' 年第 '+quarter+' 季度' : year+' 年'}工作汇报</h2>
      <small>按所选自然期间归集已授权的原始素材，不叠加或推测历史报告。</small></div>
      <label>周期 <select aria-label="汇报周期" value={quarter} onChange={e=>setQuarter(e.target.value)}>
        <option value="">全年</option>{[1,2,3,4].map(q=><option key={q} value={q}>第 {q} 季度</option>)}
      </select></label>
      {available && <Generate key={period} kind={kind} period={period} reportMode="work_report"
        label={report.content?.trim()?'重新生成'+(quarter?'季报':'年报'):'生成'+(quarter?'季报':'年报')} />}
    </div>
    {!available ? <small>连接本地或混合知识库后可生成年度/季度工作汇报；结果仅保存本地。</small> :
      report.error ? <div className="notice warn">{report.error}</div> :
      report.content === undefined ? <small role="status">正在读取历史报告…</small> :
      report.content.trim() ? <><div className="row"><small className="grow">{report.path}</small>
        <Action run={async()=>{await navigator.clipboard.writeText(report.content!);notify('已复制工作汇报')}}>复制</Action>
        <Action run={()=>ipc(api.system.openPath(joinVaultPath(vault.vaultPath,report.path)))}>系统打开</Action>
      </div><div className="editorial-prose"><Markdown text={report.content}/></div></> :
      <div className="editorial-empty"><b>还没有生成该周期的工作汇报</b><small>选择上方生成入口，确认可发送的素材后生成。</small></div>
    }
  </section>;
}

function YearReview({ day }: { day: string }) {
  const { settings, openMonthly, day: today, openGoals } = useSpace();
  const reviews = useReviewDays();
  const year = day.slice(0,4);
  const text = useLocalText('Plans/goals.md');
  const roadmap = useLocalText('Plans/roadmap.md');
  const roadmapTasks = tasks(roadmap ?? '');
  const goals = parseGoalsMarkdown(text ?? '').filter(g => g.horizon === 'long_term' &&
    (g.targetDate ? g.targetDate.startsWith(year + '-') : year === today.slice(0,4)));
  const done = goals.filter(g => g.status === 'completed').length;
  return <>
    <PeriodWorkReport key={year} year={year} />
    <YearCalendar day={year === today.slice(0,4) ? today : day} currentYear={year === today.slice(0,4)} reviews={reviews} />
    <section>
      <h2>{year} 年月度复盘</h2>
      <div className="review-months">
        {Array.from({length: 12}, (_,i) => {
          const month = year + '-' + String(i+1).padStart(2,'0');
          const coverage = reviews.filter(date => date.startsWith(month + '-')).length;
          const stats = scoreSummary(settings['habits.config']?.scores, month + '-01', 'month');
          return <button key={month} onClick={() => openMonthly?.(month)}>
            <b>{i+1} 月</b>
            <span>复盘 {coverage} 天</span>
            <small>状态均分 {stats.average}</small>
          </button>;
        })}
      </div>
    </section>
    <section>
      <h2>长期目标 · 完成 {done}/{goals.length} 项{goals.length ? ' · ' + Math.round(100*done/goals.length) + '%' : ''}</h2>
      <small>按目标截止年份统计，未设日期的长期目标归入当前年。</small>
      {goals.map(goal => <button key={goal.id} className="review-link" onClick={() => openGoals?.(goal.id)}>
        <span>{goal.title}</span><b>{computeGoalTaskProgress(goal, roadmapTasks, goals).percent === undefined ? '尚未拆解' : computeGoalTaskProgress(goal, roadmapTasks, goals).percent + '%'}</b>
      </button>)}
    </section>
  </>;
}

export function Daily({ focusPeriod, focusQuery, focusToken }: Target) {
  const { day: today, vault, storageMode } = useSpace();
  const initial = reviewTarget(focusPeriod,today);
  const [scope, setScope] = useState<ReviewScope>(initial.scope);
  const [day, setDay] = useState(initial.day);
  const [focus, setFocus] = useState({ query: focusQuery, token: focusToken });
  const handled = useRef(focusToken);
  useEffect(() => {
    if (focusToken === undefined || focusToken === handled.current) return;
    handled.current = focusToken;
    const next = reviewTarget(focusPeriod,today);
    const samePeriod = next.scope === scope && (scope === 'month'
      ? next.day.slice(0, 7) === day.slice(0, 7) : next.day === day);
    if (!samePeriod && !canLeave()) return;
    setScope(next.scope);
    setDay(next.day);
    setFocus({ query: focusQuery, token: focusToken });
  }, [focusToken, focusPeriod, focusQuery, scope, day, today]);
  function select(next: ReviewScope) {
    if (scope === next || !canLeave()) return;
    setFocus({ query: undefined, token: undefined });
    setScope(next);
  }
  function choose(value: string) {
    if (!value || !/^[1-9]\d{3}-/.test(value) || value === (scope === 'month' ? day.slice(0,7) : day) || !canLeave()) return;
    setDay(reviewTarget(value,today).day);
    setFocus({ query: undefined, token: undefined });
  }
  if (scope === 'day' || scope === 'month') {
    const period = scope === 'month' ? day.slice(0,7) : day;
    return <Report key={period} period={period} scope={scope} select={select} choose={choose} {...focus} />;
  }
  if (scope === 'week') return <WeekReview key={JSON.stringify([isoWeek(day), vault.vaultPath, storageMode])}
    scope={scope} day={day} select={select} choose={choose}
    fromArchive={focus.token !== undefined && focusPeriod === isoWeek(day)} />;
  return <>
    <div className="review-header">
      <div className="review-header-left"><h1>复盘总结</h1><PeriodPicker scope={scope} select={select} /></div>
      <div className="review-header-right">
        <button onClick={() => choose((Number(day.slice(0, 4)) - 1) + '-01-01')}>上年</button>
        <button onClick={() => choose(today)}>今年</button>
        <button onClick={() => choose((Number(day.slice(0, 4)) + 1) + '-01-01')}>下年</button>
        <WorkdeskMaterialsButton day={day} scope="year" />
      </div>
    </div>
    <YearReview day={day} />
  </>;
}

function GrowthStats({
  day,
  scope,
  onJump
}: {
  day: string;
  scope: ReviewScope;
  onJump: (target: 'reflections' | 'timeline' | 'reading' | 'review' | 'audit') => void;
}) {
  const { settings, version, vault, storageMode } = useSpace();
  const scoresMap = settings['habits.config']?.scores ?? {};
  const stats = scoreSummary(scoresMap, day, scope);
  const connected = storageMode === 'feishu' ? vault.feishuReady : vault.exists;
  const covered = useReviewDays().filter(date => inPeriod(date, day, scope)).length;
  const total = periodDays(day, scope);
  const coveragePct = connected ? Math.round(covered * 100 / total) : 0;
  const month = day.slice(0, 7);
  const milestones = useRead(() => api.pipeline.listMilestones(), [version]);
  const pendingMilestones = milestones?.filter(m => m.status === 'pending' && m.periodKey === month).length ?? 0;
  const pendingOutcomesRaw = useRead(
    () => api.workdesk
      ? api.workdesk.listOutcomes({ reviewState: 'pending', limit: 100 })
      : Promise.resolve({ ok: true as const, data: [] }),
    [version, vault.vaultPath]
  );
  const pendingHighlights = dedupeOutcomeHighlights(pendingOutcomesRaw ?? []).filter(item =>
    item.highlight && (!item.occurredAt || item.occurredAt.slice(0, 7) === month)
  ).length;
  const milestonesMd = useLocalText(MILESTONES_PATH);
  const reading = useLocalText(READING_PATH);
  const allArticles = parseReadingMarkdown(reading ?? '');
  const articles = allArticles.filter(item => inPeriod(item.date, day, scope));
  const adopted = mergeTimelineMilestones(milestones?.filter(m => m.status === 'accepted') ?? [], milestonesMd ?? '').filter(item => {
    const targetDate = item.adoptedDate || (item.periodKey ? `${item.periodKey}-01` : '');
    return targetDate ? inPeriod(targetDate, day, scope) : false;
  });

  const trendPoints = Object.entries(scoresMap)
    .filter(([d, v]) => inPeriod(d, day, scope) && isDailyScore(d, v))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([d, v]) => ({ date: d, score: v as number }));

  const chartW = 360;
  const chartH = 88;
  const padX = 14;
  const padY = 12;
  const coords = trendPoints.map((pt, idx) => {
    const x = trendPoints.length === 1
      ? chartW / 2
      : padX + (idx / (trendPoints.length - 1)) * (chartW - padX * 2);
    const clamped = Math.max(0, Math.min(10, pt.score));
    const y = padY + (1 - clamped / 10) * (chartH - padY * 2);
    return { ...pt, x, y };
  });
  const linePath = coords.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath = coords.length >= 2
    ? `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${chartH - 2} L${coords[0].x.toFixed(1)},${chartH - 2} Z`
    : '';
  const scopeTitle = { day: '今日', week: '本周', month: '本月', year: '今年' }[scope];

  return <>
    <div className="metrics growth-metrics">
      <section data-morandi="sage" className="growth-metric-clickable" role="button" tabIndex={0}
        onClick={() => onJump('reflections')}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onJump('reflections'); } }}>
        <span className="row"><span className="growth-metric-icon"><Activity /></span>状态均分<ArrowUpRight className="growth-metric-arrow" /></span>
        <strong>{stats.average}</strong><small>有效天数 {stats.count} 天</small>
      </section>
      <section data-morandi="lavender" className="growth-metric-clickable" role="button" tabIndex={0}
        onClick={() => onJump('timeline')}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onJump('timeline'); } }}>
        <span className="row"><span className="growth-metric-icon"><Flag /></span>采纳里程碑<ArrowUpRight className="growth-metric-arrow" /></span>
        <strong>{milestones ? adopted.length : '—'}</strong><small>所选月待审核 {milestones ? pendingMilestones : '—'} 项</small>
      </section>
      <section data-morandi="blue" className="growth-metric-clickable" role="button" tabIndex={0}
        onClick={() => onJump('reading')}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onJump('reading'); } }}>
        <span className="row"><span className="growth-metric-icon"><BookOpen /></span>好文精读<ArrowUpRight className="growth-metric-arrow" /></span>
        <strong>{reading === undefined ? '—' : articles.length}</strong>
        <small>累计收藏 {reading === undefined ? '—' : allArticles.length} 篇</small>
      </section>
      <section data-morandi="sand" className="growth-metric-clickable" role="button" tabIndex={0}
        onClick={() => onJump('review')}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onJump('review'); } }}>
        <span className="row"><span className="growth-metric-icon"><Calendar /></span>复盘覆盖<ArrowUpRight className="growth-metric-arrow" /></span>
        <strong>{connected ? coveragePct + '%' : '—'}</strong>
        <small>本周期覆盖 {connected ? covered : '—'}/{total} 天</small>
      </section>
    </div>

    <div className="growth-overview-grid">
      <section className="growth-trend-card">
        <div className="row">
          <span className="growth-overview-title"><TrendingUp />{scopeTitle}成长趋势</span>
          <small className="grow" style={{ textAlign: 'right' }}>
            {coords.length >= 2
              ? `近 ${coords.length} 天状态走势 · 均分 ${stats.average}`
              : `${scopeTitle}摘要 · 覆盖 ${connected ? covered : '—'}/${total} 天`}
          </small>
        </div>
        {coords.length >= 2 ? (
          <div className="growth-trend-chart">
            <svg viewBox={`0 0 ${chartW} ${chartH}`} preserveAspectRatio="none" aria-label="状态变化折线图">
              <defs>
                <linearGradient id="morandiTrendFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--morandi-sage-ink)" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="var(--morandi-sage-ink)" stopOpacity="0.01" />
                </linearGradient>
              </defs>
              <line x1={padX} y1={chartH / 2} x2={chartW - padX} y2={chartH / 2} stroke="var(--morandi-sage-border)" strokeDasharray="3 4" />
              <path d={areaPath} fill="url(#morandiTrendFill)" />
              <path d={linePath} fill="none" stroke="var(--morandi-sage-ink)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              {coords.map(pt => (
                <circle key={pt.date} cx={pt.x} cy={pt.y} r="3.2" fill="var(--surface)" stroke="var(--morandi-sage-ink)" strokeWidth="2">
                  <title>{`${pt.date}：${pt.score} 分`}</title>
                </circle>
              ))}
            </svg>
            <div className="growth-trend-axis">
              <span>{coords[0].date.slice(5)}</span>
              <span>最高 {Math.max(...trendPoints.map(p => p.score)).toFixed(1)} · 最低 {Math.min(...trendPoints.map(p => p.score)).toFixed(1)}</span>
              <span>{coords[coords.length - 1].date.slice(5)}</span>
            </div>
          </div>
        ) : (
          <div className="growth-trend-summary">
            <div className="growth-trend-bar-row">
              <span>复盘覆盖率</span>
              <div className="growth-trend-bar"><i style={{ width: `${Math.min(100, coveragePct)}%` }} /></div>
              <b>{connected ? `${coveragePct}%` : '—'}</b>
            </div>
            <div className="growth-trend-pills">
              <span>状态记录 <b>{stats.count}</b> 天</span>
              <span>已采纳里程碑 <b>{milestones ? adopted.length : '—'}</b> 项</span>
              <span>好文精读 <b>{reading === undefined ? '—' : articles.length}</b> 篇</span>
            </div>
          </div>
        )}
      </section>

      <section className="growth-audit-card">
        <div className="row">
          <span className="growth-overview-title"><Flag />{month} 待审核</span>
          <button type="button" className="growth-audit-link" onClick={() => onJump('audit')}>
            去审核 <ArrowUpRight />
          </button>
        </div>
        <div className="growth-audit-rows">
          <button type="button" className="growth-audit-row" data-tone="sand" onClick={() => onJump('audit')}>
            <span>待审核工作亮点</span>
            <b>{pendingHighlights}</b>
          </button>
          <button type="button" className="growth-audit-row" data-tone="lavender" onClick={() => onJump('audit')}>
            <span>候选成长里程碑</span>
            <b>{milestones ? pendingMilestones : '—'}</b>
          </button>
        </div>
        <div className="growth-audit-actions">
          {api.workdesk && <WorkdeskOutcomeManagerButton />}
        </div>
      </section>
    </div>
  </>;
}

/** Read-only growth view; ordinary unlinked tasks are deliberately never listed here. */
function GoalProgressView() {
  const { vault, storageMode, openGoals } = useSpace();
  const goalText = useLocalText('Plans/goals.md');
  const roadmapText = useLocalText('Plans/roadmap.md');
  if (!vault.exists || storageMode === 'feishu') return <section className="stack">
    <h2>目标进展</h2><small>连接本地或混合知识库后可查看目标和关联计划的进度。</small>
  </section>;
  if (goalText === undefined || roadmapText === undefined) return <section><small role="status">正在读取目标进展…</small></section>;
  const goals = parseGoalsMarkdown(goalText);
  const roadmapTasks = tasks(roadmapText);
  const completed = goals.filter(goal => goal.status === 'completed').length;
  return <section className="goal-progress-view stack">
    <div className="row"><h2 className="grow">目标进展</h2><small>人工确认达成 {completed}/{goals.length} 个目标</small>
      <button type="button" onClick={() => openGoals?.()}>管理目标与计划</button>
    </div>
    <small>实时进度来自关联待办的完成状态；日期筛选不会篡改长期目标的当前进度。普通待办不计入成长进度。</small>
    {!goals.length && <p>还没有成长目标。先在「目标与计划」中制定一个目标，再拆分阶段计划。</p>}
    {goals.map(goal => {
      const progress = computeGoalTaskProgress(goal, roadmapTasks, goals);
      return <article key={goal.id} className="goal-progress-card">
        <div className="row"><small>{GOAL_HORIZON_HEADINGS[goal.horizon]}{goal.targetDate ? ' · 截止 ' + goal.targetDate : ''}</small>
          <strong className="grow">{goal.title}</strong><b>{progress.percent === undefined ? '尚未拆解' : progress.percent + '%'}</b>
          <button type="button" onClick={() => openGoals?.(goal.id)}>查看目标</button>
        </div>
        {progress.percent !== undefined && <progress max={100} value={progress.percent} aria-label={goal.title + ' 进度'} />}
        <small>{goal.plans?.length ?? 0} 个计划 · {progress.total} 个有效待办 · 已完成 {progress.completed} 个{goal.status==='completed'?' · 已人工确认达成':''}</small>
        {(goal.plans ?? []).map(plan => {
          const linked = linkedPlanTasks(plan, roadmapTasks);
          const ratio = computePlanTaskProgress(plan, roadmapTasks, goals);
          return <div key={plan.id} className="goal-progress-plan">
            <div className="row"><b className="grow">{plan.title}</b><small>{ratio.total
              ? ratio.completed + '/' + ratio.total + ' 项已完成'
              : '暂无有效关联待办'}{plan.eventIds?.length ? ' · '+plan.eventIds.length+' 场关联会议（不计进度）' : ''}</small><b>{ratio.percent === undefined ? '尚未拆解' : ratio.percent + '%'}</b></div>
            {ratio.percent !== undefined && <progress max={100} value={ratio.percent} aria-label={plan.title + ' 进度'} />}
            {ratio.missing > 0 && <small>{ratio.missing} 条不可用待办不计入分母。</small>}
            {!!linked.filter(task => task.done).length && <ul className="goal-progress-results">
              {linked.filter(task => task.done).map(task => <li key={task.planId}>{task.displayName}</li>)}
            </ul>}
          </div>;
        })}
        {goal.steps.length > 0 && <div className="goal-progress-plan"><small>原有阶段步骤 · {goal.steps.filter(step => step.done).length}/{goal.steps.length} 已完成</small>
          <ul className="goal-progress-results">{goal.steps.filter(step => step.done).map((step, index) => <li key={index}>{step.text}</li>)}</ul>
        </div>}
      </article>;
    })}
  </section>;
}

export function Monthly({ focusPeriod, focusSection, focusQuery, focusToken }: Target) {
  const { day: today, vault, storageMode, openMonthly } = useSpace();
  const [scope, select] = useState<ReviewScope>('month');
  const [day, setDay] = useState(reviewTarget(focusPeriod,today).day);
  const [tab, setTab] = useState(() => (focusSection ? growthTab(focusSection) : 1));
  const [focus, setFocus] = useState<Target>({ focusSection, focusQuery, focusToken });
  const handled = useRef(focusToken);
  useEffect(() => {
    if (focusToken === undefined || handled.current === focusToken) return;
    handled.current = focusToken;
    const next = growthTab(focusSection);
    if (next !== tab && !canLeave()) return;
    setTab(next);
    select('month');
    setDay(reviewTarget(focusPeriod,today).day);
    setFocus({ focusSection, focusQuery, focusToken });
  }, [focusPeriod,focusSection,focusToken,focusQuery,today,tab]);
  const month = day.slice(0,7);
  const cloud = storageMode === 'feishu';
  const milestoneId = focus.focusSection?.startsWith('milestone:') ? focus.focusSection.slice(10) : undefined;
  const readingId = focus.focusSection?.startsWith('reading:') ? focus.focusSection.slice(8) : undefined;
  return <>
    <div className="review-header">
      <div className="review-header-left">
        <h1>成长档案</h1>
        <PeriodPicker scope={scope} select={select} />
      </div>
      <div className="review-header-right">
        <input type={scope === 'month' ? 'month' : 'date'} aria-label="统计日期"
          value={scope === 'month' ? month : day}
          onChange={event => { if (event.target.value) setDay(reviewTarget(event.target.value,today).day); }} />
        <button onClick={() => openMonthly?.(month, "")}>查看个人月报</button>
      </div>
    </div>
    <GrowthStats
      day={day}
      scope={scope}
      onJump={target => {
        if (target === 'review') {
          openMonthly?.(month, '');
          return;
        }
        const next = target === 'audit' ? 0 : target === 'timeline' ? 1 : target === 'reading' ? 3 : 4;
        if (next !== tab && canLeave()) {
          setTab(next);
          setFocus({});
        }
      }}
    />
    <Tabs items={['里程碑审核', '已采纳时间线', '目标进展', '好文精读', '个人反思与感悟']} index={tab}
      set={next => { if (next !== tab && canLeave()) { setTab(next); setFocus({}); } }} />
    <div className="growth-context" data-morandi={(['lavender', 'lavender', 'sage', 'blue', 'sand'] as const)[tab]}>
      <b>{[month + ' · 按月审核','全部时间','当前目标进度','全部收藏','所选时段'][tab]}</b>
      <span>{[
        '个人月报会提炼候选里程碑。采纳后进入时间线，忽略则保留原始记录。',
        '查看已采纳的里程碑和工作亮点。使用本地知识库可手动补记重要成果。',
        '查看目标、阶段计划和已完成的关联成果，不重复管理日常待办。',
        '回看从阅读空间收藏的文章、摘要和标签。',
        '这里汇总你在复盘总结中亲手写下的反思。'
      ][tab]}</span>
      {tab === 0 && <button type="button" onClick={() => { if (canLeave()) { setTab(1); setFocus({}); } }}>查看已采纳时间线</button>}
    </div>
    {tab === 0 ? <>
      <WorkdeskHighlights month={month} review />
      <Milestones key={month + ':' + focus.focusToken} month={month} focusId={milestoneId} />
    </> :
      tab === 3 ? (vault.exists ? <ReadingLibrary key={focus.focusToken} focusId={readingId} /> :
        <small>连接本地知识库后可查看好文精读。</small>) :
      tab === 4 ? <ReflectionArchive day={day} scope={scope} /> :
      <>
        {tab === 1 && !cloud && vault.exists && (
          <div className="growth-timeline-editor">
            <MarkdownDualEditor
              key={tab}
              focusQuery={focus.focusQuery}
              focusToken={focus.focusToken}
              kind="milestones"
            />
          </div>
        )}
        {tab === 1 && <><WorkdeskHighlights /><Milestones /></>}
        {tab === 1 && (storageMode === 'hybrid' || cloud) && <TableToolbar archive />}
        {tab === 1 && cloud && <FeishuArchive />}
        {tab === 2 && <GoalProgressView />}
      </>}
  </>;
}
