import fs from 'node:fs';
import path from 'node:path';
import type { App } from 'electron';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  sanitizeSensitiveText,
  type DeepLinkUiEvent,
  type ImportedDocumentCapture,
  type NotesChangedEvent,
  type QuickNoteCategory
} from '@shared/types';
import type { ArticleInput, ArticleResult } from '@shared/types/review-chat';
import { scrubSensitiveText, validateBrowserUrl } from '@shared/web-safety';
import { SUPPORTED_IMPORT_EXTENSIONS } from '../browser/document-reader';
import { hasBlockedBundleSegment } from '../storage/data-location';
import type { NotesRepository } from '../storage/repositories/notes.repo';

export const DEEP_LINK_SCHEME = 'dailypulse';
export const DEEP_LINK_MAX_TEXT_CHARS = 12_000;
export const DEEP_LINK_MAX_RAW_URL_LENGTH = 131_072;
export const DEEP_LINK_MAX_TAGS = 20;
export const DEEP_LINK_MAX_TAG_LENGTH = 40;
export const DEEP_LINK_SUPPORTED_FILE_EXTENSIONS = SUPPORTED_IMPORT_EXTENSIONS;

export type SupportedImportExtension = (typeof SUPPORTED_IMPORT_EXTENSIONS)[number];

export type DeepLinkAction =
  | {
      kind: 'note';
      text: string;
      category: QuickNoteCategory;
      tags: string[];
    }
  | {
      kind: 'open';
      url: string;
    }
  | {
      kind: 'file';
      filePath: string;
      ext: SupportedImportExtension;
    };

export interface RawDeepLinkTarget {
  source: 'url' | 'file';
  raw: string;
}

export interface DeepLinkServices {
  notesRepo: Pick<NotesRepository, 'create'>;
  showMainWindow: () => void;
  broadcastNotesChanged: (event: NotesChangedEvent) => void;
  readDocument?: (filePath: string) => Promise<ImportedDocumentCapture>;
  summarizeDocument?: (input: ArticleInput) => Promise<ArticleResult>;
}

const VALID_NOTE_CATEGORIES = new Set<QuickNoteCategory>(['memo', 'pitfall', 'idea', 'plan']);
const SUPPORTED_EXT_SET = new Set<string>(SUPPORTED_IMPORT_EXTENSIONS);
const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const RAW_CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/;
const PATH_CONTROL_RE = /[\x00-\x1f\x7f]/;
const WINDOWS_ABS_RE = /^[a-zA-Z]:[\\/]/;
const UNC_PATH_RE = /^(?:\\\\|\/\/)/;

function invalid(message: string): never {
  throw new AppError(ERROR_CODES.INVALID_INPUT, message);
}

export function isSupportedDocumentExtension(ext: string): ext is SupportedImportExtension {
  const normalized = ext.trim().toLowerCase().replace(/^\./, '');
  return SUPPORTED_EXT_SET.has(normalized);
}

