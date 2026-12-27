import { validDate } from './roadmap';

type FenceState = { char: '`' | '~'; len: number } | null;

const ACTION_HEADING_KEYWORDS = ['明日建议行动项', '行动项', '明日计划', '下一步计划', '后续行动'];
const HEADING_RE = /^\s*(#{1,6})\s+(.*)$/;
const CHECKED_TASK_RE = /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\](?:\s|$)/;
const UNCHECKED_TASK_RE = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s*(.+)$/;
const HR_RE = /^\s*(?:[-*_]\s*){3,}$/;
const PLAIN_LIST_RE = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/;
const MAX_ACTION_LENGTH = 200;

function nextFenceState(line: string, current: FenceState): { state: FenceState; isFenceLine: boolean } {
  if (current) {
    const closeMatch = line.match(/^\s*(`{3,}|~{3,})\s*$/);
    if (
      closeMatch &&
      closeMatch[1][0] === current.char &&
      closeMatch[1].length >= current.len
    ) {
      return { state: null, isFenceLine: true };
    }
    return { state: current, isFenceLine: false };
  }
  const openMatch = line.match(/^\s*(`{3,}|~{3,})/);
  if (openMatch) {
    return {
      state: { char: openMatch[1][0] as '`' | '~', len: openMatch[1].length },
      isFenceLine: true
    };
  }
  return { state: null, isFenceLine: false };
}

function cleanActionText(raw: string): string {
  let text = raw.replace(/^\[\s\]\s*/, '');
  for (let pass = 0; pass < 3; pass++) {
    const next = text
      .replace(/!\[([^\]]*)\]\(([^)\n]*)\)/g, '$1')
      .replace(/\[([^\]]+)\]\(([^)\n]*)\)/g, '$1')
      .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
      .replace(/(?<!\w)__([^_\n]+?)__(?!\w)/g, '$1')
      .replace(/~~([^~\n]+?)~~/g, '$1')
      .replace(/`([^`\n]+?)`/g, '$1')
      .replace(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g, '$1');
    if (next === text) break;
    text = next;
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > MAX_ACTION_LENGTH) {
    let truncated = '';
    for (const ch of text) {
      if (truncated.length + ch.length > MAX_ACTION_LENGTH - 1) break;
      truncated += ch;
    }
    text = truncated.trimEnd() + '…';
  }
  return text;
}

export function normalizeActionKey(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function nextDay(periodDate?: string): string {
  if (!periodDate || !validDate(periodDate)) return '';
  const date = new Date(periodDate + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + 1);
  const next = date.toISOString().slice(0, 10);
  return validDate(next) ? next : '';
}

export function extractSuggestedActions(markdown: string): string[] {
  if (!markdown) return [];
  let fence: FenceState = null;
  let sectionLevel: number | null = null;
  let hasMatchedSection = false;
  const sectionItems: string[] = [];
  const fallbackItems: string[] = [];

  for (const line of markdown.split(/\r?\n/)) {
    const fenceStep = nextFenceState(line, fence);
    fence = fenceStep.state;
    if (fence || fenceStep.isFenceLine) continue;

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].replace(/\s+#+\s*$/, '').trim();
      if (sectionLevel !== null && level <= sectionLevel) {
        sectionLevel = null;
      }
      if (
        sectionLevel === null &&
        (level === 2 || level === 3) &&
        ACTION_HEADING_KEYWORDS.some((kw) => headingText.includes(kw))
      ) {
        sectionLevel = level;
        hasMatchedSection = true;
      }
      continue;
    }

    if (CHECKED_TASK_RE.test(line)) continue;

    const unchecked = line.match(UNCHECKED_TASK_RE);
    if (unchecked) {
      fallbackItems.push(unchecked[1]);
      if (sectionLevel !== null) sectionItems.push(unchecked[1]);
      continue;
    }

    if (sectionLevel !== null && !HR_RE.test(line)) {
      const plain = line.match(PLAIN_LIST_RE);
      if (plain) sectionItems.push(plain[1]);
    }
  }

  const rawItems = hasMatchedSection ? sectionItems : fallbackItems;
  const result: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawItems) {
    const cleaned = cleanActionText(raw);
    if (!cleaned) continue;
    const key = normalizeActionKey(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}
