import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect, vi, afterAll } from 'vitest';
import { parseWikiPage } from '@shared/wiki';
vi.mock('../../../src/renderer/components/ui', () => ({ api: {}, useRead: () => null }));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const modulePath = '../../../src/renderer/components/WikiMarkdown';
const { WikiMarkdown } = await import(modulePath);
function render(text: string) {
  return renderToStaticMarkup(
    React.createElement(WikiMarkdown, { text, pages: [parseWikiPage('# 检索', 'rag.md', '')], open: vi.fn() })
  );
}
it('renders aliased links in GFM tables and distinguishes missing pages from code', () => {
  const html = render(
    '| 名称 | 引用 |\n| --- | --- |\n| [[rag|检索示例]] | [[未建]] |\n\n~~~md\n[[忽略]]\n~~~'
  );
  expect(html).toContain('<table>');
  expect(html).toContain('>检索示例</button>');
  expect(html).toContain('data-missing="true"');
  expect(html).toContain('data-missing="false"');
  expect(html).toContain('[[忽略]]');
  expect(html.match(/<button/g)).toHaveLength(2);
});
it('keeps HTML, dangerous URLs and remote images inert', () => {
  const html = render('<script>danger</script> [x](javascript:alert) ![remote](https://example.com/x.png)');
  expect(html).not.toMatch(/<script|<img|javascript:|<a /);
  expect(html).toContain('&lt;script&gt;');
});
