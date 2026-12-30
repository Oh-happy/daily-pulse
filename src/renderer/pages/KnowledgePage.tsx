import { KnowledgeBlocks } from '../components/KnowledgeBlocks';
import { WikiWorkspace, WikiIngestDialog } from '../components/WikiWorkspace';
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react';
import {
  BookOpen,
  Code2,
  Columns2,
  ExternalLink,
  FileUp,
  Image as ImageIcon,
  NotebookPen,
  Pencil,
  Pin,
  Plus,
  Quote,
  Save,
  Search,
  Settings2,
  Table2,
  Trash2,
  X
} from 'lucide-react';
import {
  extractTitleFromMarkdown,
  htmlTableToMarkdown,
  KNOWLEDGE_CATEGORIES,
  KNOWLEDGE_CATEGORY_LABELS,
  normalizeKnowledgeTags,
  type KnowledgeCategory,
  type KnowledgeCategoryDef,
  type KnowledgeNoteDocument,
  type KnowledgeNoteMeta
} from '@shared/knowledge';
import { parseMarkdownBlocks, type InlineToken } from '../lib/markdown-safe';
import { joinVaultPath } from '../lib/editor-state';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Action, HeaderSlot, Tabs, api, ipc, notify, report, stamp, useSpace } from '../components/ui';

const assetCache = new Map<string, string>();
const IMAGE_MD_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;

function KnowledgeLocalImage({
  src,
  alt,
  onZoom
}: {
  src: string;
  alt: string;
  onZoom: (url: string, alt: string) => void;
}) {
  const [dataUrl, setDataUrl] = useState<string | null>(() => assetCache.get(src) ?? null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (assetCache.has(src)) {
      setDataUrl(assetCache.get(src)!);
      setMissing(false);
      return;
    }
    let alive = true;
    void ipc(api.knowledge.readAsset(src))
      .then((res) => {
        if (!alive) return;
        if (res) {
          assetCache.set(src, res);
          setDataUrl(res);
          setMissing(false);
        } else {
          setMissing(true);
        }
      })
      .catch(() => {
        if (alive) setMissing(true);
      });
    return () => {
      alive = false;
    };
  }, [src]);

  if (missing) {
    return <span className="knowledge-img-missing">[图片未找到：{alt || src}]</span>;
  }
  if (!dataUrl) {
    return <span className="knowledge-img-loading">加载图片中…</span>;
  }
  return (
    <figure className="knowledge-figure">
      <img
        src={dataUrl}
        alt={alt || '知识笔记图片'}
        onClick={() => onZoom(dataUrl, alt || '知识笔记图片')}
        title="点击放大查看"
      />
      {alt && <figcaption>{alt}</figcaption>}
    </figure>
  );
}

function renderTextWithImages(
  text: string,
  keyPrefix: string,
  onZoom: (url: string, alt: string) => void
): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  IMAGE_MD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IMAGE_MD_RE.exec(text))) {
    if (match.index > last) {
      out.push(text.slice(last, match.index));
    }
    const alt = match[1] ?? '';
    const src = match[2] ?? '';
    if (src.startsWith('assets/') || src.startsWith('./assets/') || src.startsWith('Knowledge/assets/')) {
      out.push(<KnowledgeLocalImage key={`${keyPrefix}-img-${match.index}`} src={src} alt={alt} onZoom={onZoom} />);
    } else {
      out.push(match[0]);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    out.push(text.slice(last));
  }
  return out;
}

function renderInline(
  tokens: InlineToken[],
  keyPrefix: string,
  onZoom: (url: string, alt: string) => void
): ReactNode[] {
  return tokens.map((token, idx) => {
    const k = `${keyPrefix}-${idx}`;
    if (token.type === 'code') return <code key={k}>{token.text}</code>;
    if (token.type === 'bold') return <strong key={k}>{token.text}</strong>;
    if (token.type === 'link') {
      return (
        <a
          key={k}
          href={token.href}
          onClick={(e) => {
            e.preventDefault();
            void ipc(api.system.openExternal(token.href)).catch(report);
          }}
        >
          {token.text}
        </a>
      );
    }
    return <span key={k}>{renderTextWithImages(token.text, k, onZoom)}</span>;
  });
}

