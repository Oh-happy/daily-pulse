import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { WikiStore } from '@main/wiki/wiki-store';
import {
  applyIngestPlan,
  planIngest,
  queryWiki,
  saveQueryAnswerToWiki,
  lintWiki,
  parseWikiJson
} from '@main/wiki/wiki-compiler';
import { appendReadingItem } from '@shared/reading';
import type { WikiIngestSource, WikiPageInput } from '@shared/wiki';
import type { AiGenerateRequest } from '@shared/types';

const page: WikiPageInput = {
  slug: 'rag',
  title: '检索增强',
  category: 'ai',
  kind: 'concept',
  tags: ['RAG'],
  summary: '检索基础',
  body: '技术 [[缺失]]',
  sources: []
};
const source: WikiIngestSource = { type: 'raw', title: '粘贴', content: '检索增强' };
const output = { createPages: [page], updatePages: [], logEntry: '新增检索增强', indexSummary: '新增一项' };
function router(response: unknown) {
  return {
    generate: vi.fn(async (_request: AiGenerateRequest) => ({
      provider: 'cli' as const,
      model: 'fake',
      content: JSON.stringify(response)
    }))
  };
}
let root: string, store: WikiStore;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-'));
  store = new WikiStore(root);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it('accepts prose, thinking blocks, JSON fences and trailing commas without changing strings', () => {
  expect(parseWikiJson('<think>{}</think>结果\n\x60\x60\x60json\n{"data":["x,}",],}\n\x60\x60\x60')).toEqual({
    data: ['x,}']
  });
  expect(parseWikiJson('答案 {"x":1} 结束')).toEqual({ x: 1 });
  expect(() => parseWikiJson('非法')).toThrow();
});
it('reads selected sources without modifying originals and never writes on preview', async () => {
  fs.mkdirSync(path.join(root, 'Knowledge'));
  fs.mkdirSync(path.join(root, 'Growth'));
  const note = path.join(root, 'Knowledge/a.md'),
    reading = path.join(root, 'Growth/reading.md');
  const original = appendReadingItem('', {
    id: 'read-1',
    title: '阅读',
    url: 'https://example.com',
    summaryPoints: ['测试摘要'],
    note: '心得',
    tags: [],
    date: '2026-12-30'
  });
  fs.writeFileSync(note, '# 原文\n正文');
  fs.writeFileSync(reading, original);
  fs.writeFileSync(path.join(root, 'Knowledge/b.md'), '不应发送');
  const ai = router(output);
  const plan = await planIngest(ai, store, [
    { type: 'knowledge', fileName: 'a.md' },
    { type: 'reading', id: 'read-1' }
  ]);
  expect(fs.existsSync(path.join(root, 'Wiki'))).toBe(false);
  const prompt = ai.generate.mock.calls[0][0].userPrompt;
  expect(prompt).toContain('测试摘要');
  expect(prompt).toContain('正文');
  expect(prompt).not.toContain('不应发送');
  expect(applyIngestPlan(store, plan)).toEqual(['rag']);
  expect(store.readPage('rag').sources).toEqual(['Knowledge/a.md', 'reading:read-1']);
  expect(store.readLog()).toContain('ingest | 新增检索增强');
  expect(store.readIndex()).toContain('[[rag|检索增强]]');
  expect(fs.readFileSync(note, 'utf8')).toBe('# 原文\n正文');
  expect(fs.readFileSync(reading, 'utf8')).toBe(original);
  expect(() => applyIngestPlan(store, plan)).toThrow();
});
it.each([
  { slug: '../unsafe' },
  { kind: 'bad' },
  { category: 'unknown' },
  { sources: ['Knowledge/unapproved.md'] },
  { body: 42 },
  { tags: [false] }
])('rejects malformed or unapproved proposals %j', async (patch) => {
  await expect(
    planIngest(router({ ...output, createPages: [{ ...page, ...patch }] }), store, [source])
  ).rejects.toThrow();
  expect(fs.readdirSync(root)).toEqual([]);
});
it('rejects oversized or empty inputs before AI invocation', async () => {
  const ai = router(output);
  await expect(planIngest(ai, store, [])).rejects.toThrow();
  await expect(
    planIngest(ai, store, [{ type: 'raw', title: 'long', content: 'x'.repeat(48001) }])
  ).rejects.toThrow();
  expect(ai.generate).not.toHaveBeenCalled();
});
it('limits context, protects prior sources and rejects stale apply without partial creation', async () => {
  store.commit([
    ...Array.from({ length: 10 }, (_, i) => ({
      ...page,
      title: '无关',
      tags: [],
      summary: '',
      slug: 'a' + i,
      body: '检索的相关资料'
    })),
    { ...page, sources: ['Knowledge/a.md'] }
  ]);
  const ai = router({
    ...output,
    createPages: [{ ...page, slug: 'new' }],
    updatePages: [{ ...page, body: '修订' }]
  });
  const plan = await planIngest(ai, store, [source]);
  const input = JSON.parse(ai.generate.mock.calls[0][0].userPrompt);
  expect(input.pages).toHaveLength(6);
  expect(input.pages[0].slug).toBe('rag');
  expect(plan.previous[0].body).toBe(page.body);
  expect(plan.updatePages[0].sources).toEqual(['Knowledge/a.md', 'raw:粘贴']);
  await expect(
    planIngest(router({ ...output, createPages: [], updatePages: [{ ...page, slug: 'a9' }] }), store, [
      source
    ])
  ).rejects.toThrow();
  store.savePage({ ...store.readPage('rag'), body: '手工修订' });
  expect(() => applyIngestPlan(store, plan)).toThrow();
  expect(store.readPage('rag').body).toBe('手工修订');
  expect(store.readLog()).toBe('');
  expect(() => store.readPage('new')).toThrow();
  applyIngestPlan(store, await planIngest(ai, store, [source]));
  expect(store.readPage('rag').body).toBe('修订');
});
it('retrieves up to eight pages, resolves citations and persists synthesis without overwriting', async () => {
  store.commit([
    ...Array.from({ length: 9 }, (_, i) => ({
      ...page,
      slug: 'a' + i,
      title: '内容',
      tags: [],
      summary: '',
      body: '检索的相关资料'
    })),
    { ...page, sources: ['reading:read-1'] }
  ]);
  const ai = router({ answerMarkdown: '根据 [[检索增强]]', citedSlugs: ['rag'], suggestedSaveTitle: 'rag' });
  const answer = await queryWiki(ai, store, '什么是检索增强');
  const prompt = JSON.parse(ai.generate.mock.calls[0][0].userPrompt);
  expect(prompt.pages).toHaveLength(8);
  expect(prompt.pages[0].slug).toBe('rag');
  expect(prompt.index).toContain('[[rag|检索增强]]');
  expect(answer.citedSlugs).toEqual(['rag']);
  const doc = saveQueryAnswerToWiki(store, '什么是检索增强', answer);
  expect(doc).toMatchObject({ slug: 'rag-2', kind: 'synthesis', sources: ['reading:read-1'] });
  expect(store.readPage('rag').backlinksCount).toBe(1);
  expect(store.readLog()).toContain('query | 保存专题');
});
it('rejects fabricated answer references', async () => {
  store.savePage(page);
  await expect(
    queryWiki(router({ answerMarkdown: '[[假词条]]', citedSlugs: [] }), store, '检索问题')
  ).rejects.toThrow();
  expect(store.readLog()).toBe('');
});
it('checks links, isolation, missing sources and age locally, invokes semantic checks only on request', async () => {
  store.commit([page, { ...page, slug: 'alone', body: '无链接' }]);
  const f = path.join(root, 'Wiki/pages/alone.md');
  fs.writeFileSync(
    f,
    fs.readFileSync(f, 'utf8').replace(/updatedAt:.+/, 'updatedAt: "2001-01-01T00:00:00Z"')
  );
  const semantic = { contradictions: ['矛盾'], duplicates: ['重复'], missingTopics: ['补充'] };
  const ai = router(semantic);
  expect(await lintWiki(undefined, store)).toMatchObject({
    orphanPages: ['alone'],
    brokenLinks: [{ slug: 'rag', target: '缺失' }],
    missingSources: ['alone', 'rag'],
    stalePages: ['alone']
  });
  expect(ai.generate).not.toHaveBeenCalled();
  expect(await lintWiki(ai, store)).toMatchObject(semantic);
  expect(ai.generate).toHaveBeenCalledTimes(1);
  expect(store.readLog()).toContain('lint | AI');
});

it('cleans redundant headings and self references before preview, preserving code and other links', async () => {
  const body =
    '# 检索增强\n\n介绍 [[rag|本概念]]、[[其他]] 和 \x60[[rag]]\x60\n\n## 相关页面\n\n- [[rag|检索增强]]';
  const ai = router({ ...output, createPages: [{ ...page, body }] });
  const plan = await planIngest(ai, store, [source]);
  expect(ai.generate.mock.calls[0][0].wikiJson).toBe(true);
  expect(plan.createPages[0].body).toBe('介绍 本概念、[[其他]] 和 \x60[[rag]]\x60');
});
