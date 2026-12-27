import { PRIVATE_WINDOW_PATTERN } from '@shared/constants/defaults';
import { createContext, Script } from 'node:vm';
import type { AppTrackerConfig } from '@shared/types/app-tracker';

export function shouldTrackApp(appId: string, config: AppTrackerConfig) {
  const matches = (id: string) => id.trim().toLowerCase() === appId.trim().toLowerCase();
  return !!appId.trim() && !config.ignoredApps.some(matches) &&
    (config.trackingMode === 'all_except_blacklist' || config.trackedApps.some(matches));
}

export function validPattern(pattern: string) {
  if (!pattern || pattern.length > 256 || /\\[1-9]|\\k</.test(pattern)) return false;
  const groups = [false];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') { i++; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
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
  try { new RegExp(pattern, 'gi'); return true; }
  catch { return false; }
}

// Keep the user pattern in data. Bound backtracking even for syntactically legal patterns.
const privateWindow = new RegExp(PRIVATE_WINDOW_PATTERN, 'i');
const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
const redact = new Script("title.replace(new RegExp(pattern, 'gi'), replacement)");
export function sanitizeWindowTitle(raw: string, config: AppTrackerConfig) {
  if (config.windowTitleMode === 'app_only') return '';
  if (privateWindow.test(raw)) return '[PRIVATE_WINDOW]';
  let title = raw.slice(0, 2048);
  if (config.windowTitleMode === 'redacted') {
    const deadline = Date.now() + 100;
    for (const {enabled, pattern, replacement} of config.redactionRules) {
      if (!enabled || !validPattern(pattern)) continue;
      if (Date.now() >= deadline) break;
      try {
        Object.assign(context, { title, pattern, replacement: replacement ?? '[REDACTED]' });
        title = redact.runInContext(context, { timeout: 30 }).slice(0,2048);
      } catch { continue; }
      finally {
        context.title = '';
        context.pattern = '';
        context.replacement = '';
      }
    }
  }
  return title.slice(0,200);
}
