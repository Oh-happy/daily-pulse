import { describe, expect, it } from 'vitest';
import { MILESTONES_BLOCK_END, MILESTONES_BLOCK_START } from '@shared/constants/markers';
import { detectAiProduct } from '@shared/constants/ai-products';
import { renderTemplate } from '@main/ai';
import {
  buildDailyContext,
  buildMonthlyContext,
  extractMilestonesFromOutput,
  getPreviousMonth,
  scrubContextText
} from '@main/pipeline';

describe('ContextBuilder & Prompt Template Helpers', () => {
  it('computes previous month correctly across year boundaries', () => {
    expect(getPreviousMonth('2026-12')).toBe('2026-11');
    expect(getPreviousMonth('2026-01')).toBe('2025-12');
    expect(getPreviousMonth('2020-02')).toBe('2020-01');
  });

  it('scrubs secrets and enforces character budgets on oversized collector data', () => {
    const scrubbed = scrubContextText(
      'key=sk-1234567890abcdef token=mysecret ghp_1234567890abcdef AIzaSyTestSecretKey1234567890'
    );
    expect(scrubbed).not.toContain('1234567890abcdef');
    expect(scrubbed).not.toContain('mysecret');
    expect(scrubbed).not.toContain('AIzaSyTestSecretKey1234567890');

    const manyCommits = Array.from({ length: 200 }, (_, i) => ({
      id: `c-${i}`,
      source: 'git' as const,
      category: 'commit',
      title: `feat: commit number ${i} ${'detail '.repeat(10)}`,
      summary: `summary ${i}`
    }));

    const ctx = buildDailyContext({
      targetDate: '2026-12-27',
      snapshots: [
        {
          collectorId: 'git',
          targetDate: '2026-12-27',
          status: 'success',
          items: manyCommits,
          stats: { count: 200 },
          warnings: [],
          collectedAt: '2026-12-27T12:00:00Z'
        }
      ],
      quickNotes: [],
      roadmap: null,
      budgetChars: 3_000
    });

    expect(ctx.collectedContext.length).toBeLessThanOrEqual(3_000);
    expect(ctx.collectedContext).toContain('省略');

    const emptyCtx = buildDailyContext({
      targetDate: '2026-12-27',
      snapshots: [],
      quickNotes: [],
      roadmap: null
    });
    expect(emptyCtx.collectedContext).toContain('无自动采集记录');
  });

  it('extracts milestones cleanly, handles fenced JSON, and gracefully degrades on invalid JSON', () => {
    const valid = [
      '## 本月核心成果总览',
      '- 完成 DailyPulse 后端闭环',
      '',
      MILESTONES_BLOCK_START,
      '```json',
      JSON.stringify([
        {
          title: '搭建 AI 流水线',
          category: 'breakthrough',
          description: '支持 Magpie / API / CLI 三引擎切换',
          evidence: '2026-12-27 集成测试通过'
        },
        {
          title: '未知分类自动归并',
          category: 'invalid_cat',
          description: '回退为 delivery',
          evidence: '单测'
        }
      ]),
      '```',
      MILESTONES_BLOCK_END
    ].join('\n');

    const extracted = extractMilestonesFromOutput(valid);
    expect(extracted.cleanMarkdown).toContain('完成 DailyPulse 后端闭环');
    expect(extracted.cleanMarkdown).not.toContain(MILESTONES_BLOCK_START);
    expect(extracted.cleanMarkdown).not.toContain('搭建 AI 流水线');
    expect(extracted.milestones).toHaveLength(2);
    expect(extracted.milestones[0].category).toBe('breakthrough');
    expect(extracted.milestones[1].category).toBe('delivery');

    const broken = `## 报告\n内容\n${MILESTONES_BLOCK_START}\n{not valid json}\n${MILESTONES_BLOCK_END}`;
    const degraded = extractMilestonesFromOutput(broken);
    expect(degraded.cleanMarkdown).toBe('## 报告\n内容');
    expect(degraded.milestones).toEqual([]);
    expect(degraded.parseWarning).toBeTruthy();

    const truncated = `## 报告\n正文完成\n${MILESTONES_BLOCK_START}\n[{"title":"半截JSON"`;
    const stripped = extractMilestonesFromOutput(truncated);
    expect(stripped.cleanMarkdown).toBe('## 报告\n正文完成');
    expect(stripped.cleanMarkdown).not.toContain(MILESTONES_BLOCK_START);
    expect(stripped.cleanMarkdown).not.toContain('半截JSON');
    expect(stripped.milestones).toEqual([]);
    expect(stripped.parseWarning).toBeTruthy();
  });

  it('allocates monthly context fairly across 30 oversized days so late-month entries and summary footer survive', () => {
    const dailyEntries = Array.from({ length: 30 }, (_, i) => {
      const day = String(i + 1).padStart(2, '0');
      return {
        date: `2026-12-${day}`,
        aiSummary: `第${day}日总结 ` + '内'.repeat(300),
        userReflection: `第${day}日反思 ` + '思'.repeat(250)
      };
    });

    const ctx = buildMonthlyContext({
      targetMonth: '2026-12',
      dailyEntries,
      previousMonthSummary: null,
      monthlyAppStats: {
        periodKey: '2026-12',
        totalActiveSec: 0,
        apps: []
      },
      previousMonthAppStats: null,
      roadmap: null,
      existingMilestones: [],
      existingMilestonesMarkdown: null,
      quickNotesCount: 42,
      budgetChars: 6_000
    });

    for (const day of ['01', '15', '28', '29', '30']) {
      expect(ctx.dailySummaries).toContain(`2026-12-${day}`);
      expect(ctx.userReflections).toContain(`2026-12-${day}`);
    }
    expect(ctx.dailySummaries).toContain('本月随手记总数：42 条');
  });

  it('detects mainstream AI products and aggregates daily and monthly AI collaboration duration', () => {
    expect(detectAiProduct('WorkBuddy')).toMatchObject({ id: 'workbuddy', category: 'coding' });
    expect(detectAiProduct('CodeBuddy')).toMatchObject({ id: 'workbuddy' });
    expect(detectAiProduct('豆包')).toMatchObject({ id: 'doubao' });
    expect(detectAiProduct('千问办公')).toMatchObject({ id: 'qianwen' });
    expect(detectAiProduct('腾讯元宝')).toMatchObject({ id: 'yuanbao' });
    expect(detectAiProduct('Kimi')).toMatchObject({ id: 'kimi' });
    expect(detectAiProduct('DeepSeek')).toMatchObject({ id: 'deepseek' });
    expect(detectAiProduct('Trae')).toMatchObject({ id: 'trae' });
    expect(detectAiProduct('Cursor')).toMatchObject({ id: 'cursor' });
    expect(detectAiProduct('浏览器', 'Kimi - 工作助手')).toMatchObject({ id: 'kimi' });
    expect(detectAiProduct('文本编辑器', '普通需求评审')).toBeNull();

    const apps = [
      { appId: 'workbuddy', appName: 'WorkBuddy', totalDurationSec: 2700 },
      { appId: 'doubao', appName: '豆包', totalDurationSec: 1200 },
      { appId: 'qwen', appName: '千问办公', totalDurationSec: 900 },
      { appId: 'kimi', appName: 'Kimi', totalDurationSec: 600 },
      { appId: 'editor', appName: '文本编辑器', totalDurationSec: 3000 }
    ].map((app) => ({ ...app, percentage: 1, topWindowTitles: [], hourlyDistribution: [] }));
    const daily = buildDailyContext({
      targetDate: '2026-12-27',
      snapshots: [{
        collectorId: 'app_tracker', targetDate: '2026-12-27', status: 'success',
        items: apps.map((app) => ({
          id: app.appId, source: 'app_tracker', category: 'app_usage', title: app.appName,
          summary: '已脱敏', metrics: { totalDurationSec: app.totalDurationSec, percentage: 1 }
        })),
        stats: { totalActiveSec: 8400 }, warnings: [], collectedAt: '2026-12-27T12:00:00Z'
      }],
      quickNotes: [], roadmap: null
    });
    expect(daily.collectedContext).toContain('AI 工具协作：WorkBuddy / CodeBuddy 45分钟、豆包 20分钟、千问办公 / 通义千问 15分钟、Kimi 10分钟');

    const monthly = buildMonthlyContext({
      targetMonth: '2026-12', dailyEntries: [], previousMonthSummary: null,
      monthlyAppStats: { periodKey: '2026-12', totalActiveSec: 8400, apps },
      previousMonthAppStats: null, roadmap: null, existingMilestones: [],
      existingMilestonesMarkdown: null, quickNotesCount: 0
    });
    expect(monthly.monthlyAppStats).toContain('AI 工具协作：WorkBuddy / CodeBuddy 45分钟、豆包 20分钟、千问办公 / 通义千问 15分钟、Kimi 10分钟');
  });

  it('performs single-pass template rendering without double-interpolating user text', () => {
    const rendered = renderTemplate('日期={{date}}，笔记={{user_notes}}', {
      date: '2026-12-27',
      user_notes: '原样保留 {{date}} 文本'
    });
    expect(rendered).toBe('日期=2026-12-27，笔记=原样保留 {{date}} 文本');
  });

  it('injects scrubbed long-term goals alongside roadmap for daily and monthly contexts while preserving legacy behavior when omitted', () => {
    const roadmap = '## 本周待办\n- [ ] 完成任务 11';
    const goals = [
      '## 长期愿景',
      '### 打造稳定本地知识复盘系统',
      '- 状态：进行中',
      '- 计划：形成可核验的发布记录 <!-- goal-plan:v1:%7BOPAQUE_PLAN_AND_TASK_IDS%7D -->',
      '- 备注：token=supersecretgoalvalue'
    ].join('\n');

    const dailyWithoutGoals = buildDailyContext({
      targetDate: '2026-12-27',
      snapshots: [],
      quickNotes: [],
      roadmap
    });
    expect(dailyWithoutGoals.existingRoadmap).toBe(roadmap);
    expect(dailyWithoutGoals.existingRoadmap).not.toContain('Plans/goals.md');

    const dailyWhitespaceGoals = buildDailyContext({
      targetDate: '2026-12-27',
      snapshots: [],
      quickNotes: [],
      roadmap: null,
      goals: '   \n\t '
    });
    expect(dailyWhitespaceGoals.existingRoadmap).toBe('暂无 Plans/roadmap.md 路线图。');

    const dailyWithBoth = buildDailyContext({
      targetDate: '2026-12-27',
      snapshots: [],
      quickNotes: [],
      roadmap,
      goals
    });
    expect(dailyWithBoth.existingRoadmap).toContain('点评今日工作是否真正推进了长期目标');
    expect(dailyWithBoth.existingRoadmap).toContain('### 长期目标与计划（Plans/goals.md）');
    expect(dailyWithBoth.existingRoadmap).toContain('打造稳定本地知识复盘系统');
    expect(dailyWithBoth.existingRoadmap).toContain('### 待办与路线图（Plans/roadmap.md）');
    expect(dailyWithBoth.existingRoadmap).toContain('完成任务 11');
    expect(dailyWithBoth.existingRoadmap).not.toContain('supersecretgoalvalue');
    expect(dailyWithBoth.existingRoadmap).toContain('形成可核验的发布记录');
    expect(dailyWithBoth.existingRoadmap).not.toMatch(/goal-plan:v1|OPAQUE_PLAN_AND_TASK_IDS/);

    const dailyGoalsOnly = buildDailyContext({
      targetDate: '2026-12-27',
      snapshots: [],
      quickNotes: [],
      roadmap: null,
      goals,
      budgetChars: 3_000
    });
    expect(dailyGoalsOnly.existingRoadmap).toContain('### 长期目标与计划（Plans/goals.md）');
    expect(dailyGoalsOnly.existingRoadmap).not.toContain('### 待办与路线图（Plans/roadmap.md）');
    expect(dailyGoalsOnly.existingRoadmap.length).toBeLessThanOrEqual(450);

    const monthlyWithoutGoals = buildMonthlyContext({
      targetMonth: '2026-12',
      dailyEntries: [],
      previousMonthSummary: null,
      monthlyAppStats: { periodKey: '2026-12', totalActiveSec: 0, apps: [] },
      previousMonthAppStats: null,
      roadmap,
      existingMilestones: [],
      existingMilestonesMarkdown: null,
      quickNotesCount: 0
    });
    expect(monthlyWithoutGoals.roadmap).toBe(roadmap);
    expect(monthlyWithoutGoals.roadmap).not.toContain('Plans/goals.md');

    const monthlyWithBoth = buildMonthlyContext({
      targetMonth: '2026-12',
      dailyEntries: [],
      previousMonthSummary: null,
      monthlyAppStats: { periodKey: '2026-12', totalActiveSec: 0, apps: [] },
      previousMonthAppStats: null,
      roadmap,
      goals,
      existingMilestones: [],
      existingMilestonesMarkdown: null,
      quickNotesCount: 0
    });
    expect(monthlyWithBoth.roadmap).toContain('复盘本月工作对长期目标的实际推进度');
    expect(monthlyWithBoth.roadmap).toContain('### 长期目标与计划（Plans/goals.md）');
    expect(monthlyWithBoth.roadmap).toContain('打造稳定本地知识复盘系统');
    expect(monthlyWithBoth.roadmap).toContain('形成可核验的发布记录');
    expect(monthlyWithBoth.roadmap).not.toMatch(/goal-plan:v1|OPAQUE_PLAN_AND_TASK_IDS/);
    expect(monthlyWithBoth.roadmap).toContain('### 待办与路线图（Plans/roadmap.md）');
    expect(monthlyWithBoth.roadmap).toContain('完成任务 11');
    expect(monthlyWithBoth.roadmap).not.toContain('supersecretgoalvalue');

    const monthlyOversized = buildMonthlyContext({
      targetMonth: '2026-12',
      dailyEntries: [],
      previousMonthSummary: null,
      monthlyAppStats: { periodKey: '2026-12', totalActiveSec: 0, apps: [] },
      previousMonthAppStats: null,
      roadmap: '路线图内容'.repeat(200),
      goals: '长期目标内容'.repeat(200),
      existingMilestones: [],
      existingMilestonesMarkdown: null,
      quickNotesCount: 0,
      budgetChars: 6_000
    });
    expect(monthlyOversized.roadmap).toContain('### 长期目标与计划（Plans/goals.md）');
    expect(monthlyOversized.roadmap).toContain('### 待办与路线图（Plans/roadmap.md）');
    expect(monthlyOversized.roadmap.length).toBeLessThanOrEqual(600);
  });
});

