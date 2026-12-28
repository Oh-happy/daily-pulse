import { parseReadingMarkdown } from '@shared/reading';
import type { GrowthMilestone, QuickNote } from '@shared/types';
import type { GoalItem } from './goals';
import { tasks as parseRoadmapTasks } from './roadmap';

export type SearchCategory =
  | 'daily'
  | 'monthly'
  | 'notes'
  | 'roadmap'
  | 'todo'
  | 'goals'
  | 'reading'
  | 'milestones';

export const SEARCH_CATEGORIES: readonly SearchCategory[] = [
  'daily',
  'monthly',
  'notes',
  'roadmap',
  'todo',
  'goals',
  'reading',
  'milestones'
];

export const SEARCH_CATEGORY_LABELS: Record<SearchCategory, string> = {
  daily: '每日总结',
  monthly: '月度总结',
  notes: '随手记',
  roadmap: '路线图',
  todo: '待办事项',
  goals: '目标与计划',
  reading: '好文精读',
  milestones: '成长里程碑'
};

export const QUICK_NOTE_CATEGORY_LABELS: Record<QuickNote['category'], string> = {
  memo: '备忘',
  pitfall: '踩坑',
  idea: '灵感',
  plan: '计划'
};

export const MILESTONE_CATEGORY_LABELS: Record<GrowthMilestone['category'], string> = {
  skill: '技能',
  delivery: '交付',
  breakthrough: '突破',
  habit: '习惯',
  leadership: '领导力'
};

export type SearchTarget =
  | { kind: 'daily'; date: string }
  | { kind: 'monthly'; month: string }
  | { kind: 'note'; noteId: string }
  | { kind: 'archive' }
  | { kind: 'roadmap' }
  | { kind: 'todo'; date: string | null; index: number }
  | { kind: 'reading'; url: string }
  | { kind: 'goals'; goalId: string }
  | { kind: 'milestones'; month: string };

export interface SearchSourceDocuments {
  /** 日报（Daily/YYYY-MM-DD.md）：periodKey + 原始 Markdown */
  daily: { periodKey: string; content: string }[];
  /** 月报（Monthly/YYYY-MM.md）：periodKey + 原始 Markdown */
  monthly: { periodKey: string; content: string }[];
  notes: QuickNote[];
  readingMarkdown?: string;
  archiveMarkdown?: string;
  roadmapMarkdown: string | null | undefined;
  goals: GoalItem[];
  milestones: GrowthMilestone[];
}

export interface SearchHit {
  id: string;
  category: SearchCategory;
  title: string;
  subtitle?: string;
  date?: string;
  snippet: string;
  /** 命中关键词在 snippet 中的高亮区间（渲染时可直接使用） */
  snippetHighlights: [number, number][];
  score: number;
  matchedTerms: string[];
  bodyTerms: string[];
  target: SearchTarget;
}

export type SearchInputDocuments = Partial<SearchSourceDocuments>;

export interface SearchResponse {
  tokens: string[];
  hits: SearchHit[];
  /** 每个分类命中的条目数（不受分类筛选影响，便于显示角标） */
  counts: Record<SearchCategory, number>;
}

// ---------------------------------------------------------------------------
// 文本规范化与分词
// ---------------------------------------------------------------------------

export function normalizeSearchText(input: string): string {
  return input.normalize('NFKC').toLowerCase();
}

export function tokenizeQuery(query: string): string[] {
  const normalized = normalizeSearchText(query);
  const tokens = normalized.split(/\s+/).filter((part) => part.length > 0);
  return [...new Set(tokens)];
}

// ---------------------------------------------------------------------------
// 摘要片段（关键词上下文 + 高亮定位）
// ---------------------------------------------------------------------------

export interface Snippet {
  text: string;
  /** 命中关键词在片段中的 [start, end) 位置（已排序、不重叠） */
  highlights: [number, number][];
}

const SNIPPET_RADIUS = 48;

function mergeRanges(ranges: [number, number][]): [number, number][] {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [[...sorted[0]] as [number, number]];
  for (let i = 1; i < sorted.length; i += 1) {
    const last = merged[merged.length - 1];
    if (sorted[i][0] <= last[1]) {
      last[1] = Math.max(last[1], sorted[i][1]);
    } else {
      merged.push([...sorted[i]] as [number, number]);
    }
  }
  return merged;
}

