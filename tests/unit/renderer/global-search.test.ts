import { describe, expect, it } from 'vitest';
import type { GrowthMilestone, QuickNote } from '@shared/types';

// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const modulePath = '../../../src/renderer/lib/global-search';
const goalsPath = '../../../src/renderer/lib/goals';
const {
  buildSnippet,
  clampHighlights,
  findKeywordRanges,
  highlightedSegments,
  locateHighlights,
  normalizeForSearch,
  searchAll,
  searchDocuments,
  tokenizeQuery
} = await import(modulePath);
const { parseGoalsMarkdown } = await import(goalsPath);

const goals = parseGoalsMarkdown(
  [
    '# 未来目标与长期计划',
    '',
    '## 长期愿景',
    '',
    '### 沉淀系统架构与 AI 工程化能力',
    '- ID: goal-lt1',
    '- 状态：进行中',
    '- 目标时间：2028-12-31',
    '- 成长方向：从单一功能开发进阶为可独立操盘复杂系统的工程师',
    '- 进度：33%',
    '  - [x] 主导 3 个端到端架构重构',
    '  - [ ] 完成个人技术复盘知识库建设',
    '  - [ ] 输出工程化规范文档',
    '',
    '## 季度目标',
    '',
    '### 完成 DailyPulse 稳定版落地',
    '- ID: goal-qt1',
    '- 状态：已达成',
    '- 目标时间：2027-Q1',
    '- 成长方向：形成可持续的个人复盘闭环',
    '- 进度：100%',
    '  - [x] 打通本地采集与双区写入',
    '  - [x] 完成桌面端打包验证',
    ''
  ].join('\n')
);

const notes: QuickNote[] = [
  {
    id: 'n1',
    noteDate: '2026-05-10',
    content: '研究飞书 CalDAV 日历同步，打通账号后即可读取日程',
    category: 'idea',
    tags: ['飞书', '日历'],
    pinned: false,
    createdAt: '2026-05-10T10:00:00.000Z',
    updatedAt: '2026-05-10T10:00:00.000Z'
  },
  {
    id: 'n2',
    noteDate: '2026-05-09',
    content: '复盘 SQLite 迁移踩坑：事务里不要嵌套 DDL',
    category: 'pitfall',
    tags: ['sqlite'],
    pinned: true,
    createdAt: '2026-05-09T10:00:00.000Z',
    updatedAt: '2026-05-09T10:00:00.000Z'
  }
];

const milestones: GrowthMilestone[] = [
  {
    id: 'm1',
    periodKey: '2026-04',
    title: '独立完成 DailyPulse 桌面端架构',
    category: 'delivery',
    description: '从零完成采集、总结、存储与打包的完整闭环',
    evidence: 'Daily/2026-04-18.md',
    status: 'accepted',
    adoptedAt: '2026-05-01T00:00:00.000Z',
    createdAt: '2026-05-01T00:00:00.000Z'
  },
  {
    id: 'm2',
    periodKey: '2026-05',
    title: '已忽略的候选里程碑',
    category: 'habit',
    description: '不应该出现在搜索里的飞书内容',
    evidence: '',
    status: 'dismissed',
    adoptedAt: null,
    createdAt: '2026-05-02T00:00:00.000Z'
  }
];

const roadmapMarkdown = [
  '## 本周待办',
  '- [ ] 修复飞书 CalDAV 同步问题 📅 2026-05-12',
  '- [x] 完成月度总结模板',
  '## 长期目标',
  '- [ ] 搭建个人知识库'
].join('\n');

const dailyDocs = [
  {
    periodKey: '2026-05-10',
    content: [
      '# 2026-05-10 每日总结',
      '## AI 今日总结',
      '今天完成了飞书 CalDAV 日历同步，并修复了同步冲突。',
      '## 我的补充',
      '晚上复盘了 SQLite 事务问题。'
    ].join('\n')
  },
  {
    periodKey: '2026-05-08',
    content: ['# 2026-05-08 每日总结', '## AI 今日总结', '只写日报文档，没有别的关键词。'].join('\n')
  }
];

const monthlyDocs = [
  {
    periodKey: '2026-05',
    content: '# 2026-05 月度成长\n## 月度大总结\n本月聚焦飞书 CalDAV 与个人知识库建设。'
  }
];

