import { expect, it } from 'vitest';
import { editTask, tasks } from '../../../src/renderer/lib/roadmap';
import { formatMoodContext, MOODS } from '@shared/habits';
const modulePath = '../../../src/renderer/lib/overview';
const { dayNumber, timePeriods, yearWeeks, reviewWeekDays, yearMonths, inScope, taskStats, taskCards } = await import(modulePath);

it('uses local midnight, Monday, leap month and year boundaries', () => {
  expect(timePeriods(new Date(2024,0,1,0)).map((p: {fraction:number}) => p.fraction)).toEqual([0,0,0,0]);
  const periods = timePeriods(new Date(2024,1,29,12));
  expect(periods[0].fraction).toBe(0.5);
  expect(periods[2].remaining).toBe('1 天');
  expect(periods[3].remaining).toBe('307 天');
  expect(dayNumber('2024-03-01') - dayNumber('2024-02-28')).toBe(2);
  expect(inScope('2027-01-03','2026-12-28','week')).toBe(true);
  expect(inScope('2027-01-04','2026-12-28','week')).toBe(false);
  expect(inScope('2027-01-03','2026-12-28','month')).toBe(false);
});

it('clips coverage to the year, including leap years starting Sunday, without extra report files', () => {
  const cells = yearWeeks('2012-12-31', ['2012-01-01','2012-01-01','2012-01-01.report','2012-02-30','2012-12-31','2013-01-01']);
  expect(cells).toHaveLength(53);
  expect(cells[0].count).toBe(1);
  expect(cells[52]).toEqual({ week:53, current:true, count:1 });
  expect(cells.filter((c: {count:number}) => c.count)).toHaveLength(2);
  expect(yearWeeks('2027-01-01', [])[0].current).toBe(true);
});

it('builds a Monday-Sunday seven-day strip and a real twelve-month report matrix', () => {
  const week = reviewWeekDays('2026-12-28', ['2026-12-28', '2027-01-03', '2027-01-03', '2027-01-04']);
  expect(week).toHaveLength(7);
  expect(week[0]).toEqual({ date:'2026-12-28', weekday:'一', reviewed:true, current:true });
  expect(week[6]).toEqual({ date:'2027-01-03', weekday:'日', reviewed:true, current:false });
  expect(week.map((day: {date:string}) => day.date)).toEqual([
    '2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03'
  ]);
  const months = yearMonths('2026-12-28', ['2026-01-01','2026-01-01','2026-02-01','2027-01-01'],
    ['2026-01','2026-12','2026-13','invalid']);
  expect(months).toHaveLength(12);
  expect(months[0]).toEqual({ key:'2026-01', month:1, current:false, hasReport:true, reviewDays:1 });
  expect(months[1]).toMatchObject({ key:'2026-02', hasReport:false, reviewDays:1 });
  expect(months[11]).toMatchObject({ key:'2026-12', current:true, hasReport:true, reviewDays:0 });
  expect(yearMonths('2026-12-28', [], []).every((month: {hasReport:boolean;reviewDays:number}) => !month.hasReport && !month.reviewDays)).toBe(true);
});

it('keeps each scope statistics and cards restricted to that period', () => {
  const items = tasks('- [ ] today @2026-12-28\n- [x] week @2026-12-30\n- [ ] next @2027-01-02\n- [ ] late @2026-12-27');
  expect(taskStats(items, '2026-12-28', 'day').due.map((item: {displayName:string}) => item.displayName)).toEqual(['today']);
  expect(taskStats(items, '2026-12-28', 'week').due.map((item: {displayName:string}) => item.displayName)).toEqual(['today','week','next']);
  expect(taskStats(items, '2026-12-28', 'month').due.map((item: {displayName:string}) => item.displayName)).toEqual(['today','week','late']);
  for (const scope of ['day','week','month'] as const) {
    const cards = taskCards(items, '2026-12-28', scope, true);
    expect(cards.find((card: {id:string}) => card.id === scope)?.items).toHaveLength(scope === 'day' ? 1 : scope === 'week' ? 3 : 3);
    expect(cards.find((card: {id:string}) => card.id === 'overdue')?.items).toHaveLength(1);
  }
});

it('groups pending tasks by urgency and priority and preserves markdown and plan IDs', () => {
  const raw = 'intro\r\n## 重点\r\n- [ ] A @2026-12-27 <!-- plan-id:12345678-1234-1234-1234-123456789abc -->\r\n- [ ] B\r\n## 杂事\r\n- [ ] C @2026-12-31\r\n- [ ] D @2027-01-10\r\n- [x] E @2027-01-01';
  const rows = tasks(raw);
  const stats = taskStats(rows,'2026-12-28','week');
  expect(stats.quadrants.map((q: unknown[]) => q.length)).toEqual([1,1,1,1]);
  expect(stats.overdue).toEqual([rows[0]]);
  expect(stats.rate).toBe(50);
  expect(taskStats([], '2026-12-28','day').rate).toBe(0);
  expect(editTask(raw,rows[0].index,true)).toBe(raw.replace('[ ] A','[x] A'));
});

it('accepts only the four moods on valid dates and ignores missing values', () => {
  for (const mood of MOODS) expect(formatMoodContext({'2024-02-29':mood},'2024-02-29')).toContain(mood);
  expect(formatMoodContext(undefined,'2024-02-29')).toBe('');
  expect(formatMoodContext({'2023-02-29':'忙碌'},'2023-02-29')).toBe('');
  expect(formatMoodContext({'2024-02-29':'invalid'},'2024-02-29')).toBe('');
});

it('keeps every task detail filter aligned with its count after checkbox saves', () => {
  const day = '2026-12-28';
  const raw = '- [ ] today @2026-12-28\n- [x] next @2027-01-02\n- [ ] late @2026-12-27\n- [ ] undated';
  const get = (text: string, id: string, dashboard = true) =>
    taskCards(tasks(text),day,'week',dashboard).find((c: {id:string}) => c.id === id)?.items
      .map((t: {displayName:string}) => t.displayName);
  expect(get(raw,'pending')).toEqual(['today','late','undated']);
  expect(get(raw,'week')).toEqual(['today','next']);
  expect(get(raw,'overdue')).toEqual(['late']);
  expect(get(raw,'open')).toEqual(['today']);
  expect(get(raw,'done')).toEqual(['next']);
  expect(get(raw,'month',false)).toEqual(['today','late']);
  expect(get(raw,'day',false)).toEqual(['today']);
  const saved = editTask(raw,0,true);
  expect(get(saved,'open')).toEqual([]);
  expect(get(saved,'done')).toEqual(['today','next']);
  expect(get(saved,'pending')).toEqual(['late','undated']);
  expect(get(editTask(saved,2,true),'overdue')).toEqual([]);
});
