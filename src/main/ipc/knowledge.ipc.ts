import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dialog } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import { AppError, ERROR_CODES } from '@shared/types';
import {
  extractTagsFromMarkdown,
  extractTitleFromMarkdown,
  isKnowledgeCategory,
  normalizeKnowledgeTags,
  parseKnowledgeMarkdown,
  serializeKnowledgeMarkdown,
  type KnowledgeNoteDocument,
  type KnowledgeNoteMeta,
  type SaveKnowledgeImageInput,
  type SaveKnowledgeNoteInput
} from '@shared/knowledge';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

const KNOWLEDGE_DIR = 'Knowledge';
const ASSETS_DIR = 'assets';
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
};
const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};

function requireKnowledgeDir(deps: IpcDependencies): string {
  const status = deps.vaultManager.getVaultStatus();
  if (!status.exists || !status.vaultPath) {
    throw new AppError(ERROR_CODES.VAULT_NOT_CONFIGURED, '请先在系统设置中连接本地知识库');
  }
  const dir = path.resolve(status.vaultPath, KNOWLEDGE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function assertSafeFileName(fileName: string): string {
  const clean = path.basename(fileName.trim());
  if (!clean || clean !== fileName.trim() || !clean.endsWith('.md') || clean.includes('..')) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '无效的知识笔记文件名');
  }
  return clean;
}

