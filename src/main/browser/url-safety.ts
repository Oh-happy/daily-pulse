import { AppError, ERROR_CODES } from '@shared/types';
import {
  BROWSER_DEFAULT_CAPTURE_CHARS,
  BROWSER_FULL_CAPTURE_DEFAULT_CHARS,
  BROWSER_FULL_CAPTURE_MAX_CHARS,
  BROWSER_MAX_CAPTURE_CHARS,
  BROWSER_MIN_CAPTURE_CHARS,
  type BrowserCapture
} from '@shared/types/browser';

import { validateBrowserUrl, sanitizePersistedUrl, scrubSensitiveText } from '@shared/web-safety';
export { validateBrowserUrl, sanitizePersistedUrl } from '@shared/web-safety';

export const BROWSER_PARTITION = 'persist:inapp-browser';

function invalid(message: string): never {
  throw new AppError(ERROR_CODES.INVALID_INPUT, message);
}

/** Complete a bare domain on the trusted renderer side, then validate it again in main. */
export function normalizeUserUrl(raw: string): string {
  if (typeof raw !== 'string' || raw.trim() !== raw || raw.length > 4096) {
    invalid('请输入有效的网页地址。');
  }
  return validateBrowserUrl(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`);
}

export function validateCaptureLength(value: unknown = BROWSER_DEFAULT_CAPTURE_CHARS): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < BROWSER_MIN_CAPTURE_CHARS ||
    value > BROWSER_MAX_CAPTURE_CHARS
  ) {
    invalid(`正文摘录长度须为 ${BROWSER_MIN_CAPTURE_CHARS}–${BROWSER_MAX_CAPTURE_CHARS} 的整数。`);
  }
  return value;
}

export function validateFullCaptureLength(
  value: unknown = BROWSER_FULL_CAPTURE_DEFAULT_CHARS
): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < BROWSER_MIN_CAPTURE_CHARS ||
    value > BROWSER_FULL_CAPTURE_MAX_CHARS
  ) {
    invalid(
      `全文摘录长度须为 ${BROWSER_MIN_CAPTURE_CHARS}–${BROWSER_FULL_CAPTURE_MAX_CHARS} 的整数。`
    );
  }
  return value;
}

// Async full-page reader: prefers main article/doc container, skips nav/sidebar noise,
// and steps through virtualized scroll containers (e.g. Feishu Docx) before restoring scrollTop.
export const FULL_PAGE_CAPTURE_SCRIPT = String.raw`(async (maxChars) => {
  const SKIP_SELECTOR =
    'head, script, style, noscript, template, input, textarea, select, option, button, output, nav, aside, footer, [role="navigation"], [role="banner"], [role="complementary"], [hidden], [aria-hidden="true" i]';
  const COMMENTS = '#js_cmt_list, .discuss_list, .comment-list, [class*="comment"][class*="list"], [data-testid*="comment"]';
  // Comment threads may live in a visible aside/footer outside the main article.
  const COMMENT_SKIP = 'head, script, style, noscript, template, input, textarea, select, option, button, output, [hidden], [aria-hidden="true" i]';
  const hidden = (el, style, comments) => el.matches(comments ? COMMENT_SKIP : SKIP_SELECTOR) || style.display === 'none' ||
    style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0;
  const visibleAncestors = (el, comments = false) => {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      if (hidden(parent, getComputedStyle(parent), comments)) return false;
    }
    return true;
  };
  const CONTENT_SELECTORS = [
    '.page-block-children',
    '.docx-page-block',
    '[data-testid="docx-editor"]',
    '.bear-web-x-container .page-main',
    '#js_content',
    '.rich_media_content',
    'article',
    'main',
    '[role="main"]',
    '.markdown-body'
  ];
  const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

  const extractBlocks = (rootEl, limit, comments = false) => {
    const blocks = [];
    let current = '';
    let total = 0;
    const flush = () => {
      const cleaned = current.replace(ZERO_WIDTH, '').replace(/[ \t\r]+/g, ' ').trim();
      current = '';
      if (cleaned) {
        blocks.push(cleaned);
        total += cleaned.length + 1;
      }
    };
    let node = rootEl;
    while (node && total <= limit) {
      let descend = true;
      if (node.nodeType === 1) {
        const style = getComputedStyle(node);
        descend = !hidden(node, style, comments) && (comments || !node.matches(COMMENTS));
        if (descend && (node.tagName === 'BR' || style.display !== 'inline')) {
          flush();
        }
      } else if (node.nodeType === 3) {
        const data = node.data || '';
        if (data) current += data;
      }
      if (descend && node.firstChild) node = node.firstChild;
      else {
        while (node && node !== rootEl && !node.nextSibling) {
          if (node.nodeType === 1) {
            const st = getComputedStyle(node);
            if (st.display !== 'inline') flush();
          }
          node = node.parentNode;
        }
        if (node && node !== rootEl) {
          if (node.nodeType === 1) {
            const st = getComputedStyle(node);
            if (st.display !== 'inline') flush();
          }
          node = node.nextSibling;
        } else {
          node = null;
        }
      }
    }
    flush();
    return blocks;
  };

  let contentRoot = document.body || document.documentElement;
  for (const selector of CONTENT_SELECTORS) {
    try {
      const candidate = document.querySelector(selector);
      if (candidate && !candidate.closest(COMMENTS) && visibleAncestors(candidate) && (candidate.innerText || '').trim().length >= 80) {
        contentRoot = candidate;
        break;
      }
    } catch {
      // Ignore invalid selector in hostile pages.
    }
  }

  const findScrollContainer = (startEl) => {
    let cur = startEl;
    while (cur && cur !== document.documentElement && cur !== document.body) {
      try {
        const st = getComputedStyle(cur);
        if (
          /(auto|scroll|overlay)/.test(st.overflowY || '') &&
          cur.scrollHeight > cur.clientHeight + 120
        ) {
          return cur;
        }
      } catch {
        break;
      }
      cur = cur.parentElement;
    }
    const docScroller = document.scrollingElement || document.documentElement;
    if (docScroller && docScroller.scrollHeight > docScroller.clientHeight + 120) {
      return docScroller;
    }
    // Fallback for Feishu-like nested scroll containers when contentRoot is outside it
    const candidates = Array.from(document.querySelectorAll('div, main, section')).slice(0, 400);
    let best = null;
    let bestDelta = 120;
    for (const el of candidates) {
      if (el.clientHeight < 200) continue;
      const delta = el.scrollHeight - el.clientHeight;
      if (delta > bestDelta) {
        const st = getComputedStyle(el);
        if (/(auto|scroll|overlay)/.test(st.overflowY || '')) {
          best = el;
          bestDelta = delta;
        }
      }
    }
    return best;
  };

  const scroller = findScrollContainer(contentRoot);
  const collected = [];
  const seenRecent = new Set();
  let totalChars = 0;
  let truncated = false;

  const appendBlocks = (blocks) => {
    for (const block of blocks) {
      if (seenRecent.has(block)) continue;
      seenRecent.add(block);
      if (totalChars + block.length > maxChars) {
        const remain = Math.max(0, maxChars - totalChars);
        if (remain > 0) collected.push(block.slice(0, remain));
        totalChars = maxChars;
        truncated = true;
        return false;
      }
      collected.push(block);
      totalChars += block.length + 1;
    }
    return true;
  };

  if (!scroller) {
    appendBlocks(extractBlocks(contentRoot, maxChars + 200));
  } else {
    const savedTop = scroller.scrollTop;
    const stepWait = () => new Promise((resolve) => setTimeout(resolve, 120));
    try {
      const maxSteps = 28;
      scroller.scrollTop = 0;
      await stepWait();
      for (let step = 0; step < maxSteps; step++) {
        const keepGoing = appendBlocks(extractBlocks(contentRoot, maxChars + 200));
        if (!keepGoing) break;
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        if (scroller.scrollTop >= maxTop - 10) break;
        const delta = Math.max(280, Math.floor(scroller.clientHeight * 0.78));
        const nextTop = Math.min(maxTop, scroller.scrollTop + delta);
        if (nextTop <= scroller.scrollTop) break;
        scroller.scrollTop = nextTop;
        await stepWait();
      }
    } finally {
      scroller.scrollTop = savedTop;
    }
  }

  if (!truncated) {
    const divider = '--- 评论区摘录 ---';
    let started = false;
    for (const root of document.querySelectorAll(COMMENTS)) {
      if (root.parentElement?.closest(COMMENTS) || !visibleAncestors(root, true)) continue;
      const blocks = extractBlocks(root, maxChars - totalChars + 200, true)
        .filter(block => !seenRecent.has(block) && block !== divider);
      if (!blocks.length) continue;
      if (!started) {
        if (totalChars + divider.length + 1 >= maxChars) { truncated = true; break; }
        appendBlocks([divider]);
        started = true;
      }
      if (!appendBlocks(blocks)) break;
    }
  }

  return {
    title: (document.title || '').replace(ZERO_WIDTH, '').slice(0, 4096),
    text: collected.join('\n').slice(0, maxChars),
    truncated
  };
})`;

// Walk live nodes so inherited CSS and hidden ancestors are respected.
export const PAGE_CAPTURE_SCRIPT = String.raw`((maxChars) => {
  const root = document.documentElement;
  let text = '';
  let node = root;
  while (node && text.length <= maxChars) {
    let descend = true;
    if (node.nodeType === 1) {
      const style = getComputedStyle(node);
      descend = !node.matches('head, script, style, noscript, template, input, textarea, select, option, button, output, [hidden], [aria-hidden="true" i]') &&
        style.display !== 'none' && style.visibility !== 'hidden' &&
        style.visibility !== 'collapse' && Number(style.opacity) !== 0;
      if (descend && (node.tagName === 'BR' || style.display !== 'inline') && text && !text.endsWith(' ')) text += ' ';
    } else if (node.nodeType === 3) {
      const data = node.data;
      for (let i = 0; i < data.length && text.length <= maxChars; i++) {
        if (/\s/.test(data[i])) {
          if (text && !text.endsWith(' ')) text += ' ';
        } else text += data[i];
      }
    }
    if (descend && node.firstChild) node = node.firstChild;
    else {
      while (node && node !== root && !node.nextSibling) node = node.parentNode;
      node = node && node !== root ? node.nextSibling : null;
    }
  }
  return { title: (document.title || '').slice(0, 4096), text: text.slice(0, maxChars), truncated: text.length > maxChars };
})`;

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

export function sanitizeBrowserCapture(
  raw: { url?: unknown; title?: unknown; text?: unknown; truncated?: unknown },
  maxChars: number = BROWSER_DEFAULT_CAPTURE_CHARS,
  options?: { fullPage?: boolean }
): BrowserCapture {
  const url = sanitizePersistedUrl(typeof raw.url === 'string' ? raw.url : '');
  const limit = options?.fullPage
    ? validateFullCaptureLength(maxChars)
    : validateCaptureLength(maxChars);
  const title = scrubSensitiveText(
    (typeof raw.title === 'string' ? raw.title : url).replace(ZERO_WIDTH_RE, '').replace(/\s+/g, ' ').trim()
  ).slice(0, 300);
  const rawText = typeof raw.text === 'string' ? raw.text : '';
  const normalized = options?.fullPage
    ? rawText
        .replace(ZERO_WIDTH_RE, '')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    : rawText.replace(ZERO_WIDTH_RE, '').replace(/\s+/g, ' ').trim();
  const text = scrubSensitiveText(normalized);
  return {
    url,
    title: title || url,
    excerpt: text.slice(0, limit),
    truncated: raw.truncated === true || text.length > limit
  };
}