function KnowledgeMarkdownView({
  text,
  onZoom
}: {
  text: string;
  onZoom: (url: string, alt: string) => void;
}) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
  if (!text.trim()) {
    return <p className="knowledge-empty-body">暂无正文内容，点击「编辑」开始记录。</p>;
  }
  return <KnowledgeBlocks blocks={blocks} renderInline={(tokens, key) => renderInline(tokens, key, onZoom)} />;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

const CATEGORIES_STORAGE_KEY = 'dailypulse.knowledge.categories.v1';
const CATEGORY_TONES: ReadonlyArray<KnowledgeCategoryDef['tone']> = ['blue', 'lavender', 'sage', 'sand', 'peach', 'mint'];

function loadCustomCategories(): KnowledgeCategoryDef[] {
  try {
    const raw = localStorage.getItem(CATEGORIES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const clean = parsed
          .filter((x): x is KnowledgeCategoryDef => x && typeof x.key === 'string' && typeof x.label === 'string' && x.key.trim() && x.label.trim())
          .map((x, idx) => ({
            key: x.key.trim(),
            label: x.label.trim().slice(0, 16),
            tone: CATEGORY_TONES.includes(x.tone) ? x.tone : CATEGORY_TONES[idx % CATEGORY_TONES.length]
          }));
        if (clean.length > 0) return clean;
      }
    }
  } catch {
    // ignore
  }
  return [...KNOWLEDGE_CATEGORIES];
}

