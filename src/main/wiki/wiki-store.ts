import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { AppError, ERROR_CODES } from '@shared/types';
import { parseKnowledgeMarkdown, isKnowledgeCategory } from '@shared/knowledge';
import { parseReadingMarkdown, READING_PATH } from '@shared/reading';
import {
  appendWikiLog,
  parseWikiPage,
  rebuildWikiIndexMarkdown,
  serializeWikiPage,
  validSlug,
  wikiKinds,
  wikiLinkMatches,
  wikiResolver,
  type WikiGraphData,
  type WikiIngestSource,
  type WikiLogEntry,
  type WikiPageDocument,
  type WikiPageInput,
  type WikiPageMeta
} from '@shared/wiki';

export function invalid(message: string): never {
  throw new AppError(ERROR_CODES.INVALID_INPUT, message);
}
function conflict(): never {
  throw new AppError(ERROR_CODES.MARKDOWN_CONFLICT, '词条已存在或已修改，请刷新后重试');
}
function checkSlug(slug: string) {
  if (!validSlug(slug)) invalid('词条标识只能使用中英文、数字、下划线或短横线');
}
export function checkPage(p: WikiPageInput) {
  checkSlug(p?.slug);
  if (
    typeof p.title !== 'string' ||
    !p.title.trim() ||
    /[\r\n]/.test(p.title) ||
    typeof p.body !== 'string' ||
    typeof p.summary !== 'string' ||
    !isKnowledgeCategory(p.category) ||
    typeof p.kind !== 'string' ||
    !Object.hasOwn(wikiKinds, p.kind) ||
    ![p.tags, p.sources].every((a) => Array.isArray(a) && a.every((v) => typeof v === 'string' && !!v.trim()))
  )
    invalid('词条字段不完整或格式不正确');
}
export class WikiStore {
  readonly root: string;
  constructor(vaultPath?: string | null) {
    if (!vaultPath || !fs.statSync(vaultPath, { throwIfNoEntry: false })?.isDirectory())
      throw new AppError(ERROR_CODES.VAULT_NOT_CONFIGURED, '请先连接本地知识库');
    this.root = fs.realpathSync(vaultPath);
  }
  private safe(relative: string) {
    let file = this.root;
    for (const part of relative.split('/')) {
      if (!part || part === '.' || part === '..' || /[\\:\0]/.test(part)) invalid('无效路径');
      file = path.join(file, part);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory() && (!stat.isFile() || stat.nlink > 1))
        invalid('不能访问链接或特殊文件');
    }
    return file;
  }
  private text(relative: string) {
    const file = this.safe(relative);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  }
  readLog() {
    return this.text('Wiki/log.md');
  }
  readIndex() {
    return this.text('Wiki/index.md');
  }
  readings() {
    return parseReadingMarkdown(this.text(READING_PATH));
  }
  source(s: WikiIngestSource) {
    if (s?.type === 'knowledge' && typeof s.fileName === 'string' && /^[^/\\:\0]+\.md$/.test(s.fileName)) {
      const ref = 'Knowledge/' + s.fileName;
      const raw = this.text(ref);
      if (!raw.trim()) invalid('找不到笔记或笔记为空');
      const { title, body } = parseKnowledgeMarkdown(raw, s.fileName, new Date().toISOString());
      return { ref, title, content: body };
    }
    if (s?.type === 'reading') {
      const item = this.readings().find((r) => r.id === s.id);
      if (!item) invalid('找不到阅读记录');
      return {
        ref: 'reading:' + item.id,
        title: item.title,
        content: [item.url, ...item.summaryPoints, item.note].join('\n')
      };
    }
    if (
      s?.type === 'raw' &&
      typeof s.title === 'string' &&
      s.title.trim() &&
      typeof s.content === 'string' &&
      s.content.trim()
    )
      return { ref: 'raw:' + s.title.trim(), title: s.title.trim(), content: s.content };
    return invalid('无效的 Wiki 素材');
  }
  asset(src: string) {
    if (typeof src !== 'string') invalid('图片路径无效');
    const relative = src
      .replace(/^(\.\.\/){2}Knowledge\//, 'Knowledge/')
      .replace(/^\.\.\/assets\//, 'Wiki/assets/')
      .replace(/^(?:\.\/)?assets\//, 'Wiki/pages/assets/');
    if (!/^(?:Wiki\/(?:pages\/)?|Knowledge\/)assets\/[^/\\]+\.(?:png|jpe?g|webp|gif)$/i.test(relative))
      return null;
    const file = this.safe(relative);
    if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? Infinity) > 12 * 1024 * 1024) return null;
    return (
      'data:image/' +
      path.extname(file).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg') +
      ';base64,' +
      fs.readFileSync(file).toString('base64')
    );
  }
  documents() {
    const dir = this.safe('Wiki/pages');
    if (!fs.existsSync(dir)) return [];
    const pages = fs
      .readdirSync(dir)
      .sort()
      .filter((f) => f.endsWith('.md') && validSlug(f.slice(0, -3)))
      .map((f) => {
        const file = this.safe('Wiki/pages/' + f),
          raw = fs.readFileSync(file, 'utf8');
        const doc = parseWikiPage(raw, f, fs.statSync(file).mtime.toISOString());
        doc.revision = createHash('sha256').update(this.root).update(raw).digest('hex');
        return doc;
      });
    const resolve = wikiResolver(pages);
    for (const page of pages) {
      const seen = new Set<string>();
      for (const { target, offset } of wikiLinkMatches(page.body)) {
        const dest = resolve(target);
        if (!dest || dest === page || seen.has(dest.slug)) continue;
        seen.add(dest.slug);
        dest.backlinks.push({
          slug: page.slug,
          title: page.title,
          snippet: page.body.slice(Math.max(0, offset - 38), offset + 75).replace(/\s+/g, ' ')
        });
        dest.backlinksCount++;
      }
    }
    return pages;
  }
  listPages(): WikiPageMeta[] {
    return this.documents().map(({ body, backlinks, ...meta }) => meta);
  }
  readPage(slug: string): WikiPageDocument {
    checkSlug(slug);
    return this.documents().find((p) => p.slug === slug) ?? invalid('词条不存在');
  }
  getGraph(): WikiGraphData {
    const pages = this.listPages(),
      resolve = wikiResolver(pages);
    return {
      nodes: pages.map((p) => ({
        id: p.slug,
        title: p.title,
        kind: p.kind,
        category: p.category,
        degree: p.backlinksCount
      })),
      edges: pages.flatMap((p) =>
        [...new Set(p.linksOut.map((t) => resolve(t)?.slug))].flatMap((target) =>
          target && target !== p.slug ? [{ source: p.slug, target }] : []
        )
      )
    };
  }
  // Stage every file before replacing any original, including the derived index and log.
  private write(files: Map<string, string | null>) {
    const staged = Array.from(files, ([name, content]) => {
      if (!name.startsWith('Wiki/')) invalid('只能写入 Wiki 目录');
      const file = this.safe(name);
      return {
        file,
        content,
        tmp: file + '.' + randomUUID() + '.tmp',
        old: fs.existsSync(file) ? fs.readFileSync(file) : null
      };
    });
    const done: typeof staged = [];
    try {
      for (const { file, tmp, content } of staged) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (content !== null) fs.writeFileSync(tmp, content, { flag: 'wx' });
      }
      for (const item of staged) {
        if (item.content === null) fs.unlinkSync(item.file);
        else fs.renameSync(item.tmp, item.file);
        done.push(item);
      }
    } catch (e) {
      for (const { old, file } of done.reverse()) {
        if (old === null) fs.unlinkSync(file);
        else fs.writeFileSync(file, old);
      }
      throw e;
    } finally {
      for (const { tmp } of staged) fs.rmSync(tmp, { force: true });
    }
  }
  log(entry: WikiLogEntry) {
    this.write(new Map([['Wiki/log.md', appendWikiLog(this.readLog(), entry)]]));
  }
  commit(inputs: WikiPageInput[], entry?: WikiLogEntry, remove?: { slug: string; revision?: string }) {
    const pages = new Map(this.listPages().map((p) => [p.slug.toLowerCase(), p]));
    const files = new Map<string, string | null>();
    if (remove) {
      checkSlug(remove.slug);
      const key = remove.slug.toLowerCase(),
        page = pages.get(key);
      if (page?.slug !== remove.slug || (remove.revision !== undefined && page.revision !== remove.revision))
        conflict();
      pages.delete(key);
      files.set('Wiki/pages/' + remove.slug + '.md', null);
    }
    const now = new Date().toISOString();
    for (const input of inputs) {
      checkPage(input);
      const key = input.slug.toLowerCase(),
        old = pages.get(key);
      const file = 'Wiki/pages/' + input.slug + '.md';
      if (
        old?.revision !== input.revision ||
        (old && old.slug !== input.slug) ||
        (!old && fs.existsSync(this.safe(file))) ||
        files.has(file)
      )
        conflict();
      const raw = serializeWikiPage({ ...input, updatedAt: now });
      pages.set(key, parseWikiPage(raw, input.slug + '.md', now));
      files.set(file, raw);
    }
    files.set('Wiki/index.md', rebuildWikiIndexMarkdown([...pages.values()]));
    if (entry) files.set('Wiki/log.md', appendWikiLog(this.readLog(), entry));
    this.write(files);
  }
  savePage(input: WikiPageInput) {
    this.commit([input]);
    return this.readPage(input.slug);
  }
  deletePage(slug: string, revision?: string) {
    this.commit([], undefined, { slug, revision });
  }
}
