import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeepLinkUiEvent, ImportedDocumentCapture, NotesChangedEvent, QuickNote } from '@shared/types';
import {
  DEEP_LINK_MAX_TEXT_CHARS,
  createDeepLinkCoordinator,
  extractDeepLinkTargetsFromArgv,
  isSupportedDocumentExtension,
  parseDeepLinkUrl,
  registerDefaultProtocolClient,
  validateDeepLinkFilePath
} from '../../../src/main/system/deep-link';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dailypulse-deeplink-'));
  tempDirs.push(dir);
  return dir;
}

describe('parseDeepLinkUrl', () => {
  it('parses dailypulse://note with defaults, multiline text, and deduplicated tags', () => {
    expect(parseDeepLinkUrl('dailypulse://note?text=%E4%BB%8A%E6%97%A5%E8%AE%B0%E5%BD%95')).toEqual({
      kind: 'note',
      text: '今日记录',
      category: 'memo',
      tags: []
    });

    const parsed = parseDeepLinkUrl(
      'dailypulse://note?text=%E7%AC%AC%E4%B8%80%E8%A1%8C%0A%E7%AC%AC%E4%BA%8C%E8%A1%8C&category=idea&tags=%E8%B0%83%E7%A0%94,%E5%A4%8D%E7%9B%98%20%23%E8%B0%83%E7%A0%94&tags=%E9%93%BE%E8%B7%AF'
    );
    expect(parsed).toEqual({
      kind: 'note',
      text: '第一行\n第二行',
      category: 'idea',
      tags: ['调研', '复盘', '链路']
    });
  });

  it('redacts secrets and strips sensitive query params inside note text and tags', () => {
    const rawText = [
      'key=sk-1234567890abcdef1234567890abcdef',
      'aws=AKIAIOSFODNN7EXAMPLE',
      'link=https://example.com/doc?token=secret123&id=42',
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEOWIBAAKCAQEA',
      '-----END RSA PRIVATE KEY-----'
    ].join('\n');
    const parsed = parseDeepLinkUrl(
      `dailypulse://note?text=${encodeURIComponent(rawText)}&tags=normal,sk-1234567890abcdef1234567890abcdef`
    );
    expect(parsed.kind).toBe('note');
    if (parsed.kind !== 'note') return;
    expect(parsed.text).not.toContain('sk-1234567890abcdef');
    expect(parsed.text).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(parsed.text).not.toContain('token=secret123');
    expect(parsed.text).not.toContain('MIIEOWIBAAKCAQEA');
    expect(parsed.text).toContain('id=42');
    expect(parsed.text).toContain('[REDACTED_PRIVATE_KEY]');
    expect(parsed.tags.join(',')).not.toContain('sk-1234567890abcdef');
  });

  it('caps tag count at 20', () => {
    const tags = Array.from({ length: 25 }, (_, i) => `tag${i}`).join(',');
    const parsed = parseDeepLinkUrl(`dailypulse://note?text=hello&tags=${encodeURIComponent(tags)}`);
    expect(parsed.kind).toBe('note');
    if (parsed.kind !== 'note') return;
    expect(parsed.tags).toHaveLength(20);
  });

  it('parses valid dailypulse://open HTTP(S) URLs', () => {
    expect(
      parseDeepLinkUrl(`dailypulse://open?url=${encodeURIComponent('https://example.com/article?id=1')}`)
    ).toEqual({
      kind: 'open',
      url: 'https://example.com/article?id=1'
    });
    expect(
      parseDeepLinkUrl(`dailypulse://open?url=${encodeURIComponent('http://example.com/page')}`)
    ).toEqual({
      kind: 'open',
      url: 'http://example.com/page'
    });
  });

  it('rejects disallowed schemes, actions, paths, credentials, controls, categories and oversize text', () => {
    const badUrls = [
      '',
      'https://example.com',
      'obsidian://open?vault=test',
      'dailypulse://delete?id=1',
      'dailypulse://note/../../etc/passwd?text=hi',
      'dailypulse://user:pass@note?text=hi',
      'dailypulse://note?text=%20%20',
      'dailypulse://note?text=hi\nworld',
      'dailypulse://note?text=hi%00world',
      'dailypulse://note?text=hi&category=unknown',
      `dailypulse://note?text=${'a'.repeat(DEEP_LINK_MAX_TEXT_CHARS + 1)}`,
      `dailypulse://open?url=${encodeURIComponent('javascript:alert(1)')}`,
      `dailypulse://open?url=${encodeURIComponent('file:///etc/passwd')}`,
      `dailypulse://open?url=${encodeURIComponent('data:text/html,<h1>hi</h1>')}`,
      `dailypulse://open?url=${encodeURIComponent('https://user:pass@example.com')}`,
      'dailypulse://open?url='
    ];
    for (const url of badUrls) {
      expect(() => parseDeepLinkUrl(url), `should reject: ${url}`).toThrow();
    }
  });
});

