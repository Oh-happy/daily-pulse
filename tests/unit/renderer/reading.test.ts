import { expect, it } from 'vitest';
import {
  appendReadingItem,
  parseReadingMarkdown,
  removeReadingItem,
  updateReadingNote
} from '@shared/reading';
import { buildMonthlyContext } from '@main/pipeline/context-builder';

const item = {
  id: 'read-abc',
  title: '结构化复盘',
  date: '2026-12-28',
  url: 'https://example.org/',
  tags: ['AI', '架构'],
  summaryPoints: ['一', '二', '三'],
  note: '我的批注'
};
const raw = appendReadingItem('', item);
it('round trips a collection and changes only the marked lines, preserving CRLF and handwritten prose', () => {
  expect(parseReadingMarkdown(raw)).toEqual([item]);
  const prefix = '手写\r\n\r\n';
  const tail = '手写尾注\r\n  - 保留\r\n';
  const block = raw.slice(raw.indexOf('<!--')).replaceAll('\n', '\r\n');
  const source = prefix + block + tail;
  expect(updateReadingNote(source, item.id, '新批注')).toBe(source.replace('我的批注', '新批注'));
  expect(removeReadingItem(source, item.id)).toBe(prefix + tail);
  expect(removeReadingItem(source, 'read-unknown')).toBe(source);
  expect(updateReadingNote(source, 'read-unknown', 'x')).toBe(source);
});
it.each(['~~~', '````'])('ignores %s code and preserves adjacent records', (fence) => {
  const prefix = fence + 'md\n' + raw + '\n' + fence + '\n正文';
  const combined = appendReadingItem(appendReadingItem(prefix, item), {
    ...item,
    id: 'read-other'
  });
  expect(parseReadingMarkdown(combined)).toHaveLength(2);
  const after = removeReadingItem(combined, item.id);
  expect(after.startsWith(prefix)).toBe(true);
  expect(parseReadingMarkdown(after).map((i) => i.id)).toEqual(['read-other']);
});
it('adds an absent optional note without touching the next line', () => {
  const text = raw.split('- 个人笔记：')[0] + '尾注';
  expect(updateReadingNote(text, item.id, item.note)).toBe(raw + '尾注');
});
it('indexes tags, notes and summaries with the article URL', async () => {
  const path = '../../../src/renderer/lib/global-search';
  const { searchAll } = await import(path);
  const response = searchAll({ readingMarkdown: raw }, '架构 批注 三');
  expect(response.counts.reading).toBe(1);
  expect(response.hits[0].target).toEqual({ kind: 'reading', url: item.url });
});
it('includes current-month titles and points only, within the monthly budget', () => {
  const input = {
    targetMonth: '2026-12',
    dailyEntries: [],
    previousMonthSummary: null,
    monthlyAppStats: { periodKey: '2026-12', totalActiveSec: 0, apps: [] },
    previousMonthAppStats: null,
    roadmap: null,
    existingMilestones: [],
    existingMilestonesMarkdown: null,
    quickNotesCount: 0,
    budgetChars: 4000
  };
  const old = appendReadingItem('', { ...item, id: 'read-old', date: '2026-11-30', title: '上月' });
  const base = buildMonthlyContext(input);
  expect(buildMonthlyContext({ ...input, readingMarkdown: old })).toEqual(base);
  const readingMarkdown = appendReadingItem(old, {
    ...item,
    summaryPoints: ['核心要点'.repeat(400)]
  });
  const ctx = buildMonthlyContext({ ...input, readingMarkdown });
  expect(ctx.dailySummaries).toContain('结构化复盘 · 核心要点');
  expect(ctx.dailySummaries).not.toMatch(/上月|我的批注/);
  expect(ctx.dailySummaries.length - base.dailySummaries.length).toBeLessThanOrEqual(200);
});

it('refuses ambiguous edits and strips URL credentials from saved titles', () => {
  const duplicate = raw + raw;
  expect(() => removeReadingItem(duplicate, item.id)).toThrow(/重复/);
  expect(() => updateReadingNote(duplicate, item.id, 'new')).toThrow(/重复/);
  const url = 'https://example.org/?ticket=private#private';
  expect(appendReadingItem('', { ...item, title: url, url })).not.toContain('private');
});
