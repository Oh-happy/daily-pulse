import { createContext, Script } from 'node:vm';
import { sanitizeSensitiveText, type WeChatCollectorConfig } from '@shared/types';
import { validPattern } from '../app-tracker/sanitizer';

const ID_CARD_RE =
  /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g;
const BANK_CARD_RE = /(?<!\d)\d{16,19}(?!\d)/g;
const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;

const MAX_CUSTOM_PATTERNS = 30;
const PATTERN_TIMEOUT_MS = 30;
const TOTAL_REDACT_BUDGET_MS = 150;
const MAX_REDACT_INPUT_CHARS = 32_768;

const vmContext = createContext(Object.create(null), {
  codeGeneration: { strings: false, wasm: false }
});
const vmRedactScript = new Script("text.replace(new RegExp(pattern, 'gi'), '[REDACTED]')");

export function shouldIncludeChat(
  chatName: string,
  config: Pick<WeChatCollectorConfig, 'allowedChats' | 'ignoredChats'>
): boolean {
  const norm = chatName.trim().toLowerCase();
  const ignored = (config.ignoredChats ?? [])
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (ignored.includes(norm)) {
    return false;
  }

  const allowed = (config.allowedChats ?? [])
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length > 0 && !allowed.includes(norm)) {
    return false;
  }

  return true;
}

export function redactWeChatText(
  raw: string,
  config?: Partial<Pick<WeChatCollectorConfig, 'redactBuiltInPii' | 'redactPatterns'>>
): string {
  if (!raw) {
    return '';
  }

  let text = sanitizeSensitiveText(raw);

  if (config?.redactBuiltInPii !== false) {
    // Redact 18-digit ID cards before 16-19 digit bank cards so ID numbers are labeled accurately.
    text = text
      .replace(ID_CARD_RE, '[ID_CARD]')
      .replace(BANK_CARD_RE, '[BANK_CARD]')
      .replace(PHONE_RE, '[PHONE]');
  }

  const patterns = config?.redactPatterns ?? [];
  if (patterns.length > 0) {
    const deadline = Date.now() + TOTAL_REDACT_BUDGET_MS;
    const boundedPatterns = patterns.slice(0, MAX_CUSTOM_PATTERNS);
    for (const pattern of boundedPatterns) {
      if (typeof pattern !== 'string' || !validPattern(pattern)) {
        continue;
      }
      if (Date.now() >= deadline) {
        break;
      }
      try {
        const sliced = text.length > MAX_REDACT_INPUT_CHARS ? text.slice(0, MAX_REDACT_INPUT_CHARS) : text;
        const remainder = text.length > MAX_REDACT_INPUT_CHARS ? text.slice(MAX_REDACT_INPUT_CHARS) : '';
        Object.assign(vmContext, { text: sliced, pattern });
        const replaced = vmRedactScript.runInContext(vmContext, { timeout: PATTERN_TIMEOUT_MS });
        if (typeof replaced === 'string') {
          text = remainder ? `${replaced}${remainder}` : replaced;
        }
      } catch {
        // Ignore timed-out or failed custom regex without losing already-sanitized text.
        continue;
      } finally {
        vmContext.text = '';
        vmContext.pattern = '';
      }
    }
  }

  return text;
}
