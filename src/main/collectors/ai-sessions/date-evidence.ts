import type { CollectedItem } from '@shared/types/collector';

/** Keep the historical main-process import path, sharing version evidence semantics with the renderer. */
export { AI_SESSION_DATE_EVIDENCE_VERSION } from '@shared/constants/ai-session-date-evidence';

// A local event with a known time may replace a Magpie/index endpoint hint, but
// not another independently proven same-day snapshot of the same session.
export function addDatedSession(items: Map<string, CollectedItem>, item: CollectedItem, key = item.id) {
  const existing = items.get(item.id) ?? items.get(key);
  if (!existing) items.set(key, item);
  else if (existing.metrics?.dateEvidence === 'metadata' && item.metrics?.dateEvidence === 'event') {
    items.set(items.has(item.id) ? item.id : key, item);
  }
}

/** Explicit offsets/UTC (or epoch) only: do not guess the timezone of bare dates. */
export function parseAiEventTime(raw: unknown): number {
  const numeric = typeof raw === 'string' && /^\d{10,13}$/.test(raw) ? Number(raw) : raw;
  return typeof numeric === 'number' ? (numeric < 1e11 ? numeric * 1000 : numeric)
    : typeof raw === 'string' && /[T ]\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw.trim())
      ? Date.parse(raw.trim().replace(' ', 'T')) : NaN;
}
