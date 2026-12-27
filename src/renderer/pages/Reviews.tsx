import { useState, useEffect } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { GrowthMilestoneStatus } from '@shared/types';
import {
  Action,
  api,
  canLeave,
  ipc,
  notify,
  stamp,
  Tabs,
  Usage,
  useRead,
  useSpace
} from '../components/ui';
import { Generate } from '../components/Generate';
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
function Milestones({ month }: { month?: string }) {
  const { version, refresh } = useSpace();
  const [filter, setFilter] = useState<MilestoneFilter>('pending');
  const list = useRead(
    () => api.pipeline.listMilestones(month ? { periodKey: month } : { status: 'accepted' }),
    [month, version]
  );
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
            : '暂无已采纳的成长里程碑，采纳后会同步归档至 Growth/milestones.md。'}
        </small>
      )}
      {visible.map((item) => (
        <div className="entry timeline" key={item.id}>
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
                  await ipc(api.pipeline.adoptMilestone(item.id));
                  refresh();
                  notify('已采纳并写入成长档案');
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
                  await ipc(api.pipeline.adoptMilestone(item.id));
                  refresh();
                  notify('已重新采纳并写入成长档案');
                }}
              >
                重新采纳
              </Action>
            </div>
          )}
          {month && item.status === 'accepted' && (
            <small>
              已归档至 Growth/milestones.md{item.adoptedAt ? ` · ${stamp(item.adoptedAt)}` : ''}
            </small>
          )}
        </div>
      ))}
    </section>
  );
}
const HISTORY_STORAGE_KEY = 'dailypulse.daily.showHistory';
function readShowHistory(): boolean {
  try {
    return localStorage.getItem(HISTORY_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}
function Review({ monthly = false }: { monthly?: boolean }) {
  const { day, version, vault } = useSpace();
  const [period, change] = useState(monthly ? day.slice(0, 7) : day),
    [tab, select] = useState(0);
  const [showHistory, setShowHistory] = useState<boolean>(() =>
    monthly ? true : readShowHistory()
  );
  function updateShowHistory(next: boolean) {
    setShowHistory(next);
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, String(next));
    } catch {
      // Ignore storage errors
    }
  }
  const kind = monthly ? 'monthly' : 'daily';
  const [fileVersion, refreshFiles] = useState(0);
  const dailyFiles = useRead(
    () =>
      vault.exists
        ? api.markdown.listFiles('daily')
        : Promise.resolve({ ok: true as const, data: [] }),
    [version, vault.exists, fileVersion]
  );
  const monthlyFiles = useRead(
    () =>
      monthly && vault.exists
        ? api.markdown.listFiles('monthly')
        : Promise.resolve({ ok: true as const, data: [] }),
    [monthly, version, vault.exists, fileVersion]
  );
  const records = useRead(() => api.pipeline.listSummaries({ kind, limit: 5000 }), [kind, version]);
  const record = records?.find((r) => r.periodKey === period);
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
    if (value && value !== period && canLeave()) change(value);
  }
  return (
    <>
      <div className="row">
        <h1>{monthly ? '月度成长' : '每日总结'}</h1>
        {!tab && (
          <>
            {!monthly && (
              <button
                type="button"
                aria-pressed={showHistory}
                title={showHistory ? '收起历史日报' : '展开历史日报'}
                onClick={() => updateShowHistory(!showHistory)}
              >
                {showHistory ? <PanelLeftClose /> : <PanelLeftOpen />}
                {showHistory ? '收起历史' : '历史日报'}
              </button>
            )}
            <input
              aria-label="切换周期"
              type={monthly ? 'month' : 'date'}
              value={period}
              onChange={(e) => choose(e.target.value)}
            />
            <Generate
              kind={kind}
              period={period}
              label={monthly ? '生成月度大总结' : '重新生成 AI 总结'}
            />
          </>
        )}
      </div>
      {monthly && !tab && !!monthlyFiles?.length && (
        <div className="row" style={{ gap: 6 }}>
          <small>已有月报：</small>
          {monthlyFiles.map((f) => (
            <button
              key={f.periodKey}
              aria-pressed={period === f.periodKey}
              onClick={() => choose(f.periodKey)}
            >
              {f.periodKey}
            </button>
          ))}
        </div>
      )}
      {monthly && (
        <Tabs
          items={['月度大总结', '成长里程碑档案', '未来计划路线图']}
          index={tab}
          set={(n) => {
            if (n !== tab && canLeave()) select(n);
          }}
        />
      )}
      {!vault.exists ? (
        <small>连接知识库后可编辑。</small>
      ) : tab === 0 ? (
        <div className={monthly || !showHistory ? 'stack' : 'review'}>
          {monthly ? (
            <MonthStats
              key={period}
              month={period}
              count={dailyFiles?.filter((f) => f.periodKey.startsWith(period + '-')).length ?? 0}
            />
          ) : (
            showHistory && (
              <section className="history">
                <div className="history-head">
                  <h2>历史日报</h2>
                  <button
                    type="button"
                    aria-label="收起历史日报"
                    title="收起历史日报"
                    onClick={() => updateShowHistory(false)}
                  >
                    <PanelLeftClose />
                  </button>
                </div>
                {!dailyFiles?.length && <small>暂无历史日报</small>}
                {dailyFiles?.map((f) => (
                  <button
                    type="button"
                    key={f.periodKey}
                    aria-pressed={period === f.periodKey}
                    onClick={() => choose(f.periodKey)}
                  >
                    • {f.periodKey}
                  </button>
                ))}
              </section>
            )
          )}
          <MarkdownDualEditor
            key={period}
            kind={kind}
            period={period}
            meta={record ? record.modelUsed + ' · ' + stamp(record.generatedAt) : ''}
          />
          {monthly && <Milestones key={period} month={period} />}
        </div>
      ) : (
        <>
          {tab === 1 && <Milestones />}
          <MarkdownDualEditor key={tab} kind={tab === 1 ? 'milestones' : 'roadmap'} />
        </>
      )}
    </>
  );
}
function MonthStats({ month, count }: { month: string; count: number }) {
  const { version } = useSpace();
  const stats = useRead(() => api.appTracker.getMonthlyStats(month), [month, version]);
  return <Usage data={stats} title={'日报覆盖 ' + count + ' 天 · 专注应用 Top 10'} />;
}
export function Daily() {
  return <Review />;
}
export function Monthly() {
  return <Review monthly />;
}
