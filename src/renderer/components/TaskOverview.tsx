import { DetailDialog } from './DetailDialog';
import { useEffect, useState } from 'react';
import {
  inScope,
  reviewWeekDays,
  taskCards,
  taskStats,
  yearMonths,
  yearWeeks,
  type Scope
} from '../lib/overview';
import { editTask, tasks, validDate, type RoadmapTask } from '../lib/roadmap';
import { MarkdownDualEditor } from './Markdown';
import { WeeklyQuickAdd } from './WeeklyQuickAdd';
import { api, failure, ipc, useRead, useSpace } from './ui';
import { useWorkdeskTaskActions, useWorkdeskTaskState } from '../lib/workdesk-task-client';

const names = { day: '今日', week: '本周', month: '本月' };
export function ScopePicker({ scope, select }: { scope: Scope; select: (scope: Scope) => void }) {
  return <div className="editorial-seg" aria-label="时间范围" role="group">
    {(['day','week','month'] as const).map((key,i) =>
      <button key={key} aria-pressed={scope === key} onClick={() => select(key)}>{['日','周','月'][i]}</button>)}
  </div>;
}

export function useReviewDays() {
  const { vault, storageMode, version } = useSpace();
  const files = useRead<{ periodKey: string }[]>(() =>
    storageMode === 'feishu' && vault.feishuReady ? api.feishuWorkspace.listDocs('daily')
      : storageMode !== 'feishu' && vault.exists ? api.markdown.listFiles('daily')
      : Promise.resolve({ ok: true as const, data: [] }), [version,vault.exists,vault.feishuReady,storageMode]);
  return [...new Set((files ?? []).map(f => f.periodKey).filter(validDate))];
}

export function YearCalendar({ day, reviews, currentYear = true }: { day: string; reviews: string[]; currentYear?: boolean }) {
  return <section className="insight-card">
    <div className="insight-card-head"><b>{day.slice(0,4)} 年复盘周历</b><small>颜色越深，复盘天数越多{currentYear && ' · 红框为本周'}</small></div>
    <div className="year-calendar">
      {yearWeeks(day,reviews).map(({week,current,count}) =>
        <span key={week} title={`W${week} · 已复盘 ${count} 天`} data-current={currentYear && current}
          style={{ background: ['var(--rail)', '#d1fae5','#a7f3d0','#6ee7b7','#34d399','#10b981','#059669','#047857'][Math.min(count,7)], color: count > 4 ? '#fff' : count ? '#064e3b' : 'var(--muted)' }}>
          W{week}
        </span>)}
    </div>
  </section>;
}

export function WeekReviewStrip({ day, reviews }: { day: string; reviews: string[] }) {
  return <section className="insight-card" aria-label="本周7天复盘">
    <div className="insight-card-head"><b>本周7天复盘</b><small>周一至周日 · 绿格为已复盘 · 红框为今日</small></div>
    <div className="week-review-strip">
      {reviewWeekDays(day, reviews).map(({ date, weekday, reviewed, current }) =>
        <span key={date} title={`${date} · 周${weekday} · ${reviewed ? '已复盘' : '未复盘'}`}
          data-current={current} data-reviewed={reviewed}>
          <b>周{weekday}</b><small>{date.slice(5).replace('-', '/')}</small>
        </span>)}
    </div>
  </section>;
}

export function MonthReviewMatrix({ day, reviews, monthlyReports, loading = false, error, retry }: {
  day: string;
  reviews: string[];
  monthlyReports: string[];
  loading?: boolean;
  error?: string;
  retry?: () => void;
}) {
  return <section className="insight-card" aria-label={day.slice(0, 4) + '年12个月月报矩阵'}>
    <div className="insight-card-head"><b>{day.slice(0, 4)} 年月报矩阵</b>
      <small>翡翠绿为已有月报 · 红框为当前月{loading ? ' · 正在读取月报…' : ''}</small></div>
    <div className="month-review-matrix">
      {yearMonths(day, reviews, monthlyReports).map(({ key, month, current, hasReport, reviewDays }) =>
        <span key={key} title={`${key} · 日报覆盖 ${reviewDays} 天 · ${error ? '月报状态待读取' : hasReport ? '已有月报' : '暂无月报'}`}
          data-current={current} data-report={error ? undefined : hasReport}>
          <b>{month}月</b><small>{reviewDays} 天日报</small>
        </span>)}
    </div>
    {error && <div className="notice warn row" role="alert">
      <span className="grow">月报索引读取失败：{error}。月报状态暂不可确认。</span>
      {retry && <button type="button" onClick={retry}>重试</button>}
    </div>}
  </section>;
}

