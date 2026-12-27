const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'obsidian:']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export function sanitizeMarkdownUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') return null;
  if (CONTROL_CHAR_RE.test(rawUrl)) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('//')) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string };

const INLINE_PATTERN =
  /`([^`]+)`|\*\*([^*\n]+)\*\*|!\[([^\]]*)\]\(([^)\n]*)\)|\[([^\]]+)\]\(([^)\n]*)\)/g;

function pushText(tokens: InlineToken[], text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    tokens.push({ type: 'text', text });
  }
}

export function parseInlineTokens(line: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let lastIndex = 0;
  INLINE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = INLINE_PATTERN.exec(line)) !== null) {
    if (match.index > lastIndex) {
      pushText(tokens, line.slice(lastIndex, match.index));
    }

    if (match[1] !== undefined) {
      tokens.push({ type: 'code', text: match[1] });
    } else if (match[2] !== undefined) {
      tokens.push({ type: 'bold', text: match[2] });
    } else if (match[3] !== undefined) {
      // Keep images inert as plain text to avoid external tracking or script execution.
      pushText(tokens, match[3] ? `[图片: ${match[3]}]` : '[图片]');
    } else if (match[5] !== undefined) {
      const label = match[5];
      const safeHref = sanitizeMarkdownUrl(match[6] ?? '');
      if (safeHref) {
        tokens.push({ type: 'link', text: label, href: safeHref });
      } else {
        pushText(tokens, label);
      }
    }

    lastIndex = INLINE_PATTERN.lastIndex;
  }

  if (lastIndex < line.length) {
    pushText(tokens, line.slice(lastIndex));
  }

  return tokens;
}

type TableAlignment = 'left' | 'center' | 'right' | null;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;

function splitTableRow(line: string): string[] | null {
  if (!line.includes('|')) return null;
  const cells: string[] = [];
  let cell = '';
  let start = 0;
  const row = line.trim();
  // Match complete inline code spans before considering their pipes as separators.
  for (const match of row.matchAll(/`[^`]+`|\\[\\|]|\|/g)) {
    const part = match[0];
    cell += row.slice(start, match.index);
    if (part === '|') {
      if (match.index !== 0) cells.push(cell.trim());
      cell = '';
    } else {
      cell += part === '\\|' ? '|' : part;
    }
    start = match.index + part.length;
  }
  if (!row.startsWith('|') && !cells.length) return null;
  if (start < row.length || cell) cells.push((cell + row.slice(start)).trim());
  return cells.length ? cells : null;
}

function parseAlignments(line: string, width: number): TableAlignment[] | null {
  const cells = splitTableRow(line) ?? [line.trim()];
  if (cells.length !== width || !cells.every((cell) => /^:?-+:?$/.test(cell))) return null;
  return cells.map((cell) => {
    if (cell.startsWith(':')) return cell.endsWith(':') ? 'center' : 'left';
    return cell.endsWith(':') ? 'right' : null;
  });
}

export type MarkdownBlock =
  | {
      type: 'table';
      headers: InlineToken[][];
      alignments: TableAlignment[];
      rows: InlineToken[][][];
    }
  | { type: 'code'; content: string }
  | { type: 'heading'; level: number; tokens: InlineToken[] }
  | { type: 'hr' }
  | { type: 'quote'; tokens: InlineToken[] }
  | { type: 'paragraph'; prefix?: string; tokens: InlineToken[] };

export function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = text.split(/\r?\n/);
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let codeLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fenceChar) {
      const closeMatch = line.match(/^\s*(`{3,}|~{3,})\s*$/);
      if (
        closeMatch &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        blocks.push({ type: 'code', content: codeLines.join('\n') });
        fenceChar = null;
        fenceLen = 0;
        codeLines = [];
      } else {
        codeLines.push(line);
      }
      continue;
    }

    const openMatch = line.match(FENCE_OPEN);
    if (openMatch) {
      fenceChar = openMatch[1][0] as '`' | '~';
      fenceLen = openMatch[1].length;
      codeLines = [];
      continue;
    }

    if (!line.trim()) {
      continue;
    }

    const header = splitTableRow(line);
    const alignments = header && parseAlignments(lines[i + 1] ?? '', header.length);
    if (header && alignments) {
      const rows: InlineToken[][][] = [];
      i++;
      while (i + 1 < lines.length && !FENCE_OPEN.test(lines[i + 1])) {
        const cells = splitTableRow(lines[i + 1]);
        if (!cells) break;
        rows.push(header.map((_, column) => parseInlineTokens(cells[column] ?? '')));
        i++;
      }
      blocks.push({ type: 'table', headers: header.map(parseInlineTokens), alignments, rows });
      continue;
    }

    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      continue;
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        tokens: parseInlineTokens(headingMatch[2])
      });
      continue;
    }

    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      blocks.push({
        type: 'quote',
        tokens: parseInlineTokens(quoteMatch[1])
      });
      continue;
    }

    const checkedMatch = line.match(/^\s*[-*+]\s+\[[xX]\]\s*(.*)$/);
    if (checkedMatch) {
      blocks.push({
        type: 'paragraph',
        prefix: '☑ ',
        tokens: parseInlineTokens(checkedMatch[1])
      });
      continue;
    }

    const uncheckedMatch = line.match(/^\s*[-*+]\s+\[ \]\s*(.*)$/);
    if (uncheckedMatch) {
      blocks.push({
        type: 'paragraph',
        prefix: '☐ ',
        tokens: parseInlineTokens(uncheckedMatch[1])
      });
      continue;
    }

    const bulletMatch = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bulletMatch) {
      blocks.push({
        type: 'paragraph',
        prefix: '• ',
        tokens: parseInlineTokens(bulletMatch[1])
      });
      continue;
    }

    const orderedMatch = line.match(/^\s*(\d+\.)\s+(.*)$/);
    if (orderedMatch) {
      blocks.push({
        type: 'paragraph',
        prefix: `${orderedMatch[1]} `,
        tokens: parseInlineTokens(orderedMatch[2])
      });
      continue;
    }

    blocks.push({
      type: 'paragraph',
      tokens: parseInlineTokens(line)
    });
  }

  if (fenceChar) {
    blocks.push({ type: 'code', content: codeLines.join('\n') });
  }

  return blocks;
}
