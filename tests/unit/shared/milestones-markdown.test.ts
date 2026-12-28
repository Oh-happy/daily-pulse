import { describe, expect, it } from 'vitest';
import type { GrowthMilestone } from '@shared/types';
import {
  appendMilestoneMarkdown,
  formatManualMilestoneBlock,
  mergeTimelineMilestones,
  parseMilestonesMarkdown
} from '@shared/milestones-markdown';

describe('milestones markdown helper', () => {
  it('initializes standard template when appending to empty or null content', () => {
    const result = appendMilestoneMarkdown(
      null,
      {
        title: '独立完成项目上线',
        description: '完成需求拆解、开发与发布验证。',
        date: '2026-12-28'
      },
      'manual-20261228-test'
    );

    expect(result).toContain('type: milestones');
    expect(result).toContain('# 个人成长里程碑档案');
    expect(result).toContain('<!-- milestone-id:manual-20261228-test -->');
    expect(result).toContain('### 独立完成项目上线');
    expect(result).toContain('- **月份**：2026-12　**类别**：个人记录　**采纳日期**：2026-12-28');
    expect(result).toContain('- **成长价值**：完成需求拆解、开发与发布验证。');
  });

  it('preserves existing content with clean blank-line separation when appending', () => {
    const existing = [
      '---',
      'type: milestones',
      '---',
      '',
      '# 个人成长里程碑档案',
      '',
      '<!-- milestone-id:m-1 -->',
      '### 已有里程碑',
      '- **月份**：2026-11　**类别**：关键交付　**采纳日期**：2026-11-30',
      '- **成长价值**：顺利交付核心模块。'
    ].join('\n');

    const result = appendMilestoneMarkdown(
      existing,
      {
        title: '完成复盘升级',
        description: '上线无 Markdown 门槛录入体验。',
        date: '2026-12-28'
      },
      'manual-2'
    );

    expect(result).toContain('### 已有里程碑\n- **月份**：2026-11');
    expect(result).toContain('顺利交付核心模块。\n\n<!-- milestone-id:manual-2 -->\n### 完成复盘升级');
  });

  it('parses AI-adopted, multiline manual, and plain Obsidian headings', () => {
    const md = [
      '---',
      'type: milestones',
      'generated_by: DailyPulse',
      '---',
      '',
      '# 个人成长里程碑档案',
      '',
      '<!-- milestone-id:ai-1 -->',
      '### 攻克性能瓶颈',
      '- **月份**：2026-11　**类别**：难题突破　**采纳日期**：2026-11-28',
      '- **成长价值**：定位慢查询并将耗时降到 50ms 内。',
      '- **证据来源**：Daily/2026-11-28.md',
      '',
      formatManualMilestoneBlock(
        {
          title: '搭建自动化验收',
          description: '第一行收获\n第二行补充\n\n第三段总结',
          date: '2026-12-10'
        },
        'manual-10'
      ),
      '### 手写记录',
      '直接在 Obsidian 中添加的成长感悟。'
    ].join('\n');

    const parsed = parseMilestonesMarkdown(md);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({
      id: 'ai-1',
      periodKey: '2026-11',
      categoryLabel: '突破',
      adoptedDate: '2026-11-28',
      title: '攻克性能瓶颈',
      description: '定位慢查询并将耗时降到 50ms 内。',
      evidence: 'Daily/2026-11-28.md'
    });
    expect(parsed[1]).toMatchObject({
      id: 'manual-10',
      periodKey: '2026-12',
      categoryLabel: '个人记录',
      adoptedDate: '2026-12-10',
      title: '搭建自动化验收',
      description: '第一行收获\n第二行补充\n\n第三段总结'
    });
    expect(parsed[2]).toMatchObject({
      title: '手写记录',
      categoryLabel: '个人记录',
      description: '直接在 Obsidian 中添加的成长感悟。'
    });
  });

  it('deduplicates by id and (periodKey, title) and sorts newest-first', () => {
    const dbAccepted: GrowthMilestone[] = [
      {
        id: 'db-1',
        periodKey: '2026-11',
        title: '核心交付',
        category: 'delivery',
        description: '数据库中的描述',
        evidence: 'evidence-1',
        status: 'accepted',
        adoptedAt: '2026-11-20T09:00:00.000Z',
        createdAt: '2026-11-19T09:00:00.000Z'
      },
      {
        id: 'db-2',
        periodKey: '2026-12',
        title: '跨团队协作',
        category: 'leadership',
        description: '主导评审会',
        evidence: '',
        status: 'accepted',
        adoptedAt: '2026-12-15T09:00:00.000Z',
        createdAt: '2026-12-14T09:00:00.000Z'
      }
    ];

    const md = [
      '<!-- milestone-id:db-1 -->',
      '### 核心交付',
      '- **月份**：2026-11　**类别**：关键交付　**采纳日期**：2026-11-20',
      '- **成长价值**：重复 ID',
      '',
      '<!-- milestone-id:other-id -->',
      '### 跨团队协作',
      '- **月份**：2026-12　**类别**：影响协同　**采纳日期**：2026-12-15',
      '- **成长价值**：重复标题与月份',
      '',
      formatManualMilestoneBlock(
        { title: '同日早期记录', description: '先写入', date: '2026-12-28' },
        'manual-a'
      ),
      formatManualMilestoneBlock(
        { title: '同日最新记录', description: '后写入应置顶', date: '2026-12-28' },
        'manual-b'
      )
    ].join('\n');

    const merged = mergeTimelineMilestones(dbAccepted, md);
    expect(merged.map((m) => m.title)).toEqual([
      '同日最新记录',
      '同日早期记录',
      '跨团队协作',
      '核心交付'
    ]);
    expect(merged[0].statusLabel).toBe('');
    expect(merged[0].categoryLabel).toBe('个人记录');
    expect(merged[2].statusLabel).toBe('已采纳');
    expect(merged[3].description).toBe('数据库中的描述');
  });

  it('sanitizes newlines and html comment markers in title and description', () => {
    const block = formatManualMilestoneBlock(
      {
        title: '标题\n换行 <!-- milestone-id:fake -->',
        description: '正文包含 --> 符号\n### 伪造标题',
        date: '2026-12-28'
      },
      'safe-id'
    );

    expect(block).toContain('### 标题 换行 < !-- milestone-id:fake -- >');
    expect(block).toContain('- **成长价值**：正文包含 -- > 符号\n  ### 伪造标题');

    const parsed = parseMilestonesMarkdown(block);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].id).toBe('safe-id');
    expect(parsed[0].description).toBe('正文包含 -- > 符号\n### 伪造标题');
  });
});