describe('validateDeepLinkFilePath & extension whitelist', () => {
  it('accepts all supported document extensions case-insensitively', () => {
    for (const ext of ['md', 'markdown', 'txt', 'pdf', 'docx', 'html', 'htm', 'PDF', '.MD']) {
      expect(isSupportedDocumentExtension(ext)).toBe(true);
    }
    for (const ext of ['exe', 'sh', 'env', 'json', 'sqlite', '']) {
      expect(isSupportedDocumentExtension(ext)).toBe(false);
    }
    for (const file of [
      '/tmp/a.md',
      '/tmp/b.markdown',
      '/tmp/c.txt',
      '/tmp/d.PDF',
      '/tmp/e.docx',
      '/tmp/f.html',
      '/tmp/g.htm'
    ]) {
      expect(validateDeepLinkFilePath(file).kind).toBe('file');
    }
  });

  it('rejects relative paths, traversals, UNC, control chars, unsupported extensions and app bundles', () => {
    const badPaths = [
      '',
      'relative/doc.md',
      '/tmp/../etc/doc.md',
      'C:\\Users\\demo\\..\\secret.md',
      '\\\\server\\share\\doc.md',
      '//server/share/doc.md',
      '/tmp/bad\0.md',
      '/tmp/bad\n.md',
      '/tmp/malware.exe',
      '/tmp/script.sh',
      '/tmp/.env',
      '/tmp/config.json',
      '/tmp/data.sqlite',
      '/Applications/Foo.app/Contents/README.md'
    ];
    for (const candidate of badPaths) {
      expect(() => validateDeepLinkFilePath(candidate), `should reject: ${candidate}`).toThrow();
    }
  });
});

describe('extractDeepLinkTargetsFromArgv', () => {
  it('extracts dailypulse URLs and supported document paths using packaged vs dev offset', () => {
    expect(
      extractDeepLinkTargetsFromArgv(
        [
          '/usr/bin/electron',
          '/app/out/main/index.js',
          '--smoke-test',
          'dailypulse://note?text=hi',
          '/tmp/notes.md',
          '/tmp/ignored.exe',
          'https://example.com/ignored.md'
        ],
        { isPackaged: false }
      )
    ).toEqual([
      { source: 'url', raw: 'dailypulse://note?text=hi' },
      { source: 'file', raw: '/tmp/notes.md' }
    ]);

    expect(
      extractDeepLinkTargetsFromArgv(
        ['/Applications/DailyPulse.app/Contents/MacOS/DailyPulse', '/tmp/report.pdf', 'dailypulse://open?url=https://example.com'],
        { isPackaged: true }
      )
    ).toEqual([
      { source: 'file', raw: '/tmp/report.pdf' },
      { source: 'url', raw: 'dailypulse://open?url=https://example.com' }
    ]);
  });
});