it('skips the empty goals template and includes the suffix in tiny roadmap budgets', async () => {
  const modulePath = '../../../src/renderer/lib/goals';
  const { serializeGoalsMarkdown } = await import(modulePath);
  const base = { targetDate: '2026-12-27', snapshots: [], quickNotes: [], roadmap: '路线图' };
  expect(buildDailyContext({ ...base, goals: serializeGoalsMarkdown([]) }).existingRoadmap).toBe('路线图');
  for (const budgetChars of [0, 7, 40, 125, 800]) {
    for (const goals of [null, '一'.repeat(200)]) {
      const { existingRoadmap } = buildDailyContext({ ...base, roadmap: '工作'.repeat(300), budgetChars, goals });
      expect(existingRoadmap.length).toBeLessThanOrEqual(Math.floor(budgetChars * 0.15));
    }
  }
});

it('reserves space for handwriting after a long capture and cleans tags', () => {
  const result = buildDailyContext({
    targetDate: '2026-12-28', snapshots: [], roadmap: null,
    quickNotes: [
      { content: '文'.repeat(20000), tags: ['网页摘录'], category: 'memo' },
      { content: '手写计划', tags: ['{{API_KEY_f5kujayk}}'], category: 'memo' }
    ] as never
  });
  expect(result.userNotes).toContain('手写计划');
  expect(result.userNotes).not.toContain('ASIA');
  expect(result.userNotes.length).toBeLessThanOrEqual(9600);
});

