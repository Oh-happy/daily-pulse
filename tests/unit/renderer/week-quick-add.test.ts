import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';
const modulePath = '../../../src/renderer/lib/week-quick-add';
const { appendWeeklyPlan, isoWeekKey, sundayOfWeek, weeklyGoalValues } = await import(modulePath);
const roadmapPath = '../../../src/renderer/lib/roadmap';
const overviewPath = '../../../src/renderer/lib/overview';
const { tasks } = await import(roadmapPath);
const { taskStats } = await import(overviewPath);

vi.mock('../../../src/renderer/components/ui', () => ({
  useSpace: () => ({ day: '2026-12-28', openGoals: vi.fn() }),
  notify: vi.fn(),
  failure: (error: unknown) => String(error)
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const componentPath = '../../../src/renderer/components/WeeklyQuickAdd';
const { WeeklyQuickAdd } = await import(componentPath);

describe('weekly date boundaries', () => {
  it('defaults to the Sunday of the same Monday-Sunday week, including Sunday and year crossings', () => {
    expect(sundayOfWeek('2026-12-28')).toBe('2027-01-03');
    expect(sundayOfWeek('2027-01-03')).toBe('2027-01-03');
    expect(sundayOfWeek('2024-02-29')).toBe('2024-03-03');
    expect(sundayOfWeek('2024-12-30')).toBe('2025-01-05');
    expect(sundayOfWeek('2025-01-01')).toBe('2025-01-05');
    expect(sundayOfWeek('invalid')).toBe('invalid');
  });

  it('uses ISO week-year for quarterly goal targets', () => {
    expect(isoWeekKey('2026-12-28')).toBe('2026-W53');
    expect(isoWeekKey('2027-01-03')).toBe('2026-W53');
    expect(isoWeekKey('2027-01-04')).toBe('2027-W01');
    expect(weeklyGoalValues('2026-12-28', '  本周完成架构复盘  ')).toEqual({ title: '本周完成架构复盘', targetDate: '2026-W53' });
    expect(weeklyGoalValues('2026-12-28', ' \n ')).toBeNull();
  });
});

describe('weekly roadmap append and immediate statistics refresh', () => {
  it('appends to the existing 本周待办 group with default Sunday, preserving CRLF and other tasks', () => {
    const source = '# Plans\r\n## 本周待办\r\n- [ ] 原有 📅 2026-12-30\r\n## 长期目标\r\n- [ ] 保留\r\n';
    const due = sundayOfWeek('2026-12-28');
    const next = appendWeeklyPlan(source, '新计划', due)!;
    expect(next).toContain('- [ ] 新计划 📅 2027-01-03\r\n- [ ] 原有');
    const before = taskStats(tasks(source), '2026-12-28', 'week');
    const after = taskStats(tasks(next), '2026-12-28', 'week');
    expect(after.due).toHaveLength(before.due.length + 1);
    expect(after.pending).toHaveLength(before.pending.length + 1);
  });

  it('creates the standard group in an empty roadmap and rejects invalid or duplicate submissions', () => {
    expect(appendWeeklyPlan('', '新计划', '2027-01-03')).toBe('## 本周待办\n- [ ] 新计划 📅 2027-01-03\n');
    for (const title of ['', '   ', '一行\n两行']) expect(appendWeeklyPlan('', title, '2027-01-03')).toBeNull();
    expect(appendWeeklyPlan('', '合法标题', '2027-02-30')).toBeNull();
    const unchanged = '## 本周待办\n- [ ] 完成';
    expect(appendWeeklyPlan(unchanged, '', '2027-01-03')).toBeNull();
  });
});

describe('weekly quick entry rendering', () => {
  const props = { text: '', save: vi.fn(async () => true), locked: false };
  it('renders a compact single-line title/date/action/goal entry and uses Sunday by default', () => {
    const html = renderToStaticMarkup(React.createElement(WeeklyQuickAdd, props));
    expect(html).toContain('aria-label="本周计划或目标标题"');
    expect(html).toContain('placeholder="＋ 添加本周计划/目标"');
    expect(html).toContain('aria-label="本周计划截止日期"');
    expect(html).toContain('value="2027-01-03"');
    expect(html).toContain('新建周目标');
    expect(html).toContain('管理目标');
    expect(html).toContain('添加');
  });

  it('disables blank submissions and all writes while roadmap conflict protection is locked', () => {
    const html = renderToStaticMarkup(React.createElement(WeeklyQuickAdd, { ...props, locked: true }));
    expect(html.match(/<input/g)?.length).toBe(2);
    expect(html.match(/<input[^>]*disabled/g)?.length).toBe(2);
    expect(html).toContain('请先处理 roadmap.md 的外部修改或未保存内容');
    expect(html).toContain('aria-label="本周计划或目标标题"');
  });
});
