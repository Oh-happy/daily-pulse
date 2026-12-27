import { expect, it } from 'vitest';
const modulePath = '../../../src/renderer/lib/todo-calendar';
const { monthGrid, shiftMonth, filterTasks } = await import(modulePath);
const day = '2024-02-29';
const items = [
  { done: false, dueDate: '2024-02-28' },
  { done: true, dueDate: '2024-02-28' },
  { done: false, dueDate: day },
  { done: true, dueDate: day },
  { done: false, dueDate: '2024-03-01' },
  { done: false, dueDate: '2024-03-07' },
  { done: false, dueDate: '2024-03-08' },
  { done: true, dueDate: '2024-03-02' },
  { done: false }
];

it('pads whole weeks and counts pending, overdue and completed tasks even across months', () => {
  const grid = monthGrid('2024-02', day, items);
  expect(grid).toHaveLength(35);
  expect(grid[0]).toMatchObject({ date: '2024-01-29', inMonth: false, isToday: false, total: 0 });
  expect(grid[30]).toMatchObject({ date: '2024-02-28', total: 2, pending: 1, done: 1, overdue: 1 });
  expect(grid[31]).toEqual({
    date: day,
    inMonth: true,
    isToday: true,
    total: 2,
    pending: 1,
    done: 1,
    overdue: 0
  });
  expect(grid[32]).toMatchObject({
    date: '2024-03-01',
    inMonth: false,
    total: 1,
    pending: 1,
    overdue: 0
  });
  expect(grid[34].date).toBe('2024-03-03');
  expect(monthGrid('2024-12', day, items)).toHaveLength(42);
  expect(monthGrid('2021-02', day, items)).toHaveLength(28);
  expect(shiftMonth('2024-01', -1)).toBe('2023-12');
  expect(shiftMonth('2024-12', 1)).toBe('2025-01');
});

it('filters without dropping undated tasks from pending or including today in the next seven days', () => {
  const cases: Record<string, number[]> = {
    pending: [0, 2, 4, 5, 6, 8],
    today: [2],
    upcoming: [4, 5],
    overdue: [0],
    done: [1, 3, 7],
    date: [0, 1],
    all: [0, 1, 2, 3, 4, 5, 6, 7, 8]
  };
  for (const [filter, indices] of Object.entries(cases)) {
    expect(filterTasks(items, filter, day, '2024-02-28')).toEqual(indices.map((i) => items[i]));
  }
  expect(filterTasks(items, 'date', day)).toEqual([]);
});
