import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { FeishuCollectorConfig } from '@shared/types';
import { FeishuCollector } from '@main/collectors/external';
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
  return { db, secretStore };
}

describe('FeishuCollector', () => {
  it('fetches and caches tenant_access_token, refreshes on secret rotation, and degrades on 403/99991672', async () => {
    const { db, secretStore } = await createTestSecretStore();
    try {
      await secretStore.setSecret('feishu.appSecret', 'secret-v1');
      let tokenCalls = 0;
      let currentTime = Date.parse('2026-12-27T10:00:00Z');

      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        if (target.includes('/tenant_access_token/internal')) {
          tokenCalls += 1;
          const body = JSON.parse(String(init?.body)) as { app_secret: string };
          return new Response(
            JSON.stringify({
              code: 0,
              tenant_access_token: `tok-${tokenCalls}-${body.app_secret}`,
              expire: 7200
            }),
            { status: 200 }
          );
        }
        if (target.includes('/calendar/v4/calendars/')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                items: [
                  {
                    event_id: 'e1',
                    summary: '需求评审',
                    start_time: { timestamp: String(Math.floor(Date.parse('2026-12-27T02:00:00Z') / 1000)) },
                    status: 'confirmed'
                  },
                  {
                    event_id: 'e2',
                    summary: '已取消',
                    status: 'cancelled'
                  }
                ]
              }
            }),
            { status: 200 }
          );
        }
        if (target.includes('/task/v2/tasks')) {
          return new Response(
            JSON.stringify({ code: 99991672, msg: 'No permission for task' }),
            { status: 403 }
          );
        }
        if (target.includes('/drive/v1/files')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                files: [
                  {
                    token: 'doc-1',
                    name: '技术方案.docx',
                    type: 'docx',
                    modified_time: String(Math.floor(Date.parse('2026-12-27T05:00:00Z') / 1000)),
                    url: 'https://feishu.cn/docs/doc-1'
                  }
                ]
              }
            }),
            { status: 200 }
          );
        }
        return new Response('not found', { status: 404 });
      });

      const collector = new FeishuCollector(secretStore, {
        fetch: fetchMock as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }],
        now: () => currentTime
      });

      const config: FeishuCollectorConfig = {
        enabled: true,
        baseUrl: 'https://open.feishu.cn',
        authMode: 'app_credentials',
        appId: 'cli_test',
        appSecretRef: 'feishu.appSecret',
        userTokenRef: 'feishu.userToken',
        collectCalendar: true,
        collectTasks: true,
        collectDocs: true,
        calendarId: 'primary',
        pushDailyDigest: false
      };

      const first = await collector.collect(dateRange('2026-12-27'), config, new AbortController().signal);
      expect(first.status).toBe('partial');
      expect(first.items).toHaveLength(2);
      expect(first.items.map((i) => i.title)).toEqual(['需求评审', '技术方案.docx']);
      expect(first.warnings).toHaveLength(1);
      expect(first.warnings[0]).toContain('权限不足');
      expect(tokenCalls).toBe(1);

      // Cached token reused.
      currentTime += 60_000;
      await collector.collect(dateRange('2026-12-27'), config, new AbortController().signal);
      expect(tokenCalls).toBe(1);

      // Rotating appSecret invalidates cache immediately.
      await secretStore.setSecret('feishu.appSecret', 'secret-v2');
      await collector.collect(dateRange('2026-12-27'), config, new AbortController().signal);
      expect(tokenCalls).toBe(2);
    } finally {
      await db.close();
    }
  });

  it('signs webhook payload with HMAC-SHA256 using timestamp\\nsecret as key and supports webhook_only mode', async () => {
    const { db, secretStore } = await createTestSecretStore();
    try {
      const secret = 'bot-signing-secret';
      await secretStore.setSecret('feishu.webhookSecret', secret);
      const fixedNowMs = Date.parse('2026-12-27T13:00:00Z');
      const expectedTs = String(Math.floor(fixedNowMs / 1000));
      const expectedSign = crypto
        .createHmac('sha256', `${expectedTs}\n${secret}`)
        .update('')
        .digest('base64');

      let capturedBody: Record<string, unknown> | null = null;
      const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ code: 0, msg: 'success' }), { status: 200 });
      });

      const collector = new FeishuCollector(secretStore, {
        fetch: fetchMock as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }],
        now: () => fixedNowMs
      });

      const config: FeishuCollectorConfig = {
        enabled: true,
        baseUrl: 'https://open.feishu.cn',
        authMode: 'webhook_only',
        appSecretRef: 'feishu.appSecret',
        userTokenRef: 'feishu.userToken',
        collectCalendar: false,
        collectTasks: false,
        collectDocs: false,
        webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-id',
        webhookSecretRef: 'feishu.webhookSecret',
        pushDailyDigest: true
      };

      const collectRes = await collector.collect(dateRange('2026-12-27'), config, new AbortController().signal);
      expect(collectRes.status).toBe('success');
      expect(collectRes.items).toHaveLength(0);

      const pushRes = await collector.pushDigest('2026-12-27 每日总结', '## 今日成果\n- 完成任务', config);
      expect(pushRes.ok).toBe(true);
      expect(capturedBody).not.toBeNull();
      expect(capturedBody!.timestamp).toBe(expectedTs);
      expect(capturedBody!.sign).toBe(expectedSign);
      expect(capturedBody!.msg_type).toBe('interactive');

      // SSRF blocked webhook fails cleanly without throwing.
      const blockedRes = await collector.pushDigest('title', 'body', {
        ...config,
        webhookUrl: 'https://127.0.0.1/hook'
      });
      expect(blockedRes.ok).toBe(false);

      // testConnection on webhook_only validates SSRF rules.
      const blockedTest = await collector.testConnection({
        ...config,
        webhookUrl: 'https://127.0.0.1/hook'
      });
      expect(blockedTest.ok).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('treats 99991663 as auth error (clears tokenCache), keeps updated_at when completed_at is "0", paginates up to 5 pages, and probes user_token', async () => {
    const { db, secretStore } = await createTestSecretStore();
    try {
      await secretStore.setSecret('feishu.appSecret', 'sec-1');
      await secretStore.setSecret('feishu.userToken', 'user-tok-1');

      let tokenCalls = 0;
      let taskAuthFailuresRemaining = 1;
      let calendarPages = 0;
      const updatedIso = '2026-12-27T04:00:00.000Z';
      const updatedMs = String(Date.parse(updatedIso));

      const fetchMock = vi.fn(async (url: string | URL | Request) => {
        const target = String(url);
        if (target.includes('/tenant_access_token/internal')) {
          tokenCalls += 1;
          return new Response(
            JSON.stringify({ code: 0, tenant_access_token: `tok-${tokenCalls}`, expire: 7200 }),
            { status: 200 }
          );
        }
        if (target.includes('/task/v2/tasks')) {
          if (taskAuthFailuresRemaining > 0) {
            taskAuthFailuresRemaining -= 1;
            return new Response(
              JSON.stringify({ code: 99991663, msg: 'Invalid access token' }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                items: [
                  {
                    guid: 't1',
                    summary: '未完成任务',
                    completed_at: '0',
                    updated_at: updatedMs
                  }
                ],
                has_more: false
              }
            }),
            { status: 200 }
          );
        }
        if (target.includes('/calendar/v4/calendars/')) {
          calendarPages += 1;
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                items: [
                  {
                    event_id: `ev-${calendarPages}`,
                    summary: `日程-${calendarPages}`,
                    start_time: { timestamp: String(Math.floor(Date.parse('2026-12-27T02:00:00Z') / 1000)) }
                  }
                ],
                has_more: true,
                page_token: `next-${calendarPages}`
              }
            }),
            { status: 200 }
          );
        }
        if (target.includes('/authen/v1/user_info')) {
          return new Response(JSON.stringify({ code: 0, data: { name: 'Tester' } }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      });

      const collector = new FeishuCollector(secretStore, {
        fetch: fetchMock as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }]
      });

      const baseConfig: FeishuCollectorConfig = {
        enabled: true,
        baseUrl: 'https://open.feishu.cn',
        authMode: 'app_credentials',
        appId: 'cli_test',
        appSecretRef: 'feishu.appSecret',
        userTokenRef: 'feishu.userToken',
        collectCalendar: false,
        collectTasks: true,
        collectDocs: false,
        calendarId: 'primary',
        pushDailyDigest: false
      };

      // First collect hits 99991663 -> throws auth error and clears cache.
      await expect(
        collector.collect(dateRange('2026-12-27'), baseConfig, new AbortController().signal)
      ).rejects.toThrowError(/鉴权失败/);
      expect(tokenCalls).toBe(1);

      // Second collect must request a brand new tenant_access_token and preserve updated_at despite completed_at: "0".
      const taskRes = await collector.collect(dateRange('2026-12-27'), baseConfig, new AbortController().signal);
      expect(tokenCalls).toBe(2);
      expect(taskRes.items).toHaveLength(1);
      expect(taskRes.items[0].timestamp).toBe(updatedIso);
      expect(taskRes.items[0].tags).toEqual(['open']);

      // Calendar pagination stops at MAX_FEISHU_PAGES (5).
      const calRes = await collector.collect(
        dateRange('2026-12-27'),
        { ...baseConfig, collectCalendar: true, collectTasks: false },
        new AbortController().signal
      );
      expect(calendarPages).toBe(5);
      expect(calRes.items).toHaveLength(5);

      // user_token testConnection probes /open-apis/authen/v1/user_info.
      const userTest = await collector.testConnection({
        ...baseConfig,
        authMode: 'user_token'
      });
      expect(userTest.ok).toBe(true);
      expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/authen/v1/user_info'))).toBe(true);
    } finally {
      await db.close();
    }
  });
});
