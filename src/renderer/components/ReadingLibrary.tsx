import { useState } from 'react';
import type { BrowserCapture, RawMarkdownFile } from '@shared/types';
import {
  appendReadingItem,
  parseReadingMarkdown,
  READING_PATH,
  removeReadingItem,
  updateReadingNote,
  type ReadingItem
} from '@shared/reading';
import { normalizeUserUrl } from '../lib/browser-url';
import { Action, api, ipc, notify, useRead, useSpace } from './ui';

async function save(file: RawMarkdownFile | null, text: string) {
  await ipc(api.markdown.saveRawFile(READING_PATH, text, file?.sha256, { exclusiveCreate: !file }));
}

export async function collectArticle(page: BrowserCapture, date: string, note = '') {
  const { url, title, excerpt } = page;
  const { summaryPoints, suggestedTags } = await ipc(
    api.reading.summarizeArticle({ url, title, excerpt })
  );
  await append({
    title: page.title,
    url: page.url,
    date,
    tags: suggestedTags,
    summaryPoints,
    note
  });
  notify('已收藏并生成 AI 摘要');
}

async function append(item: Omit<ReadingItem, 'id'>) {
  const file = await ipc(api.markdown.readRawFile(READING_PATH));
  await save(
    file,
    appendReadingItem(file?.content ?? '', { ...item, id: 'read-' + crypto.randomUUID() })
  );
}

function Card({ item, file }: { item: ReadingItem; file: RawMarkdownFile }) {
  const { openBrowser, refresh } = useSpace();
  const [note, setNote] = useState(item.note);
  return (
    <section className="stack">
      <div className="row">
        <button onClick={() => openBrowser(item.url)}>{item.title}</button>
        <small>
          {item.date} · {item.tags.map((t) => '#' + t).join(' ')}
        </small>
        <Action
          run={async () => {
            if (!confirm('删除这条精读笔记？')) return;
            await save(file, removeReadingItem(file.content, item.id));
            refresh();
          }}
        >
          删除
        </Action>
      </div>
      {!!item.summaryPoints.length && (
        <ul>
          {item.summaryPoints.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
      <div className="row">
        <input
          className="grow"
          data-dirty={note !== item.note}
          aria-label="个人笔记"
          placeholder="个人笔记"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <Action
          disabled={note === item.note}
          run={async () => {
            await save(file, updateReadingNote(file.content, item.id, note));
            refresh();
            notify('笔记已保存');
          }}
        >
          保存笔记
        </Action>
      </div>
    </section>
  );
}

export function ReadingLibrary() {
  const { day, version, refresh } = useSpace();
  const file = useRead(() => api.markdown.readRawFile(READING_PATH), [version]);
  const [link, setLink] = useState('');
  const [tag, setTag] = useState('');
  const items = parseReadingMarkdown(file?.content ?? '')
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date));
  const tags = [...new Set(items.flatMap((item) => item.tags))];
  return (
    <div className="stack">
      <div className="row">
        <input
          className="grow"
          aria-label="手动收藏链接"
          placeholder="粘贴文章链接"
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <Action
          disabled={!link.trim()}
          run={async () => {
            const url = normalizeUserUrl(link);
            await append({ url, title: url, date: day, tags: [], summaryPoints: [], note: '' });
            setLink('');
            setTag('');
            refresh();
            notify('已收藏链接');
          }}
        >
          收藏链接
        </Action>
        <select aria-label="标签筛选" value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">全部标签</option>
          {tags.map((t) => (
            <option key={t} value={t}>
              #{t}
            </option>
          ))}
        </select>
        <button onClick={refresh}>重新读取</button>
      </div>
      {!items.length && <small>暂无收藏。在内置浏览器中打开文章，点击「收藏并 AI 总结」。</small>}
      {file &&
        items
          .filter((item) => !tag || item.tags.includes(tag))
          .map((item) => <Card key={item.id + ':' + item.note} file={file} item={item} />)}
    </div>
  );
}
