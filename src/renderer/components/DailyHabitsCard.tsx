import { useState } from 'react';
import { CheckSquare, ChevronRight, Flame, Plus, Trash2 } from 'lucide-react';
import {
  computeHabitStreak,
  DEFAULT_HABITS_CONFIG,
  toggleHabitDate,
  type DailyHabitItem
} from '@shared/habits';
import { api, ipc, notify, report, useSpace } from './ui';

const HABIT_PASTELS = ['mint', 'peach', 'butter', 'lavender', 'sky'] as const;

export function DailyHabitsCard() {
  const { settings, day, refresh } = useSpace();
  const habits: DailyHabitItem[] = settings['habits.config']?.items ?? DEFAULT_HABITS_CONFIG.items;
  const [expanded, setExpanded] = useState(true);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const doneCount = habits.filter((h) => h.completedDates.includes(day)).length;

  async function save(nextItems: DailyHabitItem[], tip?: string) {
    if (busy) return;
    setBusy(true);
    try {
      await ipc(api.settings.updateSection('habits.config', { items: nextItems }));
      refresh();
      if (tip) notify(tip);
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  }

  async function addHabit() {
    const title = draft.replace(/\s+/g, ' ').trim();
    if (!title || busy) return;
    if (habits.length >= 50) {
      notify('每日打卡任务最多支持 50 项');
      return;
    }
    const id =
      globalThis.crypto?.randomUUID?.() ??
      `habit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const next: DailyHabitItem = {
      id,
      title: title.slice(0, 120),
      createdAt: new Date().toISOString(),
      completedDates: []
    };
    setDraft('');
    await save([...habits, next], '已添加每日打卡任务');
  }

  return (
    <section className="habits-card">
      <div className="row">
        <button
          type="button"
          className="habits-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <ChevronRight className="habits-chevron" aria-hidden="true" />
          <CheckSquare />
          <h2>每日打卡</h2>
          <small
            className="habits-progress"
            data-all-done={habits.length > 0 && doneCount === habits.length}
          >
            {habits.length > 0
              ? doneCount === habits.length
                ? `✨ 今日全勤 ${doneCount} / ${habits.length}`
                : `今日 ${doneCount} / ${habits.length}`
              : '自建每日固定小任务'}
          </small>
        </button>
        <span className="grow" />
        <small>打卡记录会自动纳入每晚 AI 日报</small>
      </div>

      <div className="habits-content" data-open={expanded} aria-hidden={!expanded} {...(expanded ? {} : { inert: '' })}>
        <div className="stack" style={{ gap: 8 }}>
          {habits.length > 0 ? (
            <div className="habits-list">
              {habits.map((habit, index) => {
                const done = habit.completedDates.includes(day);
                const streak = computeHabitStreak(habit.completedDates, day);
                const pastel = HABIT_PASTELS[index % HABIT_PASTELS.length];
                return (
                  <div key={habit.id} className="habit-row" data-done={done} data-pastel={pastel}>
                    <input
                      type="checkbox"
                      checked={done}
                      disabled={!expanded || busy}
                      aria-label={'打卡 ' + habit.title}
                      onChange={() =>
                        void save(
                          habits.map((item) =>
                            item.id === habit.id ? toggleHabitDate(item, day) : item
                          )
                        )
                      }
                    />
                    <span className="grow">{done ? <s>{habit.title}</s> : habit.title}</span>
                    {streak > 0 && (
                      <span className="habit-streak" title={`已连续打卡 ${streak} 天`}>
                        <Flame />
                        {streak}天
                      </span>
                    )}
                    <button
                      type="button"
                      title="删除任务"
                      aria-label={'删除每日打卡 ' + habit.title}
                      disabled={!expanded || busy}
                      onClick={() => {
                        if (!confirm(`确定删除每日打卡「${habit.title}」？`)) return;
                        void save(
                          habits.filter((item) => item.id !== habit.id),
                          '已删除每日打卡任务'
                        );
                      }}
                    >
                      <Trash2 />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <small>还没有每日固定任务，在下方添加一条（例如：阅读 30 分钟、运动 20 分钟、代码复盘）。</small>
          )}
          <div className="row" style={{ gap: 8 }}>
            <input
              className="grow"
              value={draft}
              maxLength={120}
              disabled={!expanded || busy}
              placeholder="新增每日固定任务，回车添加…"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void addHabit();
                }
              }}
            />
            <button
              type="button"
              disabled={!expanded || busy || !draft.trim()}
              onClick={() => void addHabit()}
            >
              <Plus />
              添加
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