function parseNoteTags(values: string[]): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const rawValue of values) {
    for (const piece of rawValue.split(/[\s,，#]+/)) {
      const cleaned = scrubSensitiveText(piece.replace(ZERO_WIDTH_RE, '').replace(RAW_CONTROL_RE, ''))
        .trim()
        .slice(0, DEEP_LINK_MAX_TAG_LENGTH);
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      tags.push(cleaned);
      if (tags.length >= DEEP_LINK_MAX_TAGS) {
        return tags;
      }
    }
  }
  return tags;
}

export function parseDeepLinkUrl(rawUrl: string): Extract<DeepLinkAction, { kind: 'note' | 'open' }> {
  if (typeof rawUrl !== 'string') {
    invalid('dailypulse:// 链接必须是字符串。');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > DEEP_LINK_MAX_RAW_URL_LENGTH) {
    invalid('dailypulse:// 链接为空或超过长度上限。');
  }
  if (RAW_CONTROL_RE.test(trimmed)) {
    invalid('dailypulse:// 链接不能包含控制字符。');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    invalid('dailypulse:// 链接格式无效。');
  }

  if (parsed.protocol !== `${DEEP_LINK_SCHEME}:`) {
    invalid(`仅支持 ${DEEP_LINK_SCHEME}:// 协议链接。`);
  }
  if (parsed.username || parsed.password) {
    invalid('dailypulse:// 链接不允许包含凭据信息。');
  }
  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    invalid('dailypulse:// 链接包含非法子路径。');
  }

  const action = parsed.hostname.toLowerCase();
  if (action === 'note') {
    const rawText = parsed.searchParams.get('text') ?? '';
    if (rawText.includes('\0')) {
      invalid('随手记正文包含非法空字节。');
    }
    const normalized = rawText
      .replace(ZERO_WIDTH_RE, '')
      .replace(/\r\n?/g, '\n')
      .trim();
    if (!normalized) {
      invalid('随手记正文不能为空。');
    }
    if (normalized.length > DEEP_LINK_MAX_TEXT_CHARS) {
      invalid(`随手记正文不能超过 ${DEEP_LINK_MAX_TEXT_CHARS} 字。`);
    }
    const sanitized = scrubSensitiveText(normalized).trim();
    if (!sanitized) {
      invalid('随手记正文不能为空。');
    }
    if (sanitized.length > DEEP_LINK_MAX_TEXT_CHARS) {
      invalid(`随手记正文不能超过 ${DEEP_LINK_MAX_TEXT_CHARS} 字。`);
    }

    const rawCategory = (parsed.searchParams.get('category') ?? '').trim().toLowerCase();
    let category: QuickNoteCategory = 'memo';
    if (rawCategory) {
      if (!VALID_NOTE_CATEGORIES.has(rawCategory as QuickNoteCategory)) {
        invalid(`不支持的随手记分类：${sanitizeSensitiveText(rawCategory)}。`);
      }
      category = rawCategory as QuickNoteCategory;
    }

    return {
      kind: 'note',
      text: sanitized,
      category,
      tags: parseNoteTags(parsed.searchParams.getAll('tags'))
    };
  }

  if (action === 'open') {
    const rawTarget = parsed.searchParams.get('url') ?? '';
    const safeUrl = validateBrowserUrl(rawTarget);
    return {
      kind: 'open',
      url: safeUrl
    };
  }

  invalid('不支持的 dailypulse:// 指令，仅支持 note 与 open。');
}

export function validateDeepLinkFilePath(rawPath: string): Extract<DeepLinkAction, { kind: 'file' }> {
  if (typeof rawPath !== 'string') {
    invalid('文件路径必须是字符串。');
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 4096) {
    invalid('文件路径为空或超过长度上限。');
  }
  if (PATH_CONTROL_RE.test(trimmed)) {
    invalid('文件路径不能包含空字节或控制字符。');
  }
  if (UNC_PATH_RE.test(trimmed)) {
    invalid('不支持直接打开网络共享路径（UNC）。');
  }
  if (trimmed.split(/[\\/]/).some((segment) => segment === '..')) {
    throw new AppError(ERROR_CODES.VAULT_PATH_TRAVERSAL, '拒绝包含路径遍历（..）的文件路径。');
  }
  if (!path.isAbsolute(trimmed) && !WINDOWS_ABS_RE.test(trimmed)) {
    invalid('文件路径必须是绝对路径。');
  }

  const blockedExt = hasBlockedBundleSegment(trimmed);
  if (blockedExt) {
    invalid(`不允许导入可执行程序包内的文件：${blockedExt}`);
  }

  const ext = path.extname(trimmed).toLowerCase().replace(/^\./, '');
  if (!isSupportedDocumentExtension(ext)) {
    invalid('暂不支持该文件格式，目前支持 .md、.markdown、.txt、.pdf、.docx、.html、.htm。');
  }

  return {
    kind: 'file',
    filePath: path.isAbsolute(trimmed) ? path.resolve(trimmed) : trimmed,
    ext
  };
}

