import { MILESTONES_PATH, mergeTimelineMilestones } from '@shared/milestones-markdown';
import { parseReadingMarkdown, READING_PATH } from '@shared/reading';
import { parseGoalsMarkdown, computeGoalProgress } from '../lib/goals';
import { tasks } from '../lib/roadmap';
import { taskStats } from '../lib/overview';
import { growthTab, inPeriod, reviewTarget, scoreSummary, weekDates, type ReviewScope } from '../lib/review-periods';
import { isoWeek } from '@shared/iso-week';
import { YearCalendar, useReviewDays } from '../components/TaskOverview';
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
import { Generate, persistReportMode, readReportMode, ReportModePicker } from '../components/Generate';
import { ManualMilestoneForm } from '../components/ManualMilestoneForm';
import { MarkdownDualEditor } from '../components/Markdown';
import { ReflectionTriggerButton } from '../components/ReflectionModal';
import { ReflectionArchive } from '../components/ReflectionArchive';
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
    <section>
      <div className="row milestone-head">
        <h2>
          {month ? `${month} 候选成长里程碑 · ${visible.length}` : `成长时间线 · ${timelineItems.length}`}
        </h2>
        {month ? (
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
  const { version, vault, storageMode, storageReady, openChat } = useSpace();
  const cloud = storageMode === 'feishu';
  const hybrid = storageMode === 'hybrid';
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => setHistoryOpen(false), [token]);
  const [selectedMode, setReportMode] = useState<ReportMode>(() => query !== undefined ? 'personal_review' : readReportMode());
  useEffect(() => { if (query !== undefined) setReportMode('personal_review'); }, [query, token]);
  const reportMode = cloud ? 'personal_review' : selectedMode;
  const work = reportMode === 'work_report';
  function updateReportMode(next: ReportMode) {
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
      <div className="review-header">
        <div className="review-header-left">
          <h1>复盘总结</h1>
          <PeriodPicker scope={scope} select={select} />
          <span className="pipeline-badge">{work ? '工作汇报版' : '个人复盘版'}</span>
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
          <div className="review-header-right">
            <ReportModePicker mode={reportMode} select={updateReportMode} disabled={cloud} />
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
            <Generate
              kind={kind}
              period={period}
              reportMode={reportMode}
              label={work ? workReportLabel(report) : hasCurrentDoc ? '重新生成个人复盘' : monthly ? '生成月度大总结' : '生成今日复盘'}
            />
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
  const file = useRead(() => available ? api.markdown.readRawFile(path)
    : Promise.resolve({ ok: true as const, data: null }), [path, available, version, vault.vaultPath]);
  return available ? file?.content ?? '' : undefined;
}

function WeekReview({ day }: { day: string }) {
  const { settings, openDaily, vault, storageMode, openChat } = useSpace();
  const week = isoWeek(day);
  const [selectedMode, setReportMode] = useState<ReportMode>(readReportMode);
  const reportMode = storageMode === 'feishu' ? 'personal_review' : selectedMode;
  const work = reportMode === 'work_report';
  const report = useWorkReport('weekly', week);
  const dates = weekDates(day);
  const reviews = new Set(useReviewDays());
  const scores = settings['habits.config']?.scores;
  const stats = scoreSummary(scores, day, 'week');
  const roadmap = useLocalText('Plans/roadmap.md');
  const { due, completed } = taskStats(tasks(roadmap ?? ''), day, 'week');
  const available = vault.exists && storageMode !== 'feishu';
  return <>
    <section>
    <div className="row">
      <h2>{dates[0]} 至 {dates[6]}</h2>
      <b>已复盘 {dates.filter(date => reviews.has(date)).length}/7 天</b>
      <span>状态均分 {stats.average} · 已评 {stats.count} 天</span>
    </div>
    <small>{roadmap === undefined ? '连接本地知识库后可统计待办' :
      `本周截止 ${due.length} 项 · 已完成 ${completed} 项 · 待办 ${due.length-completed} 项`}</small>
    {dates.map((date, i) => <button key={date} className="review-link" onClick={() => openDaily?.(date)}>
      <span>周{'一二三四五六日'[i]}　{date}</span>
      <small>{reviews.has(date) ? '查看日报' : '未生成'}　→</small>
    </button>)}
  </section>
  {available ? <section>
    <div className="row">
      <h2>{week} 周总结</h2>
      <ReportModePicker mode={reportMode} disabled={!available}
        select={next => { setReportMode(next); persistReportMode(next); }} />
      {available && <ReflectionTriggerButton kind="weekly" period={week} />}
      <button type="button" onClick={() => openChat({ scene: 'weekly', key: week, title: week + ' · 周总结' })}>
        <MessageSquareText />追问 AI
      </button>
      <Generate kind="weekly" period={week} reportMode={reportMode} label={work ? workReportLabel(report) : '生成本周总结'} />
    </div>
    <MarkdownDualEditor key={week} kind="weekly" period={week} workReport={report} activeReportMode={reportMode} />
  </section> : <section><small>连接本地或混合知识库后可生成并编辑 Weekly/{week}.md 周总结。</small></section>}
  </>;
}

function YearReview({ day }: { day: string }) {
  const { settings, openMonthly, day: today, openGoals } = useSpace();
  const reviews = useReviewDays();
  const year = day.slice(0,4);
  const text = useLocalText('Plans/goals.md');
  const goals = parseGoalsMarkdown(text ?? '').filter(g => g.horizon === 'long_term' &&
    (g.targetDate ? g.targetDate.startsWith(year + '-') : year === today.slice(0,4)));
  const done = goals.filter(g => g.status === 'completed').length;
  return <>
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
        <span>{goal.title}</span><b>{computeGoalProgress(goal)}%</b>
      </button>)}
    </section>
  </>;
}

