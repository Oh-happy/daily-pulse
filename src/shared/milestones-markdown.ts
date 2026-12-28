import type { GrowthMilestone, GrowthMilestoneCategory } from './types/growth';

export const MILESTONES_PATH = 'Growth/milestones.md';
export const MANUAL_MILESTONE_CATEGORY_LABEL = '个人记录';

export interface ManualMilestoneInput {
  title: string;
  description: string;
  date: string;
  categoryLabel?: string;
}

export interface ParsedMarkdownMilestone {
  id: string;
  periodKey: string;
  title: string;
  categoryLabel: string;
  adoptedDate: string;
  description: string;
  evidence: string;
}

export interface TimelineMilestone {
  id: string;
  periodKey: string;
  title: string;
  categoryLabel: string;
  statusLabel: string;
  adoptedDate: string;
  description: string;
  evidence: string;
  source: 'db' | 'markdown';
}

const DB_CATEGORY_LABELS: Record<GrowthMilestoneCategory, string> = {
  skill: '技能',
  delivery: '交付',
  breakthrough: '突破',
  habit: '习惯',
  leadership: '领导力'
};

const MD_CATEGORY_NORMALIZE: Record<string, string> = {
  技能跃迁: '技能',
  关键交付: '交付',
  难题突破: '突破',
  习惯沉淀: '习惯',
  影响协同: '领导力'
};

const MILESTONES_HEADER = [
  '---',
  'type: milestones',
  'generated_by: DailyPulse',
  '---',
  '',
  '# 个人成长里程碑档案',
  '',
  '> 已采纳的月度成长里程碑将按月份倒序追加在本文件中。',
  ''
].join('\n');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MARKER_RE = /^<!--\s*milestone-id:([^\s>]+)\s*-->$/;
const HEADING_RE = /^###\s+(.+)$/;

function neutralizeComments(value: string): string {
  return value.replaceAll('<!--', '< !--').replaceAll('-->', '-- >');
}

function sanitizeSingleLine(value: string): string {
  return neutralizeComments(value).replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeMultiline(value: string): string {
  return neutralizeComments(value).replace(/\r\n?/g, '\n').trim();
}

function stripFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, '\n');
  if (!normalized.startsWith('---\n')) return normalized;
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) return normalized;
  const after = endIdx + 4;
  if (after === normalized.length) return '';
  if (normalized[after] === '\n') return normalized.slice(after + 1);
  return normalized;
}

function trimTrailingEmptyLines(lines: string[]): string[] {
  const copy = [...lines];
  while (copy.length > 0 && copy[copy.length - 1].trim() === '') {
    copy.pop();
  }
  return copy;
}

function normalizeCategoryLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return MANUAL_MILESTONE_CATEGORY_LABEL;
  return MD_CATEGORY_NORMALIZE[trimmed] ?? trimmed;
}

function formatLocalDateFromIso(iso: string | null): string {
  if (!iso) return '';
  if (DATE_RE.test(iso)) return iso;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleDateString('sv-SE');
}

export function createManualMilestoneId(date: string): string {
  const compactDate = DATE_RE.test(date) ? date.replaceAll('-', '') : 'record';
  const suffix =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `manual-${compactDate}-${suffix}`;
}

export function formatManualMilestoneBlock(input: ManualMilestoneInput, id?: string): string {
  const title = sanitizeSingleLine(input.title);
  if (!title) {
    throw new Error('里程碑标题不能为空');
  }
  const date = input.date.trim();
  if (!DATE_RE.test(date)) {
    throw new Error('日期格式需为 YYYY-MM-DD');
  }
  const description = sanitizeMultiline(input.description);
  if (!description) {
    throw new Error('简短描述/收获不能为空');
  }
  const categoryLabel =
    sanitizeSingleLine(input.categoryLabel ?? '') || MANUAL_MILESTONE_CATEGORY_LABEL;
  const entryId = sanitizeSingleLine(id ?? '') || createManualMilestoneId(date);
  const periodKey = date.slice(0, 7);
  const descLines = description.split('\n');
  const firstLine = descLines[0] ?? '';
  const restLines = descLines.slice(1).map((line) => (line.length > 0 ? `  ${line}` : ''));

  return [
    `<!-- milestone-id:${entryId} -->`,
    `### ${title}`,
    `- **月份**：${periodKey}　**类别**：${categoryLabel}　**采纳日期**：${date}`,
    `- **成长价值**：${firstLine}`,
    ...restLines,
    ''
  ].join('\n');
}

export function appendMilestoneMarkdown(
  existing: string | null | undefined,
  input: ManualMilestoneInput,
  id?: string
): string {
  const baseContent =
    existing && existing.trim().length > 0 ? existing.replace(/\r\n?/g, '\n') : MILESTONES_HEADER;
  const separator = baseContent.endsWith('\n\n')
    ? ''
    : baseContent.endsWith('\n')
      ? '\n'
      : '\n\n';
  return `${baseContent}${separator}${formatManualMilestoneBlock(input, id)}`;
}

