import { DetailDialog } from '../components/DetailDialog';
import { WorkdeskAttention } from '../components/WorkdeskAttention';
import { ScopePicker, TaskOverview, useReviewDays } from '../components/TaskOverview';
import { parseGoalsMarkdown } from '../lib/goals';
import { createGoalTaskProgress } from '../lib/goal-task-links';
import { tasks } from '../lib/roadmap';
import { buildDashboardAgenda } from '../lib/dashboard-agenda';
import { workspaceKey } from '../lib/review-context';
import type { Scope } from '../lib/overview';
import { useWorkReport } from '../components/useWorkReport';
import { workReportLabel } from '../lib/work-report';
import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Clock3,
  GitCommitHorizontal,
  MessageSquare,
  NotebookPen,
  RefreshCw,
  X
} from 'lucide-react';
import { Action, api, ipc, notify, stamp, useRead, useSpace, useTick, Usage, canLeave } from '../components/ui';
import { useNotes } from '../components/Notes';
import { DashboardMemoCard } from '../components/DashboardMemoCard';
import { DailyHabitsCard } from '../components/DailyHabitsCard';
import { CategoryBreakdownBar, DailyScoreStrip, ReviewHeatmap, CountdownCard, TimeAwarenessCard } from '../components/InsightsWidgets';
import { DEFAULT_HABITS_CONFIG } from '@shared/habits';
import { CloudLink } from '../components/FeishuDocEditor';
import { Generate, readReportMode } from '../components/Generate';
import { Markdown } from '../components/Markdown';
import { WeChatImportPanel } from '../components/WeChatImportPanel';
export default function Dashboard() {
  const { day, version, vault, storageMode, go, refresh, settings, openDaily, openGoals, openMemo, openTodo } = useSpace();
  const reportMode = storageMode === 'feishu' ? 'personal_review' : readReportMode();
  const work = reportMode === 'work_report';
  const report = useWorkReport('daily', day);
  const [wechatOpen, setWechatOpen] = useState(false);
  const habitsConfig = settings['habits.config'] ?? DEFAULT_HABITS_CONFIG;
  const monthPrefix = day.slice(0, 7);
  const [metric, setMetric] = useState<number | null>(null);
  const [scope, setScope] = useState<Scope>('day');
  const reviews = useReviewDays();
  const monthReviewDays = reviews.filter(date => date.startsWith(monthPrefix + '-'));
  const goalsFile = useRead(() => vault.exists && storageMode !== 'feishu'
    ? api.markdown.readRawFile('Plans/goals.md')
    : Promise.resolve({ ok: true as const, data: null }), [version, vault.exists, vault.vaultPath, storageMode]);
  const roadmapFile = useRead(() => vault.exists && storageMode !== 'feishu'
    ? api.markdown.readRawFile('Plans/roadmap.md')
    : Promise.resolve({ ok: true as const, data: null }), [version, vault.exists, vault.vaultPath, storageMode]);
  const goals = parseGoalsMarkdown(goalsFile?.content ?? '');
  const roadmapTasks = tasks(roadmapFile?.content ?? '');
  const taskProgress = createGoalTaskProgress(roadmapTasks, goals);
  const monthGoals = goals.filter(goal => goal.targetDate?.startsWith(monthPrefix + '-') ||
    (!goal.targetDate && goal.horizon === 'monthly'));
  const monthlyUsage = useRead(() => scope === 'month' ? api.appTracker.getMonthlyStats(monthPrefix)
    : Promise.resolve({ ok: true as const, data: undefined }), [scope, monthPrefix, version]);
  const tick = useTick(30000);
  const notes = useNotes(),
    sources = useRead(api.collectors.getCatalog, [version]);
  const wechatImports = useRead(() => api.wechat.listImports({ date: day }), [day, version]) ?? [];
  const data = useRead(() => api.collectors.getSnapshots(day), [day, version]) ?? [];
  const usage = useRead(() => api.appTracker.getDailyStats(day), [day, version, tick]);
  const doc = useRead<{ aiContent: string; documentUrl?: string | null } | null>(
    () =>
      storageMode === 'feishu' && vault.feishuReady ? api.feishuWorkspace.readDoc('daily', day) :
      storageMode !== 'feishu' && vault.exists
        ? api.markdown.readDocument('daily', day)
        : Promise.resolve({ ok: true, data: null } as const),
    [day, version, vault.exists, storageMode, vault.feishuReady]
  );
  useEffect(
    () =>
      api.markdown.onFileChanged((e) => {
        const rel = e.relativePath.replaceAll('\\', '/');
        if (rel === (work ? report.path : 'Daily/' + day + '.md') || rel === 'Plans/roadmap.md' || rel === 'Plans/goals.md') refresh();
      }),
    [day, refresh, work, report.path]
  );
  const git = data.find((r) => r.collectorId === 'git'),
    ai = data.find((r) => r.collectorId === 'ai_sessions');
  const models = new Set(
    String(ai?.stats.models || ai?.items.map((i) => i.metrics?.model).join(',') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const rawCost = Number(
    ai?.stats.cost ?? ai?.items.reduce((n, i) => n + Number(i.metrics?.cost ?? 0), 0) ?? 0
  );
  const cost = Number.isFinite(rawCost) ? rawCost : 0;
  const cards = [
    [
      GitCommitHorizontal,
      'Git 提交',
      git?.items.length ?? 0,
      '+' + (git?.stats.insertions ?? 0) + ' / −' + (git?.stats.deletions ?? 0) + ' 行'
    ],
    [Bot, 'AI 会话', ai?.items.length ?? 0, models.size + ' 个模型 · 约 $' + cost.toFixed(2)],
    [
      Clock3,
      '专注分钟',
      Math.round((usage?.totalActiveSec ?? 0) / 60),
      usage?.apps[0]?.appName ?? '暂无活跃应用'
    ],
    [NotebookPen, '随手记', notes.length, notes.filter((n) => n.pinned).length + ' 条置顶']
  ] as const;
  const detailItems = (metric === 0 ? git : ai)?.items ?? [];
  const agenda = buildDashboardAgenda(
    data.flatMap((r) => r.items),
    roadmapFile?.content ?? '',
    day
  );
  return (
    <>
      <div className="review-header">
        <div className="review-header-left">
          <h1>今日概览</h1>
          <ScopePicker scope={scope} select={next => { if (next !== 'day' || canLeave()) setScope(next); }} />
        </div>
        <div className="review-header-right">
        <button type="button" onClick={() => setWechatOpen(true)}>
          <MessageSquare />
          导入消息记录{wechatImports.length > 0 ? ` (${wechatImports.length})` : ''}
        </button>
        <Action
          run={async () => {
            const r = await ipc(api.collectors.runAll(day));
            const total = r.reduce((sum, i) => sum + i.items.length, 0);
            const failed = r.filter((i) => i.status === 'failed').length;
            refresh();
            notify(
              failed
                ? `采集完成 · 共 ${total} 条，${failed} 个来源失败`
                : `采集完成 · 共 ${total} 条记录`
            );
          }}
        >
          <RefreshCw />
          采集今日数据
        </Action>
        <Generate reportMode={reportMode} kind="daily" period={day} label={work ? workReportLabel(report) : '生成今日日报'} />
        </div>
      </div>
          <div className="row" style={{ gap: 8 }}>
            <small>{new Date().toLocaleDateString('zh-CN', { dateStyle: 'full' })}</small>
            <em>{storageMode === 'feishu' ? (vault.feishuReady ? '飞书基底已连接' : '飞书待配置') :
              storageMode === 'hybrid' ? '本地 + 飞书双写' : vault.exists ? '知识库已连接' : '知识库未配置'}</em>
          </div>
      {wechatOpen && (
        <div className="shade" onClick={() => setWechatOpen(false)}>
          <section
            className="dialog"
            style={{ width: 'min(760px, 94vw)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row">
              <h2>导入消息记录</h2>
              <button type="button" onClick={() => setWechatOpen(false)}>
                <X />
                关闭
              </button>
            </div>
            <WeChatImportPanel defaultDate={day} onImported={refresh} />
          </section>
        </div>
      )}
      {scope !== 'day' && <TaskOverview period={scope} reviews={reviews} />}
      {scope === 'month' && <>
        <div className="insights-two-col">
          <ReviewHeatmap month={monthPrefix} reviewDays={monthReviewDays} scores={habitsConfig.scores} onSelectDay={openDaily} />
          <CategoryBreakdownBar stats={monthlyUsage} title="本月专注时间分布" />
        </div>
        <section className="insight-card">
          <b>本月目标推进 · {monthGoals.filter(g => g.status === 'completed').length}/{monthGoals.length} 已确认达成</b>
          {!monthGoals.length && <small>暂无本月目标</small>}
          {monthGoals.map(goal => {
            const percent = taskProgress.goal(goal).percent;
            return <button className="goal-countdown" key={goal.id} onClick={() => openGoals?.(goal.id)}>
              <span>{goal.title}</span><b>{roadmapFile === undefined ? '暂不可用' : percent === undefined ? '尚未拆解' : percent + '%'}</b>
            </button>;
          })}
        </section>
      </>}
      <div style={{ display: scope === 'day' ? 'contents' : 'none' }}>
      {scope === 'day' && <WorkdeskAttention key={settings['vault.config'] ? workspaceKey(vault.vaultPath ?? null, settings['vault.config']) : vault.vaultPath} roadmap={roadmapFile?.content ?? ''} roadmapSha={roadmapFile?.sha256} now={tick} />}
      <div className="metrics">
        {cards.map(([Icon, title, value, desc], index) => (
          <button type="button" className="detail-card" key={title} aria-haspopup={index === 3 ? undefined : 'dialog'}
            onClick={() => index === 3 ? openMemo?.() : setMetric(index)}>
            <span className="row">
              <Icon />
              {title}
            </span>
            <strong>{value}</strong>
            <small>{desc}</small>
          </button>
        ))}
      </div>
      {metric !== null && metric !== 3 && (
        <DetailDialog title={'今日' + cards[metric][1]} close={() => setMetric(null)}>
          {metric === 2 ? <Usage data={usage} title="按应用统计" /> :
            detailItems.length ? detailItems.map(item => (
              <article className="entry" key={item.id}>
                <small>{[stamp(item.timestamp), item.projectOrContext, item.metrics?.model].filter(Boolean).join(' · ')}</small>
                <h3>{item.title}</h3>
                {item.summary !== item.title && <p className="whitespace-pre-wrap">{item.summary}</p>}
              </article>
            )) : <small>今天暂无{cards[metric][1]}记录。</small>}
        </DetailDialog>
      )}
      <div className="dashboard-bento">
        <div className="dashboard-bento-card"><TimeAwarenessCard /></div>
        <div className="dashboard-bento-card dashboard-bento-wellbeing">
          <DailyScoreStrip day={day} config={habitsConfig} onSaved={refresh} />
          <CountdownCard goals={goals} />
        </div>
        <div className="dashboard-bento-card"><DashboardMemoCard /></div>
        <div className="dashboard-bento-card"><DailyHabitsCard /></div>
        <div className="dashboard-bento-card"><ReviewHeatmap
          month={monthPrefix}
          reviewDays={monthReviewDays}
          scores={habitsConfig.scores}
          onSelectDay={openDaily}
        /></div>
        <div className="dashboard-bento-card">
          <CategoryBreakdownBar stats={usage} title="今日专注时间分布" />
          {!usage?.apps.some(app => Number.isFinite(app.totalDurationSec) && app.totalDurationSec > 0) && (
            <div className="insight-card">
              <div className="insight-card-head">
                <span className="insight-title">今日专注时间分布</span>
              </div>
              <small>暂无专注应用数据，开始工作后将在这里展示时间占比。</small>
            </div>
          )}
        </div>
        <section className="dashboard-bento-card dashboard-bento-preview">
          <div className="row">
            <h2>{work ? '工作汇报版预览' : '日报预览'}</h2>
            <CloudLink url={doc?.documentUrl} />
            <button onClick={() => openDaily?.(day)}>
              复盘总结 <ArrowUpRight />
            </button>
          </div>
          <div className="preview">
            {work ? (report.content ? <Markdown text={report.content} /> : <small>{report.error ?? (report.content === undefined ? '正在读取…' : '还没有生成工作汇报版')}</small>) : doc?.aiContent ? (
              <Markdown text={doc.aiContent} />
            ) : (
              <small>生成日报后，在这里查看摘要。</small>
            )}
          </div>
        </section>
        <section className="dashboard-bento-card dashboard-bento-preview">
          <div className="row">
            <h2>日程与待办 · {agenda.length}</h2>
            <button type="button" onClick={() => openTodo?.(day)}>
              待办事项 <ArrowUpRight />
            </button>
          </div>
          {!agenda.length && <small>在「待办事项」新增今日任务，或采集日历与任务后，在这里查看安排。</small>}
          <div className="preview">
            {agenda.map((item) => (
              <p
                key={item.key}
                className="dashboard-agenda-item"
                data-done={item.done || undefined}
                data-overdue={item.overdue || undefined}
              >
                <em>{item.label}</em>
                {(item.timestamp || item.meta) && <small>{item.timestamp ? stamp(item.timestamp) : item.meta}</small>}
                {item.todoIndex !== undefined ? (
                  <button
                    type="button"
                    className="dashboard-agenda-link"
                    onClick={() => openTodo?.(item.todoDate ?? day, item.todoIndex)}
                  >
                    {item.done ? <s>{item.title}</s> : item.title}
                  </button>
                ) : (
                  <span>{item.done ? <s>{item.title}</s> : item.title}</span>
                )}
              </p>
            ))}
          </div>
        </section>
      </div>
      <section>
        <div className="row">
          <h2>采集源状态</h2>
          <button onClick={() => go(4)}>
            管理来源 <ArrowUpRight />
          </button>
        </div>
        {sources?.map((s) => {
          const r = data.find((x) => x.collectorId === s.id);
          return (
            <div key={s.id} className="entry row">
              <b className="w-32">{s.displayName}</b>
              <em>{s.enabled ? '已启用' : '已关闭'}</em>
              <small>
                {stamp(r?.collectedAt)} · {r?.items.length ?? 0} 条
              </small>
              <small className="grow">
                {r &&
                  { success: '完成', partial: '部分完成', skipped: '跳过', failed: '失败' }[
                    r.status
                  ]}{' '}
                {r?.errorMessage || r?.warnings.join('，')}
              </small>
              <Action
                disabled={!s.enabled}
                run={async () => {
                  const result = await ipc(api.collectors.runOne(s.id, day));
                  refresh();
                  notify(result.errorMessage || '采集完成 · ' + result.items.length + ' 条');
                }}
              >
                立即采集
              </Action>
            </div>
          );
        })}
      </section>
      </div>
    </>
  );
}
