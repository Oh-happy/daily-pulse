import { describe, expect, it } from 'vitest';
// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const aiActionsPath = '../../../src/renderer/lib/ai-actions';
const roadmapPath = '../../../src/renderer/lib/roadmap';
const { extractSuggestedActions, nextDay, normalizeActionKey } = await import(aiActionsPath);
const { tasks } = await import(roadmapPath);

describe('extractSuggestedActions', () => {
  it('extracts and cleans items from a realistic daily summary while ignoring fences, checked items, and other sections', () => {
    const longItem = '长'.repeat(198) + '😀' + '余'.repeat(20);
    const md = [
      '## 今日核心成果',
      '- [ ] 其他小节未勾选干扰项',
      '- 普通成果项',
      '',
      '## 明日建议行动项',
      '1. [ ] **推进任务 8C**：补充 `daily-pulse` 单测并完成 [文档](https://example.com)',
      '2) [ ] 整理 **`AI` 复盘**   模板',
      '- [ ] 回归验证 `TodoPage` 日历跳转',
      '* [ ] 核对 *发布清单* 与 ~~旧脚本~~',
      '- 复盘昨日风险项',
      '3. 同步项目进度',
      '- [x] 已完成任务应跳过',
      '1. [X] 大写已完成任务应跳过',
      '- [ ]   ',
      '### 子标题补充',
      '- 子小节中的补充行动项',
      '- 推进任务 8C：补充 daily-pulse 单测并完成 文档',
      '```md',
      '- [ ] 代码块内的假行动项',
      '1. [ ] 另一个假行动项',
      '```',
      '~~~text',
      '- 波浪号代码块干扰项',
      '~~~',
      `- [ ] ${longItem}`,
      '',
      '## 备注',
      '- [ ] 后续其他小节干扰项'
    ].join('\n');

    const extracted = extractSuggestedActions(md);
    expect(extracted.slice(0, -1)).toEqual([
      '推进任务 8C：补充 daily-pulse 单测并完成 文档',
      '整理 AI 复盘 模板',
      '回归验证 TodoPage 日历跳转',
      '核对 发布清单 与 旧脚本',
      '复盘昨日风险项',
      '同步项目进度',
      '子小节中的补充行动项'
    ]);

    const last = extracted[extracted.length - 1];
    expect(last.length).toBeLessThanOrEqual(200);
    expect(last.endsWith('…')).toBe(true);
    expect(last.includes('\uD83D')).toBe(false);
    expect(last.slice(0, 198)).toBe('长'.repeat(198));
  });

  it('supports alternative action section headings and does not fall back when a matched section is empty', () => {
    for (const heading of [
      '### 行动项',
      '## 明日计划',
      '## 下一步计划',
      '### 后续行动'
    ]) {
      const md = [
        heading,
        '- 第一步行动',
        '## 其他',
        '- [ ] 不应被收录'
      ].join('\n');
      expect(extractSuggestedActions(md)).toEqual(['第一步行动']);
    }

    const emptySection = [
      '## 明日建议行动项',
      '---',
      '- [x] 全部已完成',
      '## 其他说明',
      '- [ ] 其他章节未勾选任务'
    ].join('\n');
    expect(extractSuggestedActions(emptySection)).toEqual([]);
  });

  it('falls back to unchecked tasks across the document when no action heading exists', () => {
    const md = [
      '## 今日总结',
      '- 普通列表项不应提取',
      '- [ ] 完成接口联调',
      '* [ ] 更新测试用例',
      '1. [ ] 准备演示脚本',
      '2) [ ] 跟进评审意见',
      '- [x] 已完成任务',
      '```md',
      '- [ ] 代码块里的任务',
      '```',
      '- [ ]   完成接口联调  '
    ].join('\n');

    expect(extractSuggestedActions(md)).toEqual([
      '完成接口联调',
      '更新测试用例',
      '准备演示脚本',
      '跟进评审意见'
    ]);
  });
});

describe('nextDay', () => {
  it('computes the next UTC calendar day across month, year, and leap-year boundaries', () => {
    expect(nextDay('2026-12-27')).toBe('2026-12-28');
    expect(nextDay('2026-11-30')).toBe('2026-12-01');
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    expect(nextDay('2024-02-28')).toBe('2024-02-29');
    expect(nextDay('2024-02-29')).toBe('2024-03-01');
    expect(nextDay('2025-02-28')).toBe('2025-03-01');
  });

  it('returns empty string for missing, invalid, or overflowing dates', () => {
    for (const value of [
      undefined,
      '',
      '2025-02-29',
      '2026-13-01',
      '2026-12',
      'invalid',
      '0000-01-01',
      '9999-12-31'
    ]) {
      expect(nextDay(value)).toBe('');
    }
  });
});

describe('normalizeActionKey', () => {
  it('normalizes whitespace and casing to match roadmap task display names consistently', () => {
    expect(normalizeActionKey('  推进   Task\t8C  ')).toBe('推进 task 8c');
    expect(normalizeActionKey('推进 task 8c')).toBe('推进 task 8c');

    const roadmapMd = [
      '## 本周待办',
      '- [ ] 推进   Task 8C 📅 2026-12-28',
      '- [ ] Review PR @2026-12-29'
    ].join('\n');
    const existingKeys = new Set(
      tasks(roadmapMd).map((item: { displayName: string }) => normalizeActionKey(item.displayName))
    );
    expect(existingKeys.has(normalizeActionKey('推进 task 8c'))).toBe(true);
    expect(existingKeys.has(normalizeActionKey('  review   pr '))).toBe(true);
  });
});
