import { describe, expect, it } from 'vitest';
import { segmentNoteText } from '@shared/types/browser';
import {
  normalizeUserUrl,
  PAGE_CAPTURE_SCRIPT,
  sanitizeBrowserCapture,
  validateBrowserUrl,
  validateCaptureLength
} from '@main/browser/url-safety';

describe('in-app browser URL safety', () => {
  it('accepts HTTP(S) and normalizes bare domains with HTTPS', () => {
    expect(validateBrowserUrl('https://www.feishu.cn/docx/abc')).toBe('https://www.feishu.cn/docx/abc');
    expect(validateBrowserUrl('http://mp.weixin.qq.com/s/example')).toBe('http://mp.weixin.qq.com/s/example');
    expect(normalizeUserUrl('feishu.cn')).toBe('https://feishu.cn/');
    expect(normalizeUserUrl('github.com/org/repo')).toBe('https://github.com/org/repo');
    expect(normalizeUserUrl('https://example.org/a')).toBe('https://example.org/a');
  });

  it('rejects every non-HTTP protocol and malformed/obfuscated address', () => {
    for (const url of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'file:///tmp/private',
      'data:text/html,<script>alert(1)</script>',
      'blob:https://example.org/uuid',
      'obsidian://open?vault=private',
      'vbscript:msgbox(1)',
      'chrome://settings',
      'devtools://devtools/bundled/inspector.html',
      'ftp://example.org/file',
      'https://example.org/\nfile:///etc/passwd',
      'https://example.org/\u0000',
      '',
      'example',
      'https://',
      'https://example.org/' + 'a'.repeat(4100)
    ]) {
      expect(() => validateBrowserUrl(url), url).toThrow();
    }
    expect(() => normalizeUserUrl('javascript:alert(1)')).toThrow();
    expect(() => normalizeUserUrl(' example.org ')).toThrow();
  });

  it('splits note text into HTTP(S) links without interpreting HTML', () => {
    const source = '前文 https://example.org/a，再读 http://example.org/b. <img src=x onerror=alert(1)> obsidian://open';
    expect(segmentNoteText(source)).toEqual([
      { type: 'text', text: '前文 ' },
      { type: 'url', text: 'https://example.org/a', url: 'https://example.org/a' },
      { type: 'text', text: '，再读 ' },
      { type: 'url', text: 'http://example.org/b', url: 'http://example.org/b' },
      { type: 'text', text: '. <img src=x onerror=alert(1)> obsidian://open' }
    ]);
    expect(segmentNoteText('javascript:alert(1)')).toEqual([
      { type: 'text', text: 'javascript:alert(1)' }
    ]);
  });
});

describe('webpage excerpt sanitizing', () => {
  it('walks live visible nodes and stops before later subtrees', () => {
    const run = new Function('document', 'getComputedStyle', 'return ' + PAGE_CAPTURE_SCRIPT + '(200)');
    const root: any = { nodeType: 1, matches: () => false };
    let previous: any;
    function add(style: object, text: string, selector = '') {
      const node: any = { nodeType: 1, parentNode: root, style,
        matches: (query: string) => !!selector && query.includes(selector) };
      node.firstChild = { nodeType: 3, data: text, parentNode: node };
      if (previous) previous.nextSibling = node;
      else root.firstChild = node;
      previous = node;
    }
    for (const style of [{ display: 'none' }, { visibility: 'hidden' }, { opacity: '0' }])
      add(style, 'hidden');
    for (const selector of ['[hidden]', '[aria-hidden=', 'input', 'button', 'textarea', 'script', 'style', 'noscript', 'template'])
      add({}, 'hidden', selector);
    add({}, 'a'.repeat(500));
    add({ late: true }, 'late');
    const capture = run({ documentElement: root }, (node: any) => {
      expect(node.style?.late).toBeUndefined();
      return node.style ?? {};
    });
    expect(capture.text).toBe('a'.repeat(200));
    expect(capture.truncated).toBe(true);
  });

  it('keeps navigation intact but strips credentials and fragments before persistence', () => {
    const url = 'https://example.org/a?x=1&Code=private&access_token=private&sig=private#private';
    expect(validateBrowserUrl(url)).toBe(url);
    expect(() => validateBrowserUrl('https://user:pw@example.org')).toThrow();
    const page = sanitizeBrowserCapture({ url, title: url, text: url });
    expect(page.url).toBe('https://example.org/a?x=1');
    expect(JSON.stringify(page)).not.toContain('private');
  });

  it('redacts keys even when an excerpt ends mid-block', () => {
    const text = 'ASIA1234567890123456 -----BEGIN RSA PRIVATE KEY-----\nprivate';
    expect(sanitizeBrowserCapture({ url: 'https://example.org', text }).excerpt)
      .toBe('[REDACTED] [REDACTED_PRIVATE_KEY]');
  });

  it('normalizes whitespace, applies the 6000-char default, respects bounds, and redacts', () => {
    expect(validateCaptureLength()).toBe(6000);
    expect(validateCaptureLength(200)).toBe(200);
    expect(validateCaptureLength(12000)).toBe(12000);
    for (const invalid of [199, 12001, 1.5, NaN, Infinity, '6000', null]) {
      expect(() => validateCaptureLength(invalid)).toThrow();
    }
    const page = sanitizeBrowserCapture({
      url: 'https://example.org/article',
      title: '  Example\n article  ',
      text: 'first\n\n second\tthird token=fake-test-value'
    }, 200);
    expect(page).toEqual({
      url: 'https://example.org/article',
      title: 'Example article',
      excerpt: 'first second third token=[REDACTED]',
      truncated: false
    });
    const long = sanitizeBrowserCapture({
      url: 'https://example.org/article', title: 'long', text: 'a'.repeat(6001)
    });
    expect(long.excerpt).toHaveLength(6000);
    expect(long.truncated).toBe(true);
    expect(sanitizeBrowserCapture({ url: 'https://example.org', text: 'a'.repeat(201) }, 200).excerpt).toHaveLength(200);
  });
});