it('includes substantive personal reflections while skipping blank templates and redacting secrets', async () => {
  const { initialReflection } = await import('@shared/initial-reflection');
  const emptyDaily = buildDailyContext({
    targetDate: '2026-12-28',
    snapshots: [],
    quickNotes: [],
    roadmap: null,
    personalReflection: initialReflection.daily
  });
  expect(emptyDaily.personalReflection).toBe('');

  const richDaily = buildDailyContext({
    targetDate: '2026-12-28',
    snapshots: [],
    quickNotes: [],
    roadmap: null,
    personalReflection: '## ✍️ 今日反思与总结\n\n提前写下的关键思考 sk-1234567890abcdef1234567890abcdef'
  });
  expect(richDaily.personalReflection).toContain('用户已写当日个人反思');
  expect(richDaily.personalReflection).toContain('提前写下的关键思考');
  expect(richDaily.personalReflection).not.toContain('sk-1234567890abcdef');

  const monthlyCtx = buildMonthlyContext({
    targetMonth: '2026-12',
    dailyEntries: [
      { date: '2026-12-01', aiSummary: '日报1', userReflection: initialReflection.daily },
      { date: '2026-12-02', aiSummary: '日报2', userReflection: '## ✍️ 今日反思与总结\n\n真实日反思' }
    ],
    currentMonthReflection: '## ✍️ 本月自评与复盘\n\n提前写下的月度感悟',
    previousMonthSummary: null,
    monthlyAppStats: { periodKey: '2026-12', totalActiveSec: 0, apps: [] },
    previousMonthAppStats: null,
    roadmap: null,
    existingMilestones: [],
    existingMilestonesMarkdown: null,
    quickNotesCount: 0
  });
  expect(monthlyCtx.userReflections).toContain('提前写下的月度感悟');
  expect(monthlyCtx.userReflections).toContain('真实日反思');
  expect(monthlyCtx.userReflections).not.toContain('2026-12-01 手写反思');
});