export function parseMilestonesMarkdown(markdown: string): ParsedMarkdownMilestone[] {
  if (!markdown || !markdown.trim()) return [];
  const body = stripFrontmatter(markdown);
  const lines = body.split('\n');
  const entries: ParsedMarkdownMilestone[] = [];

  let pendingId = '';
  let current: {
    id: string;
    periodKey: string;
    title: string;
    categoryLabel: string;
    adoptedDate: string;
    descLines: string[];
    evidenceLines: string[];
    fallbackLines: string[];
    activeField: 'none' | 'desc' | 'evidence';
  } | null = null;

  const flush = () => {
    if (!current) return;
    const desc = trimTrailingEmptyLines(current.descLines).join('\n').trim();
    const fallback = trimTrailingEmptyLines(current.fallbackLines).join('\n').trim();
    const evidence = trimTrailingEmptyLines(current.evidenceLines).join('\n').trim();
    const periodKey =
      current.periodKey || (DATE_RE.test(current.adoptedDate) ? current.adoptedDate.slice(0, 7) : '');
    const title = current.title.trim();
    const index = entries.length;
    entries.push({
      id: current.id || `md-${index}-${periodKey}-${title}`,
      periodKey,
      title,
      categoryLabel: normalizeCategoryLabel(current.categoryLabel),
      adoptedDate: current.adoptedDate,
      description: desc || fallback,
      evidence
    });
    current = null;
  };

  for (const line of lines) {
    const markerMatch = line.match(MARKER_RE);
    if (markerMatch) {
      flush();
      pendingId = markerMatch[1].trim();
      continue;
    }

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      flush();
      current = {
        id: pendingId,
        periodKey: '',
        title: headingMatch[1].trim(),
        categoryLabel: '',
        adoptedDate: '',
        descLines: [],
        evidenceLines: [],
        fallbackLines: [],
        activeField: 'none'
      };
      pendingId = '';
      continue;
    }

    if (!current) {
      if (line.trim() !== '') {
        pendingId = '';
      }
      continue;
    }

    if (/^- \*\*(?:月份|类别|采纳日期)\*\*[:：]/.test(line)) {
      const monthMatch = line.match(/\*\*月份\*\*[:：]\s*(\d{4}-\d{2})/);
      const catMatch = line.match(
        /\*\*类别\*\*[:：]\s*(.+?)(?=[\s\u3000]+\*\*(?:月份|类别|采纳日期)\*\*[:：]|$)/
      );
      const dateMatch = line.match(/\*\*采纳日期\*\*[:：]\s*(\d{4}-\d{2}-\d{2})/);
      if (monthMatch) current.periodKey = monthMatch[1].trim();
      if (catMatch) current.categoryLabel = catMatch[1].trim();
      if (dateMatch) current.adoptedDate = dateMatch[1].trim();
      current.activeField = 'none';
      continue;
    }

    const descMatch = line.match(/^- \*\*成长价值\*\*[:：]\s*(.*)$/);
    if (descMatch) {
      current.descLines = [descMatch[1]];
      current.activeField = 'desc';
      continue;
    }

    const evidenceMatch = line.match(/^- \*\*证据来源\*\*[:：]\s*(.*)$/);
    if (evidenceMatch) {
      current.evidenceLines = [evidenceMatch[1]];
      current.activeField = 'evidence';
      continue;
    }

    if (current.activeField === 'desc') {
      if (line === '') {
        current.descLines.push('');
      } else if (line.startsWith('  ')) {
        current.descLines.push(line.slice(2));
      } else {
        current.descLines.push(line);
      }
      continue;
    }

    if (current.activeField === 'evidence') {
      if (line === '') {
        current.evidenceLines.push('');
      } else if (line.startsWith('  ')) {
        current.evidenceLines.push(line.slice(2));
      } else {
        current.evidenceLines.push(line);
      }
      continue;
    }

    current.fallbackLines.push(line);
  }

  flush();
  return entries;
}

export function mergeTimelineMilestones(
  dbAccepted: GrowthMilestone[],
  mdContent: string
): TimelineMilestone[] {
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const merged: Array<TimelineMilestone & { order: number }> = [];

  dbAccepted.forEach((item, index) => {
    const adoptedDate = formatLocalDateFromIso(item.adoptedAt);
    const key = `${item.periodKey}::${item.title.trim().toLowerCase()}`;
    seenIds.add(item.id);
    if (item.title.trim()) seenKeys.add(key);
    merged.push({
      id: item.id,
      periodKey: item.periodKey,
      title: item.title,
      categoryLabel: DB_CATEGORY_LABELS[item.category] ?? item.category,
      statusLabel: '已采纳',
      adoptedDate,
      description: item.description,
      evidence: item.evidence,
      source: 'db',
      order: index
    });
  });

  parseMilestonesMarkdown(mdContent).forEach((item, index) => {
    const key = `${item.periodKey}::${item.title.trim().toLowerCase()}`;
    if (seenIds.has(item.id)) return;
    if (item.title.trim() && seenKeys.has(key)) return;
    seenIds.add(item.id);
    if (item.title.trim()) seenKeys.add(key);
    merged.push({
      id: item.id,
      periodKey: item.periodKey,
      title: item.title,
      categoryLabel: item.categoryLabel,
      statusLabel: item.categoryLabel === MANUAL_MILESTONE_CATEGORY_LABEL ? '' : '已归档',
      adoptedDate: item.adoptedDate,
      description: item.description,
      evidence: item.evidence,
      source: 'markdown',
      order: 1000 + index
    });
  });

  return merged
    .sort((a, b) => {
      const aKey = a.adoptedDate || (a.periodKey ? `${a.periodKey}-00` : '');
      const bKey = b.adoptedDate || (b.periodKey ? `${b.periodKey}-00` : '');
      if (aKey !== bKey) return bKey.localeCompare(aKey);
      return b.order - a.order;
    })
    .map(({ order: _order, ...rest }) => rest);
}
