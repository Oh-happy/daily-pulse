import { readFileSync } from 'node:fs';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/components/ui', () => ({
  api: { markdown: { listFiles: vi.fn(async () => ({ ok:true, data:[{ periodKey:'2026-01' }, { periodKey:'2026-12' }] })) } },
  useSpace: () => ({
    day: '2026-12-28',
    vault: { exists:true, vaultPath:'/vault', feishuReady:false },
    storageMode:'local',
    version:0
  }),
  useRead: vi.fn(),
  ipc: vi.fn(),
  report: vi.fn(),
  failure: (error: unknown) => String(error)
}));
vi.mock('../../../src/renderer/components/Markdown', () => ({
  MarkdownDualEditor: ({ renderTasks }: { renderTasks: (text:string, save:() => Promise<boolean>, locked:boolean) => React.ReactNode }) =>
    renderTasks('- [ ] 今日待办 📅 2026-12-28\n- [x] 本周完成 📅 2026-12-30\n- [ ] 跨年计划 📅 2027-01-02\n- [ ] 逾期积压 📅 2026-12-27', async () => true, false)
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const componentPath = '../../../src/renderer/components/TaskOverview';
const { WeekReviewStrip, YearCalendar, MonthReviewMatrix, TaskOverview } = await import(componentPath);

const reviews = ['2026-12-28', '2027-01-03'];

describe('task overview period headers', () => {
  it('renders exactly seven distinct Monday-Sunday cells with today highlighted for day scope', () => {
    const html = renderToStaticMarkup(React.createElement(WeekReviewStrip, { day:'2026-12-28', reviews }));
    expect(html).toContain('本周7天复盘');
    expect(html.match(/data-current=/g)).toHaveLength(7);
    expect(html.match(/data-current="true"/g)).toHaveLength(1);
    expect(html).toContain('2026-12-28 · 周一 · 已复盘');
    expect(html).toContain('2027-01-03 · 周日 · 已复盘');
    expect(html).toContain('2026-12-29 · 周二 · 未复盘');
    expect(html).not.toContain('年复盘周历');
  });

  it('keeps the full 53-week calendar and current week for week scope', () => {
    const html = renderToStaticMarkup(React.createElement(YearCalendar, { day:'2026-12-28', reviews }));
    expect(html).toContain('2026 年复盘周历');
    expect(html.match(/>W\d+</g)).toHaveLength(53);
    expect(html).toContain('W53 · 已复盘 1 天');
    expect(html).not.toContain('本周7天复盘');
  });

  it('renders all twelve months from real monthly report indexes and daily coverage', () => {
    const html = renderToStaticMarkup(React.createElement(MonthReviewMatrix, {
      day:'2026-12-28',
      reviews:['2026-01-01','2026-01-02','2026-02-03',...reviews],
      monthlyReports:['2026-01','2026-12']
    }));
    expect(html).toContain('2026 年月报矩阵');
    expect(html.match(/data-current=/g)).toHaveLength(12);
    expect(html.match(/data-current="true"/g)).toHaveLength(1);
    expect(html).toContain('2026-01 · 日报覆盖 2 天 · 已有月报');
    expect(html).toContain('2026-02 · 日报覆盖 1 天 · 暂无月报');
    expect(html).toContain('2026-12 · 日报覆盖 1 天 · 已有月报');
    expect(html).not.toContain('2027-01');
  });

  it('shows an honest twelve-month empty state and loading status without invented reports', () => {
    const html = renderToStaticMarkup(React.createElement(MonthReviewMatrix, {
      day:'2026-12-28', reviews:[], monthlyReports:[], loading:true
    }));
    expect(html).toContain('正在读取月报');
    expect(html.match(/data-report="false"/g)).toHaveLength(12);
    expect(html.match(/日报覆盖 0 天 · 暂无月报/g)).toHaveLength(12);
  });

  it('does not misreport failed monthly indexes as missing reports and offers retry', () => {
    const retry = vi.fn();
    const html = renderToStaticMarkup(React.createElement(MonthReviewMatrix, {
      day:'2026-12-28', reviews:[], monthlyReports:[], error:'读取失败', retry
    }));
    expect(html).toContain('月报索引读取失败');
    expect(html).toContain('月报状态暂不可确认');
    expect(html.match(/月报状态待读取/g)).toHaveLength(12);
    expect(html).toContain('<button type="button">重试</button>');
    expect(html).not.toContain('data-report="true"');
  });
});

describe('task overview scope statistics and lists', () => {
  const props = { reviews:['2026-12-28'], period:'day' as const };
  it('limits the day view to today, its completed work, overdue and today list', () => {
    const html = renderToStaticMarkup(React.createElement(TaskOverview, props));
    expect(html).toContain('data-overview-scope="day"');
    expect(html).toContain('今日截止 1 项');
    expect(html).not.toContain('全部待办');
    expect(html).toContain('今日已完成 0 项');
    expect(html).toContain('今日待办 1 项');
    expect(html).toContain('逾期积压 1 项');
    expect(html).toContain('今日截止任务');
    expect(html).toContain('今日待办');
    expect(html).not.toContain('本周完成');
    expect(html).not.toContain('跨年计划');
    expect(html).not.toContain('年复盘周历');
    expect(html).not.toContain('待办四象限');
  });

  it('shows the ISO-week list and preserves the quick weekly plan entry', () => {
    const html = renderToStaticMarkup(React.createElement(TaskOverview, { ...props, period:'week' }));
    expect(html).toContain('2026 年复盘周历');
    expect(html).toContain('＋ 添加本周计划/目标');
    expect(html).toContain('value="2027-01-03"');
    expect(html).toContain('本周截止 3 项');
    expect(html).toContain('本周已完成 1 项');
    expect(html).toContain('本周待办 2 项');
    expect(html).toContain('本周完成');
    expect(html).toContain('跨年计划');
    expect(html).not.toContain('今日待办 📅');
    expect(html).not.toContain('待办四象限');
  });

  it('clips the month task list at month end while keeping the current month highlighted', () => {
    const html = renderToStaticMarkup(React.createElement(TaskOverview, { ...props, period:'month' }));
    expect(html).toContain('2026 年月报矩阵');
    expect(html).toContain('本月截止 3 项');
    expect(html).toContain('本月已完成 1 项');
    expect(html).toContain('本月待办 2 项');
    expect(html).toContain('今日待办');
    expect(html).toContain('本周完成');
    expect(html).not.toContain('跨年计划 📅');
    expect(html).not.toContain('＋ 添加本周计划/目标');
    expect(html).not.toContain('年复盘周历');
  });
});

describe('task overview row layout', () => {
  it('keeps checkbox, long title and full date in a single label with dedicated columns', () => {
    const html = renderToStaticMarkup(React.createElement(TaskOverview, { period: 'month', reviews }));
    expect(html).toMatch(/<label class="overview-task"><input type="checkbox"[^>]*\/><span>今日待办<\/span><small>2026-12-28<\/small><\/label>/);
    const css = readFileSync(new URL('../../../src/renderer/styles/globals.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.overview-task\s*\{[^}]*grid-template-columns:\s*18px minmax\(0, 1fr\) max-content/);
    expect(css).toMatch(/\.overview-task > input\[type='checkbox'\]\s*\{[^}]*width:\s*18px/);
    expect(css).toMatch(/\.overview-task > span\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.overview-task > small\s*\{[^}]*white-space:\s*nowrap/);
  });
});
