import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/components/ui', () => ({}));

it('renders query-specific highlights declaratively without rewriting markup or injecting HTML', async () => {
  const modulePath = '../../../src/renderer/components/Markdown';
  const { Markdown } = await import(modulePath);
  const render = (focusQuery: string) => renderToStaticMarkup(createElement(Markdown, {
    text: '**e\u0301** <script> ㍿\n\n```\nＦＯＯ\n```',
    focusQuery
  }));
  const first = render('é 株式会社');
  expect(first).toContain('<b><mark class="search-match">e\u0301</mark></b>');
  expect(first).toContain('<mark class="search-match">㍿</mark>');
  expect(first).toContain('&lt;script&gt;');
  expect(render('foo')).toContain('<pre><mark class="search-match">ＦＯＯ</mark></pre>');
  expect(render('')).not.toContain('<mark');
});
