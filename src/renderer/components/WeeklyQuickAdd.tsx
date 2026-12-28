import { LoaderCircle, Plus, Target } from 'lucide-react';
import { useRef, useState } from 'react';
import { appendWeeklyPlan, sundayOfWeek } from '../lib/week-quick-add';
import { failure, notify, useSpace } from './ui';

export function WeeklyQuickAdd({ text, save, locked }: {
  text: string;
  save: (text: string) => Promise<boolean>;
  locked: boolean;
}) {
  const { day, openGoals } = useSpace();
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState(() => sundayOfWeek(day));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [goalBusy, setGoalBusy] = useState(false);
  const submitting = useRef(false);
  const titleRef = useRef('');

  async function submit() {
    const value = titleRef.current;
    const next = appendWeeklyPlan(text, value, dueDate);
    if (!next || busy || submitting.current || locked) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      if (await save(next)) {
        titleRef.current = '';
        setTitle('');
        setDueDate(sundayOfWeek(day));
        notify('本周计划已添加，任务与统计已刷新');
      } else {
        setError('本周计划未保存，内容已保留。请解决文件冲突或点击重试。');
      }
    } catch (cause) {
      setError(failure(cause));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function createGoal() {
    if (!titleRef.current.trim() || goalBusy) return;
    setGoalBusy(true);
    setError('');
    try {
      openGoals?.('new-week:' + encodeURIComponent(titleRef.current));
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setGoalBusy(false);
    }
  }

  return <section className="week-quick-add" aria-label="快速创建本周计划与目标">
    <div className="row week-quick-add-row">
      <Plus aria-hidden="true" />
      <input className="grow" aria-label="本周计划或目标标题" maxLength={500}
        placeholder="＋ 添加本周计划/目标" value={title} disabled={busy || locked}
        onChange={event => { titleRef.current = event.target.value; setTitle(event.target.value); setError(''); }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.shiftKey) {
            event.preventDefault();
            void submit();
          }
        }} />
      <input type="date" aria-label="本周计划截止日期" min="1900-01-01" max="9999-12-31"
        title="默认当前周周日" value={dueDate} disabled={busy || locked}
        onChange={event => setDueDate(event.target.value)} />
      <button type="button" className="primary" disabled={!title.trim() || busy || locked || !dueDate}
        aria-busy={busy} onClick={() => void submit()}>{busy ? <LoaderCircle className="animate-spin" /> : null}添加</button>
      <button type="button" title="以当前标题新建本周季度目标" disabled={!title.trim() || busy || goalBusy || locked}
        aria-busy={goalBusy} onClick={() => void createGoal()}><Target />新建周目标</button>
      <button type="button" title="在目标与计划中创建目标" disabled={busy || goalBusy}
        onClick={() => openGoals?.()}>管理目标</button>
    </div>
    {locked && <small>请先处理 roadmap.md 的外部修改或未保存内容。</small>}
    {error && <small className="week-quick-add-error" role="alert">{error}</small>}
  </section>;
}
