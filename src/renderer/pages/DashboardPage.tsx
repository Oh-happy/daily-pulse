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
import { Action, api, ipc, notify, stamp, useRead, useSpace, useTick } from '../components/ui';
import { Notes, useNotes } from '../components/Notes';
import { DailyHabitsCard } from '../components/DailyHabitsCard';
import { CategoryBreakdownBar, DailyScoreStrip, ReviewHeatmap } from '../components/InsightsWidgets';
import { DEFAULT_HABITS_CONFIG } from '@shared/habits';
import { CloudLink } from '../components/FeishuDocEditor';
import { Generate, readReportMode } from '../components/Generate';
import { Markdown } from '../components/Markdown';
import { WeChatImportPanel } from '../components/WeChatImportPanel';
export default function Dashboard() {
  const { day, version, vault, storageMode, go, refresh, settings, openDaily } = useSpace();
  const [wechatOpen, setWechatOpen] = useState(false);
  const habitsConfig = settings['habits.config'] ?? DEFAULT_HABITS_CONFIG;
  const monthPrefix = day.slice(0, 7);
  const monthDailyFiles = useRead<{ periodKey: string }[]>(
    () =>
      storageMode === 'feishu' && vault.feishuReady
        ? api.feishuWorkspace.listDocs('daily')
        : storageMode !== 'feishu' && vault.exists
          ? api.markdown.listFiles('daily')
          : Promise.resolve({ ok: true as const, data: [] }),
    [version, vault.exists, storageMode, vault.feishuReady]
  );
  const monthReviewDays = (monthDailyFiles ?? [])
    .map((f) => f.periodKey)
    .filter((d) => d.startsWith(monthPrefix + '-'));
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
        if (e.relativePath.replaceAll('\\', '/') === 'Daily/' + day + '.md') refresh();
      }),
    [day, refresh]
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
  const agenda = data
    .flatMap((r) => r.items)
    .filter((i) => ['meeting', 'task'].includes(i.category));
  return (
    <>
      <div className="row">
        <div className="grow">
          <div className="row" style={{ gap: 8 }}>
            <small>{new Date().toLocaleDateString('zh-CN', { dateStyle: 'full' })}</small>
            <em>{storageMode === 'feishu' ? (vault.feishuReady ? '飞书基底已连接' : '飞书待配置') :
              storageMode === 'hybrid' ? '本地 + 飞书双写' : vault.exists ? '知识库已连接' : '知识库未配置'}</em>
          </div>
          <h1>今日概览</h1>
        </div>
        <button type="button" onClick={() => setWechatOpen(true)}>
          <MessageSquare />
          导入微信记录{wechatImports.length > 0 ? ` (${wechatImports.length})` : ''}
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
        <Generate reportMode={readReportMode()} kind="daily" period={day} label="生成今日日报" />
      </div>
      <div className="metrics">
        {cards.map(([Icon, title, value, desc]) => (
          <section key={title}>
            <div className="row">
              <Icon />
              {title}
            </div>
            <strong>{value}</strong>
            <small>{desc}</small>
          </section>
        ))}
      </div>
      <DailyScoreStrip day={day} config={habitsConfig} onSaved={refresh} />
      <Notes notes={notes} />
      <DailyHabitsCard />
      <div className="insights-two-col">
        <ReviewHeatmap
          month={monthPrefix}
          reviewDays={monthReviewDays}
          scores={habitsConfig.scores}
          onSelectDay={openDaily}
        />
        <CategoryBreakdownBar stats={usage} title="今日专注时间分布" />
      </div>
      {wechatOpen && (
        <div className="shade" onClick={() => setWechatOpen(false)}>
          <section
            className="dialog"
            style={{ width: 'min(760px, 94vw)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row">
              <h2>导入微信记录</h2>
              <button type="button" onClick={() => setWechatOpen(false)}>
                <X />
                关闭
              </button>
            </div>
            <WeChatImportPanel defaultDate={day} onImported={refresh} />
          </section>
        </div>
      )}
      <div className="cols">
        <section>
          <div className="row">
            <h2>日报预览</h2>
            <CloudLink url={doc?.documentUrl} />
            <button onClick={() => go(1)}>
              每日总结 <ArrowUpRight />
            </button>
          </div>
          <div className="preview">
            {doc?.aiContent ? (
              <Markdown text={doc.aiContent} />
            ) : (
              <small>生成日报后，在这里查看摘要。</small>
            )}
          </div>
        </section>
        <section>
          <h2>日程与待办 · {agenda.length}</h2>
          {!agenda.length && <small>采集日历与任务后，在这里查看安排。</small>}
          <div className="preview">
            {agenda.map((i, n) => (
              <p key={n}>
                <em>{i.category === 'task' ? '待办' : '日程'}</em> {stamp(i.timestamp)} {i.title}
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
    </>
  );
}
