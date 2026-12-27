import { sanitizePersistedUrl, scrubSensitiveText } from './web-safety';

export const READING_PATH = 'Growth/reading.md';

export interface ReadingItem {
  id: string;
  title: string;
  url: string;
  date: string;
  tags: string[];
  summaryPoints: string[];
  note: string;
}

const singleLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();
const splitTags = (text: string) => text.split(/[\s#,，]+/).filter(Boolean);

// Only the contiguous, recognized fields belong to the item. Never consume
// prose between entries, even when it follows the last field without a gap.
function scan(raw: string) {
  const lines = [...raw.matchAll(/^([^\r\n]*)(\r?\n|$)/gm)];
  const entries = [];
  const ids = new Map<string, number>();
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i][1];
    if (fence) {
      if (line.trim().startsWith(fence) && !line.trim().split(fence[0]).join('')) fence = '';
      continue;
    }
    fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? '';
    const id = /^<!-- reading-id:(read-[\w-]+) -->\s*$/.exec(line)?.[1];
    if (!id) continue;
    ids.set(id, (ids.get(id) ?? 0) + 1);
    const title = /^### (.+)/.exec(lines[i + 1]?.[1] ?? '')?.[1];
    const url = /^- 链接：(https?:\/\/\S+)\s*$/i.exec(lines[i + 2]?.[1] ?? '')?.[1];
    const date = /^- 收藏日期：(\d{4}-\d\d-\d\d)\s*$/.exec(lines[i + 3]?.[1] ?? '')?.[1];
    if (
      !title ||
      !url ||
      !date ||
      !lines[i + 4]?.[1].startsWith('- 标签：') ||
      lines[i + 5]?.[1].trimEnd() !== '- 核心要点：'
    )
      continue;
    const tags = splitTags(lines[i + 4][1].slice('- 标签：'.length));
    const summaryPoints: string[] = [];
    let j = i + 6;
    while (lines[j]?.[1].startsWith('  - ')) summaryPoints.push(lines[j++][1].slice(4));
    const hasNote = lines[j]?.[1].startsWith('- 个人笔记：');
    const note = hasNote ? lines[j][1].slice('- 个人笔记：'.length) : '';
    const last = lines[hasNote ? j : j - 1];
    const item = { id, title, url, date, tags, summaryPoints, note };
    entries.push({
      item,
      start: lines[i].index!,
      end: last.index! + last[0].length,
      noteStart: hasNote ? last.index! : last.index! + last[1].length,
      noteEnd: last.index! + last[1].length,
      hasNote
    });
  }
  return { entries, fence, ids };
}

export function parseReadingMarkdown(raw: string): ReadingItem[] {
  return scan(raw).entries.map(({ item }) => item);
}

export function appendReadingItem(raw: string, item: ReadingItem) {
  const { ids, fence } = scan(raw);
  if (fence) throw new Error('精读文件中有未闭合的代码块，请先修复。');
  if (
    !/^read-[\w-]+$/.test(item.id) ||
    ids.has(item.id) ||
    !/^https?:\/\/\S+$/i.test(item.url) ||
    !/^\d{4}-\d\d-\d\d$/.test(item.date)
  ) {
    throw new Error('精读条目无效或 ID 重复');
  }
  const url = sanitizePersistedUrl(item.url);
  const nl = raw.includes('\r\n') ? '\r\n' : '\n';
  const prefix = raw || '# 好文收藏与精读笔记';
  return (
    prefix +
    (prefix.endsWith('\n') ? nl : nl + nl) +
    [
      '<!-- reading-id:' + item.id + ' -->',
      '### ' + (singleLine(scrubSensitiveText(item.title)) || url),
      '- 链接：' + url,
      '- 收藏日期：' + item.date,
      '- 标签：' +
        splitTags(item.tags.join(' '))
          .map((t) => '#' + t)
          .join(' '),
      '- 核心要点：',
      ...item.summaryPoints.map((p) => '  - ' + singleLine(p)),
      '- 个人笔记：' + singleLine(item.note),
      ''
    ].join(nl)
  );
}

function uniqueEntry(raw: string, id: string) {
  const { entries, ids } = scan(raw);
  if ((ids.get(id) ?? 0) > 1) throw new Error('精读条目冲突：reading-id 重复，请先修复重复 ID。');
  return entries.find(e => e.item.id === id);
}

export function removeReadingItem(raw: string, id: string) {
  const e = uniqueEntry(raw, id);
  return e ? raw.slice(0, e.start) + raw.slice(e.end) : raw;
}

export function updateReadingNote(raw: string, id: string, note: string) {
  const e = uniqueEntry(raw, id);
  if (!e) return raw;
  const separator = e.hasNote ? '' : raw.includes('\r\n') ? '\r\n' : '\n';
  return (
    raw.slice(0, e.noteStart) + separator + '- 个人笔记：' + singleLine(note) + raw.slice(e.noteEnd)
  );
}
