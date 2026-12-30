export type KnowledgeCategory = string;

export interface KnowledgeCategoryDef {
  key: KnowledgeCategory;
  label: string;
  tone: 'blue' | 'lavender' | 'sage' | 'sand' | 'peach' | 'mint';
}

export const KNOWLEDGE_CATEGORIES: ReadonlyArray<KnowledgeCategoryDef> = [
  { key: 'dev', label: '开发技术', tone: 'blue' },
  { key: 'design', label: '产品设计', tone: 'lavender' },
  { key: 'ai', label: 'AI 实践', tone: 'sage' },
  { key: 'tool', label: '工具效率', tone: 'sand' },
  { key: 'business', label: '业务方案', tone: 'peach' },
  { key: 'general', label: '通用学习', tone: 'mint' }
];

export const KNOWLEDGE_CATEGORY_LABELS: Record<string, string> = {
  dev: '开发技术',
  design: '产品设计',
  ai: 'AI 实践',
  tool: '工具效率',
  business: '业务方案',
  general: '通用学习'
};

export interface KnowledgeNoteMeta {
  fileName: string;
  relativePath: string;
  title: string;
  category: KnowledgeCategory;
  tags: string[];
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  snippet: string;
  hasTable: boolean;
  hasImage: boolean;
  wordCount: number;
}

export interface KnowledgeNoteDocument extends KnowledgeNoteMeta {
  body: string;
}

export interface SaveKnowledgeNoteInput {
  fileName?: string;
  title: string;
  category: KnowledgeCategory;
  tags: string[];
  pinned?: boolean;
  body: string;
  createdAt?: string;
}

export interface SaveKnowledgeImageInput {
  base64: string;
  mimeType: string;
  fileNameHint?: string;
}

export function isKnowledgeCategory(value: unknown): value is KnowledgeCategory {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 32 && !/[\r\n]/.test(value);
}

export function normalizeKnowledgeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw.replace(/^#+/, '').trim().slice(0, 32);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 12) break;
  }
  return out;
}

export function hasMarkdownTable(markdown: string): boolean {
  return /^\|.+\|\s*\n\|[\s:|-]+\|/m.test(markdown);
}

export function hasMarkdownImage(markdown: string): boolean {
  return /!\[[^\]]*\]\([^)]+\)/.test(markdown);
}