const documents = {
  daily: dailyDocs,
  monthly: monthlyDocs,
  notes,
  roadmapMarkdown,
  goals,
  milestones
};

describe('global search tokenizer & normalizer', () => {
  it('splits on whitespace, lowercases, dedupes and normalizes full-width text', () => {
    expect(tokenizeQuery('  飞书   CalDAV 飞书 ')).toEqual(['飞书', 'caldav']);
    expect(tokenizeQuery('')).toEqual([]);
    expect(tokenizeQuery('   ')).toEqual([]);
    expect(tokenizeQuery('ＡＢＣ')).toEqual(['abc']);
  });

  it('maps normalized text back to original offsets even when code point widths differ', () => {
    const normalized = normalizeForSearch('Ａ飞书');
    expect(normalized.normalized).toBe('a飞书');
    expect(normalized.starts.length).toBe(normalized.normalized.length);
  });
});

describe('global search note metadata & edge cases', () => {
  it('marks whether a note hit matched by tag or content and carries the note id', () => {
    const byTag = searchDocuments(documents, 'sqlite', { category: 'notes' });
    expect(byTag).toHaveLength(1);
    expect(byTag[0].matchedTerms).toEqual(['sqlite']);
    expect(byTag[0].target).toEqual({ kind: 'note', noteId: 'n2' });
    expect(byTag[0].date).toBe('2026-05-09');

    const byContent = searchDocuments(documents, '事务', { category: 'notes' });
    expect(byContent[0].target.noteId).toBe('n2');
  });

  it('dedupes overlapping keyword ranges and returns empty ranges safely', () => {
    const text = '飞书飞书飞书';
    const ranges = locateHighlights(text, ['飞书', '书']);
    expect(ranges.length).toBeGreaterThan(0);
    for (const [s, e] of ranges as [number, number][]) {
      expect(s).toBeGreaterThanOrEqual(0);
      expect(e).toBeLessThanOrEqual(text.length);
      expect(e).toBeGreaterThan(s);
    }
    expect(findKeywordRanges('没有关键词', ['abc'])).toEqual([]);
    expect(findKeywordRanges('', ['abc'])).toEqual([]);
  });

  it('respects ranking: higher coverage and title hits come first', () => {
    const response = searchAll(documents, '飞书');
    const first = response.hits[0];
    expect(first.matchedTerms).toEqual(['飞书']);
    // all hits contain the term in snippet/title/snippet after normalization
    for (const hit of response.hits as { snippet: string; title: string }[]) {
      expect(`${hit.title} ${hit.snippet}`.toLowerCase()).toContain('飞书');
    }
  });
});

describe('global search snippet & highlights', () => {
  it('locates every occurrence of all terms with merged ranges', () => {
    const text = '研究飞书 CalDAV 日历同步，飞书账号已打通';
    const highlights = locateHighlights(text, ['飞书', 'caldav']);
    expect(highlights).toHaveLength(3);
    const slices = highlights.map(([s, e]: [number, number]) => text.slice(s, e));
    expect(slices).toEqual(['飞书', 'CalDAV', '飞书']);
  });

  it('centers the snippet on the first match and marks highlights', () => {
    const text = 'a'.repeat(120) + '飞书日历' + 'b'.repeat(120);
    const snippet = buildSnippet(text, ['飞书']);
    expect(snippet.text.startsWith('…')).toBe(true);
    expect(snippet.text.endsWith('…')).toBe(true);
    expect(snippet.text).toContain('飞书');
    const parts = highlightedSegments(snippet);
    expect(parts.filter((p: { match: boolean }) => p.match).map((p: { text: string }) => p.text)).toEqual(['飞书']);
    expect(parts.map((p: { text: string }) => p.text).join('')).toBe(snippet.text);
  });

  it('falls back to a truncated head when no term is found and handles empty text', () => {
    expect(buildSnippet('', ['飞书'])).toEqual({ text: '', highlights: [] });
    const snippet = buildSnippet('x'.repeat(200), ['飞书'], 10);
    expect(snippet.text.endsWith('…')).toBe(true);
    expect(snippet.highlights).toEqual([]);
  });
});

