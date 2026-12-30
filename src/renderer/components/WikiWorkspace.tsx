import { useState } from 'react';
import { KNOWLEDGE_CATEGORIES, KNOWLEDGE_CATEGORY_LABELS, type KnowledgeCategory } from '@shared/knowledge';
import {
  wikiKinds,
  wikiResolver,
  wikiSlug,
  type WikiPageInput,
  type WikiPageMeta,
  type WikiQueryResult,
  type WikiLintReport
} from '@shared/wiki';
import { joinVaultPath } from '../lib/editor-state';
import { Action, api, ipc, notify, report, stamp, useRead, useSpace, failure } from './ui';
import { ConfirmDialog } from './ConfirmDialog';
import { WikiMarkdown } from './WikiMarkdown';
import { WikiIngestDialog } from './WikiIngestDialog';
export { WikiIngestDialog };

const categories = KNOWLEDGE_CATEGORIES.map((c) => (
  <option key={c.key} value={c.key}>
    {c.label}
  </option>
));
const kinds = Object.entries(wikiKinds).map(([k, v]) => (
  <option key={k} value={k}>
    {v}
  </option>
));
type Open = (target: string) => void;

function Editor({ initial, close, saved }: { initial: WikiPageInput; close: () => void; saved: Open }) {
  const [p, set] = useState(initial),
    [tags, tag] = useState(initial.tags.join(' ')),
    [sources, refs] = useState(initial.sources.join('\n'));
  const [error, show] = useState(''),
    [busy, lock] = useState(false);
  async function save() {
    if (busy) return;
    lock(true);
    try {
      const doc = await ipc(
        api.wiki.save({
          ...p,
          slug: p.slug || wikiSlug(p.title),
          tags: tags.split(/[\s,，#]+/).filter(Boolean),
          sources: sources
            .split('\n')
            .map((v) => v.trim())
            .filter(Boolean)
        })
      );
      saved(doc.slug);
      close();
    } catch (e) {
      show(failure(e));
    } finally {
      lock(false);
    }
  }
  return (
    <ConfirmDialog
      open
      title={p.revision ? '编辑词条' : '新建词条'}
      confirmLabel="保存词条"
      onCancel={() => {
        if (!busy) close();
      }}
      onConfirm={() => void save()}
      description={
        <div className="wiki-dialog">
          {error && <p role="alert">{error}</p>}
          <label>
            标题
            <input value={p.title} onChange={(e) => set({ ...p, title: e.target.value })} />
          </label>
          <label>
            文件标识
            <input
              disabled={!!p.revision}
              placeholder={wikiSlug(p.title) || '默认由标题生成'}
              value={p.slug}
              onChange={(e) => set({ ...p, slug: e.target.value })}
            />
          </label>
          <div className="wiki-row">
            <select
              aria-label="类型"
              value={p.kind}
              onChange={(e) => set({ ...p, kind: e.target.value as WikiPageInput['kind'] })}
            >
              {kinds}
            </select>
            <select
              aria-label="分类"
              value={p.category}
              onChange={(e) => set({ ...p, category: e.target.value as KnowledgeCategory })}
            >
              {categories}
            </select>
          </div>
          <input
            aria-label="标签"
            placeholder="标签 · 空格分隔"
            value={tags}
            onChange={(e) => tag(e.target.value)}
          />
          <input
            aria-label="摘要"
            placeholder="一句话摘要"
            value={p.summary}
            onChange={(e) => set({ ...p, summary: e.target.value })}
          />
          <textarea
            aria-label="正文"
            placeholder="Markdown 正文，输入 [[词条]] 或 [[slug|显示文本]]"
            rows={12}
            value={p.body}
            onChange={(e) => set({ ...p, body: e.target.value })}
          />
          <textarea
            aria-label="来源"
            placeholder="来源，每行一项，如 Knowledge/笔记.md 或 reading:read-xxx"
            value={sources}
            onChange={(e) => refs(e.target.value)}
          />
        </div>
      }
    />
  );
}

function Graph({ open }: { open: Open }) {
  const graph = useRead(() => api.wiki.getGraph(), []);
  const [cat, filter] = useState(''),
    [hover, highlight] = useState('');
  const colors = {
    ai: '#71a598',
    dev: '#87aace',
    design: '#b49ec6',
    business: '#dca98c',
    tool: '#c3af85',
    general: '#96b986'
  };
  const nodes = graph?.nodes.filter((n) => !cat || cat === n.category) ?? [];
  const size = Math.max(560, nodes.length * 34);
  const points = new Map(
    nodes.map((n, i) => {
      const a = (i * 2 * Math.PI) / nodes.length,
        r = nodes.length === 1 ? 0 : size / 2 - 95;
      return [n.id, { x: size / 2 + r * Math.cos(a), y: size / 2 + r * Math.sin(a) }];
    })
  );
  return (
    <div className="wiki-paper">
      <select aria-label="按分类过滤" value={cat} onChange={(e) => filter(e.target.value)}>
        <option value="">所有分类</option>
        {categories}
      </select>
      {!nodes.length ? (
        <p>暂无匹配词条</p>
      ) : (
        <div className="wiki-graph">
          <svg width={size} height={size} aria-label="词条关系图">
            {graph?.edges.map(({ source, target }) => {
              const a = points.get(source),
                b = points.get(target);
              if (!a || !b) return null;
              const active = hover === source || hover === target;
              return (
                <line
                  key={source + ':' + target}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={active ? '#087968' : '#bacdc8'}
                  opacity={hover && !active ? 0.18 : 1}
                  strokeWidth={active ? 3 : 1.4}
                />
              );
            })}
            {nodes.map((n) => {
              const pt = points.get(n.id)!;
              return (
                <g
                  key={n.id}
                  role="button"
                  tabIndex={0}
                  transform={'translate(' + pt.x + ',' + pt.y + ')'}
                  onMouseEnter={() => highlight(n.id)}
                  onMouseLeave={() => highlight('')}
                  onFocus={() => highlight(n.id)}
                  onBlur={() => highlight('')}
                  onClick={() => open(n.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') open(n.id);
                  }}
                >
                  <title>
                    {n.title} · {KNOWLEDGE_CATEGORY_LABELS[n.category]} · {n.degree} 条反链
                  </title>
                  <circle fill={colors[n.category as keyof typeof colors] ?? '#5a9486'} r={10 + Math.min(15, n.degree * 2)} />
                  <text textAnchor="middle" y={40}>
                    {n.title.length > 10 ? n.title.slice(0, 9) + '…' : n.title}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}

function Lint({ open }: { open: Open }) {
  const [result, set] = useState<WikiLintReport>(),
    [busy, lock] = useState(false),
    [confirm, ask] = useState(false);
  const local = useRead(() => api.wiki.lint(false), []);
  const data = result ?? local;
  async function deep() {
    ask(false);
    lock(true);
    try {
      set(await ipc(api.wiki.lint(true)));
    } catch (e) {
      report(e);
    } finally {
      lock(false);
    }
  }
  return (
    <div className="wiki-paper">
      <div className="wiki-row">
        <h2>本地检查 · 不调用 AI</h2>
        <button disabled={busy || !local} onClick={() => ask(true)}>
          {busy ? '体检中…' : '深度 AI 语义体检'}
        </button>
      </div>
      {data && (
        <>
          <h3>断链 · {data.brokenLinks.length}</h3>
          {data.brokenLinks.map(({ slug, target }) => (
            <p key={slug + ':' + target}>
              <button onClick={() => open(slug)}>{slug}</button> →{' '}
              <button className="wiki-link" data-missing="true" onClick={() => open(target)}>
                ＋ 创建 {target}
              </button>
            </p>
          ))}
          {(
            [
              ['孤立词条', data.orphanPages],
              ['缺少来源', data.missingSources],
              ['超过 180 天未更新', data.stalePages]
            ] as const
          ).map(([label, items]) => (
            <section key={label}>
              <h3>
                {label} · {items.length}
              </h3>
              {items.map((s) => (
                <button key={s} onClick={() => open(s)}>
                  {s}
                </button>
              ))}
            </section>
          ))}
        </>
      )}
      {result &&
        (
          [
            ['潜在矛盾', result.contradictions],
            ['可合并概念', result.duplicates],
            ['缺失主题', result.missingTopics]
          ] as const
        ).map(([label, items]) => (
          <section key={label}>
            <h3>
              {label} · {items.length}
            </h3>
            {items.map((s, i) => (
              <p key={i}>{s}</p>
            ))}
          </section>
        ))}
      <ConfirmDialog
        open={confirm}
        title="深度 AI 语义体检"
        description="将抽取最多 8 篇词条的标题和正文发送给当前 AI 引擎，检查矛盾、重复概念与缺失主题。可能消耗 Token。"
        onCancel={() => ask(false)}
        onConfirm={() => void deep()}
      />
    </div>
  );
}

function Reader({
  slug,
  pages,
  open,
  openNote,
  edit,
  deleted
}: {
  slug: string;
  pages: WikiPageMeta[];
  open: Open;
  openNote: Open;
  edit: (p: WikiPageInput) => void;
  deleted: () => void;
}) {
  const { vault, openBrowser } = useSpace();
  const doc = useRead(() => api.wiki.read(slug), [slug]);
  const [remove, ask] = useState(false);
  const hasReading = doc?.sources.some((ref) => ref.startsWith('reading:'));
  const articles = useRead(
    () => (hasReading ? api.wiki.readings() : Promise.resolve({ ok: true as const, data: [] })),
    [hasReading]
  );
  if (!doc) return <p>读取中…</p>;
  return (
    <article className="wiki-paper">
      <div className="wiki-row">
        <small>
          {wikiKinds[doc.kind]} · {KNOWLEDGE_CATEGORY_LABELS[doc.category]} · {stamp(doc.updatedAt)}
        </small>
        <button onClick={() => edit(doc)}>编辑</button>
        <Action
          run={() =>
            ipc(
              api.system.openExternal(
                'obsidian://open?path=' +
                  encodeURIComponent(joinVaultPath(vault.vaultPath!, 'Wiki/pages/' + slug + '.md'))
              )
            )
          }
        >
          在 Obsidian 打开
        </Action>
        <button onClick={() => ask(true)}>删除</button>
      </div>
      <h1>{doc.title}</h1>
      <small>{doc.tags.map((t) => '#' + t).join(' ')}</small>
      <p>{doc.summary}</p>
      <WikiMarkdown text={doc.body} pages={pages} open={open} />
      <hr />
      <h3>反向链接 · {doc.backlinksCount}</h3>
      {doc.backlinks.map((b) => (
        <button className="wiki-item" key={b.slug} onClick={() => open(b.slug)}>
          {b.title}
          <small>{b.snippet}</small>
        </button>
      ))}
      <h3>原始来源 · {doc.sources.length}</h3>
      {doc.sources.map((s, i) =>
        s.startsWith('Knowledge/') ? (
          <button key={i} onClick={() => openNote(s.slice(10))}>
            {s.slice(10)}
          </button>
        ) : s.startsWith('reading:') ? (
          <Action
            key={i}
            run={async () => {
              const item = articles?.find((r) => r.id === s.slice(8));
              if (item && /^https?:\/\//i.test(item.url)) openBrowser(item.url);
              else notify('原始文章不存在或没有可打开的链接');
            }}
          >
            {articles?.find((item) => item.id === s.slice(8))?.title ?? s}
          </Action>
        ) : (
          <p key={i}>{s}</p>
        )
      )}
      <ConfirmDialog
        open={remove}
        title={'删除「' + doc.title + '」？'}
        description="仅删除该词条，其他页面中的链接将保留。"
        tone="danger"
        onCancel={() => ask(false)}
        onConfirm={() => {
          ask(false);
          void ipc(api.wiki.delete(doc.slug, doc.revision!)).then(deleted).catch(report);
        }}
      />
    </article>
  );
}

export function WikiWorkspace({ initialSlug, openNote }: { initialSlug?: string; openNote: Open }) {
  const [mode, switchMode] = useState(0),
    [version, bump] = useState(0);
  const [slug, choose] = useState(initialSlug),
    [editor, edit] = useState<WikiPageInput>(),
    [ingest, compile] = useState(false);
  const [kind, type] = useState(''),
    [cat, filter] = useState(''),
    [q, search] = useState('');
  const [question, ask] = useState(''),
    [answer, set] = useState<{ q: string; r: WikiQueryResult }>();
  const pages = useRead(() => api.wiki.list(), [version]) ?? [];
  const log = useRead(
    () => (mode === 4 ? api.wiki.readLog() : Promise.resolve({ ok: true as const, data: '' })),
    [mode, version]
  );
  const visible = pages.filter(
    (p) =>
      (!kind || p.kind === kind) &&
      (!cat || p.category === cat) &&
      [p.title, p.slug, p.summary, ...p.tags].join(' ').toLowerCase().includes(q.trim().toLowerCase())
  );
  const selected = visible.find((p) => p.slug === slug) ?? visible[0];
  function create(title = '') {
    edit({
      title,
      slug: wikiSlug(title),
      kind: 'concept',
      category: 'general',
      tags: [],
      summary: '',
      sources: [],
      body: ''
    });
  }
  function select(s: string) {
    choose(s);
    type('');
    filter('');
    search('');
    switchMode(0);
  }
  function refresh(s = '') {
    bump((v) => v + 1);
    select(s);
  }
  function open(target: string) {
    const p = wikiResolver(pages)(target);
    if (p) select(p.slug);
    else create(target);
  }
  return (
    <div className="wiki-space">
      <div className="wiki-row">
        <div className="editorial-seg">
          {['词条库', '关系图谱', 'Wiki 问答', '健康体检', '变更日志'].map((m, i) => (
            <button key={m} aria-pressed={mode === i} onClick={() => switchMode(i)}>
              {m}
            </button>
          ))}
        </div>
        <button className="primary" onClick={() => compile(true)}>
          ✦ 批量编译入库
        </button>
        <button onClick={() => create()}>＋ 手动新建词条</button>
      </div>
      {mode === 0 && (
        <div className="wiki-library">
          <div className="wiki-list">
            <input placeholder="搜索标题、摘要、标签" value={q} onChange={(e) => search(e.target.value)} />
            <div className="wiki-row">
              <select aria-label="词条类型" value={kind} onChange={(e) => type(e.target.value)}>
                <option value="">全部类型</option>
                {kinds}
              </select>
              <select aria-label="词条分类" value={cat} onChange={(e) => filter(e.target.value)}>
                <option value="">全部分类</option>
                {categories}
              </select>
            </div>
            <div className="wiki-row">
              <small>{visible.length} 篇词条</small>
              <button onClick={() => bump((v) => v + 1)}>刷新</button>
            </div>
            {visible.map((p) => (
              <button
                className="wiki-item"
                aria-pressed={p === selected}
                key={p.slug}
                onClick={() => choose(p.slug)}
              >
                {p.title}
                <small>
                  {wikiKinds[p.kind]} · 出链 {p.linksOut.length} · 反链 {p.backlinksCount}
                </small>
              </button>
            ))}
          </div>
          {selected ? (
            <Reader
              key={selected.slug + ':' + selected.revision}
              slug={selected.slug}
              pages={pages}
              open={open}
              openNote={openNote}
              edit={edit}
              deleted={() => refresh()}
            />
          ) : (
            <div className="wiki-paper">
              {pages.length
                ? '没有符合筛选条件的词条'
                : '从知识笔记或阅读收藏编译第一篇词条，也可以手动新建。'}
            </div>
          )}
        </div>
      )}
      {mode === 1 && <Graph open={open} />}
      {mode === 2 && (
        <div className="wiki-paper">
          <h2>Wiki 问答</h2>
          <small>向当前 AI 发送问题、索引与最多 8 篇相关词条</small>
          <div className="wiki-row">
            <input placeholder="输入想了解的问题" value={question} onChange={(e) => ask(e.target.value)} />
            <Action
              className="primary"
              disabled={!question.trim()}
              run={async () => set({ q: question, r: await ipc(api.wiki.query(question)) })}
            >
              提问
            </Action>
          </div>
          {answer && (
            <>
              <h3>{answer.q}</h3>
              <WikiMarkdown text={answer.r.answerMarkdown} pages={pages} open={open} />
              <Action
                run={async () => {
                  const doc = await ipc(api.wiki.saveQueryAnswer(answer.q, answer.r));
                  refresh(doc.slug);
                }}
              >
                保存此回答为 Wiki 专题页
              </Action>
            </>
          )}
        </div>
      )}
      {mode === 3 && <Lint open={open} />}
      {mode === 4 && (
        <article className="wiki-paper">
          <h2>变更日志</h2>
          <pre>{log || '暂无记录'}</pre>
        </article>
      )}
      {editor && <Editor initial={editor} close={() => edit(undefined)} saved={refresh} />}
      {ingest && <WikiIngestDialog close={() => compile(false)} applied={refresh} />}
    </div>
  );
}
