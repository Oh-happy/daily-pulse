import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WikiStore } from '@main/wiki/wiki-store';
import { ERROR_CODES } from '@shared/types';
import {
  serializeWikiPage,
  parseWikiPage,
  appendWikiLog,
  rebuildWikiIndexMarkdown,
  extractWikiLinks,
  type WikiPageInput
} from '@shared/wiki';

const page: WikiPageInput = {
  slug: 'alpha',
  title: '检索 "基础"',
  category: 'ai',
  kind: 'concept',
  tags: ['测试', 'a,b'],
  sources: ['Knowledge/a.md'],
  summary: '第一行：结论',
  body: '## 定义\n[[beta|说明]]'
};
const updatedAt = '2026-01-02T03:04:00.000Z';
describe('Wiki Markdown', () => {
  it('round trips Unicode, quotes, lists, aliases and CRLF', () => {
    const raw = serializeWikiPage({ ...page, updatedAt });
    expect(parseWikiPage(raw.replace(/\n/g, '\r\n'), 'alpha.md', '')).toMatchObject({
      ...page,
      updatedAt,
      linksOut: ['beta']
    });
  });
  it('handles Obsidian block lists, comments and bare markdown', () => {
    expect(
      parseWikiPage('---\nkind: entity # note\ntags:\n  - 名词\n---\n正文', 'x.md', updatedAt)
    ).toMatchObject({ slug: 'x', kind: 'entity', tags: ['名词'], updatedAt });
    expect(parseWikiPage('# 标题\n正文', 'x.md', updatedAt)).toMatchObject({
      title: '标题',
      category: 'general',
      sources: []
    });
  });
  it('ignores inline and fenced code, escapes and embedded images', () => {
    expect(
      extractWikiLinks(
        '[[说明]] [[说明|x]] [[b|c]] \x60[[bad]]\x60 ![[img]] \\[[skip]]\n~~~js\n[[no]]\n~~~\n[[尾]]'
      )
    ).toEqual(['说明', 'b', '尾']);
  });
  it('builds the same category index regardless of file order', () => {
    const a = parseWikiPage(serializeWikiPage({ ...page, updatedAt }), 'alpha.md', updatedAt);
    const b = { ...a, slug: 'b', category: 'dev' as const };
    const index = rebuildWikiIndexMarkdown([a, b]);
    expect(index).toBe(rebuildWikiIndexMarkdown([b, a]));
    expect(index).toContain('## AI 实践\n- [[alpha|检索 "基础"]] — 第一行：结论');
  });
  it('prepends log headers without letting a title add sections', () => {
    const at = '2026-12-30T08:02:00';
    expect(appendWikiLog('older', { type: 'ingest', title: 'a\n## b', at })).toBe(
      '## [2026-12-30 08:02] ingest | a ## b\n\nolder'
    );
  });
});

describe('WikiStore', () => {
  let root: string, store: WikiStore;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-'));
    store = new WikiStore(root);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });
  it('requires a configured vault', () =>
    expect(() => new WikiStore('')).toThrow(
      expect.objectContaining({ code: ERROR_CODES.VAULT_NOT_CONFIGURED })
    ));
  it.each(['../x', '..\\x', '/tmp/x', 'a/b', 'a.md', 'COM1', '', 'xx:xx'])(
    'blocks unsafe slug %s',
    (slug) => {
      for (const operation of [
        () => store.savePage({ ...page, slug }),
        () => store.deletePage(slug),
        () => store.readPage(slug)
      ])
        expect(operation).toThrow(expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT }));
      expect(fs.readdirSync(root)).toEqual([]);
    }
  );
  it('limits source access to one knowledge file or one reading record', () => {
    expect(() => store.source({ type: 'knowledge', fileName: '../Growth/reading.md' })).toThrow();
    expect(() => store.source({ type: 'reading', id: 'read-missing' })).toThrow();
    expect(store.asset('https://example.com/image.png')).toBeNull();
  });
  it('blocks symlink directory escapes even on first write', () => {
    fs.mkdirSync(path.join(root, 'Knowledge'));
    fs.symlinkSync(path.join(root, 'Knowledge'), path.join(root, 'Wiki'), 'junction');
    expect(() => store.savePage(page)).toThrow();
    expect(fs.readdirSync(path.join(root, 'Knowledge'))).toEqual([]);
  });
  it('preflights the index before replacing any pages', () => {
    store.savePage(page);
    const index = path.join(root, 'Wiki/index.md');
    fs.unlinkSync(index);
    fs.symlinkSync('missing', index);
    expect(() => store.savePage({ ...page, slug: 'other' })).toThrow();
    expect(store.listPages()).toHaveLength(1);
  });
  it('rolls back a batch when index replacement fails', () => {
    const doc = store.savePage(page);
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(b).endsWith('index.md')) throw new Error('disk full');
      rename(a, b);
    });
    expect(() =>
      store.commit([
        { ...doc, body: 'new' },
        { ...page, slug: 'other' }
      ])
    ).toThrow('disk full');
    expect(store.documents()).toEqual([doc]);
    expect(fs.readdirSync(path.join(root, 'Wiki/pages'))).toEqual(['alpha.md']);
  });
  it('resolves title and slug to one incoming edge and reflects external edits and deletion', () => {
    store.commit([
      { ...page, body: '见 [[beta|例]]、[[示例]] 以及 [[404]]' },
      { ...page, slug: 'beta', title: '示例', body: '' }
    ]);
    const b = store.readPage('beta');
    expect(b.backlinks).toHaveLength(1);
    expect(b.backlinks[0].snippet).toContain('见');
    expect(store.getGraph()).toMatchObject({
      edges: [{ source: 'alpha', target: 'beta' }],
      nodes: [{ degree: 0 }, { degree: 1 }]
    });
    expect(store.readIndex()).toContain('[[beta|示例]]');
    fs.appendFileSync(path.join(root, 'Wiki/pages/beta.md'), '外部修改');
    expect(() => store.savePage(b)).toThrow();
    expect(() => store.deletePage('beta', b.revision)).toThrow();
    store.deletePage('beta');
    expect(store.readIndex()).not.toContain('[[beta|示例]]');
    expect(store.getGraph().edges).toEqual([]);
  });
  it('permits only local raster assets in approved directories', () => {
    fs.mkdirSync(path.join(root, 'Wiki/assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'Wiki/assets/sample.png'), 'x');
    expect(store.asset('../assets/sample.png')).toBe('data:image/png;base64,eA==');
    expect(store.asset('../assets/../../private.png')).toBeNull();
  });
});