it('never feeds legacy whole-session snapshots or wrong-day AI snippets into the daily prompt', () => {
  const date = '2026-12-28';
  const timestamp = new Date(date+'T12:00:00').toISOString();
  const historical = new Date('2026-12-22T12:00:00').toISOString();
  const make = (title: string, when: string, evidence?: string): import('@shared/types/collector').CollectedItem => ({
    id:title, source:'ai_sessions' as const, category:'ai_session', title, summary:title,
    timestamp:when, metrics: evidence ? {agent:'codex', dateEvidence:evidence} : {agent:'codex'}
  });
  const old = { collectorId:'ai_sessions' as const, targetDate:date,status:'success' as const,
    items:[make('OLD SNAPSHOT TASK',timestamp)],stats:{},warnings:[],collectedAt:timestamp };
  const base = { targetDate:date,quickNotes:[],roadmap:null };
  const legacy = buildDailyContext({...base,snapshots:[old]});
  expect(legacy.collectedContext).not.toContain('OLD SNAPSHOT TASK');
  expect(legacy.collectedContext).toContain('旧缓存');
  expect(legacy.totalItems).toBe(0);
  const fresh = buildDailyContext({...base,snapshots:[{ ...old,stats:{dateEvidenceVersion:3},
    items:[make('CURRENT EVENT',timestamp,'event'),make('HISTORICAL EVENT',historical,'event'),
      make('OLD TITLE IN METADATA',timestamp,'metadata'),make('UNPROVEN TITLE',timestamp)]
  }]});
  expect(fresh.totalItems).toBe(2);
  expect(fresh.collectedContext).toContain('CURRENT EVENT');
  expect(fresh.collectedContext).toContain('仅时间，具体事项未知');
  expect(fresh.collectedContext).toContain('不代表交付完成');
  expect(fresh.collectedContext).not.toMatch(/HISTORICAL EVENT|OLD TITLE IN METADATA|UNPROVEN TITLE/);
});