interface NormalizedText {
  /** 规范化后的文本，原文字素可能合并或展开。 */
  normalized: string;
  /** normalized 每个 UTF-16 单元对应的原文起始偏移 */
  starts: number[];
  /** normalized 每个 UTF-16 单元对应的原文结束偏移 */
  ends: number[];
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function normalizeForSearch(text: string): NormalizedText {
  const normalized = normalizeSearchText(text);
  const starts: number[] = [];
  const ends: number[] = [];
  for (const { segment, index } of graphemes.segment(text)) {
    const size = normalizeSearchText(segment).length;
    for (let i = 0; i < size; i++) {
      starts.push(index);
      ends.push(index + segment.length);
    }
  }
  return { normalized, starts, ends };
}

/** 返回术语在文本中的全部命中区间（合并重叠，按原文偏移） */
export function findKeywordRanges(text: string, terms: string[]): [number, number][] {
  return locateHighlights(text, terms);
}

/** 在文本中定位所有命中区间（已合并重叠区间，按原文偏移返回） */
export function locateHighlights(text: string, terms: string[]): [number, number][] {
  if (!text || terms.length === 0) return [];
  const { normalized, starts, ends } = normalizeForSearch(text);
  const ranges: [number, number][] = [];
  for (const term of terms.map(normalizeSearchText)) {
    if (!term) continue;
    let from = 0;
    while (from < normalized.length) {
      const idx = normalized.indexOf(term, from);
      if (idx < 0) break;
      const last = idx + term.length - 1;
      ranges.push([starts[idx], ends[last]]);
      from = idx + Math.max(1, term.length);
    }
  }
  return mergeRanges(ranges);
}

export function buildSnippet(
  text: string,
  terms: string[],
  radius: number = SNIPPET_RADIUS
): Snippet {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return { text: '', highlights: [] };
  // Only the anchor needs mapping. Most reports use plain CJK/ASCII; avoid
  // building two full offset arrays for every matching report on every query.
  const normalized = normalizeSearchText(clean);

  let firstHit = -1;
  let lastUnit = 0;
  for (const term of terms.map(normalizeSearchText)) {
    if (!term) continue;
    const idx = normalized.indexOf(term);
    if (idx >= 0 && (firstHit < 0 || idx < firstHit)) {
      firstHit = idx;
      lastUnit = idx + term.length - 1;
    }
  }

  const segments = graphemes.segment(clean);
  // The exclusive end belongs immediately after the last included grapheme.
  function alignEnd(end: number) {
    if (end >= clean.length) return clean.length;
    const last = segments.containing(end - 1);
    return last ? last.index + last.segment.length : 0;
  }

  if (firstHit < 0) {
    const end = alignEnd(radius * 2);
    const head = end < clean.length ? clean.slice(0, end) + '…' : clean;
    return { text: head, highlights: [] };
  }

  let anchor = firstHit;
  let hitEnd = lastUnit + 1;
  if (/[^\x00-\x7f\u3000-\u303f\u4e00-\u9fff\uff01-\uff5e]/u.test(clean)) {
    let offset = 0;
    for (const { segment, index } of segments) {
      const next = offset + normalizeSearchText(segment).length;
      if (offset <= firstHit && next > firstHit) anchor = index;
      if (next > lastUnit) {
        hitEnd = index + segment.length;
        break;
      }
      offset = next;
    }
  }
  const start = segments.containing(Math.max(0, anchor - radius))?.index ?? 0;
  const end = alignEnd(Math.max(hitEnd, anchor + radius * 2));
  const slice = clean.slice(start, end);
  const prefix = start > 0 ? 1 : 0;
  const visible =
    (start > 0 ? '…' : '') + slice + (end < clean.length ? '…' : '');
  const highlights = locateHighlights(slice, terms).map(
    ([s, e]) => [s + prefix, e + prefix] as [number, number]
  );
  return { text: visible, highlights };
}

export function clampHighlights(text: string, ranges: [number, number][]): [number, number][] {
  if (!text || ranges.length === 0) return [];
  const length = text.length;
  const cleaned: [number, number][] = [];
  for (const [rawStart, rawEnd] of ranges) {
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const start = Math.max(0, Math.min(Math.floor(rawStart), length));
    const end = Math.max(0, Math.min(Math.floor(rawEnd), length));
    if (end > start) cleaned.push([start, end]);
  }
  return mergeRanges(cleaned);
}

export function highlightedSegments(snippet: Snippet): { text: string; match: boolean }[] {
  const ranges = clampHighlights(snippet.text, snippet.highlights);
  if (ranges.length === 0) {
    return [{ text: snippet.text, match: false }];
  }
  const out: { text: string; match: boolean }[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    const clampedStart = Math.max(cursor, Math.min(start, snippet.text.length));
    const clampedEnd = Math.max(clampedStart, Math.min(end, snippet.text.length));
    if (clampedStart > cursor) {
      out.push({ text: snippet.text.slice(cursor, clampedStart), match: false });
    }
    if (clampedEnd > clampedStart) {
      out.push({ text: snippet.text.slice(clampedStart, clampedEnd), match: true });
    }
    cursor = clampedEnd;
  }
  if (cursor < snippet.text.length) {
    out.push({ text: snippet.text.slice(cursor), match: false });
  }
  return out.filter((part) => part.text.length > 0);
}

// ---------------------------------------------------------------------------
// 各分类检索
// ---------------------------------------------------------------------------

type RecordInfo = Pick<SearchHit, 'id' | 'category' | 'title' | 'subtitle' | 'date' | 'target'>;
interface IndexedRecord {
  info: RecordInfo;
  title: string;
  body: string;
  normalized: string;
}

export function indexDocuments(documents: SearchInputDocuments): IndexedRecord[] {
  const records: IndexedRecord[] = [];
  function add(info: RecordInfo, body: string) {
    records.push({ info, title: normalizeSearchText(info.title), body, normalized: normalizeSearchText(body) });
  }
  for (const kind of ['daily', 'monthly'] as const) {
    for (const { periodKey, content } of documents[kind] ?? []) {
      add({
        id: kind + ':' + periodKey, category: kind, title: periodKey + ' ' + SEARCH_CATEGORY_LABELS[kind],
        date: periodKey, target: kind === 'daily' ? { kind, date: periodKey } : { kind, month: periodKey }
      }, content);
    }
  }
  for (const note of documents.notes ?? []) {
    add({ id: 'note:' + note.id, category: 'notes',
      title: QUICK_NOTE_CATEGORY_LABELS[note.category] + ' · ' + note.noteDate, date: note.noteDate,
      target: { kind: 'note', noteId: note.id } }, [note.content, ...note.tags].join(' '));
  }
  const roadmap = documents.roadmapMarkdown ?? '';
  const tasks = parseRoadmapTasks(roadmap);
  const taskLines = new Set(tasks.map(task => task.index));
  const prose = roadmap.split(/\r?\n/).filter((_, i) => !taskLines.has(i)).join('\n');
  if (prose.trim()) add({ id: 'roadmap', category: 'roadmap', title: '未来计划路线图',
    target: { kind: 'roadmap' } }, prose);
  for (const task of tasks) {
    const subtitle = [task.group, task.dueDate, task.done ? '已完成' : '未完成'].filter(Boolean).join(' · ');
    add({ id: 'todo:' + task.index, category: 'todo', title: task.displayName, subtitle,
      date: task.dueDate, target: { kind: 'todo', date: task.dueDate ?? null, index: task.index } },
      task.displayName + ' · ' + subtitle);
  }
  for (const item of parseReadingMarkdown(documents.readingMarkdown ?? '')) {
    add({ id: 'reading:' + item.id, category: 'reading', title: item.title, date: item.date,
      subtitle: item.tags.join(' · '), target: {kind:'reading', url:item.url} },
      [item.url, ...item.tags, ...item.summaryPoints, item.note].join(' '));
  }
  for (const goal of documents.goals ?? []) {
    const status = goal.status === 'completed' ? '已达成' : goal.status === 'paused' ? '已暂停' : '进行中';
    const subtitle = [status, goal.targetDate].filter(Boolean).join(' · ');
    add({ id: 'goal:' + goal.id, category: 'goals', title: goal.title, subtitle, date: goal.targetDate,
      target: { kind: 'goals', goalId: goal.id } },
      [goal.title, goal.motivation, ...goal.steps.map(s => s.text), subtitle].filter(Boolean).join(' · '));
  }
  if (documents.archiveMarkdown?.trim()) {
    add({ id: 'archive', category: 'milestones', title: '成长里程碑档案',
      target: { kind: 'archive' } }, documents.archiveMarkdown);
  }
  for (const m of documents.milestones ?? []) {
    if (m.status === 'dismissed') continue;
    const subtitle = MILESTONE_CATEGORY_LABELS[m.category] + ' · ' + m.periodKey;
    add({ id: 'milestone:' + m.id, category: 'milestones', title: m.title, subtitle, date: m.periodKey,
      target: { kind: 'milestones', month: m.periodKey } },
      [m.title, m.description, m.evidence, subtitle].join(' · '));
  }
  return records;
}

export function searchIndex(records: IndexedRecord[], query: string, matchAll = true): SearchResponse {
  const tokens = tokenizeQuery(query);
  const counts = Object.fromEntries(SEARCH_CATEGORIES.map(category => [category, 0])) as Record<SearchCategory, number>;
  const hits: SearchHit[] = [];
  if (!tokens.length) return { tokens, hits, counts };
  for (const { info, title, body, normalized } of records) {
    const bodyTerms = tokens.filter(term => normalized.includes(term));
    const titleTerms = tokens.filter(term => title.includes(term));
    const matchedTerms = [...new Set([...bodyTerms, ...titleTerms])];
    if (!matchedTerms.length || (matchAll && matchedTerms.length < tokens.length)) continue;
    const snippet = buildSnippet(bodyTerms.length ? body : info.title, bodyTerms.length ? bodyTerms : titleTerms);
    hits.push({ ...info, snippet: snippet.text, snippetHighlights: snippet.highlights, matchedTerms, bodyTerms,
      score: matchedTerms.length * 10 / tokens.length + titleTerms.length * 4 + bodyTerms.length });
    counts[info.category]++;
  }
  hits.sort((a, b) => b.score - a.score || (b.date ?? '').localeCompare(a.date ?? '') || a.title.localeCompare(b.title, 'zh-CN'));
  return { tokens, hits, counts };
}

export function searchAll(documents: SearchInputDocuments, query: string,
  options: { matchAll?: boolean } = {}): SearchResponse {
  return searchIndex(indexDocuments(documents), query, options.matchAll);
}

export function searchDocuments(documents: SearchInputDocuments, query: string,
  options: { category?: SearchCategory | 'all'; matchAll?: boolean } = {}): SearchHit[] {
  const { hits } = searchAll(documents, query, options);
  return !options.category || options.category === 'all' ? hits : hits.filter(hit => hit.category === options.category);
}

export async function loadSearchReports(
  files: { periodKey: string; relativePath: string }[],
  read: (path: string) => Promise<{ content: string } | null>,
  cancelled: () => boolean,
  maxBytes = 18 * 1024 * 1024,
  limit = 750
) {
  const encoder = new TextEncoder();
  const docs: SearchSourceDocuments['daily'] = [];
  let bytes = 0;
  for (const file of files.slice(0, limit)) {
    if (cancelled() || bytes >= maxBytes) break;
    const result = await read(file.relativePath).catch(() => null);
    if (cancelled()) break;
    if (!result) continue;
    const size = encoder.encode(result.content).byteLength;
    if (bytes + size > maxBytes) continue;
    bytes += size;
    docs.push({ periodKey: file.periodKey, content: result.content });
  }
  return { docs, omitted: files.length - docs.length };
}

export function selectionIndex(hits: Pick<SearchHit, 'id'>[], selected?: string, delta = 0) {
  if (!hits.length) return -1;
  const current = Math.max(0, hits.findIndex(hit => hit.id === selected));
  return Math.max(0, Math.min(hits.length - 1, current + delta));
}