function saveCustomCategories(list: KnowledgeCategoryDef[]) {
  try {
    localStorage.setItem(CATEGORIES_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export default function KnowledgePage() {
  const [wiki, setWiki] = useState(false);
  const [compile, setCompile] = useState<string>();
  const [wikiSlug, setWikiSlug] = useState<string>();
  const { vault, version } = useSpace();
  const [notes, setNotes] = useState<KnowledgeNoteMeta[]>([]);
  const [categories, setCategories] = useState<KnowledgeCategoryDef[]>(loadCustomCategories);
  const [catManagerOpen, setCatManagerOpen] = useState(false);
  const [newCatLabel, setNewCatLabel] = useState('');
  const [loading, setLoading] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<'all' | KnowledgeCategory>('all');

  const categoryLabel = useCallback(
    (key: KnowledgeCategory) =>
      categories.find((c) => c.key === key)?.label ?? KNOWLEDGE_CATEGORY_LABELS[key] ?? key,
    [categories]
  );
  const categoryTone = useCallback(
    (key: KnowledgeCategory) =>
      categories.find((c) => c.key === key)?.tone ?? 'mint',
    [categories]
  );
  const updateCategories = (next: KnowledgeCategoryDef[]) => {
    setCategories(next);
    saveCustomCategories(next);
  };
  const [searchQuery, setSearchQuery] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [onlyPinned, setOnlyPinned] = useState(false);

  const [activeFileName, setActiveFileName] = useState<string | null>(null);
  const [activeDoc, setActiveDoc] = useState<KnowledgeNoteDocument | null>(null);
  const [editing, setEditing] = useState(false);
  const [splitPreview, setSplitPreview] = useState(true);
  const [saving, setSaving] = useState(false);

  const [draftFileName, setDraftFileName] = useState<string | undefined>(undefined);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftCategory, setDraftCategory] = useState<KnowledgeCategory>('dev');
  const [draftTagsText, setDraftTagsText] = useState('');
  const [draftPinned, setDraftPinned] = useState(false);
  const [draftBody, setDraftBody] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeNoteMeta | null>(null);
  const [zoomImg, setZoomImg] = useState<{ url: string; alt: string } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  const loadList = useCallback(async () => {
    if (!vault.exists) {
      setNotes([]);
      setLoading(false);
      return;
    }
    try {
      const list = await ipc(api.knowledge.list());
      setNotes(list);
    } catch (e) {
      report(e);
    } finally {
      setLoading(false);
    }
  }, [vault.exists]);

  useEffect(() => {
    void loadList();
  }, [loadList, version, vault.vaultPath]);

  useEffect(() => {
    if (!activeFileName || !vault.exists) {
      if (!editing) setActiveDoc(null);
      return;
    }
    let alive = true;
    void ipc(api.knowledge.read(activeFileName))
      .then((doc) => {
        if (alive) setActiveDoc(doc);
      })
      .catch(report);
    return () => {
      alive = false;
    };
  }, [activeFileName, vault.exists, version]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notes) {
      for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notes.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (onlyPinned && !item.pinned) return false;
      if (tagFilter && !item.tags.includes(tagFilter)) return false;
      if (q) {
        const hay = `${item.title}\n${item.snippet}\n${item.tags.join(' ')}\n${categoryLabel(item.category)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [notes, categoryFilter, onlyPinned, tagFilter, searchQuery]);

  useEffect(() => {
    if (!editing && !activeFileName && filteredNotes.length > 0) {
      setActiveFileName(filteredNotes[0].fileName);
    }
  }, [editing, activeFileName, filteredNotes]);

  const startNewNote = () => {
    setDraftFileName(undefined);
    setDraftTitle('');
    setDraftCategory(categoryFilter === 'all' ? 'dev' : categoryFilter);
    setDraftTagsText(tagFilter ? `#${tagFilter}` : '');
    setDraftPinned(false);
    setDraftBody('');
    setEditing(true);
    setTimeout(() => textareaRef.current?.focus(), 40);
  };

  const startEditDoc = (doc: KnowledgeNoteDocument) => {
    setDraftFileName(doc.fileName);
    setDraftTitle(doc.title);
    setDraftCategory(doc.category);
    setDraftTagsText(doc.tags.map((t) => `#${t}`).join(' '));
    setDraftPinned(doc.pinned);
    setDraftBody(doc.body);
    setEditing(true);
  };

  const insertAtCursor = useCallback((snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      setDraftBody((prev) => (prev ? `${prev}\n${snippet}` : snippet));
      return;
    }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    setDraftBody((prev) => prev.slice(0, start) + snippet + prev.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + snippet.length;
      el.setSelectionRange(pos, pos);
    });
  }, []);

  const handleSave = useCallback(async () => {
    if (saving) return;
    const body = draftBody.trim();
    const title = draftTitle.trim() || extractTitleFromMarkdown(body, '未命名知识笔记');
    if (!title && !body) {
      notify('请先输入标题或笔记内容');
      return;
    }
    setSaving(true);
    try {
      const tags = normalizeKnowledgeTags(draftTagsText.split(/[\s,，]+/));
      const saved = await ipc(
        api.knowledge.save({
          fileName: draftFileName,
          title,
          category: draftCategory,
          tags,
          pinned: draftPinned,
          body: draftBody
        })
      );
      setActiveFileName(saved.fileName);
      setActiveDoc(saved);
      setEditing(false);
      await loadList();
      notify('知识笔记已保存到本地知识库');
    } catch (e) {
      report(e);
    } finally {
      setSaving(false);
    }
  }, [saving, draftBody, draftTitle, draftTagsText, draftFileName, draftCategory, draftPinned, loadList]);

  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editing, handleSave]);

  const handleUploadImageFile = async (file: File) => {
    try {
      const base64 = await readFileAsBase64(file);
      const { relativePath } = await ipc(
        api.knowledge.saveImage({
          base64,
          mimeType: file.type || 'image/png',
          fileNameHint: file.name
        })
      );
      const alt = file.name ? file.name.replace(/\.[^.]+$/, '') : '截图';
      insertAtCursor(`\n![${alt}](${relativePath})\n`);
      notify('图片已保存到 Knowledge/assets 并插入正文');
    } catch (e) {
      report(e);
    }
  };

  const handlePaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
    if (imgItem) {
      const file = imgItem.getAsFile();
      if (file) {
        e.preventDefault();
        await handleUploadImageFile(file);
        return;
      }
    }
    const html = e.clipboardData?.getData('text/html') ?? '';
    if (html && /<table[\s>]/i.test(html)) {
      const mdTable = htmlTableToMarkdown(html);
      if (mdTable) {
        e.preventDefault();
        insertAtCursor(`\n${mdTable}\n`);
        notify('已自动识别并转换为 Markdown 表格');
        return;
      }
    }
    const plain = e.clipboardData?.getData('text/plain') ?? '';
    if (!draftTitle.trim() && plain.includes('\n')) {
      const guessed = extractTitleFromMarkdown(plain, '');
      if (guessed) setDraftTitle(guessed);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    for (const file of files) {
      if (file.type.startsWith('image/')) {
        if (!editing) startNewNote();
        await handleUploadImageFile(file);
      } else if (/\.(md|markdown|txt)$/i.test(file.name)) {
        const text = await file.text();
        const title = extractTitleFromMarkdown(text, file.name.replace(/\.(md|markdown|txt)$/i, ''));
        setDraftFileName(undefined);
        setDraftTitle(title);
        setDraftBody(text);
        setEditing(true);
        notify(`已载入「${file.name}」，确认后点保存即可归档`);
      }
    }
  };

  if (!vault.exists) {
    return (
      <section className="knowledge-empty-vault">
        <span className="knowledge-head-badge"><NotebookPen /></span>
        <h2>知识笔记需要连接本地知识库</h2>
        <p>所有学习笔记将以标准 Markdown 保存在知识库的 <code>Knowledge/</code> 目录中，图片保存在 <code>Knowledge/assets/</code>，可随时用 Obsidian 同步查看。</p>
      </section>
    );
  }

  const tabs = <Tabs items={['我的笔记', 'LLM Wiki']} index={Number(wiki)} set={(index) => {
    if (editing) return notify('请先保存或取消当前编辑');
    setWiki(Boolean(index));
  }} />;
  if (wiki) return <div className="knowledge-page">
    <HeaderSlot>{tabs}</HeaderSlot>
    <WikiWorkspace key={vault.vaultPath} initialSlug={wikiSlug} openNote={(name) => {
      if (!notes.some(note => note.fileName === name)) return notify('原始笔记已移动或删除');
      setCategoryFilter('all');
      setOnlyPinned(false);
      setTagFilter('');
      setSearchQuery('');
      setActiveFileName(name);
      setWiki(false);
    }} />
  </div>;

  return (
    <div
      className="knowledge-page"
      onDragOver={(e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); }}
      onDrop={(e) => void handleDrop(e)}
    >
      <HeaderSlot>{tabs}</HeaderSlot>

      {compile && <WikiIngestDialog initial={{ type: 'knowledge', fileName: compile }} close={() => setCompile(undefined)}
        applied={(slug) => { setWikiSlug(slug); setWiki(true); }} />}

      <div className="knowledge-toolbar">
        <div className="knowledge-cat-bar">
          <div className="editorial-seg knowledge-cat-seg" role="group" aria-label="知识分类">
            <button type="button" aria-pressed={categoryFilter === 'all'} onClick={() => setCategoryFilter('all')}>
              全部 <b>{notes.length}</b>
            </button>
            {categories.map((cat) => {
              const count = notes.filter((n) => n.category === cat.key).length;
              return (
                <button
                  key={cat.key}
                  type="button"
                  aria-pressed={categoryFilter === cat.key}
                  onClick={() => setCategoryFilter(cat.key)}
                >
                  {cat.label}
                  {count > 0 && <b>{count}</b>}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="reading-filter-btn knowledge-cat-edit-btn"
            aria-pressed={catManagerOpen}
            title="自定义分类"
            onClick={() => setCatManagerOpen((v) => !v)}
          >
            <Settings2 />
          </button>
        </div>

        <div className="knowledge-search-group">
          <label className="reading-shelf-search">
            <Search />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索标题、正文、表格或标签…"
              aria-label="搜索知识笔记"
            />
          </label>
          <button
            type="button"
            className="reading-filter-btn"
            aria-pressed={onlyPinned}
            onClick={() => setOnlyPinned((v) => !v)}
          >
            <Pin />置顶
          </button>
          <Action
            run={async () => {
              const imported = await ipc(api.knowledge.importMarkdown());
              if (imported.length > 0) {
                await loadList();
                setActiveFileName(imported[0].fileName);
                setActiveDoc(imported[0]);
                setEditing(false);
                notify(`已导入 ${imported.length} 篇 Markdown 笔记`);
              }
            }}
          >
            <FileUp />导入
          </Action>
          <button type="button" className="primary" onClick={startNewNote}>
            <Plus />新建
          </button>
        </div>
      </div>

      {catManagerOpen && (
        <div className="knowledge-cat-manager">
          <div className="row">
            <b>自定义知识分类</b>
            <small className="grow">可修改名称、新增或删除分类</small>
            <button
              type="button"
              onClick={() => {
                updateCategories([...KNOWLEDGE_CATEGORIES]);
                setCategoryFilter('all');
                notify('已恢复默认分类');
              }}
            >
              恢复默认
            </button>
            <button type="button" onClick={() => setCatManagerOpen(false)}>完成</button>
          </div>
          <div className="knowledge-cat-manager-list">
            {categories.map((cat, idx) => (
              <div key={cat.key} className="knowledge-cat-manager-item">
                <input
                  value={cat.label}
                  maxLength={16}
                  aria-label={`编辑分类 ${cat.label}`}
                  onChange={(e) => {
                    const next = categories.map((item, i) =>
                      i === idx ? { ...item, label: e.target.value } : item
                    );
                    updateCategories(next);
                  }}
                />
                {categories.length > 1 && (
                  <button
                    type="button"
                    title="移除分类"
                    onClick={() => {
                      const next = categories.filter((_, i) => i !== idx);
                      updateCategories(next);
                      if (categoryFilter === cat.key) setCategoryFilter('all');
                    }}
                  >
                    <X />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <input
              value={newCatLabel}
              maxLength={16}
              placeholder="输入新分类名称（如：法律业务、架构设计）…"
              onChange={(e) => setNewCatLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newCatLabel.trim()) {
                  e.preventDefault();
                  const label = newCatLabel.trim();
                  const key = `cat_${Date.now().toString(36)}`;
                  const tone = CATEGORY_TONES[categories.length % CATEGORY_TONES.length];
                  updateCategories([...categories, { key, label, tone }]);
                  setNewCatLabel('');
                }
              }}
            />
            <button
              type="button"
              className="primary"
              disabled={!newCatLabel.trim()}
              onClick={() => {
                const label = newCatLabel.trim();
                if (!label) return;
                const key = `cat_${Date.now().toString(36)}`;
                const tone = CATEGORY_TONES[categories.length % CATEGORY_TONES.length];
                updateCategories([...categories, { key, label, tone }]);
                setNewCatLabel('');
              }}
            >
              <Plus />添加分类
            </button>
          </div>
        </div>
      )}

      {allTags.length > 0 && (
        <div className="knowledge-tag-strip">
          <button type="button" aria-pressed={!tagFilter} onClick={() => setTagFilter('')}>
            全部标签
          </button>
          {allTags.slice(0, 14).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tagFilter === t}
              onClick={() => setTagFilter(tagFilter === t ? '' : t)}
            >
              #{t}
            </button>
          ))}
        </div>
      )}

      {!loading && notes.length === 0 && !editing ? (
        <section className="knowledge-zero-state">
          <span className="knowledge-head-badge"><BookOpen /></span>
          <h2>开始沉淀你的个人知识笔记</h2>
          <p>
            支持长篇 Markdown、代码块、GFM 表格，编辑时直接 <code>⌘V</code> 粘贴截图或飞书 / Excel 表格自动转换，也可直接把 <code>.md</code> 文件拖进来。
          </p>
          <div className="row" style={{ gap: 10, justifyContent: 'center' }}>
            <button type="button" className="primary" onClick={startNewNote}>
              <Plus />写第一条知识笔记
            </button>
            <Action
              run={async () => {
                const imported = await ipc(api.knowledge.importMarkdown());
                if (imported.length > 0) {
                  await loadList();
                  setActiveFileName(imported[0].fileName);
                  setActiveDoc(imported[0]);
                  setEditing(false);
                  notify(`已导入 ${imported.length} 篇 Markdown 笔记`);
                }
              }}
            >
              <FileUp />导入本地 Markdown
            </Action>
          </div>
        </section>
      ) : (
      <div className="knowledge-workspace">
        <aside className="knowledge-list" aria-label="笔记列表">
          {loading ? (
            <small className="knowledge-list-hint">正在读取本地知识笔记…</small>
          ) : filteredNotes.length === 0 ? (
            <div className="knowledge-list-empty">
              <p>{notes.length === 0 ? '还没有知识笔记' : '当前筛选下没有匹配的笔记'}</p>
              <small>支持直接粘贴截图、Excel/飞书表格、Markdown 长文，或拖入 .md 文件</small>
              <button type="button" className="primary" onClick={startNewNote}>
                <Plus />写第一条知识笔记
              </button>
            </div>
          ) : (
            filteredNotes.map((item) => (
              <button
                key={item.fileName}
                type="button"
                className="knowledge-list-card"
                data-active={!editing && activeFileName === item.fileName}
                data-tone={categoryTone(item.category)}
                onClick={() => {
                  setEditing(false);
                  setActiveFileName(item.fileName);
                }}
              >
                <div className="knowledge-card-meta">
                  <span className="knowledge-cat-pill" data-tone={categoryTone(item.category)}>
                    {categoryLabel(item.category)}
                  </span>
                  {item.pinned && <Pin className="knowledge-pin-icon" />}
                  {item.hasTable && <span className="knowledge-kind-chip"><Table2 />表格</span>}
                  {item.hasImage && <span className="knowledge-kind-chip"><ImageIcon />图片</span>}
                  <small>{item.updatedAt.slice(0, 10)}</small>
                </div>
                <strong>{item.title}</strong>
                {item.snippet && <p>{item.snippet}</p>}
                {item.tags.length > 0 && (
                  <div className="knowledge-card-tags">
                    {item.tags.slice(0, 3).map((t) => (
                      <span key={t}>#{t}</span>
                    ))}
                  </div>
                )}
              </button>
            ))
          )}
        </aside>

        <section className="knowledge-detail">
          {editing ? (
            <div className="knowledge-editor">
              <div className="knowledge-editor-meta">
                <input
                  className="knowledge-title-input"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder="输入知识标题（留空将自动从正文首行提取）…"
                />
                <div className="knowledge-editor-meta-row">
                  <div className="knowledge-cat-picker" role="group" aria-label="选择分类">
                    {categories.map((cat) => (
                      <button
                        key={cat.key}
                        type="button"
                        data-tone={cat.tone}
                        aria-pressed={draftCategory === cat.key}
                        onClick={() => setDraftCategory(cat.key)}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>
                  <input
                    className="knowledge-tags-input"
                    value={draftTagsText}
                    onChange={(e) => setDraftTagsText(e.target.value)}
                    placeholder="#标签 空格分隔"
                  />
                </div>
              </div>

              <div className="knowledge-editor-bar">
                <button
                  type="button"
                  onClick={() =>
                    insertAtCursor('\n| 项目 | 说明 | 备注 |\n| --- | --- | --- |\n| 内容 1 | 说明 1 |  |\n| 内容 2 | 说明 2 |  |\n')
                  }
                >
                  <Table2 />插入表格
                </button>
                <button type="button" onClick={() => imageInputRef.current?.click()}>
                  <ImageIcon />插入图片
                </button>
                <button type="button" onClick={() => insertAtCursor('\n```ts\n\n```\n')}>
                  <Code2 />代码块
                </button>
                <button type="button" onClick={() => insertAtCursor('\n> 核心要点：\n')}>
                  <Quote />引用
                </button>
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleUploadImageFile(file);
                    e.target.value = '';
                  }}
                />
                <span className="grow" />
                <button
                  type="button"
                  aria-pressed={splitPreview}
                  onClick={() => setSplitPreview((v) => !v)}
                >
                  <Columns2 />{splitPreview ? '分屏预览' : '纯编辑'}
                </button>
                <button type="button" onClick={() => setEditing(false)}>取消</button>
                <button type="button" className="primary" disabled={saving} onClick={() => void handleSave()}>
                  <Save />{saving ? '保存中…' : '保存 ⌘S'}
                </button>
              </div>

              <div className={`knowledge-editor-panes ${splitPreview ? 'split' : 'single'}`}>
                <textarea
                  ref={textareaRef}
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  onPaste={(e) => void handlePaste(e)}
                  placeholder={'支持标准 Markdown、代码块、GFM 表格。\n\n小技巧：\n• 直接 ⌘V 粘贴截图，自动保存并内联显示\n• 直接粘贴飞书 / Excel / 网页表格，自动转 Markdown 表格\n• 直接把 .md 文件或图片拖进窗口即可载入'}
                />
                {splitPreview && (
                  <div className="knowledge-preview-pane">
                    <KnowledgeMarkdownView text={draftBody} onZoom={(url, alt) => setZoomImg({ url, alt })} />
                  </div>
                )}
              </div>
            </div>
          ) : activeDoc ? (
            <article className="knowledge-reader">
              <div className="knowledge-reader-head">
                <div className="knowledge-reader-meta">
                  <span className="knowledge-cat-pill" data-tone={categoryTone(activeDoc.category)}>
                    {categoryLabel(activeDoc.category)}
                  </span>
                  <small>更新于 {stamp(activeDoc.updatedAt)}</small>
                  <small>· {activeDoc.wordCount} 字</small>
                </div>
                <div className="knowledge-reader-actions">
                  <button onClick={() => setCompile(activeDoc.fileName)}>✦ 编译到 Wiki</button>
                  <Action
                    aria-pressed={activeDoc.pinned}
                    title={activeDoc.pinned ? '取消置顶' : '置顶笔记'}
                    run={async () => {
                      const updated = await ipc(
                        api.knowledge.save({
                          fileName: activeDoc.fileName,
                          title: activeDoc.title,
                          category: activeDoc.category,
                          tags: activeDoc.tags,
                          pinned: !activeDoc.pinned,
                          body: activeDoc.body,
                          createdAt: activeDoc.createdAt
                        })
                      );
                      setActiveDoc(updated);
                      await loadList();
                    }}
                  >
                    <Pin />{activeDoc.pinned ? '已置顶' : '置顶'}
                  </Action>
                  {vault.vaultPath && (
                    <Action
                      title="在 Obsidian 中打开此 Markdown 文件"
                      run={() =>
                        ipc(
                          api.system.openExternal(
                            'obsidian://open?path=' +
                              encodeURIComponent(joinVaultPath(vault.vaultPath!, activeDoc.relativePath))
                          )
                        )
                      }
                    >
                      <ExternalLink />Obsidian
                    </Action>
                  )}
                  <button type="button" className="primary" onClick={() => startEditDoc(activeDoc)}>
                    <Pencil />编辑
                  </button>
                  <button
                    type="button"
                    className="knowledge-del-btn"
                    title="删除笔记"
                    onClick={() => setDeleteTarget(activeDoc)}
                  >
                    <Trash2 />
                  </button>
                </div>
              </div>

              <h2 className="knowledge-reader-title">{activeDoc.title}</h2>
              {activeDoc.tags.length > 0 && (
                <div className="knowledge-card-tags" style={{ marginBottom: 14 }}>
                  {activeDoc.tags.map((t) => (
                    <span key={t}>#{t}</span>
                  ))}
                </div>
              )}

              <KnowledgeMarkdownView text={activeDoc.body} onZoom={(url, alt) => setZoomImg({ url, alt })} />
            </article>
          ) : (
            <div className="knowledge-reader-empty">
              <span className="knowledge-head-badge"><BookOpen /></span>
              <h3>选择左侧笔记查看，或新建一条知识记录</h3>
              <p>日常学到的零散知识点、长篇技术总结、表格对比、截图笔记都能统一归档在这里。</p>
              <button type="button" className="primary" onClick={startNewNote}>
                <Plus />新建知识笔记
              </button>
            </div>
          )}
        </section>
      </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除知识笔记"
        subtitle={deleteTarget?.title}
        description="确定永久删除这条本地 Markdown 知识笔记吗？此操作无法撤销。"
        confirmLabel="确认删除"
        tone="danger"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (!target) return;
          void ipc(api.knowledge.delete(target.fileName))
            .then(async () => {
              if (activeFileName === target.fileName) {
                setActiveFileName(null);
                setActiveDoc(null);
              }
              await loadList();
              notify('已删除知识笔记');
            })
            .catch(report);
        }}
      />

      {zoomImg && (
        <div className="shade dp-confirm-shade" onMouseDown={() => setZoomImg(null)}>
          <div className="knowledge-lightbox" onMouseDown={(e) => e.stopPropagation()}>
            <button type="button" className="dp-confirm-close knowledge-lightbox-close" onClick={() => setZoomImg(null)}>
              <X />
            </button>
            <img src={zoomImg.url} alt={zoomImg.alt} />
            {zoomImg.alt && <small>{zoomImg.alt}</small>}
          </div>
        </div>
      )}
    </div>
  );
}
