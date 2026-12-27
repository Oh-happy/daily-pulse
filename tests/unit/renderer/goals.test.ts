import { describe, expect, it } from 'vitest';
// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const modulePath = '../../../src/renderer/lib/goals';
const {
  computeGoalProgress,
  createGoalId,
  parseGoalsMarkdown,
  serializeGoalsMarkdown,
  summarizeGoals
} = await import(modulePath);

describe('goals Markdown parser, serializer, and progress helpers', () => {
  it('round-trips all horizons, statuses, metadata, steps, and manual progress losslessly', () => {
    const goals = [
      {
        id: 'goal-lt0001',
        horizon: 'long_term' as const,
        title: '沉淀系统架构与 AI 工程化能力',
        status: 'active' as const,
        targetDate: '2028-12-31',
        motivation: '从单一功能开发进阶为可独立操盘复杂系统的工程师',
        steps: [
          { text: '主导 3 个端到端架构重构', done: true },
          { text: '完成个人技术复盘知识库建设', done: false },
          { text: '输出工程化规范文档', done: false }
        ]
      },
      {
        id: 'goal-qt0002',
        horizon: 'quarterly' as const,
        title: '完成 DailyPulse 稳定版落地',
        status: 'completed' as const,
        targetDate: '2027-Q1',
        motivation: '形成可持续的个人复盘闭环',
        steps: [
          { text: '打通本地采集与双区写入', done: true },
          { text: '完成桌面端打包验证', done: true }
        ]
      },
      {
        id: 'goal-mo0003',
        horizon: 'monthly' as const,
        title: '保持每周深度学习与复盘',
        status: 'paused' as const,
        targetDate: '2027-01-31',
        manualProgress: 45,
        steps: []
      },
      {
        id: 'goal-mo0004',
        horizon: 'monthly' as const,
        title: '无步骤且未填进度的目标',
        status: 'active' as const,
        steps: []
      }
    ];

    const markdown = serializeGoalsMarkdown(goals);
    expect(markdown).toContain('# 未来目标与长期计划');
    expect(markdown).toContain('## 长期愿景');
    expect(markdown).toContain('## 季度目标');
    expect(markdown).toContain('## 本月重点');
    expect(markdown).toContain('- 进度：33%');
    expect(markdown).toContain('- 进度：100%');
    expect(markdown).toContain('- 进度：45%');

    const parsed = parseGoalsMarkdown(markdown);
    expect(parsed).toEqual(goals);
    expect(serializeGoalsMarkdown(parsed)).toBe(markdown);
  });

  it('computes progress for completed, step-driven, and manual-progress goals with clamping', () => {
    expect(
      computeGoalProgress({
        id: 'goal-a',
        horizon: 'long_term',
        title: '已完成但步骤未全勾',
        status: 'completed',
        manualProgress: 12,
        steps: [{ text: '步骤一', done: false }]
      })
    ).toBe(100);

    expect(
      computeGoalProgress({
        id: 'goal-b',
        horizon: 'quarterly',
        title: '按步骤比例四舍五入',
        status: 'active',
        steps: [
          { text: '一', done: true },
          { text: '二', done: false },
          { text: '三', done: false }
        ]
      })
    ).toBe(33);

    expect(
      computeGoalProgress({
        id: 'goal-c',
        horizon: 'monthly',
        title: '未填手动进度',
        status: 'active',
        steps: []
      })
    ).toBe(0);

    expect(
      computeGoalProgress({
        id: 'goal-d',
        horizon: 'monthly',
        title: '负数裁剪',
        status: 'active',
        manualProgress: -20,
        steps: []
      })
    ).toBe(0);

    expect(
      computeGoalProgress({
        id: 'goal-e',
        horizon: 'monthly',
        title: '超百裁剪',
        status: 'active',
        manualProgress: 168.4,
        steps: []
      })
    ).toBe(100);

    expect(
      computeGoalProgress({
        id: 'goal-f',
        horizon: 'monthly',
        title: 'NaN 回退',
        status: 'paused',
        manualProgress: Number.NaN,
        steps: []
      })
    ).toBe(0);

    expect(
      computeGoalProgress({
        id: 'goal-g',
        horizon: 'monthly',
        title: '小数四舍五入',
        status: 'active',
        manualProgress: 37.6,
        steps: []
      })
    ).toBe(38);
  });

  it('ignores code fences, handles CRLF/BOM, tolerates hand-edited Markdown, and deduplicates IDs', () => {
    const md = [
      '\uFEFF# 未来目标与长期计划',
      '## 长期愿景',
      '````md',
      '## 本月重点',
      '### 代码块内的假目标',
      '- [ ] 不应解析',
      '```',
      '````',
      '<!-- goal-id:dup-id -->',
      '### 手写长期愿景',
      '- **状态**: 进行中',
      '- **截止日期**: 2027-06-30',
      '- **为什么做**: 拓宽技术边界',
      '  * [X] 阅读架构经典',
      '  + [ ] 输出实战总结',
      '~~~text',
      '### 波浪围栏内假目标',
      '- [ ] 忽略我',
      '~~~',
      '## 季度目标',
      '<!-- goal-id:dup-id -->',
      '### 无步骤季度目标',
      '- 状态: paused',
      '- 进度：72%',
      '### 缺少 ID 的手写目标',
      '- 状态：已完成',
      '- 周期：2027-Q2'
    ].join('\r\n');

    const firstParse = parseGoalsMarkdown(md);
    const secondParse = parseGoalsMarkdown(md);

    expect(firstParse).toHaveLength(3);
    expect(firstParse).toEqual(secondParse);
    expect(firstParse[0]).toEqual({
      id: 'dup-id',
      horizon: 'long_term',
      title: '手写长期愿景',
      status: 'active',
      targetDate: '2027-06-30',
      motivation: '拓宽技术边界',
      steps: [
        { text: '阅读架构经典', done: true },
        { text: '输出实战总结', done: false }
      ]
    });
    expect(firstParse[1]).toEqual({
      id: 'dup-id-2',
      horizon: 'quarterly',
      title: '无步骤季度目标',
      status: 'paused',
      manualProgress: 72,
      steps: []
    });
    expect(firstParse[2].horizon).toBe('quarterly');
    expect(firstParse[2].title).toBe('缺少 ID 的手写目标');
    expect(firstParse[2].status).toBe('completed');
    expect(firstParse[2].targetDate).toBe('2027-Q2');
    expect(firstParse[2].id).toMatch(/^goal-[0-9a-f]{8}$/);
  });

  it('handles empty, whitespace, and malformed documents safely', () => {
    expect(parseGoalsMarkdown('')).toEqual([]);
    expect(parseGoalsMarkdown('   \n\t\r\n')).toEqual([]);
    expect(parseGoalsMarkdown('随机说明文字\n- [ ] 孤立步骤\n###   \n- 状态：进行中')).toEqual([]);
    expect(createGoalId()).toMatch(/^goal-[a-z0-9]{8}$/);
  });

  it('summarizes goals across statuses, horizons, and empty lists accurately', () => {
    expect(summarizeGoals([])).toEqual({
      total: 0,
      active: 0,
      completed: 0,
      paused: 0,
      avgProgress: 0,
      byHorizon: { long_term: 0, quarterly: 0, monthly: 0 }
    });

    const summary = summarizeGoals([
      {
        id: 'g1',
        horizon: 'long_term',
        title: 'A',
        status: 'active',
        steps: [
          { text: '1', done: true },
          { text: '2', done: false }
        ]
      },
      {
        id: 'g2',
        horizon: 'quarterly',
        title: 'B',
        status: 'completed',
        manualProgress: 20,
        steps: []
      },
      {
        id: 'g3',
        horizon: 'monthly',
        title: 'C',
        status: 'paused',
        manualProgress: 30,
        steps: []
      }
    ]);

    expect(summary).toEqual({
      total: 3,
      active: 1,
      completed: 1,
      paused: 1,
      avgProgress: 60,
      byHorizon: { long_term: 1, quarterly: 1, monthly: 1 }
    });
  });
});
