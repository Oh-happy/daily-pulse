import { describe, expect, it, vi } from 'vitest';
import type { NotionCollectorConfig } from '@shared/types';
import { NotionCollector, markdownToNotionBlocks } from '@main/collectors/external';
import { dateRange } from '@main/collectors/registry';
import { DailyPulseDatabase, SecretStore } from '@main/storage';

async function createTestSecretStore() {
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  const secretStore = new SecretStore(
    db,
    {
      isEncryptionAvailable: () => false,
      encryptString: (v) => Buffer.from(v),
      decryptString: (b) => b.toString('utf8')
    },
    { allowPlainFallbackForTests: true }
  );
  await secretStore.setSecret('notion.token', 'ntn_test_token_123456');
  return { db, secretStore };
}

describe('NotionCollector', () => {
  it('queries configured databases with pagination and falls back to /v1/search when empty', async () => {
    const { db, secretStore } = await createTestSecretStore();
    try {
      const queryBodies: Array<Record<string, unknown>> = [];
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (target.endsWith('/databases/db-1/query')) {
          queryBodies.push(body);
          if (!body.start_cursor) {
            return new Response(
              JSON.stringify({
                results: [
                  {
                    id: 'p1',
                    url: 'https://notion.so/p1',
                    last_edited_time: '2026-12-27T08:00:00.000Z',
                    properties: {
                      Title: { type: 'title', title: [{ plain_text: '设计文档' }] },
                      Status: { type: 'status', status: { name: '进行中' } }
                    }
                  },
                  {
                    id: 'p-old',
                    url: 'https://notion.so/old',
                    last_edited_time: '2026-12-20T08:00:00.000Z',
                    properties: { Title: { type: 'title', title: [{ plain_text: '旧页' }] } }
                  }
                ],
                has_more: true,
                next_cursor: 'cur-2'
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: 'p2',
                  url: 'https://notion.so/p2',
                  last_edited_time: '2026-12-27T09:00:00.000Z',
                  properties: {
                    Title: { type: 'title', title: [{ plain_text: '联调清单' }] },
                    Done: { type: 'checkbox', checkbox: true }
                  }
                }
              ],
              has_more: false
            }),
            { status: 200 }
          );
        }
        if (target.endsWith('/v1/search')) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: 'p-search',
                  url: 'https://notion.so/search',
                  last_edited_time: '2026-12-27T10:00:00.000Z',
                  properties: {
                    Name: { type: 'title', title: [{ plain_text: '搜索命中的页面' }] }
                  }
                }
              ],
              has_more: false
            }),
            { status: 200 }
          );
        }
        return new Response('not found', { status: 404 });
      });

      const collector = new NotionCollector(secretStore, {
        fetch: fetchMock as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '104.18.0.1', family: 4 }]
      });

      const configDb: NotionCollectorConfig = {
        enabled: true,
        tokenRef: 'notion.token',
        databaseIds: ['db-1'],
        syncDailySummary: false
      };
      const range = dateRange('2026-12-27');
      const dbRes = await collector.collect(range, configDb, new AbortController().signal);
      expect(dbRes.status).toBe('success');
      expect(dbRes.items.map((i) => i.title)).toEqual(['设计文档', '联调清单']);
      expect(queryBodies[0].filter).toEqual({
        and: [
          { timestamp: 'last_edited_time', last_edited_time: { on_or_after: range.startIso } },
          { timestamp: 'last_edited_time', last_edited_time: { on_or_before: range.endIso } }
        ]
      });

      const searchRes = await collector.collect(
        dateRange('2026-12-27'),
        { ...configDb, databaseIds: [] },
        new AbortController().signal
      );
      expect(searchRes.items.map((i) => i.title)).toEqual(['搜索命中的页面']);
    } finally {
      await db.close();
    }
  });

  it('chunks long markdown blocks under 2000 chars and batches >100 blocks when creating/updating daily page', async () => {
    const longLine = 'A'.repeat(4_500);
    const blocks = markdownToNotionBlocks(longLine, 1900);
    expect(blocks).toHaveLength(3);
    for (const block of blocks) {
      const content = block.paragraph!.rich_text[0].text.content;
      expect(content.length).toBeLessThanOrEqual(2000);
    }

    // Surrogate pairs (emoji) must never be split across chunk boundaries.
    const emojiText = 'a'.repeat(9) + '🚀' + 'b'.repeat(5);
    const emojiBlocks = markdownToNotionBlocks(emojiText, 10);
    expect(emojiBlocks.map((b) => b.paragraph!.rich_text[0].text.content)).toEqual([
      'a'.repeat(9),
      '🚀' + 'b'.repeat(5)
    ]);

    const { db, secretStore } = await createTestSecretStore();
    try {
      const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
      let existingPageId: string | null = null;

      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const target = String(url);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
        calls.push({ method, url: target, body });

        if (method === 'GET' && target.endsWith('/databases/sync-db')) {
          return new Response(
            JSON.stringify({ properties: { SummaryTitle: { type: 'title' } } }),
            { status: 200 }
          );
        }
        if (method === 'POST' && target.endsWith('/databases/sync-db/query')) {
          return new Response(
            JSON.stringify({ results: existingPageId ? [{ id: existingPageId }] : [] }),
            { status: 200 }
          );
        }
        if (method === 'POST' && target.endsWith('/v1/pages')) {
          existingPageId = 'created-page-1';
          return new Response(JSON.stringify({ id: existingPageId }), { status: 200 });
        }
        if (method === 'GET' && target.includes('/blocks/created-page-1/children')) {
          return new Response(
            JSON.stringify({ results: [{ id: 'old-block-1' }], has_more: false }),
            { status: 200 }
          );
        }
        if (method === 'DELETE' && target.endsWith('/blocks/old-block-1')) {
          return new Response(JSON.stringify({ archived: true }), { status: 200 });
        }
        if (method === 'PATCH' && target.endsWith('/blocks/created-page-1/children')) {
          return new Response(JSON.stringify({ results: [] }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      });

      const collector = new NotionCollector(secretStore, {
        fetch: fetchMock as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '104.18.0.1', family: 4 }]
      });

      const config: NotionCollectorConfig = {
        enabled: true,
        tokenRef: 'notion.token',
        databaseIds: [],
        syncDailyToDatabaseId: 'sync-db',
        syncDailySummary: true
      };

      // 125 lines -> 100 in POST /v1/pages + 25 in PATCH /blocks/:id/children
      const hugeMarkdown = Array.from({ length: 125 }, (_, i) => `- 条目 ${i + 1}`).join('\n');
      const createRes = await collector.syncDailyPage('2026-12-27', '2026-12-27 每日总结', hugeMarkdown, config);
      expect(createRes.ok).toBe(true);
      const createCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/v1/pages'))!;
      expect((createCall.body!.children as unknown[]).length).toBe(100);
      const patchCall = calls.find((c) => c.method === 'PATCH')!;
      expect((patchCall.body!.children as unknown[]).length).toBe(25);

      // Update existing page clears old children then appends new blocks.
      const updateRes = await collector.syncDailyPage('2026-12-27', '2026-12-27 每日总结', '## 新内容', config);
      expect(updateRes.ok).toBe(true);
      expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/blocks/old-block-1'))).toBe(true);
    } finally {
      await db.close();
    }
  });
});