function makeNoteFileName(title: string, nowIso: string): string {
  const datePart = nowIso.slice(0, 10);
  const slug = title
    .trim()
    .replace(/[\\/:*?"<>|#[\]]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 42);
  const suffix = crypto.randomBytes(2).toString('hex');
  return `${datePart}-${slug || 'note'}-${suffix}.md`;
}

export function registerKnowledgeIpcHandlers(deps: IpcDependencies): void {
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.KNOWLEDGE_LIST),
    async (): Promise<KnowledgeNoteMeta[]> => {
      const status = deps.vaultManager.getVaultStatus();
      if (!status.exists || !status.vaultPath) return [];
      const dir = path.resolve(status.vaultPath, KNOWLEDGE_DIR);
      if (!fs.existsSync(dir)) return [];

      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      const mdFiles = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'));
      const notes = await Promise.all(
        mdFiles.map(async (entry) => {
          const full = path.join(dir, entry.name);
          const [raw, stat] = await Promise.all([
            fs.promises.readFile(full, 'utf8'),
            fs.promises.stat(full)
          ]);
          const doc = parseKnowledgeMarkdown(raw, entry.name, stat.mtime.toISOString());
          const { body: _body, ...meta } = doc;
          return meta;
        })
      );
      notes.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
      return notes;
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.KNOWLEDGE_READ),
    async (_event, fileName: string): Promise<KnowledgeNoteDocument | null> => {
      const dir = requireKnowledgeDir(deps);
      const safeName = assertSafeFileName(fileName);
      const full = path.join(dir, safeName);
      if (!fs.existsSync(full)) return null;
      const [raw, stat] = await Promise.all([
        fs.promises.readFile(full, 'utf8'),
        fs.promises.stat(full)
      ]);
      return parseKnowledgeMarkdown(raw, safeName, stat.mtime.toISOString());
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.KNOWLEDGE_SAVE),
    async (_event, input: SaveKnowledgeNoteInput): Promise<KnowledgeNoteDocument> => {
      const dir = requireKnowledgeDir(deps);
      const nowIso = new Date().toISOString();
      const title = (input.title || '').trim() || extractTitleFromMarkdown(input.body || '', '未命名知识笔记');
      const category = isKnowledgeCategory(input.category) ? input.category : 'general';
      const tags = normalizeKnowledgeTags(input.tags ?? []);
      const pinned = Boolean(input.pinned);
      const fileName = input.fileName
        ? assertSafeFileName(input.fileName)
        : makeNoteFileName(title, nowIso);
      const full = path.join(dir, fileName);

      let createdAt = input.createdAt || nowIso;
      if (!input.createdAt && fs.existsSync(full)) {
        try {
          const prev = parseKnowledgeMarkdown(
            await fs.promises.readFile(full, 'utf8'),
            fileName,
            nowIso
          );
          createdAt = prev.createdAt;
        } catch {
          // ignore
        }
      }

      const content = serializeKnowledgeMarkdown({
        title,
        category,
        tags,
        pinned,
        createdAt,
        updatedAt: nowIso,
        body: input.body ?? ''
      });
      await fs.promises.writeFile(full, content, 'utf8');
      return parseKnowledgeMarkdown(content, fileName, nowIso);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.KNOWLEDGE_DELETE),
    async (_event, fileName: string): Promise<{ ok: true }> => {
      const dir = requireKnowledgeDir(deps);
      const safeName = assertSafeFileName(fileName);
      const full = path.join(dir, safeName);
      if (fs.existsSync(full)) {
        await fs.promises.unlink(full);
      }
      return { ok: true };
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.KNOWLEDGE_SAVE_IMAGE),
    async (_event, input: SaveKnowledgeImageInput): Promise<{ relativePath: string }> => {
      const dir = requireKnowledgeDir(deps);
      const ext = MIME_TO_EXT[(input.mimeType || '').toLowerCase()];
      if (!ext) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '仅支持 PNG / JPG / WEBP / GIF 图片');
      }
      const cleanBase64 = (input.base64 || '').replace(/^data:image\/[^;]+;base64,/, '');
      const buf = Buffer.from(cleanBase64, 'base64');
      if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '图片大小需在 12MB 以内');
      }
      const assetsDir = path.join(dir, ASSETS_DIR);
      fs.mkdirSync(assetsDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
      const hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 8);
      const fileName = `img-${stamp}-${hash}.${ext}`;
      await fs.promises.writeFile(path.join(assetsDir, fileName), buf);
      return { relativePath: `${ASSETS_DIR}/${fileName}` };
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.KNOWLEDGE_READ_ASSET),
    async (_event, relativePath: string): Promise<string | null> => {
      const status = deps.vaultManager.getVaultStatus();
      if (!status.exists || !status.vaultPath) return null;
      const normalized = relativePath.replaceAll('\\', '/').replace(/^\.\//, '');
      const stripped = normalized.startsWith(`${KNOWLEDGE_DIR}/`)
        ? normalized.slice(KNOWLEDGE_DIR.length + 1)
        : normalized;
      if (!stripped.startsWith(`${ASSETS_DIR}/`) || stripped.includes('..')) return null;

      const assetsRoot = path.resolve(status.vaultPath, KNOWLEDGE_DIR, ASSETS_DIR);
      const target = path.resolve(status.vaultPath, KNOWLEDGE_DIR, stripped);
      if (!target.startsWith(assetsRoot + path.sep) || !fs.existsSync(target)) return null;

      const ext = path.extname(target).toLowerCase();
      const mime = EXT_TO_MIME[ext];
      if (!mime) return null;
      const buf = await fs.promises.readFile(target);
      return `data:${mime};base64,${buf.toString('base64')}`;
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.KNOWLEDGE_IMPORT_MARKDOWN),
    async (): Promise<KnowledgeNoteDocument[]> => {
      const dir = requireKnowledgeDir(deps);
      const picked = await dialog.showOpenDialog({
        title: '导入 Markdown 学习笔记',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Markdown / 文本', extensions: ['md', 'markdown', 'txt'] }]
      });
      if (picked.canceled || picked.filePaths.length === 0) return [];

      const imported: KnowledgeNoteDocument[] = [];
      for (const srcPath of picked.filePaths) {
        const raw = await fs.promises.readFile(srcPath, 'utf8');
        const nowIso = new Date().toISOString();
        const baseName = path.basename(srcPath).replace(/\.(md|markdown|txt)$/i, '');
        const parsed = parseKnowledgeMarkdown(raw, `${baseName}.md`, nowIso);
        const title = parsed.title || extractTitleFromMarkdown(parsed.body, baseName);
        const tags = parsed.tags.length > 0 ? parsed.tags : extractTagsFromMarkdown(parsed.body);
        const fileName = makeNoteFileName(title, nowIso);
        const serialized = serializeKnowledgeMarkdown({
          title,
          category: parsed.category,
          tags,
          pinned: parsed.pinned,
          createdAt: parsed.createdAt || nowIso,
          updatedAt: nowIso,
          body: parsed.body
        });
        await fs.promises.writeFile(path.join(dir, fileName), serialized, 'utf8');
        imported.push(parseKnowledgeMarkdown(serialized, fileName, nowIso));
      }
      return imported;
    }
  );
}
