import { useEffect, useRef, useState } from 'react';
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

// Keep unsaved inputs in memory across vault remounts, isolated by path.
const drafts = new Map<string, string>();
const pendingArticles = new Map<string, Map<string, Omit<ReadingItem, 'id'>>>();
function useReadingDraft(key: string, original: string) {
  const [value, setValue] = useState(() => drafts.get(key) ?? original);
  function update(next: string) {
    if (next === original) drafts.delete(key);
    else drafts.set(key, next);
    setValue(next);
  }
  return [value, update, () => drafts.delete(key)] as const;
}

function requirePath(path: string | null) {
  if (!path) throw new Error('请先连接知识库');
  return path;
}

async function save(file: RawMarkdownFile | null, text: string, path: string | null) {
  await ipc(api.markdown.saveRawFile(READING_PATH, text, file?.sha256, { exclusiveCreate: !file, expectedVaultPath: requirePath(path) }));
}

export async function collectArticle(page: BrowserCapture, date: string, path: string | null, note = '') {
  const expectedVaultPath = requirePath(path);
  const { url, title, excerpt } = page;
  const { summaryPoints, suggestedTags } = await ipc(
    api.reading.summarizeArticle({ url, title, excerpt })
  );
  const article = { title, url, date, tags: suggestedTags, summaryPoints, note };
  try {
    await append(article, expectedVaultPath);
  } catch (error) {
    const pending = pendingArticles.get(expectedVaultPath) ?? new Map();
    pending.set(crypto.randomUUID(), article);
    pendingArticles.set(expectedVaultPath, pending);
    notify('收藏草稿已暂存，可在原知识库的好文精读中重试。');
    throw error;
  }
  notify('已收藏并生成 AI 摘要');
}

async function append(item: Omit<ReadingItem, 'id'>, path: string | null) {
  const file = await ipc(api.markdown.readRawFile(READING_PATH));
  await save(
    file,
    appendReadingItem(file?.content ?? '', { ...item, id: 'read-' + crypto.randomUUID() }), path
  );
}

function Card({ item, file, focused }: { focused: boolean; item: ReadingItem; file: RawMarkdownFile }) {
  const target = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) target.current?.scrollIntoView({ block: 'center' });
  }, [focused]);
  const { openBrowser, refresh, vault } = useSpace();
  const [note, setNote, clearDraft] = useReadingDraft(
    JSON.stringify([vault.vaultPath, item.id]), item.note
  );
  return (
    <section className="stack reading-card" ref={target} data-reading-focus={focused}>
      <div className="row">
        <button onClick={() => openBrowser(item.url)}>{item.title}</button>
        <small>
          {item.date} · {item.tags.map((t) => '#' + t).join(' ')}
        </small>
        <Action
          run={async () => {
            if (!confirm('删除这条精读笔记？')) return;
            await save(file, removeReadingItem(file.content, item.id), vault.vaultPath);
            clearDraft();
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
            await save(file, updateReadingNote(file.content, item.id, note), vault.vaultPath);
            clearDraft();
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

export function ReadingLibrary({ focusId }: { focusId?: string } = {}) {
  const { day, version, refresh, vault } = useSpace();
  const file = useRead(() => api.markdown.readRawFile(READING_PATH), [version]);
  const [link, setLink] = useReadingDraft(JSON.stringify([vault.vaultPath]), '');
  const [tag, setTag] = useState('');
  const pending = vault.vaultPath ? pendingArticles.get(vault.vaultPath) : undefined;
  const items = parseReadingMarkdown(file?.content ?? '')
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date));
  const tags = [...new Set(items.flatMap((item) => item.tags))];
  return (
    <div className="stack reading-library">
      <div className="row reading-toolbar">
        <input
          className="grow"
          data-dirty={!!link}
          aria-label="手动收藏链接"
          placeholder="粘贴文章链接"
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <Action
          disabled={!link.trim()}
          run={async () => {
            const url = normalizeUserUrl(link);
            await append({ url, title: url, date: day, tags: [], summaryPoints: [], note: '' }, vault.vaultPath);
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
      {pending && [...pending].map(([id, article]) => (
        <div className="row" key={id}>
          <span className="grow">未保存草稿 · {article.title}</span>
          <Action run={async () => {
            await append(article, vault.vaultPath);
            pending.delete(id);
            refresh();
          }}>重试收藏</Action>
          <button onClick={() => { pending.delete(id); refresh(); }}>丢弃草稿</button>
        </div>
      ))}
      {!items.length && <small>暂无收藏。在阅读空间中打开文章，点击「收藏并 AI 总结」。</small>}
      {file &&
        items
          .filter((item) => !tag || item.tags.includes(tag))
          .map((item, i) => <Card focused={focusId === item.id} key={i + item.id + ':' + item.note} file={file} item={item} />)}
    </div>
  );
}
