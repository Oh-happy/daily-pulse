import { parse } from 'yaml';
import { KNOWLEDGE_CATEGORIES, isKnowledgeCategory, type KnowledgeCategory } from './knowledge';

export const wikiKinds = {
  concept: '概念',
  entity: '实体 / 工具',
  comparison: '对比',
  synthesis: '专题综述'
};
export type WikiPageKind = keyof typeof wikiKinds;
export interface WikiPageInput {
  slug: string;
  title: string;
  kind: WikiPageKind;
  category: KnowledgeCategory;
  tags: string[];
  summary: string;
  sources: string[];
  body: string;
  revision?: string;
}
export interface WikiPageMeta extends Omit<WikiPageInput, 'body'> {
  updatedAt: string;
  linksOut: string[];
  backlinksCount: number;
}
export interface WikiPageDocument extends WikiPageMeta {
  body: string;
  backlinks: { slug: string; title: string; snippet: string }[];
}
export interface WikiGraphData {
  nodes: { id: string; title: string; kind: WikiPageKind; category: KnowledgeCategory; degree: number }[];
  edges: { source: string; target: string }[];
}
export type WikiIngestSource =
  | { type: 'knowledge'; fileName: string }
  | { type: 'reading'; id: string }
  | { type: 'raw'; title: string; content: string };
export interface WikiIngestPlan {
  createPages: WikiPageInput[];
  updatePages: WikiPageInput[];
  indexSummary: string;
  logEntry: string;
  previous: WikiPageInput[];
  token: string;
}
export interface WikiQueryResult {
  answerMarkdown: string;
  citedSlugs: string[];
  suggestedSaveTitle?: string;
}
export interface WikiLintReport {
  orphanPages: string[];
  brokenLinks: { slug: string; target: string }[];
  missingSources: string[];
  stalePages: string[];
  contradictions: string[];
  duplicates: string[];
  missingTopics: string[];
}
export interface WikiLogEntry {
  type: 'ingest' | 'query' | 'lint';
  title: string;
  at?: string;
}

export function wikiSlug(title: string) {
  return Array.from(
    title
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .replace(/^-+|-+$/g, '')
  )
    .slice(0, 70)
    .join('');
}
export function validSlug(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[\p{L}\p{N}_-]{1,80}$/u.test(value) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(value)
  );
}
export function wikiResolver<T extends { slug: string; title: string }>(pages: T[]) {
  const lookup = new Map<string, T>();
  for (const page of pages) lookup.set(page.title.toLowerCase(), page);
  for (const page of pages) lookup.set(page.slug.toLowerCase(), page);
  return (target: string) => lookup.get(target.trim().toLowerCase());
}

export function wikiLinkMatches(markdown: string) {
  const links: { target: string; label: string; offset: number; length: number }[] = [];
  let fence = '',
    offset = 0;
  for (const line of markdown.split('\n')) {
    const marker = /^\s*([\x60]{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
    } else if (marker) fence = marker;
    else
      for (const m of line.matchAll(/(\x60+).*?\1|(?<![!\\])\[\[([^\[\]|\r\n]+)(?:\|([^\[\]\r\n]+))?\]\]/g)) {
        const target = m[2]?.trim();
        if (target)
          links.push({
            target,
            label: m[3]?.trim() || target,
            offset: offset + m.index!,
            length: m[0].length
          });
      }
    offset += line.length + 1;
  }
  return links;
}
export function extractWikiLinks(markdown: string) {
  return [...new Set(wikiLinkMatches(markdown).map((m) => m.target))];
}
export function serializeWikiPage(doc: WikiPageInput & { updatedAt: string }) {
  const { title, slug, kind, category, tags, sources, summary, updatedAt } = doc;
  return [
    '---',
    ...Object.entries({ title, slug, kind, category, tags, sources, summary, updatedAt }).map(
      ([k, v]) => k + ': ' + JSON.stringify(v)
    ),
    '---',
    doc.body.trim(),
    ''
  ].join('\n');
}
export function parseWikiPage(raw: string, fileName: string, fallbackIso: string): WikiPageDocument {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const header = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  const meta = header ? (parse(header[1], { maxAliasCount: 0, schema: 'core' }) ?? {}) : {};
  const body = normalized.slice(header?.[0].length ?? 0).trim();
  const slug = fileName.replace(/\.md$/i, '');
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
  return {
    slug,
    title: (typeof meta.title === 'string' && meta.title.trim()) || /^# (.+)$/m.exec(body)?.[1] || slug,
    kind: typeof meta.kind === 'string' && Object.hasOwn(wikiKinds, meta.kind) ? meta.kind : 'concept',
    category: isKnowledgeCategory(meta.category) ? meta.category : 'general',
    tags: strings(meta.tags),
    sources: strings(meta.sources),
    summary: typeof meta.summary === 'string' ? meta.summary : '',
    updatedAt:
      typeof meta.updatedAt === 'string' && Number.isFinite(Date.parse(meta.updatedAt))
        ? meta.updatedAt
        : fallbackIso,
    body,
    linksOut: extractWikiLinks(body),
    backlinksCount: 0,
    backlinks: []
  };
}
const line = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
export function rebuildWikiIndexMarkdown(pages: WikiPageMeta[]) {
  const lines = ['# Wiki'];
  for (const { key, label } of KNOWLEDGE_CATEGORIES) {
    const group = pages
      .filter((p) => p.category === key)
      .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
    if (!group.length) continue;
    lines.push(
      '',
      '## ' + label,
      ...group.map(
        (p) => '- [[' + p.slug + '|' + line(p.title).replace(/[\[\]|]/g, ' ') + ']] — ' + line(p.summary)
      )
    );
  }
  return lines.join('\n') + '\n';
}
export function appendWikiLog(existingLog: string, entry: WikiLogEntry) {
  const d = new Date(entry.at ?? Date.now());
  const pad = (v: number) => String(v).padStart(2, '0');
  const time =
    [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-') +
    ' ' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes());
  return '## [' + time + '] ' + entry.type + ' | ' + line(entry.title) + '\n\n' + existingLog;
}