type Save = (text: string) => Promise<boolean>;
function TaskPanel({ text, save, scope, locked, sha }: { locked: boolean; text: string; save: Save; scope: Scope; sha?: string }) {
  const { day } = useSpace();
  const { status, meta } = useWorkdeskTaskState();
  const command = useWorkdeskTaskActions();
  const [changing, setChanging] = useState(false);
  const commandsLocked = locked || changing || !!api.workdesk && !status;
  const [filter, setFilter] = useState('');
  const [failed, setFailed] = useState(false);
  const all = tasks(text);
  const cards = taskCards(all, day, scope, true).filter(card => card.id !== 'pending');
  const openCard = cards.find(card => card.id === 'open');
  if (openCard) cards.unshift({ ...openCard, id: 'pending', title: names[scope] + '待办' });
  const selected = cards.find(card => card.id === filter);
  async function toggle(item: RoadmapTask) {
    setFailed(false);
    if (commandsLocked) return;
    setChanging(true);
    try {
      if (status?.canWriteTasks) {
        const rowMeta = item.planId ? meta.find(row => row.planId === item.planId) : undefined;
        await command.update(item, sha ?? '', rowMeta?.revision, { state: item.done ? 'pending' : 'done' });
      } else setFailed(!(await save(editTask(text, item.index, !item.done))));
    } catch { setFailed(true); }
    finally { setChanging(false); }
  }
  const { due, completed, overdue, rate } = taskStats(all,day,scope);
  const list = (items: RoadmapTask[]) => items.length ? items.map(item =>
    <label className="overview-task" key={item.index}>
      <input type="checkbox" disabled={commandsLocked} checked={item.done} onChange={() => void toggle(item)} />
      <span>{item.displayName || item.group}</span><small>{item.dueDate}</small>
    </label>) : <small>暂无任务</small>;
  return <div className="stack" data-task-scope={scope}>
    {scope === 'week' && <WeeklyQuickAdd text={text} save={save} locked={locked} />}
    <div className="overview-summary">
      {cards.map(card => {
        const open = card.id === 'pending';
        return <button type="button" key={card.id} aria-haspopup="dialog"
          className={'detail-card' + (card.id === 'overdue' ? ' overview-overdue' : '')}
          onClick={() => { setFailed(false); setFilter(card.id); }}>
          {open ? (
            <span className="pending-ring" style={{ background: `conic-gradient(var(--accent) ${due.length ? card.items.length/due.length*100 : 0}%, var(--line) 0)` }}>
              <b>{card.items.length}<small>{card.title}</small></b>
            </span>
          ) : <>
            <b>{card.title} {card.items.length} 项</b>
            {'detail' in card && <small>{card.detail}</small>}
          </>}
        </button>;
      })}
    </div>
    {failed && <div className="notice warn" role="alert">任务未保存，已保留文件与冲突保护。请重试或重新加载文件。</div>}
    {selected && <DetailDialog title={selected.title + ' · ' + selected.items.length + ' 项'} close={() => setFilter('')}>
      {list(selected.items)}
    </DetailDialog>}
    <section>
      <div className="insight-card-head"><b>{names[scope]}截止任务</b><small>已完成 {completed}/{due.length} · {rate}%</small></div>
      {list(due)}
    </section>
    {overdue.length > 0 && <details className="overview-overdue">
      <summary>查看全部逾期任务 · {overdue.length}</summary>{list(overdue)}
    </details>}
  </div>;
}

function useMonthlyReports(day: string) {
  const { vault, storageMode, version } = useSpace();
  const [state, setState] = useState<{ loading: boolean; reports?: string[]; error?: string }>({ loading: true });
  const [attempt, setAttempt] = useState(0);
  const year = day.slice(0, 4);
  const available = storageMode === 'feishu' ? !!vault.feishuReady : vault.exists;
  useEffect(() => {
    let active = true;
    if (!available) {
      setState({ loading: false, reports: [] });
      return () => { active = false; };
    }
    setState(previous => ({ loading: true, reports: previous.reports }));
    const load: Promise<import('@shared/types').IpcResult<{ periodKey: string }[]>> = storageMode === 'feishu'
      ? api.feishuWorkspace.listDocs('monthly') : api.markdown.listFiles('monthly');
    ipc(load).then(files => {
      if (active) setState({ loading: false,
        reports: [...new Set(files.map(file => file.periodKey))].filter(key => /^\d{4}-(0[1-9]|1[0-2])$/.test(key)) });
    }).catch(error => {
      if (active) setState({ loading: false, error: failure(error) });
    });
    return () => { active = false; };
  }, [available, storageMode, vault.vaultPath, version, attempt, year]);
  return { ...state, retry: () => setAttempt(value => value + 1) };
}

export function TaskOverview({ period, reviews }: { period?: Scope; reviews: string[] }) {
  const { day, vault, storageMode } = useSpace();
  const [selected, setSelected] = useState<Scope>('day');
  const scope = period ?? selected;
  const monthly = useMonthlyReports(day);
  const coverage = reviews.filter(date => inScope(date,day,scope)).length;
  return <div className="stack" data-overview-scope={scope}>
    <div className="row">
      {!period && <ScopePicker scope={scope} select={setSelected} />}
      <b>{names[scope]}已复盘 {coverage} 天</b>
    </div>
    {scope === 'day' && <WeekReviewStrip day={day} reviews={reviews} />}
    {scope === 'week' && <YearCalendar day={day} reviews={reviews} />}
    {scope === 'month' && <MonthReviewMatrix day={day} reviews={reviews}
      monthlyReports={monthly.reports ?? []} loading={monthly.loading} error={monthly.error} retry={monthly.retry} />}
    {vault.exists && storageMode !== 'feishu' ?
      <MarkdownDualEditor kind="roadmap" confirmedTasksOnly renderTasks={(text,save,locked,sha) =>
        <TaskPanel locked={locked} text={text} save={save} scope={scope} sha={sha} />} />
      : <small>连接本地或混合知识库后可管理 Plans/roadmap.md 中的任务。</small>}
  </div>;
}
