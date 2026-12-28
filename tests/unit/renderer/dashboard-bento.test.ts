import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/components/ui', () => ({
  Action: ({ children }: { children: React.ReactNode }) => React.createElement('button', null, children),
  api: {
    collectors:{ getCatalog:vi.fn() },
    markdown:{},
    wechat:{},
    appTracker:{}
  }, ipc:vi.fn(), notify:vi.fn(), stamp:(value:string) => value,
  useRead:vi.fn(() => undefined), useTick:vi.fn(() => 0), Usage:() => React.createElement('span',null,'专注详情'),
  canLeave:() => true,
  useSpace:() => ({
    day:'2026-12-28', version:0, vault:{ exists:true, feishuReady:true }, storageMode:'local',
    go:vi.fn(), refresh:vi.fn(), settings:{}, openDaily:vi.fn(), openGoals:vi.fn(), openMemo:vi.fn()
  })
}));
vi.mock('../../../src/renderer/components/TaskOverview', () => ({
  ScopePicker:() => React.createElement('div',null,'日周月切换'), TaskOverview:() => null,
  useReviewDays:() => ['2026-12-28']
}));
vi.mock('../../../src/renderer/components/useWorkReport', () => ({ useWorkReport:() => ({ path:'Daily/2026-12-28.report.md' }) }));
vi.mock('../../../src/renderer/components/Notes', () => ({ useNotes:() => [] }));
vi.mock('../../../src/renderer/components/DashboardMemoCard', () => ({ DashboardMemoCard:() => React.createElement('div',null,'四维度随手记卡片') }));
vi.mock('../../../src/renderer/components/DailyHabitsCard', () => ({ DailyHabitsCard:() => React.createElement('div',null,'每日打卡交互') }));
vi.mock('../../../src/renderer/components/InsightsWidgets', () => ({
  CategoryBreakdownBar:() => React.createElement('div',null,'今日专注时间分布'),
  DailyScoreStrip:() => React.createElement('div',null,'今日状态分与情绪点选'),
  ReviewHeatmap:() => React.createElement('div',null,'当月复盘热力日历'),
  CountdownCard:() => React.createElement('div',null,'目标倒计时'),
  TimeAwarenessCard:() => React.createElement('div',null,'时间感知4层同心环与进度条')
}));
vi.mock('../../../src/renderer/components/Generate', () => ({ Generate:() => null, readReportMode:() => 'personal_review' }));
vi.mock('../../../src/renderer/components/Markdown', () => ({ Markdown:() => null }));
vi.mock('../../../src/renderer/components/FeishuDocEditor', () => ({ CloudLink:() => null }));
vi.mock('../../../src/renderer/components/WeChatImportPanel', () => ({ WeChatImportPanel:() => null }));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const pagePath = '../../../src/renderer/pages/DashboardPage';
const { default: Dashboard } = await import(pagePath);

describe('dashboard daily Bento workbench', () => {
  it('keeps four clickable KPI cards and all four requested Bento pairs in order', () => {
    const html = renderToStaticMarkup(React.createElement(Dashboard));
    expect(html).toContain('class="metrics"');
    expect(html.match(/class="detail-card"/g)).toHaveLength(4);
    for (const label of ['Git 提交','AI 会话','专注分钟','随手记']) expect(html).toContain(label);
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(3);
    expect(html).toContain('class="dashboard-bento"');
    expect(html.match(/dashboard-bento-card/g)).toHaveLength(8);
    const ordered = [
      '时间感知4层同心环与进度条','今日状态分与情绪点选','目标倒计时',
      '四维度随手记卡片','每日打卡交互','当月复盘热力日历','今日专注时间分布',
      '日报预览','日程与待办'
    ];
    expect(ordered.map(label => html.indexOf(label))).toEqual([...ordered.map(label => html.indexOf(label))].sort((a,b) => a-b));
    expect(ordered.every(label => html.indexOf(label) >= 0)).toBe(true);
    expect(html).toContain('采集源状态');
    expect(html).toContain('管理来源');
  });

  it('keeps header generation, import, navigation and long-content preview containers', () => {
    const html = renderToStaticMarkup(React.createElement(Dashboard));
    expect(html).toContain('日周月切换');
    expect(html).toContain('导入微信记录');
    expect(html).toContain('采集今日数据');
    expect(html).toContain('复盘总结');
    expect(html.match(/class="preview"/g)).toHaveLength(2);
    expect(html).toContain('生成日报后，在这里查看摘要。');
    expect(html).toContain('采集日历与任务后，在这里查看安排。');
  });
});