it('keeps the request and unverified reply role-separated and never treats historical whole-session schema2 as trusted', () => {
  const targetDate = '2026-12-28';
  const timestamp = new Date(targetDate + 'T12:00:00').toISOString();
  const item = {source:'ai_sessions' as const, category:'ai_session', id:'session-id', timestamp,
    title:'AlphaData 简历（今日请求）', summary:'UNSTRUCTURED LIFETIME CLAIM',
    metrics:{agent:'codex',dateEvidence:'event',requests:1,replies:1,toolResults:2,errors:1,
      requestExcerpt:'今天只读复查之前任务。'+ '长请求'.repeat(200),
      replyExcerpt:'未修改任何文件、未验证成功。'}};
  const snapshot={collectorId:'ai_sessions' as const,targetDate,status:'success' as const,items:[item],stats:{dateEvidenceVersion:3},warnings:[],collectedAt:timestamp};
  const ctx=buildDailyContext({targetDate,snapshots:[snapshot],quickNotes:[],roadmap:null});
  expect(ctx.collectedContext).toContain('当日会话主题（非交付证据）');
  expect(ctx.collectedContext).toContain('当日请求（未证实交付）');
  expect(ctx.collectedContext).toContain('当日助手回复（未独立验证）');
  expect(ctx.collectedContext).toContain('未修改任何文件、未验证成功');
  expect(ctx.collectedContext).toContain('明确协议错误 1');
  expect(ctx.collectedContext).not.toContain('UNSTRUCTURED LIFETIME CLAIM');
  const v2=buildDailyContext({targetDate,snapshots:[{...snapshot,stats:{dateEvidenceVersion:2}}],quickNotes:[],roadmap:null});
  expect(v2.collectedContext).toContain('旧缓存');
  expect(v2.collectedContext).not.toContain('AlphaData');
});
