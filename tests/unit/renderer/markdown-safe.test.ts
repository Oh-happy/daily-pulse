import { describe, expect, it } from 'vitest';
// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const modulePath = '../../../src/renderer/lib/markdown-safe';
const { sanitizeMarkdownUrl, parseInlineTokens, parseMarkdownBlocks } = await import(modulePath);

describe('markdown-safe XSS protection & parsing', () => {
  it.each([
    '',
    '   ',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'blob:https://example.com/123',
    '//evil.example.com/phish',
    'not a valid url',
    'https://example.com/\u0000bad'
  ])('blocks unsafe URL: %s', (raw) => {
    expect(sanitizeMarkdownUrl(raw)).toBeNull();
  });

  it.each([
    ['https://example.com/docs?a=1', 'https://example.com/docs?a=1'],
    ['http://127.0.0.1:3425/status', 'http://127.0.0.1:3425/status'],
    ['obsidian://open?path=%2Fvault%2FDaily.md', 'obsidian://open?path=%2Fvault%2FDaily.md']
  ])('allows safe URL: %s', (raw, expected) => {
    expect(sanitizeMarkdownUrl(raw)).toBe(expected);
  });

  it('downgrades dangerous links to inert plain text and keeps raw HTML as text', () => {
    const tokens = parseInlineTokens(
      '点击 [危险](javascript:alert(1)) 和 [正常](https://example.com) 以及 ![图](https://evil.test/a.png) <script>alert(1)</script> <img src=x onerror=alert(1)>'
    );
    expect(tokens.some((t: { type: string; href?: string }) => t.type === 'link' && t.href?.includes('javascript'))).toBe(false);
    expect(tokens).toContainEqual({ type: 'link', text: '正常', href: 'https://example.com/' });
    const textCombined = tokens
      .filter((t: { type: string }) => t.type === 'text')
      .map((t: { text: string }) => t.text)
      .join('');
    expect(textCombined).toContain('危险');
    expect(textCombined).not.toContain('javascript:');
    expect(textCombined).toContain('[图片: 图]');
    expect(textCombined).toContain('<script>alert(1)</script>');
    expect(textCombined).toContain('<img src=x onerror=alert(1)>');
  });

  it('parses headings, code fences, quotes, hr, checkboxes, bullets, bold and inline code', () => {
    const md = [
      '# 一级标题',
      '> 引用 **重点** 和 `code`',
      '---',
      '- [x] 完成',
      '- [ ] 待办',
      '* 项目',
      '1. 排序',
      '```ts',
      '# 代码内不是标题',
      '~~~',
      '```',
      '',
      '普通段落 [Obsidian](obsidian://open?vault=main)'
    ].join('\n');

    const blocks = parseMarkdownBlocks(md);
    expect(blocks[0]).toEqual({ type: 'heading', level: 1, tokens: [{ type: 'text', text: '一级标题' }] });
    expect(blocks[1]).toEqual({
      type: 'quote',
      tokens: [
        { type: 'text', text: '引用 ' },
        { type: 'bold', text: '重点' },
        { type: 'text', text: ' 和 ' },
        { type: 'code', text: 'code' }
      ]
    });
    expect(blocks[2]).toEqual({ type: 'hr' });
    expect(blocks[3]).toEqual({ type: 'paragraph', prefix: '☑ ', tokens: [{ type: 'text', text: '完成' }] });
    expect(blocks[4]).toEqual({ type: 'paragraph', prefix: '☐ ', tokens: [{ type: 'text', text: '待办' }] });
    expect(blocks[5]).toEqual({ type: 'paragraph', prefix: '• ', tokens: [{ type: 'text', text: '项目' }] });
    expect(blocks[6]).toEqual({ type: 'paragraph', prefix: '1. ', tokens: [{ type: 'text', text: '排序' }] });
    expect(blocks[7]).toEqual({ type: 'code', content: '# 代码内不是标题\n~~~' });
    expect(blocks[8]).toEqual({
      type: 'paragraph',
      tokens: [
        { type: 'text', text: '普通段落 ' },
        { type: 'link', text: 'Obsidian', href: 'obsidian://open?vault=main' }
      ]
    });
  });

  it('parses H1 through H6 heading levels accurately', () => {
    const md = ['# H1', '## H2', '### H3', '#### H4', '##### H5', '###### H6'].join('\n');
    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toEqual([
      { type: 'heading', level: 1, tokens: [{ type: 'text', text: 'H1' }] },
      { type: 'heading', level: 2, tokens: [{ type: 'text', text: 'H2' }] },
      { type: 'heading', level: 3, tokens: [{ type: 'text', text: 'H3' }] },
      { type: 'heading', level: 4, tokens: [{ type: 'text', text: 'H4' }] },
      { type: 'heading', level: 5, tokens: [{ type: 'text', text: 'H5' }] },
      { type: 'heading', level: 6, tokens: [{ type: 'text', text: 'H6' }] }
    ]);
  });

  it('closes code fences only with matching character and sufficient length', () => {
    const md = ['````md', '```', 'still code', '````', 'after'].join('\n');
    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({ type: 'code', content: '```\nstill code' });
    expect(blocks[1]).toEqual({ type: 'paragraph', tokens: [{ type: 'text', text: 'after' }] });
  });
});
