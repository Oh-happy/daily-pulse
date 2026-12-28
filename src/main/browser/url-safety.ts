import { AppError, ERROR_CODES } from '@shared/types';
import {
  BROWSER_DEFAULT_CAPTURE_CHARS,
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
  maxChars: number = BROWSER_DEFAULT_CAPTURE_CHARS
): BrowserCapture {
  const url = sanitizePersistedUrl(typeof raw.url === 'string' ? raw.url : '');
  const limit = validateCaptureLength(maxChars);
  const title = scrubSensitiveText(
    (typeof raw.title === 'string' ? raw.title : url).replace(ZERO_WIDTH_RE, '').replace(/\s+/g, ' ').trim()
  ).slice(0, 300);
  const text = scrubSensitiveText(
    (typeof raw.text === 'string' ? raw.text : '').replace(ZERO_WIDTH_RE, '').replace(/\s+/g, ' ').trim()
  );
  return {
    url,
    title: title || url,
    excerpt: text.slice(0, limit),
    truncated: raw.truncated === true || text.length > limit
  };
}