export function extractDeepLinkTargetsFromArgv(
  argv: readonly string[],
  options?: { isPackaged?: boolean }
): RawDeepLinkTarget[] {
  const startIndex = options?.isPackaged ? 1 : 2;
  const targets: RawDeepLinkTarget[] = [];
  for (const rawArg of argv.slice(startIndex)) {
    const trimmed = rawArg.trim();
    if (!trimmed || trimmed.startsWith('-')) continue;
    if (/^dailypulse:\/\//i.test(trimmed)) {
      targets.push({ source: 'url', raw: trimmed });
      continue;
    }
    if (!trimmed.includes('://')) {
      const ext = path.extname(trimmed).toLowerCase().replace(/^\./, '');
      if (isSupportedDocumentExtension(ext)) {
        targets.push({ source: 'file', raw: trimmed });
      }
    }
  }
  return targets;
}

export function registerDefaultProtocolClient(
  electronApp: Pick<App, 'setAsDefaultProtocolClient'>,
  argv: readonly string[] = process.argv,
  execPath: string = process.execPath
): boolean {
  try {
    if (process.defaultApp) {
      if (!argv[1]) return false;
      return electronApp.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, execPath, [
        path.resolve(argv[1])
      ]);
    }
    return electronApp.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
  } catch {
    return false;
  }
}

export function buildImportedDocumentNote(
  doc: ImportedDocumentCapture,
  distilled?: ArticleResult
): { content: string; summaryUsed: boolean; message: string } {
  const formatTag = doc.format.toUpperCase();
  if (doc.excerpt.length > 3000) {
    if (distilled) {
      const bullets = distilled.summaryPoints.map((point) => `- ${point}`).join('\n');
      const preview = doc.excerpt.slice(0, 1000).trim();
      return {
        content: [
          `【本地文档】${doc.title}（${formatTag} · 原文共 ${doc.charCount} 字）`,
          '',
          '### AI 全文要点提炼',
          bullets,
          '',
          `> 原文节选：${preview}${doc.excerpt.length > 1000 ? '…' : ''}`
        ].join('\n'),
        summaryUsed: true,
        message: `已导入「${doc.fileName}」（${doc.charCount} 字）并由 AI 提炼要点写入今日随手记`
      };
    }
    return {
      content: `【本地文档】${doc.title}（${formatTag} · 原文共 ${doc.charCount} 字）\n\n${doc.excerpt.slice(0, 6000)}\n\n（AI 提炼暂不可用，已保存前 6000 字）`,
      summaryUsed: false,
      message: `已导入「${doc.fileName}」（${doc.charCount} 字）到今日随手记（AI 提炼暂不可用，已保存前 6000 字）`
    };
  }

  return {
    content: `【本地文档】${doc.title}（${formatTag} · ${doc.charCount} 字）\n\n${doc.excerpt}${doc.truncated ? '\n\n（文档较长，已截断）' : ''}`,
    summaryUsed: false,
    message: `已导入「${doc.fileName}」（${doc.charCount} 字）到今日随手记，生成日报时将自动纳入总结`
  };
}

