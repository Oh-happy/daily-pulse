import { it, expect } from 'vitest';
import { FULL_PAGE_CAPTURE_SCRIPT, sanitizeBrowserCapture } from '@main/browser/url-safety';

function capture(max: number, comments: string[]) {
  function element(text: string, comment = false, hidden = false) {
    return {
      nodeType: 1, tagName: 'DIV', hidden,
      matches: (selector: string) => selector.includes('#js_cmt_list') && comment,
      closest: () => null,
      firstChild: { nodeType: 3, data: text, parentNode: {} },
      parentElement: null as unknown
    };
  }
  const body = element('正文');
  const invisible = element('隐藏内容',true);
  invisible.parentElement = element('',false,true);
  const roots = [invisible, element('隐藏评论',true,true), ...comments.map(s => element(s,true))];
  for (const el of [body,...roots]) el.firstChild.parentNode = el;
  const document = { body, querySelector: () => null,
    querySelectorAll: (selector: string) => selector.includes('#js_cmt_list') ? roots : [] };
  const style = (node: {hidden:boolean}) => ({ opacity: 1, display: node.hidden ? 'none' : 'block' });
  return new Function('document','getComputedStyle','return '+FULL_PAGE_CAPTURE_SCRIPT)(document,style)(max);
}

it('appends unique visible comments after the body through the same sanitizer', async () => {
  const raw = await capture(500, ['正文','示例','示例','token=abcd12345']);
  expect(raw.text).toBe('正文\n--- 评论区摘录 ---\n示例\ntoken=abcd12345');
  expect(sanitizeBrowserCapture({ ...raw, url:'https://example.org' },500,{fullPage:true}).excerpt).not.toContain('abcd12345');
  expect((await capture(500,[])).text).toBe('正文');
});

it('shares the character limit and avoids a dangling comment separator', async () => {
  const raw = await capture(200,['x'.repeat(500)]);
  expect(raw.text).toHaveLength(200);
  expect(raw.truncated).toBe(true);
  expect((await capture(8,['内容'])).text).toBe('正文');
});
