import { isSecureLink } from '@shared/types';
type Style = { bold?: boolean; inline_code?: boolean; link?: { url: string } };
type Text = {
  elements: { text_run?: { content: string; text_element_style?: Style } }[];
  style?: { done?: boolean; language?: number };
};
export interface FeishuDocxBlock {
  block_type: number;
  block_id?: string;
  children?: string[];
  [key: string]: unknown;
}
const keys: Record<number, string> = {
  2: 'text',
  3: 'heading1',
  4: 'heading2',
  5: 'heading3',
  6: 'heading4',
  7: 'heading5',
  8: 'heading6',
  12: 'bullet',
  13: 'ordered',
  14: 'code',
  15: 'quote',
  17: 'todo'
};
const languages: Record<string, number> = {
  bash: 7,
  c: 11,
  cpp: 9,
  go: 22,
  html: 24,
  java: 29,
  javascript: 30,
  json: 28,
  python: 49,
  rust: 53,
  sql: 56,
  typescript: 63,
  js: 30,
  ts: 63,
  py: 49
};
export const neutralizeMarkers = (s: string) => s.replace(/<!--\s*DAILYPULSE:/gi, '<!-- ESCAPED:');
function run(content: string, text_element_style?: Style) {
  return { text_run: { content, text_element_style } };
}
function inline(s: string) {
  const elements = [];
  let offset = 0;
  for (const m of s.matchAll(/\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g)) {
    if (m.index! > offset) elements.push(run(s.slice(offset, m.index)));
    elements.push(
      m[1]
        ? run(m[1], { bold: true })
        : m[2]
          ? run(m[2], { inline_code: true })
          : run(m[3], isSecureLink(m[4]) ? { link: { url: m[4] } } : undefined)
    );
    offset = m.index! + m[0].length;
  }
  if (offset < s.length) elements.push(run(s.slice(offset)));
  return elements;
}
export const markerBlock = (s: string): FeishuDocxBlock => ({
  block_type: 2,
  text: { elements: [run(s, { inline_code: true })] }
});
export const dividerBlock = (): FeishuDocxBlock => ({ block_type: 22, divider: {} });
export function markdownToFeishuBlocks(markdown: string) {
  const blocks: FeishuDocxBlock[] = [];
  const lines = neutralizeMarkers(markdown).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let s = lines[i].trim();
    if (!s) continue;
    if (s === '---') {
      blocks.push(dividerBlock());
      continue;
    }
    let type = 2,
      style: Text['style'];
    const prefix = /^(#{1,6}|[-*] \[[xX ]\]|[-*]|\d+\.|>)\s+/.exec(s);
    if (s.startsWith('```')) {
      type = 14;
      style = { language: languages[s.slice(3).trim().toLowerCase()] ?? 1 };
      const content = [];
      while (++i < lines.length && !lines[i].trim().startsWith('```')) content.push(lines[i]);
      s = content.join('\n');
    } else if (prefix) {
      const p = prefix[1];
      type = p.startsWith('#')
        ? 2 + p.length
        : p.includes('[')
          ? 17
          : p === '>'
            ? 15
            : p.endsWith('.')
              ? 13
              : 12;
      if (type === 17) style = { done: /x/i.test(p) };
      s = s.slice(prefix[0].length);
    }
    while (s.length) {
      const end = s.length > 4000 && /[\uD800-\uDBFF]/.test(s[3999]) ? 3999 : 4000;
      const chunk = s.slice(0, end);
      s = s.slice(end);
      const elements = type === 14 ? [run(chunk)] : inline(chunk);
      const plain = elements.map((e) => e.text_run.content).join('');
      blocks.push({
        block_type: type,
        [keys[type]]: {
          style,
          elements: plain === neutralizeMarkers(plain) ? elements : [run(neutralizeMarkers(plain))]
        }
      });
      if (type !== 14) {
        type = 2;
        style = undefined;
      }
    }
  }
  return blocks;
}
function text(b: FeishuDocxBlock) {
  return b[keys[b.block_type]] as Text | undefined;
}
export function plainText(b: FeishuDocxBlock) {
  return (
    text(b)
      ?.elements?.map((e) => e.text_run?.content ?? '')
      .join('') ?? ''
  );
}
export function feishuBlocksToMarkdown(
  blocks: FeishuDocxBlock[],
  map = new Map<string, FeishuDocxBlock>(),
  depth = 0
): string {
  return blocks
    .map((b) => {
      const t = b.block_type,
        x = text(b);
      if (t === 22) return '---';
      if (t === 19)
        return depth < 12
          ? feishuBlocksToMarkdown(
              (b.children ?? []).flatMap((id) => map.get(id) ?? []),
              map,
              depth + 1
            ) || '[提示]'
          : '[提示]';
      if (!x)
        return (
          ({ 27: '[图片]', 23: '[文件]', 31: '[表格]' } as Record<number, string>)[t] ??
          '[其他内容]'
        );
      if (t === 14)
        return (
          '```' +
          (Object.keys(languages).find((k) => languages[k] === x.style?.language) ?? '') +
          '\n' +
          plainText(b) +
          '\n```'
        );
      const prefix =
        t >= 3 && t <= 8
          ? '#'.repeat(t - 2) + ' '
          : t === 12
            ? '- '
            : t === 13
              ? '1. '
              : t === 15
                ? '> '
                : t === 17
                  ? x.style?.done
                    ? '- [x] '
                    : '- [ ] '
                  : '';
      return (
        prefix +
        (x.elements ?? [])
          .map((e) => {
            const style = e.text_run?.text_element_style,
              url = style?.link?.url;
            let s = e.text_run?.content ?? '';
            if (style?.bold) s = '**' + s + '**';
            if (style?.inline_code) s = '`' + s + '`';
            if (isSecureLink(url)) s = '[' + s + '](' + url + ')';
            return s;
          })
          .join('')
      );
    })
    .join('\n')
    .replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (all, label, url) =>
      isSecureLink(url) ? all : label
    );
}

export function canRewriteUserBlock(block: FeishuDocxBlock): boolean {
  if (block.children?.length) return false;
  if (block.block_type === 22) return true;
  const value = block[keys[block.block_type]] as Text | undefined;
  return !!value && Array.isArray(value.elements) &&
    value.elements.every(element => typeof element?.text_run?.content === 'string' &&
      Object.keys(element).every(key => key === 'text_run'));
}
