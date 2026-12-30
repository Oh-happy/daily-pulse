import { dayNumber, timePeriods } from '../lib/overview';
import type { GoalItem } from '../lib/goals';
import { validDate } from '../lib/roadmap';
import { useMemo, useState } from 'react';
import { Activity, CalendarDays, Flame } from 'lucide-react';
import { MOODS, isDailyScore, type HabitsConfig } from '@shared/habits';
import type { AppUsageReport } from '@shared/types';
import { api, ipc, notify, report, useSpace, useTick } from './ui';

function scoreLabel(score: number | undefined): string {
  if (!score) return '轻点记录今日状态';
  if (score >= 9) return `${score}/10 · 心流巅峰`;
  if (score >= 7) return `${score}/10 · 高效平稳`;
  if (score >= 5) return `${score}/10 · 略有波动`;
  return `${score}/10 · 偏累低谷`;
}

/** 每日主观状态分（1-10 轻点条），自动写入 habits.config.scores 并参与 AI 复盘 */
export function DailyScoreStrip({
  day,
  config,
  onSaved
}: {
  day: string;
  config: HabitsConfig;
  onSaved: (next: HabitsConfig) => void;
}) {
  const [saving, setSaving] = useState(false);
  const value = config.scores?.[day];
  const current = isDailyScore(day, value) ? value : undefined;

  async function pick(value: number | string) {
    if (saving) return;
    setSaving(true);
    try {
      const scores = { ...config.scores };
      const moods = { ...config.moods };
      if (typeof value === 'number') {
        if (scores[day] === value) delete scores[day];
        else scores[day] = value;
      } else {
        if (moods[day] === value) delete moods[day];
        else moods[day] = value;
      }
      const next = typeof value === 'number' ? { items: config.items, scores } : { items: config.items, moods };
      onSaved(await ipc(api.settings.updateSection('habits.config', next)));
      notify(typeof value === 'number' ? '状态分已更新' : '情绪已更新');
    } catch (error) {
      report(error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="insight-score-strip">
      <div className="insight-score-head">
        <span className="insight-title">
          <Activity />
          今日状态分
        </span>
        <span className="insight-score-badge">{scoreLabel(current)}</span>
      </div>
      <div className="insight-score-pills" role="group" aria-label="今日状态分 1 到 10">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
          <button
            key={n}
            type="button"
            disabled={saving}
            aria-pressed={current === n}
            className={`score-pill ${current === n ? 'active' : ''}`}
            data-level={n >= 8 ? 'high' : n >= 5 ? 'mid' : 'low'}
            onClick={() => void pick(n)}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="row mood-options" role="group" aria-label="今日情绪">
        <small>今日情绪</small>
        {MOODS.map((mood, idx) => (
          <button
            key={mood}
            type="button"
            disabled={saving}
            data-pastel={['mint', 'sky', 'butter', 'lavender', 'peach'][idx % 5]}
            aria-pressed={config.moods?.[day] === mood}
            onClick={() => void pick(mood)}
          >{mood}</button>
        ))}
      </div>
    </div>
  );
}

/** 月度绿阶复盘热力日历（支持悬停提示与点击跳转对应日报） */
export function ReviewHeatmap({
  month,
  reviewDays,
  scores,
  onSelectDay
}: {
  month: string;
  reviewDays: string[];
  scores?: Record<string, number>;
  onSelectDay?: (date: string) => void;
}) {
  const { day: today } = useSpace();
  const reviewSet = useMemo(() => new Set(reviewDays), [reviewDays]);

  const { cells, coveredCount, avgScore } = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !y) return { cells: [], coveredCount: 0, avgScore: null as string | null };
    const firstWeekday = (new Date(y, m - 1, 1).getDay() + 6) % 7; // Mon = 0 .. Sun = 6
    const daysInMonth = new Date(y, m, 0).getDate();
    const list: Array<{
      key: string;
      date?: string;
      dayNum?: number;
      level: 0 | 1 | 2 | 3 | 4;
      hasReview: boolean;
      score?: number;
      isToday?: boolean;
    }> = [];

    for (let i = 0; i < firstWeekday; i++) {
      list.push({ key: `pad-${i}`, level: 0, hasReview: false });
    }

    let covered = 0;
    const monthScores: number[] = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const hasReview = reviewSet.has(dateStr);
      const value = scores?.[dateStr];
      const score = isDailyScore(dateStr, value) ? value : undefined;
      if (hasReview) covered += 1;
      if (score) monthScores.push(score);

      let level: 0 | 1 | 2 | 3 | 4 = 0;
      if (hasReview && score) {
        level = score >= 9 ? 4 : score >= 7 ? 3 : 2;
      } else if (hasReview) {
        level = 3;
      } else if (score) {
        level = 1;
      }
      list.push({
        key: dateStr,
        date: dateStr,
        dayNum: d,
        level,
        hasReview,
        score,
        isToday: dateStr === today
      });
    }

    const avg = monthScores.length
      ? (monthScores.reduce((a, b) => a + b, 0) / monthScores.length).toFixed(1)
      : null;
    return { cells: list, coveredCount: covered, avgScore: avg };
  }, [month, reviewSet, scores, today]);

  return (
    <div className="insight-card">
      <div className="insight-card-head">
        <span className="insight-title">
          <CalendarDays />
          {month} 复盘热力图
        </span>
        <div className="insight-meta-pills">
          <span>已复盘 {coveredCount} 天</span>
          {avgScore && (
            <span>
              <Flame style={{ width: 12, height: 12, verticalAlign: -1 }} /> 均分 {avgScore}
            </span>
          )}
        </div>
      </div>
      <div className="heatmap-weekdays">
        {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div className="heatmap-grid">
        {cells.map((cell) =>
          cell.date ? (
            <button
              key={cell.key}
              type="button"
              className={`heatmap-cell lv-${cell.level}${cell.isToday ? ' is-today' : ''}`}
              title={`${cell.date}${cell.hasReview ? ' · 已复盘' : ' · 未复盘'}${cell.score ? ` · 状态 ${cell.score}/10` : ''}`}
              onClick={() => onSelectDay?.(cell.date!)}
            >
              {cell.dayNum}
            </button>
          ) : (
            <span key={cell.key} className="heatmap-pad" />
          )
        )}
      </div>
    </div>
  );
}