export function extractTitleFromMarkdown(markdown: string, fallback = '未命名知识笔记'): string {
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const h = /^#{1,3}\s+(.+)$/.exec(trimmed);
    if (h) return h[1].replace(/[#*`]+/g, '').trim().slice(0, 80) || fallback;
    if (!trimmed.startsWith('![') && !trimmed.startsWith('```') && !trimmed.startsWith('|')) {
      return trimmed.replace(/[*`_]+/g, '').slice(0, 60) || fallback;
    }
  }
  return fallback;
}

export function extractTagsFromMarkdown(markdown: string): string[] {
  const matches = markdown.match(/(?:^|\s)#([\p{L}\p{N}_/-]{1,24})/gu) ?? [];
  return normalizeKnowledgeTags(matches.map((m) => m.trim().replace(/^#/, '')));
}

export function buildKnowledgeSnippet(markdown: string, maxLen = 140): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, ' [代码块] ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt) => (alt ? ` [图片:${alt}] ` : ' [图片] '))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s*/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > maxLen ? plain.slice(0, maxLen) + '…' : plain;
}

function escapeYaml(value: string): string {
  return JSON.stringify(value);
}

export function serializeKnowledgeMarkdown(doc: {
  title: string;
  category: KnowledgeCategory;
  tags: string[];
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  body: string;
}): string {
  const tags = normalizeKnowledgeTags(doc.tags);
  const lines = [
    '---',
    `title: ${escapeYaml(doc.title.trim() || '未命名知识笔记')}`,
    `category: ${escapeYaml(doc.category.trim() || 'general')}`,
    `tags: [${tags.map(escapeYaml).join(', ')}]`,
    `pinned: ${doc.pinned ? 'true' : 'false'}`,
    `createdAt: ${escapeYaml(doc.createdAt)}`,
    `updatedAt: ${escapeYaml(doc.updatedAt)}`,
    '---',
    '',
    doc.body.replace(/^\n+/, '')
  ];
  return lines.join('\n').trimEnd() + '\n';
}

function parseYamlString(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    try {
      return JSON.parse(trimmed.replace(/^'|'$/g, '"'));
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

export function parseKnowledgeMarkdown(
  raw: string,
  fileName: string,
  fallbackIso: string
): KnowledgeNoteDocument {
  let title = '';
  let category: KnowledgeCategory = 'general';
  let tags: string[] = [];
  let pinned = false;
  let createdAt = fallbackIso;
  let updatedAt = fallbackIso;
  let body = raw;

  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (fm) {
    const header = fm[1];
    body = fm[2] ?? '';
    for (const line of header.split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (key === 'title') title = parseYamlString(val);
      else if (key === 'category' && isKnowledgeCategory(parseYamlString(val))) {
        category = parseYamlString(val) as KnowledgeCategory;
      } else if (key === 'pinned') {
        pinned = val === 'true';
      } else if (key === 'createdAt' && val) {
        createdAt = parseYamlString(val);
      } else if (key === 'updatedAt' && val) {
        updatedAt = parseYamlString(val);
      } else if (key === 'tags') {
        if (val.startsWith('[') && val.endsWith(']')) {
          try {
            const parsed = JSON.parse(val);
            if (Array.isArray(parsed)) tags = normalizeKnowledgeTags(parsed.map(String));
          } catch {
            tags = normalizeKnowledgeTags(
              val
                .slice(1, -1)
                .split(',')
                .map((s) => parseYamlString(s))
            );
          }
        } else if (val) {
          tags = normalizeKnowledgeTags(val.split(/[,\s]+/));
        }
      }
    }
  }

  const baseName = fileName.replace(/\.md$/i, '').replace(/^\d{4}-\d{2}-\d{2}-/, '');
  const resolvedTitle = title.trim() || extractTitleFromMarkdown(body, baseName || '未命名知识笔记');
  const trimmedBody = body.trim();
  return {
    fileName,
    relativePath: `Knowledge/${fileName}`,
    title: resolvedTitle,
    category,
    tags,
    pinned,
    createdAt,
    updatedAt,
    snippet: buildKnowledgeSnippet(trimmedBody),
    hasTable: hasMarkdownTable(trimmedBody),
    hasImage: hasMarkdownImage(trimmedBody),
    wordCount: trimmedBody.replace(/\s+/g, '').length,
    body: body.replace(/^\r?\n/, '')
  };
}

/** Converts an HTML table pasted from Feishu / Excel / browser into a clean GFM table. */
export function htmlTableToMarkdown(html: string): string | null {
  if (typeof DOMParser === 'undefined' || !/<table[\s>]/i.test(html)) return null;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const table = doc.querySelector('table');
    if (!table) return null;
    const rows = Array.from(table.querySelectorAll('tr'))
      .map((tr) =>
        Array.from(tr.querySelectorAll('th, td')).map((cell) =>
          (cell.textContent ?? '')
            .replace(/\s+/g, ' ')
            .replace(/\|/g, '\\|')
            .trim()
        )
      )
      .filter((row) => row.length > 0 && row.some((c) => c.length > 0));
    if (rows.length === 0) return null;
    const colCount = Math.max(...rows.map((r) => r.length));
    const pad = (row: string[]) => Array.from({ length: colCount }, (_, i) => row[i] ?? '');
    const header = pad(rows[0]);
    const sep = Array.from({ length: colCount }, () => '---');
    const bodyRows = rows.slice(1).map(pad);
    return [
      `| ${header.join(' | ')} |`,
      `| ${sep.join(' | ')} |`,
      ...bodyRows.map((r) => `| ${r.join(' | ')} |`)
    ].join('\n');
  } catch {
    return null;
  }
}
