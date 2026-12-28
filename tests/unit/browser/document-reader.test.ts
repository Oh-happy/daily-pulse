import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractTextFromDocx,
  extractTextFromHtml,
  readLocalDocument
} from '@main/browser/document-reader';
import { summarizeArticle } from '@main/ipc/reading.ipc';
import type { AiRouter } from '@main/ai';

vi.mock('electron', () => ({ ipcMain: {} }));

function buildMinimalZip(entryName: string, content: Buffer): Buffer {
  const nameBuf = Buffer.from(entryName, 'utf8');
  const compressed = zlib.deflateRawSync(content);

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(8, 8); // deflate
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(content.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);

  const localRecord = Buffer.concat([localHeader, nameBuf, compressed]);

  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(8, 10);
  centralHeader.writeUInt32LE(compressed.length, 20);
  centralHeader.writeUInt32LE(content.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt32LE(0, 42); // local header offset

  const centralRecord = Buffer.concat([centralHeader, nameBuf]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralRecord.length, 12);
  eocd.writeUInt32LE(localRecord.length, 16);

  return Buffer.concat([localRecord, centralRecord, eocd]);
}

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('local document reader', () => {
  it('reads markdown, strips zero-width characters, derives heading title, and redacts secrets', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dp-doc-'));
    tempDirs.push(dir);
    const mdPath = path.join(dir, 'feishu-export.md');
    await fs.writeFile(
      mdPath,
      '# \u200B需求文档：幻觉检测\n\n正文第一段 token=secret-value-123\n\n正文第二段。',
      'utf8'
    );

    const doc = await readLocalDocument(mdPath);
    expect(doc.format).toBe('md');
    expect(doc.title).toBe('需求文档：幻觉检测');
    expect(doc.excerpt).toContain('正文第一段 token=[REDACTED]');
    expect(doc.excerpt).not.toContain('\u200B');
    expect(doc.truncated).toBe(false);
  });

  it('extracts clean paragraphs from HTML and DOCX files', async () => {
    expect(
      extractTextFromHtml('<html><head><style>x{}</style></head><body><h1>标题</h1><p>内容 &amp; 结论</p><script>bad()</script></body></html>')
        .replace(/\s+/g, ' ')
        .trim()
    ).toBe('标题 内容 & 结论');

    const xml =
      '<?xml version="1.0"?><w:document><w:body>' +
      '<w:p><w:r><w:t>第一段：飞书导出</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>第二段：核心结论 &amp; 下一步</w:t></w:r></w:p>' +
      '</w:body></w:document>';
    const docxBuf = buildMinimalZip('word/document.xml', Buffer.from(xml, 'utf8'));
    expect(extractTextFromDocx(docxBuf)).toBe('第一段：飞书导出\n第二段：核心结论 & 下一步');

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dp-docx-'));
    tempDirs.push(dir);
    const docxPath = path.join(dir, 'spec.docx');
    await fs.writeFile(docxPath, docxBuf);
    const doc = await readLocalDocument(docxPath);
    expect(doc.format).toBe('docx');
    expect(doc.title).toBe('spec');
    expect(doc.excerpt).toContain('第一段：飞书导出');
  });

  it('rejects unsupported file extensions', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dp-bad-'));
    tempDirs.push(dir);
    const binPath = path.join(dir, 'archive.zip');
    await fs.writeFile(binPath, 'data');
    await expect(readLocalDocument(binPath)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('long document map-reduce summarization', () => {
  it('distills documents over 14,000 chars in chunks before final synthesis', async () => {
    const generate = vi.fn();
    // 20,000 chars => 3 chunks (8000 + 8000 + 4000) + 1 final synthesis = 4 calls
    generate
      .mockResolvedValueOnce({ content: '第一部分要点' })
      .mockResolvedValueOnce({ content: '第二部分要点' })
      .mockResolvedValueOnce({ content: '第三部分要点' })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          summaryPoints: ['综合要点1', '综合要点2', '综合要点3'],
          suggestedTags: ['长文档', '飞书']
        }),
        provider: 'cli',
        model: 'claude'
      });

    const router = { generate } as unknown as AiRouter;
    const longText = '段落内容。'.repeat(4000); // 20,000 chars
    const result = await summarizeArticle(router, {
      url: 'https://example.feishu.cn/docx/long',
      title: '超长需求文档',
      excerpt: longText,
      tags: ['网页摘录']
    });

    expect(generate).toHaveBeenCalledTimes(4);
    expect(result.summaryPoints).toEqual(['综合要点1', '综合要点2', '综合要点3']);
    const finalPayload = JSON.parse(generate.mock.calls[3][0].userPrompt);
    expect(finalPayload.excerpt).toContain('【第 1/3 部分】');
    expect(finalPayload.excerpt).toContain('【第 3/3 部分】');
  });
});