const BAR_COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#8b5cf6', '#94a3b8'];

/** 多色横向堆叠占比条（展示专注应用/时间分布） */
export function CategoryBreakdownBar({
  stats,
  title = '专注时间分布'
}: {
  stats?: AppUsageReport;
  title?: string;
}) {
  const segments = useMemo(() => {
    const apps = (stats?.apps ?? [])
      .filter(({ totalDurationSec }) => Number.isFinite(totalDurationSec) && totalDurationSec > 0)
      .sort((a, b) => b.totalDurationSec - a.totalDurationSec);
    if (!apps.length) return [];
    const total = apps.reduce((sum, s) => sum + s.totalDurationSec, 0);
    if (!Number.isFinite(total) || total <= 0) return [];
    const top4 = apps.slice(0, 4);
    const restSeconds = apps.slice(4).reduce((sum, s) => sum + s.totalDurationSec, 0);
    const rows = top4.map((item, idx) => ({
      id: item.appId,
      label: item.appName,
      seconds: item.totalDurationSec,
      pct: (item.totalDurationSec / total) * 100,
      color: BAR_COLORS[idx]
    }));
    if (restSeconds > 0) {
      rows.push({
        id: '',
        label: '其他',
        seconds: restSeconds,
        pct: (restSeconds / total) * 100,
        color: BAR_COLORS[4]
      });
    }
    return rows;
  }, [stats]);

  if (!segments.length) return null;

  const formatPct = (pct: number) => pct < 1 ? '<1%' : Math.round(pct) + '%';
  const formatMins = (sec: number) => {
    if (sec < 60) return sec + 's';
    const mins = Math.round(sec / 60);
    return mins >= 60 ? `${(mins / 60).toFixed(1)}h` : `${mins}m`;
  };

  return (
    <div className="insight-card">
      <div className="insight-card-head">
        <span className="insight-title">{title}</span>
        <span className="insight-meta-muted">
          共 {formatMins(segments.reduce((s, x) => s + x.seconds, 0))}
        </span>
      </div>
      <div className="breakdown-bar" role="img" aria-label={title}>
        {segments.map((seg) => (
          <span
            key={seg.id}
            className="breakdown-seg"
            style={{ width: `${seg.pct}%`, background: seg.color }}
            title={`${seg.label} · ${formatMins(seg.seconds)} (${formatPct(seg.pct)})`}
          />
        ))}
      </div>
      <div className="breakdown-legend">
        {segments.map((seg) => (
          <span key={seg.id} className="breakdown-item">
            <i style={{ background: seg.color }} />
            <b>{seg.label}</b>
            <em>
              {formatPct(seg.pct)} · {formatMins(seg.seconds)}
            </em>
          </span>
        ))}
      </div>
    </div>
  );
}

export function TimeAwarenessCard() {
  const now = new Date(useTick(1000));
  const periods = timePeriods(now);
  return (
    <section className="insight-card">
      <div className="insight-card-head">
        <b>时间进度</b>
        <time className="overview-clock">{now.toLocaleTimeString('zh-CN', { hour12: false })}</time>
      </div>
      <div className="time-awareness">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          {periods.map(({ title, color, fraction }, i) => (
            <g key={title} fill="none" strokeWidth="7" transform="rotate(-90 60 60)">
              <circle cx="60" cy="60" r={54-i*12} stroke="var(--line)" />
              <circle cx="60" cy="60" r={54-i*12} stroke={color} pathLength="100"
                strokeDasharray={fraction*100 + ' 100'} strokeLinecap="round" />
            </g>
          ))}
        </svg>
        <div>
          {periods.map(({ title, color, fraction, remaining }) => (
            <div key={title} className="time-scale">
              <div><b>{title} {(fraction*100).toFixed(1)}%</b><small>余 {remaining}</small></div>
              <div><i style={{ background: color, width: fraction*100 + '%' }} /></div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function CountdownCard({ goals }: { goals: GoalItem[] }) {
  const { day, openGoals } = useSpace();
  const rows = goals.flatMap(goal =>
    goal.status === 'active' && goal.targetDate && validDate(goal.targetDate)
      ? [{ goal, days: dayNumber(goal.targetDate) - dayNumber(day) }] : []
  ).sort((a,b) => a.days - b.days);
  return (
    <section className="insight-card">
      <b>目标倒计时</b>
      {!rows.length && <small>给进行中的目标设置截止日期，即可在这里查看倒计时。</small>}
      {rows.map(({ goal, days }) => (
        <button key={goal.id} className="goal-countdown" onClick={() => openGoals?.(goal.id)}>
          <span>{goal.title}<small>{goal.targetDate}</small></span>
          <b data-soon={days <= 3}>{days < 0 ? '逾期 ' + -days + ' 天' : days ? '剩 ' + days + ' 天' : '今天到期'}</b>
        </button>
      ))}
    </section>
  );
}