describe('createDeepLinkCoordinator', () => {
  it('queues cold-start URLs before services and renderer are ready, then routes note and open events', async () => {
    const sent: DeepLinkUiEvent[] = [];
    const createdNotes: QuickNote[] = [];
    const broadcasts: NotesChangedEvent[] = [];
    const showMainWindow = vi.fn();

    const coordinator = createDeepLinkCoordinator({
      sendUiEvent: (event) => {
        sent.push(event);
        return true;
      }
    });

    coordinator.enqueueUrl('dailypulse://note?text=%E6%B5%8B%E8%AF%95%E9%97%AA%E5%BF%B5&category=plan&tags=%E5%BF%AB%E6%8D%B7');
    coordinator.enqueueUrl(`dailypulse://open?url=${encodeURIComponent('https://example.com/post')}`);

    coordinator.attachServices({
      notesRepo: {
        create: vi.fn(async (input) => {
          const note: QuickNote = {
            id: `note-${createdNotes.length + 1}`,
            noteDate: '2026-12-28',
            content: input.content,
            category: input.category ?? 'memo',
            tags: input.tags ?? [],
            pinned: false,
            createdAt: '2026-12-28T10:00:00.000Z',
            updatedAt: '2026-12-28T10:00:00.000Z'
          };
          createdNotes.push(note);
          return note;
        })
      },
      showMainWindow,
      broadcastNotesChanged: (event) => broadcasts.push(event)
    });

    await coordinator.whenIdle();
    expect(createdNotes).toHaveLength(1);
    expect(createdNotes[0]).toMatchObject({ content: '测试闪念', category: 'plan', tags: ['快捷'] });
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({ action: 'created', noteId: 'note-1', noteDate: '2026-12-28' });
    expect(showMainWindow).toHaveBeenCalledTimes(2);
    expect(sent).toHaveLength(0);

    const pending = coordinator.consumePendingUiEvents();
    expect(pending).toEqual([
      { kind: 'notice', level: 'success', message: '已通过 dailypulse:// 写入今日随手记', refresh: true },
      { kind: 'open-url', url: 'https://example.com/post' }
    ]);
    expect(coordinator.consumePendingUiEvents()).toEqual([]);

    // Once ready, subsequent events go directly to sendUiEvent.
    coordinator.enqueueUrl(`dailypulse://open?url=${encodeURIComponent('https://example.com/live')}`);
    await coordinator.whenIdle();
    expect(sent).toEqual([{ kind: 'open-url', url: 'https://example.com/live' }]);
  });

  it('imports short, long AI-summarized, and AI-fallback markdown files and blocks symlink bypasses', async () => {
    const dir = makeTempDir();
    const shortMd = path.join(dir, 'short.md');
    const longMd = path.join(dir, 'long.md');
    const secretEnv = path.join(dir, 'secret.env');
    const symlinkMd = path.join(dir, 'disguised.md');
    fs.writeFileSync(shortMd, '# 短文档\n正文内容');
    fs.writeFileSync(longMd, '# 长文档\n' + '核心内容'.repeat(900));
    fs.writeFileSync(secretEnv, 'SECRET=123');
    fs.symlinkSync(secretEnv, symlinkMd);

    const createdNotes: QuickNote[] = [];
    const broadcasts: NotesChangedEvent[] = [];
    const uiEvents: DeepLinkUiEvent[] = [];
    const readDocument = vi.fn(async (filePath: string): Promise<ImportedDocumentCapture> => {
      const content = fs.readFileSync(filePath, 'utf8');
      return {
        filePath,
        fileName: path.basename(filePath),
        format: 'md',
        title: path.basename(filePath, '.md'),
        excerpt: content,
        charCount: content.length,
        truncated: false
      };
    });
    const summarizeDocument = vi.fn()
      .mockResolvedValueOnce({
        summaryPoints: ['要点一', '要点二', '要点三'],
        suggestedTags: ['文档'],
        providerUsed: 'api',
        modelUsed: 'test-model'
      })
      .mockRejectedValueOnce(new Error('AI offline'));

    const coordinator = createDeepLinkCoordinator({
      sendUiEvent: (event) => {
        uiEvents.push(event);
        return true;
      }
    });
    coordinator.consumePendingUiEvents();
    coordinator.attachServices({
      notesRepo: {
        create: vi.fn(async (input) => {
          const note: QuickNote = {
            id: `doc-${createdNotes.length + 1}`,
            noteDate: '2026-12-28',
            content: input.content,
            category: input.category ?? 'memo',
            tags: input.tags ?? [],
            pinned: false,
            createdAt: '2026-12-28T10:00:00.000Z',
            updatedAt: '2026-12-28T10:00:00.000Z'
          };
          createdNotes.push(note);
          return note;
        })
      },
      showMainWindow: vi.fn(),
      broadcastNotesChanged: (event) => broadcasts.push(event),
      readDocument,
      summarizeDocument
    });

    coordinator.enqueueFile(shortMd);
    coordinator.enqueueFile(longMd);
    coordinator.enqueueFile(longMd);
    coordinator.enqueueFile(symlinkMd);
    await coordinator.whenIdle();

    expect(createdNotes).toHaveLength(3);
    expect(createdNotes[0].tags).toEqual(['文档摘录', 'MD']);
    expect(createdNotes[0].content).toContain('# 短文档');
    expect(createdNotes[1].content).toContain('### AI 全文要点提炼');
    expect(createdNotes[1].content).toContain('- 要点一');
    expect(createdNotes[2].content).toContain('AI 提炼暂不可用，已保存前 6000 字');
    expect(broadcasts).toHaveLength(3);
    expect(readDocument).toHaveBeenCalledTimes(3);
    expect(uiEvents[3]).toMatchObject({ kind: 'notice', level: 'error' });
    if (uiEvents[3].kind === 'notice') {
      expect(uiEvents[3].message).toContain('不在支持白名单内');
    }
  });

  it('registers default protocol safely', () => {
    const setAsDefaultProtocolClient = vi.fn(() => true);
    expect(registerDefaultProtocolClient({ setAsDefaultProtocolClient }, ['electron', 'main.js'], '/usr/bin/electron')).toBe(true);
    expect(setAsDefaultProtocolClient).toHaveBeenCalled();
  });
});

describe('package.json protocols and fileAssociations', () => {
  it('declares dailypulse scheme and all Viewer document associations', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
      build: {
        protocols?: Array<{ name: string; schemes: string[] }>;
        fileAssociations?: Array<{ ext: string | string[]; name?: string; role?: string }>;
      };
    };
    expect(pkg.build.protocols).toEqual([{ name: 'DailyPulse', schemes: ['dailypulse'] }]);
    const exts = new Set<string>();
    for (const assoc of pkg.build.fileAssociations ?? []) {
      expect(assoc.role).toBe('Viewer');
      for (const item of Array.isArray(assoc.ext) ? assoc.ext : [assoc.ext]) {
        exts.add(item);
      }
    }
    expect([...exts].sort()).toEqual(['docx', 'htm', 'html', 'markdown', 'md', 'pdf', 'txt']);
  });
});
