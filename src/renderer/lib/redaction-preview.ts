import { PRIVATE_WINDOW_PATTERN } from '@shared/constants/defaults';
import type { AppTrackerConfig } from '@shared/types';
// Keep validation aligned with the main process. Runtime previews execute via appTracker:previewRedaction IPC; this pure helper remains for unit tests and offline checks.
export function validPattern(pattern: string) {
  if (!pattern || pattern.length > 256 || /\\[1-9]|\\k</.test(pattern)) return false;
  const groups = [false];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      continue;
    }
    if (c === '[') inClass = true;
    else if (c === '(') groups.push(false);
    else if (c === ')') {
      if (groups.length === 1) return false;
      if (groups.pop()) {
        if (/^[+*{?]/.test(pattern.slice(i + 1))) return false;
        groups[groups.length - 1] = true;
      }
    } else if ('+*{|'.includes(c) || (c === '?' && pattern[i - 1] !== '(')) {
      groups[groups.length - 1] = true;
    }
  }
  try {
    new RegExp(pattern, 'gi');
    return true;
  } catch {
    return false;
  }
}

export function preview(raw: string, config: AppTrackerConfig) {
  if (config.windowTitleMode === 'app_only') return '';
  if (new RegExp(PRIVATE_WINDOW_PATTERN, 'i').test(raw)) return '[PRIVATE_WINDOW]';
  let text = raw.slice(0, 2048);
  if (config.windowTitleMode === 'redacted') {
    const deadline = Date.now() + 100;
    for (const r of config.redactionRules) {
      if (!r.enabled || !validPattern(r.pattern)) continue;
      if (Date.now() >= deadline) break;
      try {
        text = text.replace(new RegExp(r.pattern, 'gi'), r.replacement ?? '[REDACTED]').slice(0, 2048);
      } catch {
        continue;
      }
    }
  }
  return text.slice(0, 200);
}
