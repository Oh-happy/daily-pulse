import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import {
  AppError,
  BROWSER_FULL_CAPTURE_DEFAULT_CHARS,
  ERROR_CODES,
  type ImportedDocumentCapture
} from '@shared/types';
import { scrubSensitiveText } from '@shared/web-safety';
import { validateFullCaptureLength } from './url-safety';

const execFileAsync = promisify(execFile);
const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB
const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

export const SUPPORTED_IMPORT_EXTENSIONS = ['md', 'markdown', 'txt', 'html', 'htm', 'docx', 'pdf'] as const;

function cleanText(raw: string): string {
  return scrubSensitiveText(
    raw
      .replace(ZERO_WIDTH_RE, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

export function extractTextFromHtml(html: string): string {
  const withoutBlocks = html
    .replace(/<(script|style|noscript|template|svg|head)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeXmlEntities(withoutBlocks);
}

/**
 * Pure Node.js ZIP reader for extracting a single entry (e.g. `word/document.xml`) from a `.docx` archive.
 * Supports STORED (method 0) and DEFLATE (method 8) entries without external dependencies.
 */
export function extractZipEntry(buffer: Buffer, targetName: string): Buffer | null {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the tail
  const minPos = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minPos; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);
  const centralDirEnd = Math.min(buffer.length, centralDirOffset + centralDirSize);

  let pos = centralDirOffset;
  while (pos + 46 <= centralDirEnd) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);
    const entryName = buffer.toString('utf8', pos + 46, pos + 46 + nameLen);

    if (entryName === targetName) {
      if (localHeaderOffset + 30 > buffer.length) return null;
      if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) return null;
      const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const slice = buffer.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return slice;
      if (method === 8) return zlib.inflateRawSync(slice);
      return null;
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

export function extractTextFromDocx(buffer: Buffer): string {
  const xmlBuf = extractZipEntry(buffer, 'word/document.xml');
  if (!xmlBuf) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '无法解析该 DOCX 文件（缺少 word/document.xml）。');
  }
  const xml = xmlBuf.toString('utf8');
  const paragraphs = xml.split(/<\/w:p>/i);
  const lines: string[] = [];
  for (const p of paragraphs) {
    const parts: string[] = [];
    const regex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/gi;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(p)) !== null) {
      if (m[0].startsWith('<w:tab')) parts.push('\t');
      else if (m[0].startsWith('<w:br')) parts.push('\n');
      else if (m[1]) parts.push(decodeXmlEntities(m[1]));
    }
    const line = parts.join('').trim();
    if (line) lines.push(line);
  }
  return lines.join('\n');
}

async function extractPdfTextMacOS(filePath: string): Promise<string | null> {
  if (process.platform !== 'darwin') return null;
  const jxa = [
    'ObjC.import("PDFKit");',
    'ObjC.import("Foundation");',
    'function run(argv) {',
    '  var url = $.NSURL.fileURLWithPath(argv[0]);',
    '  var doc = $.PDFDocument.alloc.initWithURL(url);',
    '  if (!doc || doc.isNil()) return "";',
    '  var str = doc.string;',
    '  return str && !str.isNil() ? ObjC.unwrap(str) : "";',
    '}'
  ].join('\n');
  try {
    const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa, filePath], {
      maxBuffer: 16 * 1024 * 1024,
      timeout: 15_000
    });
    return stdout || '';
  } catch {
    return null;
  }
}

/**
 * Lightweight fallback PDF text extractor for Windows/Linux when native PDFKit is unavailable.
 * Handles uncompressed and FlateDecode text streams with basic Tj / TJ operators.
 */
export function extractPdfTextFallback(buffer: Buffer): string {
  const latin1 = buffer.toString('latin1');
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  const chunks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(latin1)) !== null) {
    const rawSlice = Buffer.from(match[1], 'latin1');
    let decoded = match[1];
    try {
      decoded = zlib.inflateSync(rawSlice).toString('latin1');
    } catch {
      // Not FlateDecode compressed; scan raw stream as-is.
    }
    const textMatches = decoded.match(/\((?:\\.|[^\\)])*\)\s*Tj|\[(?:[^\]])*\]\s*TJ/g);
    if (!textMatches) continue;
    for (const token of textMatches) {
      const inner = [...token.matchAll(/\(((?:\\.|[^\\)])*)\)/g)]
        .map((m) =>
          m[1]
            .replace(/\\n/g, '\n')
            .replace(/\\r/g, '\r')
            .replace(/\\t/g, '\t')
            .replace(/\\([()\\])/g, '$1')
        )
        .join('');
      if (inner.trim()) chunks.push(inner);
    }
  }
  return chunks.join('\n');
}

function deriveTitle(fileName: string, format: ImportedDocumentCapture['format'], text: string): string {
  if (format === 'md') {
    const heading = text.match(/^#\s+(.+)$/m);
    if (heading?.[1]?.trim()) return heading[1].trim().slice(0, 200);
  }
  return fileName.replace(/\.[^.]+$/, '') || fileName;
}

export async function readLocalDocument(
  filePath: string,
  maxChars: number = BROWSER_FULL_CAPTURE_DEFAULT_CHARS
): Promise<ImportedDocumentCapture> {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '请提供有效的文件路径。');
  }
  const limit = validateFullCaptureLength(maxChars);
  const resolved = path.resolve(filePath);
  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat || !stat.isFile()) {
    throw new AppError(ERROR_CODES.NOT_FOUND, '所选文件不存在或无法读取。');
  }
  if (stat.size > MAX_IMPORT_FILE_BYTES) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '单个文档不能超过 20 MB。');
  }

  const fileName = path.basename(resolved);
  const ext = path.extname(fileName).toLowerCase().replace(/^\./, '');
  let format: ImportedDocumentCapture['format'];
  let rawText = '';

  if (ext === 'md' || ext === 'markdown') {
    format = 'md';
    rawText = await fs.readFile(resolved, 'utf8');
  } else if (ext === 'txt') {
    format = 'txt';
    rawText = await fs.readFile(resolved, 'utf8');
  } else if (ext === 'html' || ext === 'htm') {
    format = 'html';
    rawText = extractTextFromHtml(await fs.readFile(resolved, 'utf8'));
  } else if (ext === 'docx') {
    format = 'docx';
    rawText = extractTextFromDocx(await fs.readFile(resolved));
  } else if (ext === 'pdf') {
    format = 'pdf';
    const nativeText = await extractPdfTextMacOS(resolved);
    if (nativeText && nativeText.trim().length > 0) {
      rawText = nativeText;
    } else {
      rawText = extractPdfTextFallback(await fs.readFile(resolved));
    }
    if (!rawText.trim()) {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        '未从该 PDF 中提取到可选中文字（可能是纯图片扫描件），建议在飞书/文档中导出为 Markdown (.md) 或 Word (.docx) 后再导入。'
      );
    }
  } else {
    throw new AppError(
      ERROR_CODES.INVALID_INPUT,
      '暂不支持该文件格式，目前支持 .md、.txt、.pdf、.docx、.html。'
    );
  }

  const cleaned = cleanText(rawText);
  if (!cleaned) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '该文档内容为空，未提取到正文。');
  }

  return {
    filePath: resolved,
    fileName,
    format,
    title: scrubSensitiveText(deriveTitle(fileName, format, cleaned)),
    excerpt: cleaned.slice(0, limit),
    charCount: cleaned.length,
    truncated: cleaned.length > limit
  };
}