export function createDeepLinkCoordinator(options: {
  sendUiEvent: (event: DeepLinkUiEvent) => boolean;
  maxPendingUiEvents?: number;
}) {
  const maxPending = options.maxPendingUiEvents ?? 50;
  const pendingTargets: RawDeepLinkTarget[] = [];
  const pendingUiEvents: DeepLinkUiEvent[] = [];
  let services: DeepLinkServices | null = null;
  let rendererReady = false;
  let chain: Promise<void> = Promise.resolve();

  function emitUiEvent(event: DeepLinkUiEvent): void {
    const safeEvent: DeepLinkUiEvent =
      event.kind === 'open-url'
        ? {
            kind: 'open-url',
            url: event.url,
            ...(event.message ? { message: sanitizeSensitiveText(event.message) } : {})
          }
        : {
            kind: 'notice',
            level: event.level,
            message: sanitizeSensitiveText(event.message),
            ...(event.refresh ? { refresh: true } : {})
          };

    if (rendererReady && options.sendUiEvent(safeEvent)) {
      return;
    }
    if (pendingUiEvents.length >= maxPending) {
      pendingUiEvents.shift();
    }
    pendingUiEvents.push(safeEvent);
  }

  async function processTarget(target: RawDeepLinkTarget, active: DeepLinkServices): Promise<void> {
    try {
      if (target.source === 'url') {
        const parsed = parseDeepLinkUrl(target.raw);
        if (parsed.kind === 'note') {
          const created = await active.notesRepo.create({
            content: parsed.text,
            category: parsed.category,
            tags: parsed.tags
          });
          active.broadcastNotesChanged({
            action: 'created',
            noteId: created.id,
            noteDate: created.noteDate,
            timestamp: created.createdAt
          });
          active.showMainWindow();
          emitUiEvent({
            kind: 'notice',
            level: 'success',
            message: '已通过 dailypulse:// 写入今日随手记',
            refresh: true
          });
          return;
        }
        active.showMainWindow();
        emitUiEvent({
          kind: 'open-url',
          url: parsed.url
        });
        return;
      }

      const validated = validateDeepLinkFilePath(target.raw);
      const realPath = await fs.promises.realpath(validated.filePath);
      const realExt = path.extname(realPath).toLowerCase().replace(/^\./, '');
      if (!isSupportedDocumentExtension(realExt)) {
        invalid('文件实际目标格式不在支持白名单内。');
      }
      const blockedReal = hasBlockedBundleSegment(realPath);
      if (blockedReal) {
        invalid(`不允许导入可执行程序包内的文件：${blockedReal}`);
      }
      if (!active.readDocument) {
        invalid('文档读取服务尚未初始化。');
      }

      const doc = await active.readDocument(realPath);
      let distilled: ArticleResult | undefined;
      if (doc.excerpt.length > 3000 && active.summarizeDocument) {
        try {
          distilled = await active.summarizeDocument({
            url: `https://local.dailypulse.internal/doc/${encodeURIComponent(doc.fileName)}`,
            title: doc.title,
            excerpt: doc.excerpt,
            tags: ['文档摘录', doc.format.toUpperCase()]
          });
        } catch {
          distilled = undefined;
        }
      }

      const built = buildImportedDocumentNote(doc, distilled);
      const created = await active.notesRepo.create({
        content: built.content,
        category: 'memo',
        tags: ['文档摘录', doc.format.toUpperCase()]
      });
      active.broadcastNotesChanged({
        action: 'created',
        noteId: created.id,
        noteDate: created.noteDate,
        timestamp: created.createdAt
      });
      active.showMainWindow();
      emitUiEvent({
        kind: 'notice',
        level: 'success',
        message: built.message,
        refresh: true
      });
    } catch (error) {
      active.showMainWindow();
      const prefix = target.source === 'url' ? '快捷指令处理失败：' : '文档导入失败：';
      emitUiEvent({
        kind: 'notice',
        level: 'error',
        message: `${prefix}${formatSafeError(error)}`
      });
    }
  }

  function flush(): void {
    if (!services || pendingTargets.length === 0) return;
    const active = services;
    while (pendingTargets.length > 0) {
      const next = pendingTargets.shift()!;
      chain = chain.then(() => processTarget(next, active)).catch(() => {});
    }
  }

  function enqueue(target: RawDeepLinkTarget): void {
    pendingTargets.push(target);
    flush();
  }

  return {
    enqueueUrl(rawUrl: string): void {
      enqueue({ source: 'url', raw: rawUrl });
    },
    enqueueFile(rawPath: string): void {
      enqueue({ source: 'file', raw: rawPath });
    },
    enqueueArgv(argv: readonly string[], argvOptions?: { isPackaged?: boolean }): void {
      for (const target of extractDeepLinkTargetsFromArgv(argv, argvOptions)) {
        enqueue(target);
      }
    },
    attachServices(nextServices: DeepLinkServices): void {
      services = nextServices;
      flush();
    },
    consumePendingUiEvents(): DeepLinkUiEvent[] {
      rendererReady = true;
      return pendingUiEvents.splice(0, pendingUiEvents.length);
    },
    markRendererUnready(): void {
      rendererReady = false;
    },
    whenIdle(): Promise<void> {
      return chain;
    }
  };
}
