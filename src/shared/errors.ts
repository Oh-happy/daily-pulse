import { ERROR_CODES, type ErrorCode } from './types/common';

const KNOWN_ERROR_CODES = new Set<string>(Object.values(ERROR_CODES));
const AUTH_HEADER_RE = /(authorization\s*[:=]\s*(?:bearer|basic|token)\s+)(?!\[REDACTED\])([^\s"',;}\]]+)/gi;
const BEARER_TOKEN_RE = /\b(bearer\s+)(?!\[REDACTED\])([^\s"',;}\]]+)/gi;
const SENSITIVE_FIELD_RE =
  /([a-z0-9_-]*(?:token|secret|password|passwd|api[-_]?key|authorization|cookie|credential))(\s*["']?\s*[:=]\s*["']?)(?!(?:(?:bearer|basic|token)\s+)?\[REDACTED\])([^\s"',;}\]]+)/gi;
const TOKEN_PREFIX_RE =
  /\b((?:sk|ghp|gho|ghu|ghs|github[_-]pat|secret|ntn|xoxb|xoxp)[-_])[A-Za-z0-9_-]{8,}\b/g;
const GEMINI_KEY_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g;
const SENSITIVE_KEY_RE =
  /token|secret|password|passwd|api[-_]?key|webhook[-_]?key|authorization|cookie|credential/i;
const NON_TOKEN_SENSITIVE_KEY_RE =
  /secret|password|passwd|api[-_]?key|webhook[-_]?key|authorization|cookie|credential/i;
const TOKEN_COUNT_KEY_RE =
  /^(?:(?:cc[_-]?switch|magpie|ai)[_-]?)?(?:input|output|prompt|completion|total|max|cache[_-]?(?:read|write|creation))[-_]?tokens?$/i;

export function sanitizeSensitiveText(input: string): string {
  return input
    .replace(/((?:https?|ssh):\/\/)[^/\s@]+@/gi, '$1[REDACTED]@')
    .replace(/([?&](?:key|webhook_key)=)[^&\s"',;}\]]+/gi, '$1[REDACTED]')
    .replace(/\bBasic\s+[A-Za-z0-9+/=_-]+/gi, 'Basic [REDACTED]')
    .replace(/\bglpat-[\w.-]+/gi, '[REDACTED]')
    .replace(AUTH_HEADER_RE, '$1[REDACTED]')
    .replace(BEARER_TOKEN_RE, '$1[REDACTED]')
    .replace(SENSITIVE_FIELD_RE, '$1$2[REDACTED]')
    .replace(TOKEN_PREFIX_RE, '$1[REDACTED]')
    .replace(GEMINI_KEY_RE, 'AIza[REDACTED]');
}

export function formatSafeError(error: unknown): string {
  return sanitizeSensitiveText(error instanceof Error ? error.message : String(error));
}

export function sanitizeJsonValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet<object>()
): unknown {
  if (typeof value === 'string') {
    return sanitizeSensitiveText(value);
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'function' || typeof value === 'symbol') {
    return undefined;
  }
  if (typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (value instanceof RegExp) {
    return value.toString();
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeJsonValue(item, seen));
    }
    if (value instanceof Error) {
      return {
        name: value.name,
        message: sanitizeSensitiveText(value.message)
      };
    }

    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const isSafeTokenCount =
        typeof item === 'number' &&
        Number.isFinite(item) &&
        TOKEN_COUNT_KEY_RE.test(key) &&
        !NON_TOKEN_SENSITIVE_KEY_RE.test(key);
      if (SENSITIVE_KEY_RE.test(key) && !isSafeTokenCount) {
        out[key] = '[REDACTED]';
      } else {
        const sanitized = sanitizeJsonValue(item, seen);
        if (sanitized !== undefined) {
          out[key] = sanitized;
        }
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function isKnownErrorCode(code: unknown): code is ErrorCode {
  return typeof code === 'string' && KNOWN_ERROR_CODES.has(code);
}

export class AppError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}
