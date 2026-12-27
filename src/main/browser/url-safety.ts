import { AppError, ERROR_CODES, sanitizeSensitiveText } from '@shared/types';
import {
  BROWSER_DEFAULT_CAPTURE_CHARS,
  BROWSER_MAX_CAPTURE_CHARS,
  BROWSER_MIN_CAPTURE_CHARS,
  type BrowserCapture
} from '@shared/types/browser';

export const BROWSER_PARTITION = 'persist:inapp-browser';

function invalid(message: string): never {
  throw new AppError(ERROR_CODES.INVALID_INPUT, message);
}

/** The only URL validator used by every browser navigation and popup path. */
export function validateBrowserUrl(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) {
    invalid('阅读空间地址不能为空且不能超过 4096 字符。');
  }
  // Reject, rather than normalize, embedded ASCII/C1 controls and whitespace obfuscation.
  if (/[\s\x00-\x1f\x7f-\x9f]/.test(raw)) {
    invalid('阅读空间地址不能包含控制字符或空白字符。');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    invalid('请输入完整的 http:// 或 https:// 网页地址。');
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    invalid('阅读空间仅允许打开 http:// 或 https:// 网页。');
  }
  return parsed.href;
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

/**
 * The capture script is evaluated in the sandboxed page without any preload.
 * A cloned DOM removes active/hidden sources before only readable text is returned.
 */
export const PAGE_CAPTURE_SCRIPT = `(() => {
  const body = document.body;
  if (!body) return { title: document.title || '', text: '' };
  const clone = body.cloneNode(true);
  clone.querySelectorAll('script, style, noscript, template, input[type="password"]').forEach((node) => node.remove());
  return { title: document.title || '', text: clone.innerText || '' };
})()`;

export function sanitizeBrowserCapture(
  raw: { url?: unknown; title?: unknown; text?: unknown },
  maxChars: number = BROWSER_DEFAULT_CAPTURE_CHARS
): BrowserCapture {
  const url = validateBrowserUrl(typeof raw.url === 'string' ? raw.url : '');
  const limit = validateCaptureLength(maxChars);
  const title = sanitizeSensitiveText(
    (typeof raw.title === 'string' ? raw.title : url).replace(/\s+/g, ' ').trim()
  ).slice(0, 300);
  const text = sanitizeSensitiveText(
    (typeof raw.text === 'string' ? raw.text : '').replace(/\s+/g, ' ').trim()
  );
  return {
    url,
    title: title || url,
    excerpt: text.slice(0, limit),
    truncated: text.length > limit
  };
}
