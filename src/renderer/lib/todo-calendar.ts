import { validDate, type RoadmapTask } from './roadmap';

export type TodoFilter = 'pending' | 'today' | 'upcoming' | 'overdue' | 'done' | 'all' | 'date';
type Item = Pick<RoadmapTask, 'done' | 'dueDate'>;

function shift(date: string, days: number) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function shiftMonth(month: string, delta: number) {
  const d = new Date(month + '-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + delta);
  return d.toISOString().slice(0, 7);
}

export function filterTasks<T extends Item>(
  items: T[],
  filter: TodoFilter,
  today: string,
  date?: string
) {
  const end = shift(today, 7);
  return items.filter(({ done, dueDate }) => {
    switch (filter) {
      case 'all':
        return true;
      case 'pending':
        return !done;
      case 'done':
        return done;
      case 'date':
        return !!date && dueDate === date;
      case 'today':
        return !done && dueDate === today;
      case 'overdue':
        return !done && dueDate && dueDate < today;
      case 'upcoming':
        return !done && dueDate && dueDate > today && dueDate <= end;
    }
  });
}

// Monday through Sunday, using UTC arithmetic on local calendar labels.
export function monthGrid(month: string, today: string, items: Item[]) {
  const first = month + '-01';
  if (!validDate(first)) return [];
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const last = shift(shiftMonth(month, 1) + '-01', -1);
  const length = Math.ceil((offset + Number(last.slice(-2))) / 7) * 7;
  const counts = new Map<
    string,
    { total: number; pending: number; done: number; overdue: number }
  >();
  for (const { dueDate, done } of items) {
    if (!dueDate) continue;
    const count = counts.get(dueDate) ?? { total: 0, pending: 0, done: 0, overdue: 0 };
    count.total++;
    if (done) count.done++;
    else {
      count.pending++;
      if (dueDate < today) count.overdue++;
    }
    counts.set(dueDate, count);
  }
  return Array.from({ length }, (_, i) => {
    const date = shift(first, i - offset);
    return {
      date,
      inMonth: date.startsWith(month),
      isToday: date === today,
      ...(counts.get(date) ?? { total: 0, pending: 0, done: 0, overdue: 0 })
    };
  });
}
