import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_WECOM_CONFIG } from '@shared/constants/defaults';
import {
  resolveWeComWebhookUrl,
  truncateUtf8Bytes,
  WeComCollector
} from '@main/collectors/external';
import { dateRange } from '@main/collectors/registry';
import { sanitizeSensitiveText } from '@shared/types';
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

describe('WeComCollector & UTF-8 byte truncation', () => {
  it('truncates ASCII, CJK (3-byte), and Emoji (4-byte surrogate pairs) safely within exact UTF-8 byte limits', () => {
    const ascii = 'a'.repeat(5000);
    const tAscii = truncateUtf8Bytes(ascii, 2048);
    expect(Buffer.byteLength(tAscii, 'utf8')).toBeLessThanOrEqual(2048);

    const cjk = '测'.repeat(2000); // 6000 bytes
    const tCjk = truncateUtf8Bytes(cjk, 4096);
    expect(Buffer.byteLength(tCjk, 'utf8')).toBeLessThanOrEqual(4096);
    expect(tCjk).not.toContain('\uFFFD');

    const emoji = '🚀🎉🔥'.repeat(800);
    const tEmoji = truncateUtf8Bytes(emoji, 2048);
    expect(Buffer.byteLength(tEmoji, 'utf8')).toBeLessThanOrEqual(2048);
    // Ensure round-trip UTF-8 encoding does not produce replacement chars or lone surrogates.
    expect(Buffer.from(tEmoji, 'utf8').toString('utf8')).toBe(tEmoji);
    expect(tEmoji).not.toContain('\uFFFD');
    expect(tEmoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);

    expect(truncateUtf8Bytes('abcdef', 3, '...')).toBe('abc');
  });

  it('resolves full HTTPS webhook URL and bare key while rejecting HTTP, userinfo, and missing key', () => {
    expect(resolveWeComWebhookUrl('abcd1234-ef56-7890')).toBe(
      'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcd1234-ef56-7890'
    );
    expect(
      resolveWeComWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=full-key-123')
    ).toBe('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=full-key-123');
    expect(() => resolveWeComWebhookUrl('http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc')).toThrow();
    expect(() => resolveWeComWebhookUrl('https://user:pass@qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc')).toThrow();
    expect(() => resolveWeComWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send')).toThrow();

    expect(
      sanitizeSensitiveText('failed POST https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=super-secret-wecom-key&debug=1')
    ).toBe('failed POST https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=[REDACTED]&debug=1');
  });

  it('blocks SSRF private IPs and 302 redirects (maxRedirects=0), redacts key= in errors, and distinguishes errcode=0 vs non-zero', async () => {
    const { db, secretStore } = await createTestSecretStore();
    try {
      await secretStore.setSecret('wecom.webhookUrl', 'my-secret-bot-key-999');

      // 1. Success errcode === 0 (markdown)
      let capturedBody: { msgtype: string; markdown?: { content: string }; text?: { content: string } } | null = null;
      const okFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200 });
      });
      const okCollector = new WeComCollector(secretStore, {
        fetch: okFetch as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }]
      });
      const okRes = await okCollector.pushDigest('2026-12-27 每日总结', '中文内容'.repeat(2000), {
        ...DEFAULT_WECOM_CONFIG,
        enabled: true,
        webhookPushEnabled: true,
        pushFormat: 'markdown'
      });
      expect(okRes.ok).toBe(true);
      expect(capturedBody!.msgtype).toBe('markdown');
      expect(Buffer.byteLength(capturedBody!.markdown!.content, 'utf8')).toBeLessThanOrEqual(4096);

      // 2. Non-zero errcode -> ok: false
      const errCodeCollector = new WeComCollector(secretStore, {
        fetch: vi.fn(async () => new Response(JSON.stringify({ errcode: 93000, errmsg: 'invalid webhook url ?key=my-secret-bot-key-999' }), { status: 200 })) as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }]
      });
      const errRes = await errCodeCollector.pushDigest('title', 'body', {
        ...DEFAULT_WECOM_CONFIG,
        enabled: true,
        webhookPushEnabled: true,
        pushFormat: 'text'
      });
      expect(errRes.ok).toBe(false);
      expect(errRes.message).toContain('93000');
      expect(errRes.message).not.toContain('my-secret-bot-key-999');

      // 3. HTTP 302 redirect rejected by maxRedirects: 0
      const redirectCollector = new WeComCollector(secretStore, {
        fetch: vi.fn(async () => new Response('', { status: 302, headers: { location: 'https://evil.example/steal' } })) as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }]
      });
      const redirRes = await redirectCollector.pushDigest('title', 'body', {
        ...DEFAULT_WECOM_CONFIG,
        enabled: true,
        webhookPushEnabled: true
      });
      expect(redirRes.ok).toBe(false);
      expect(redirRes.message).toContain('重定向');

      // 4. SSRF private IP blocked
      const ssrfCollector = new WeComCollector(secretStore, {
        fetch: okFetch as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }]
      });
      const ssrfRes = await ssrfCollector.pushDigest('title', 'body', {
        ...DEFAULT_WECOM_CONFIG,
        enabled: true,
        webhookPushEnabled: true
      });
      expect(ssrfRes.ok).toBe(false);
      expect(ssrfRes.message).toContain('内网');

      // 5. push_only collect returns success with empty items; feedEnabled parses items cleanly.
      const pushOnly = await okCollector.collect(
        dateRange('2026-12-27'),
        { ...DEFAULT_WECOM_CONFIG, enabled: true, feedEnabled: false },
        new AbortController().signal
      );
      expect(pushOnly.status).toBe('success');
      expect(pushOnly.stats.mode).toBe('push_only');
      expect(pushOnly.items).toEqual([]);

      await secretStore.setSecret('wecom.feedAuth', 'feed-tok-abc');
      const feedFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        expect(headers.get('authorization')).toBe('Bearer feed-tok-abc');
        return new Response(
          JSON.stringify({
            todos: [
              { id: 't1', title: '企业微信待办', type: 'task', date: '2026-12-27' },
              { id: 't2', title: '非当日日程', type: 'meeting', date: '2026-12-20' }
            ]
          }),
          { status: 200 }
        );
      });
      const feedCollector = new WeComCollector(secretStore, {
        fetch: feedFetch as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }]
      });
      const feedRes = await feedCollector.collect(
        dateRange('2026-12-27'),
        {
          ...DEFAULT_WECOM_CONFIG,
          enabled: true,
          feedEnabled: true,
          feedWebhookUrl: 'https://example.com/wecom/feed'
        },
        new AbortController().signal
      );
      expect(feedRes.status).toBe('success');
      expect(feedRes.items).toHaveLength(1);
      expect(feedRes.items[0].title).toBe('企业微信待办');

      const testDisabled = await okCollector.testConnection({
        ...DEFAULT_WECOM_CONFIG,
        enabled: true,
        webhookPushEnabled: false,
        feedEnabled: false
      });
      expect(testDisabled.ok).toBe(false);
    } finally {
      await db.close();
    }
  });
});
