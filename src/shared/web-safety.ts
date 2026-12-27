import { AppError, sanitizeSensitiveText } from './errors';
import { ERROR_CODES } from './types/common';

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
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.username || parsed.password) {
    invalid('阅读空间仅允许打开 http:// 或 https:// 网页。');
  }
  return parsed.href;
}


export function sanitizePersistedUrl(raw: string): string {
  const url = new URL(validateBrowserUrl(raw));
  url.hash = '';
  const keys = new Set<string>();
  url.searchParams.forEach((_, key) => keys.add(key));
  for (const key of keys) {
    if (/(?:code|token|sig|signature|ticket|auth|authorization|key|secret|session(?:id)?|password|passwd|credential|jwt|cookie|nonce|state|sso|expires)$/i.test(key.replace(/[-_]/g, '')))
      url.searchParams.delete(key);
  }
  return sanitizeSensitiveText(url.href).replace(/(?:AKIA|ASIA)[0-9A-Z]{16}/g, '[REDACTED]');
}

export function scrubSensitiveText(text: string): string {
  // An excerpt may end inside the key. Consume the remainder in that case.
  return sanitizeSensitiveText(text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi, '[REDACTED_PRIVATE_KEY]')
    .replace(/(?:AKIA|ASIA)[0-9A-Z]{16}/g, '[REDACTED]')
    .replace(/https?:\/\/[^\s<>"'）)]+/gi, raw => {
      try { return sanitizePersistedUrl(raw); }
      catch { return '[REDACTED_URL]'; }
    }));
}