describe('AND / OR multi-keyword matching', () => {
  it('defaults to AND (all tokens must match) and supports OR via matchAll: false', () => {
    const and = searchDocuments(documents, '飞书 sqlite');
    // 2026-05-10 的日报正文同时包含两个词（AI 总结提到飞书，手写区提到 SQLite），因此命中
    expect(and.map((h: { id: string }) => h.id)).toEqual(['daily:2026-05-10']);
    const noMatch = searchDocuments(documents, '飞书 不存在的词');
    expect(noMatch).toEqual([]);
    const or = searchDocuments(documents, '飞书 sqlite', { matchAll: false });
    const ids = or.map((h: { id: string }) => h.id);
    expect(ids).toContain('note:n1');
    expect(ids).toContain('note:n2');
    expect(ids).toContain('daily:2026-05-10');

    const orAll = searchAll(documents, '飞书 sqlite', { matchAll: false });
    expect(orAll.counts.notes).toBe(2);
    expect(orAll.counts.daily).toBe(1);
    // no duplicate hits across token groups
    const unique = new Set(orAll.hits.map((h: { id: string }) => h.id));
    expect(unique.size).toBe(orAll.hits.length);
  });
});

describe('highlight clamping safety', () => {
  it('clamps out-of-range, negative, NaN and overlapping ranges to the text bounds', () => {
    const text = '0123456789';
    expect(clampHighlights(text, [[-5, 3]])).toEqual([[0, 3]]);
    expect(clampHighlights(text, [[8, 99]])).toEqual([[8, 10]]);
    expect(clampHighlights(text, [[Number.NaN, 2], [2, 4], [3, 6]])).toEqual([[2, 6]]);
    expect(clampHighlights(text, [[6, 6], [9, 3]])).toEqual([]);
    expect(clampHighlights('', [[0, 1]])).toEqual([]);
    expect(highlightedSegments({ text: 'abc', highlights: [[0, 50]] })).toEqual([
      { text: 'abc', match: true }
    ]);
  });
});

describe('global search across all six categories', () => {
  it('requires every token to match (AND semantics) and ranks by relevance', () => {
    const hits = searchDocuments(documents, '飞书 caldav');
    expect(hits.length).toBeGreaterThanOrEqual(4);
    for (const hit of hits) {
      const haystack = [hit.title, hit.subtitle ?? '', hit.snippet].join(' ').toLowerCase();
      expect(haystack).toContain('飞书');
      expect(haystack).toContain('caldav');
    }
    // daily doc includes title-ish match & body occurrences
    const ids = hits.map((h: { id: string }) => h.id);
    expect(ids).toContain('daily:2026-05-10');
    expect(ids).toContain('note:n1');
    expect(ids).toContain('todo:1');
    // 2026-05-08 daily has neither term
    expect(ids).not.toContain('daily:2026-05-08');
  });

  it('aggregates counts per category and excludes dismissed milestones', () => {
    const response = searchAll(documents, '飞书');
    expect(response.counts.daily).toBe(1);
    expect(response.counts.monthly).toBe(1);
    expect(response.counts.notes).toBe(1);
    expect(response.counts.todo).toBe(1);
    expect(response.counts.milestones).toBe(0); // dismissed milestone excluded
    expect(response.hits.every((h: { category: string }) => h.category !== 'milestones')).toBe(true);
  });

  it('filters by category without changing search semantics', () => {
    const goalsOnly = searchDocuments(documents, '架构', { category: 'goals' });
    expect(goalsOnly.length).toBe(1);
    expect(goalsOnly[0].id).toBe(`goal:${goals[0].id}`);
    expect(goalsOnly[0].target).toEqual({ kind: 'goals', goalId: goals[0].id });

    const todoOnly = searchDocuments(documents, '知识库', { category: 'todo' });
    expect(todoOnly.map((h: { id: string }) => h.id)).toEqual(['todo:4']);

    const milestoneHits = searchDocuments(documents, 'DailyPulse 架构', { category: 'milestones' });
    expect(milestoneHits.map((h: { id: string }) => h.id)).toEqual(['milestone:m1']);
  });

  it('matches notes by tags and milestones by description/evidence', () => {
    const tagHit = searchDocuments(documents, 'sqlite', { category: 'notes' });
    expect(tagHit.map((h: { id: string }) => h.id)).toEqual(['note:n2']);

    const milestoneHit = searchDocuments(documents, '2026-04', { category: 'milestones' });
    expect(milestoneHit.map((h: { id: string }) => h.id)).toEqual(['milestone:m1']);
  });

  it('returns nothing for empty queries, missing documents, or unmatched terms', () => {
    expect(searchAll(documents, '').hits).toEqual([]);
    expect(searchAll(documents, '   ').hits).toEqual([]);
    expect(searchDocuments(documents, '完全不存在的关键词')).toEqual([]);
    expect(searchDocuments({}, '飞书')).toEqual([]);
  });

  it('builds clickable targets for every category', () => {
    const targets = (query: string) =>
      searchDocuments(documents, query).map((h: { target: unknown }) => h.target);
    expect(targets('2026-05-08')).toContainEqual({ kind: 'daily', date: '2026-05-08' });
    expect(targets('月度大总结')).toContainEqual({ kind: 'monthly', month: '2026-05' });
    expect(targets('事务里不要嵌套')).toContainEqual({ kind: 'note', noteId: 'n2' });
    expect(targets('月度总结模板')).toContainEqual({ kind: 'todo', date: null, index: 2 });
    expect(targets('完整闭环')).toContainEqual({ kind: 'milestones', month: '2026-04' });
  });
});

