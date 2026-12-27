import { describe, expect, it } from 'vitest';
import { MILESTONES_BLOCK_END, MILESTONES_BLOCK_START } from '@shared/constants/markers';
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

  it('performs single-pass template rendering without double-interpolating user text', () => {
    const rendered = renderTemplate('日期={{date}}，笔记={{user_notes}}', {
      date: '2026-12-27',
      user_notes: '原样保留 {{date}} 文本'
    });
    expect(rendered).toBe('日期=2026-12-27，笔记=原样保留 {{date}} 文本');
  });
});
