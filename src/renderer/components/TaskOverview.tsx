import { DetailDialog } from './DetailDialog';
import { useState } from 'react';
import { inScope, taskCards, taskStats, yearWeeks, type Scope } from '../lib/overview';
import { editTask, tasks, validDate, type RoadmapTask } from '../lib/roadmap';
import { MarkdownDualEditor } from './Markdown';
import { WeeklyQuickAdd } from './WeeklyQuickAdd';
import { api, useRead, useSpace } from './ui';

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

type Save = (text: string) => Promise<boolean>;
function TaskPanel({ text, save, scope, dashboard, locked }: { locked: boolean; text: string; save: Save; scope: Scope; dashboard: boolean }) {
  const { day } = useSpace();
  const [filter, setFilter] = useState('');
  const [failed, setFailed] = useState(false);
  const all = tasks(text);
  const cards = taskCards(all, day, scope, dashboard);
  const selected = cards.find(card => card.id === filter);
  async function toggle(item: RoadmapTask) {
    setFailed(false);
    const saved = await save(editTask(text, item.index, !item.done));
    setFailed(!saved);
  }
  const { due, completed, pending, overdue, quadrants, rate } = taskStats(all,day,scope);
  const list = (items: RoadmapTask[]) => items.length ? items.map(item =>
    <label className="overview-task" key={item.index}>
      <input type="checkbox" disabled={locked} checked={item.done} onChange={() => void toggle(item)} />
      <span>{item.displayName || item.group}</span><small>{item.dueDate}</small>
    </label>) : <small>暂无任务</small>;
  return <div className="stack">
    {scope === 'week' && <WeeklyQuickAdd text={text} save={save} locked={locked} />}
    <div className="overview-summary">
      {cards.map(card => (
        <button type="button" key={card.id} aria-haspopup="dialog"
          className={'detail-card' + (card.id === 'overdue' ? ' overview-overdue' : '')}
          onClick={() => { setFailed(false); setFilter(card.id); }}>
          {card.id === 'pending' ? (
            <span className="pending-ring" style={{ background: `conic-gradient(var(--accent) ${all.length ? pending.length/all.length*100 : 0}%, var(--line) 0)` }}>
              <b>{pending.length}<small>{card.title}</small></b>
            </span>
          ) : <>
            <b>{card.title} {card.items.length} 项</b>
            {'detail' in card && <small>{card.detail}</small>}
          </>}
        </button>
      ))}
    </div>
    {selected && <DetailDialog title={selected.title + ' · ' + selected.items.length + ' 项'} close={() => setFilter('')}>
      {failed && <div role="alert">任务未保存。请关闭详情后重试或重新加载文件。</div>}
      {list(selected.items)}
    </DetailDialog>}
    {!dashboard && <>
      <div className="insight-card-head"><b>待办四象限</b><small>含“重要、重点、关键、高优、P0/P1、!、⭐”视为重要 · 逾期或 3 天内到期视为紧急</small></div>
      <div className="insights-two-col task-quadrants">
        {quadrants.map((items,i) => <section key={i}>
          <b>{['重要且紧急','重要不紧急','紧急不重要','不重要不紧急'][i]} · {items.length}</b>
          {list(items)}
        </section>)}
      </div>
    </>}
    <section>
      <div className="insight-card-head"><b>{names[scope]}截止任务</b><small>已完成 {completed}/{due.length} · {rate}%</small></div>
      {list(due)}
    </section>
    {overdue.length > 0 && <details className="overview-overdue">
      <summary>查看全部逾期任务 · {overdue.length}</summary>{list(overdue)}
    </details>}
  </div>;
}

export function TaskOverview({ period, reviews }: { period?: Scope; reviews: string[] }) {
  const { day, vault, storageMode } = useSpace();
  const [selected, setSelected] = useState<Scope>('day');
  const scope = period ?? selected;
  const coverage = reviews.filter(date => inScope(date,day,scope)).length;
  return <div className="stack">
    <div className="row">
      {!period && <ScopePicker scope={scope} select={setSelected} />}
      <b>{names[scope]}已复盘 {coverage} 天</b>
    </div>
    {(!period || period === 'week') && <YearCalendar day={day} reviews={reviews} />}
    {vault.exists && storageMode !== 'feishu' ?
      <MarkdownDualEditor kind="roadmap" confirmedTasksOnly renderTasks={(text,save,locked) =>
        <TaskPanel locked={locked} text={text} save={save} scope={scope} dashboard={!!period} />} />
      : <small>连接本地或混合知识库后可管理 Plans/roadmap.md 中的任务。</small>}
  </div>;
}