it('maps composed accents and compatibility expansions to original graphemes', () => {
  expect(locateHighlights('e\u0301 ﬃ ㍿', ['É', 'ffi', '株式会社'])).toEqual([[0, 2], [3, 4], [5, 6]]);
});

it('aggregates actual OR matches, prioritizes body hits and indexes handwritten roadmap lines', () => {
  const result = searchAll({ daily: [{ periodKey: '2026-05-10', content: '正文飞书' }],
    roadmapMarkdown: '# 手写规划\n非待办路线图' }, '2026 飞书 不存在 路线图', { matchAll: false });
  expect(result.hits.find((h: { category: string }) => h.category === 'daily').matchedTerms).toEqual(['飞书', '2026']);
  expect(result.counts.roadmap).toBe(1);
  expect(result.hits.every((hit: { snippetHighlights: unknown[] }) => hit.snippetHighlights.length)).toBe(true);
});

it('uses UTF-8 budgets before inclusion and stops after cancellation', async () => {
  const { loadSearchReports } = await import(modulePath);
  const files = ['日', '报', 'a'].map(relativePath => ({ relativePath, periodKey: relativePath }));
  const read = async (content: string) => ({ content });
  const result = await loadSearchReports(files, read, () => false, 4);
  expect(result.docs.map((d: { content: string }) => d.content)).toEqual(['日', 'a']);
  expect(result.omitted).toBe(1);
  let cancelled = false;
  const stopped = await loadSearchReports(files, async () => {
    cancelled = true;
    return { content: 'late' };
  }, () => cancelled);
  expect(stopped.docs).toEqual([]);
});

it('keeps keyboard selection by ID across reorder and clamps after removal', async () => {
  const { selectionIndex } = await import(modulePath);
  expect(selectionIndex([], undefined, 1)).toBe(-1);
  const hits = [{ id: 'a' }, { id: 'b' }];
  expect(selectionIndex(hits, 'a', 1)).toBe(1);
  expect(selectionIndex([...hits].reverse(), 'a')).toBe(1);
  expect(selectionIndex(hits.slice(1), 'a')).toBe(0);
  expect(selectionIndex(hits, 'b', 1)).toBe(1);
});

describe('snippet grapheme boundaries', () => {
  it('keeps the emoji before 47 ASCII characters intact and highlights x', () => {
    const input = '😀' + 'a'.repeat(47) + 'x';
    const { text, highlights } = buildSnippet(input, ['x']);
    expect(text.isWellFormed()).toBe(true);
    expect(text).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(text).toBe(input);
    expect(highlights).toEqual([[49, 50]]);
    expect(text.slice(...highlights[0])).toBe('x');
  });

  it.each(['e\u0301', '😀', '👩‍💻'])('expands both cut points across %s', (cluster) => {
    const body = cluster + 'axaa' + cluster;
    const { text, highlights } = buildSnippet('before' + body + 'after', ['x'], 2);
    expect(text).toBe('…' + body + '…');
    expect(highlights).toEqual([[cluster.length + 2, cluster.length + 3]]);
    expect(text.slice(...highlights[0])).toBe('x');
    expect(buildSnippet('aaa' + cluster + 'after', ['missing'], 2).text).toBe('aaa' + cluster + '…');
  });
});