export function Daily({ focusPeriod, focusQuery, focusToken }: Target) {
  const { day: today } = useSpace();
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
  function shift(delta: number) {
    const next = scope === 'week' ? shiftPeriod(day, false, 7 * delta) : (Number(day.slice(0, 4)) + delta) + '-01-01';
    if (/^[1-9]\d{3}-/.test(next)) setDay(next);
  }
  return <>
    <div className="review-header">
      <div className="review-header-left"><h1>复盘总结</h1><PeriodPicker scope={scope} select={select} /></div>
      <div className="review-header-right">
        <button onClick={() => shift(-1)}>{scope === 'week' ? '上周' : '上年'}</button>
        <button onClick={() => setDay(today)}>{scope === 'week' ? '本周' : '今年'}</button>
        <button onClick={() => shift(1)}>{scope === 'week' ? '下周' : '下年'}</button>
      </div>
    </div>
    {scope === 'week' ? <WeekReview day={day} /> : <YearReview day={day} />}
  </>;
}

function GrowthStats({ day, scope }: { day: string; scope: ReviewScope }) {
  const { settings, version } = useSpace();
  const stats = scoreSummary(settings['habits.config']?.scores,day,scope);
  const week = scope === 'week' ? isoWeek(day) : '';
  const usage = useRead(() => week ? api.appTracker.getWeeklyStats(week)
    : Promise.resolve({ ok: true as const, data: undefined }), [week, version]);
  const milestones = useRead(() => api.pipeline.listMilestones({ status: 'accepted' }), [version]);
  const milestonesMd = useLocalText(MILESTONES_PATH);
  const reading = useLocalText(READING_PATH);
  const articles = parseReadingMarkdown(reading ?? '').filter(item => inPeriod(item.date,day,scope));
  const adopted = mergeTimelineMilestones(milestones ?? [], milestonesMd ?? '').filter(item => {
    const targetDate = item.adoptedDate || (item.periodKey ? `${item.periodKey}-01` : '');
    return targetDate ? inPeriod(targetDate, day, scope) : false;
  });
  const dates = weekDates(day);
  const label = scope === 'week' ? dates[0] + ' 至 ' + dates[6] : day.slice(0,scope === 'year' ? 4 : scope === 'month' ? 7 : 10);
  return <section className="row growth-stats">
    <b>{label}</b>
    <span>状态均分 {stats.average} · {stats.count} 天</span>
    <span>采纳里程碑 {adopted.length} 项</span>
    <span>收藏精读 {reading === undefined ? '—' : articles.length} 篇</span>
    {scope === 'week' && <span>专注 {usage ? (usage.totalActiveSec / 3600).toFixed(1) : '—'} 小时</span>}
  </section>;
}

export function Monthly({ focusPeriod, focusSection, focusQuery, focusToken }: Target) {
  const { day: today, vault, storageMode, openMonthly } = useSpace();
  const [scope, select] = useState<ReviewScope>('month');
  const [day, setDay] = useState(reviewTarget(focusPeriod,today).day);
  const [tab, setTab] = useState(growthTab(focusSection));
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
        <button onClick={() => openMonthly?.(month)}>查看月报</button>
      </div>
    </div>
    <GrowthStats day={day} scope={scope} />
    <Tabs items={['里程碑审核', '已采纳时间线', '未来计划路线图', '好文精读', '个人反思与感悟']} index={tab}
      set={next => { if (next !== tab && canLeave()) { setTab(next); setFocus({}); } }} />
    {tab === 0 ? <Milestones key={month + ':' + focus.focusToken} month={month} focusId={milestoneId} /> :
      tab === 3 ? (vault.exists ? <ReadingLibrary key={focus.focusToken} focusId={readingId} /> :
        <small>连接本地知识库后可查看好文精读。</small>) :
      tab === 4 ? <ReflectionArchive day={day} scope={scope} /> :
      <>
        {tab === 1 && !cloud && vault.exists && (
          <MarkdownDualEditor
            key={tab}
            focusQuery={focus.focusQuery}
            focusToken={focus.focusToken}
            kind="milestones"
          />
        )}
        {tab === 1 && <Milestones />}
        {(storageMode === 'hybrid' || cloud) && <TableToolbar archive={tab === 1} />}
        {cloud ? (tab === 1 ? <FeishuArchive /> : <FeishuPlansBoard />) :
          tab === 2 && vault.exists && <MarkdownDualEditor key={tab} focusQuery={focus.focusQuery}
            focusToken={focus.focusToken} kind="roadmap" />}
      </>}
  </>;
}
