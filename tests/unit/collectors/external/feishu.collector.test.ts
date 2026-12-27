import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_FEISHU_CONFIG } from '@shared/constants/defaults';
import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { FeishuCollectorConfig } from '@shared/types';
import { FeishuCollector, IcsCollector } from '@main/collectors/external';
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

describe('Feishu without an app', () => {
  const config: FeishuCollectorConfig = {
    ...DEFAULT_FEISHU_CONFIG, authMode: 'no_app', enabled: true,
    caldavEnabled: true, caldavUsername: 'tester'
  };
  const range = { targetDate: '2026-06-01', startIso: '2026-06-01T00:00:00Z', endIso: '2026-06-01T23:59:59.999Z' };
  const signal = new AbortController().signal;
  const getSecret = vi.fn(async () => 'device-value');
  function create(fetch: typeof globalThis.fetch) {
    return new FeishuCollector({ getSecret } as unknown as SecretStore, {
      fetch, dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }]
    });
  }
  const xml = (content: string) => new Response(
    `<D:multistatus xmlns:D="DAV:" xmlns:x="urn:ietf:params:xml:ns:caldav">
      <D:response>${content}</D:response></D:multistatus>`, { status: 207 });
  const principal = (href: string) =>
    xml(`<D:current-user-principal><D:href>${href}</D:href></D:current-user-principal>`);
  function discovery() {
    return vi.fn<typeof fetch>()
      .mockResolvedValueOnce(principal('/user/'))
      .mockResolvedValueOnce(xml('<x:calendar-home-set><D:href>home/</D:href></x:calendar-home-set>'))
      .mockResolvedValueOnce(xml('<D:href>work/</D:href><D:resourcetype><D:collection/><x:calendar/></D:resourcetype>'));
  }

  it('discovers calendars, authenticates each request and filters both XML encodings', async () => {
    const probe = discovery();
    expect(await create(probe).testConnection(config)).toMatchObject({
      ok: true, message: 'CalDAV 连接成功（发现 1 个日历）'
    });
    expect(probe).toHaveBeenCalledTimes(3);
    const event = (title: string, day: string) =>
      `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:${day}-${title}\nDTSTART:${day}T090000Z\nSUMMARY:${title}\nEND:VEVENT\nEND:VCALENDAR`;
    const fetchMock = discovery().mockResolvedValueOnce(xml(
      `<x:calendar-data><![CDATA[${event('A & B', '20260601')}]]></x:calendar-data>
       <x:calendar-data>${event('&lt;&amp;&gt;&apos;&quot;', '20260601')}</x:calendar-data>
       <x:calendar-data>${event('tomorrow', '20260602')}</x:calendar-data>`));
    const res = await create(fetchMock).collect(range, config, signal);
    expect(res.warnings).toEqual([]);
    expect(res.items.map(item => item.title)).toEqual(['A & B', '<&>\'"']);
    expect(res.items.every(i => i.source === 'feishu' && i.category === 'meeting')).toBe(true);
    expect(getSecret).toHaveBeenCalledWith('feishu.caldavPassword');
    expect(fetchMock.mock.calls.map(([url, init]) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Basic ' + Buffer.from('tester:device-value').toString('base64'));
      expect(init?.redirect).toBe('manual');
      return [new URL(String(url)).pathname, init?.method, headers.get('depth')];
    })).toEqual([['/', 'PROPFIND', '0'], ['/user/', 'PROPFIND', '0'],
      ['/user/home/', 'PROPFIND', '1'], ['/user/home/work/', 'REPORT', '1']]);
    expect(fetchMock.mock.calls[3][1]?.body).toContain('start="20260531T000000Z" end="20260603T000000Z"');
  });

  const prop = (value: string, status = 200) =>
    '<propstat><prop>' + value + '</prop><status>HTTP/1.1 ' + status + '</status></propstat>';
  function multipleCalendars() {
    const property = (name: string, path: string) =>
      '<' + name + '><href>' + path + '</href></' + name + '>';
    const lookup = (name: string, path: string) => xml(
      prop(property(name, '/bad/'), 404) + prop(property(name, ' ')) + prop(property(name, path)));
    const listing = Array.from({ length: 6 }, (_, n) =>
      '<response><href>private-' + n + '</href>' +
      prop('<resourcetype><abc:calendar xmlns:abc="urn:cal"/></resourcetype>', n ? 200 : 404) + '</response>');
    return vi.fn<typeof fetch>()
      .mockResolvedValueOnce(lookup('current-user-principal', '/user/'))
      .mockResolvedValueOnce(lookup('calendar-home-set', 'home/'))
      .mockResolvedValueOnce(new Response('<multistatus>' + listing.join('') + '</multistatus>', { status: 207 }));
  }

  it('uses only successful properties and continues after isolated REPORT failures', async () => {
    const data = (title: string) => '<calendar-data>BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:1\n' +
      'DTSTART:20260601T080000Z\nSUMMARY:' + title + '\nEND:VEVENT\nEND:VCALENDAR</calendar-data>';
    const mock = multipleCalendars()
      .mockResolvedValueOnce(new Response('private', { status: 403 }))
      .mockResolvedValueOnce(new Response('private', { status: 500 }))
      .mockResolvedValueOnce(new Response('private', { status: 404 }))
      .mockResolvedValueOnce(xml('<broken>private'))
      .mockResolvedValueOnce(xml(prop(data('skip'), 404) + prop(data(
        '<![CDATA[<!DOCTYPE html> &amp;]]> &#65;&#x42;&#x1F600; &lt;!DOCTYPE html&gt;'))));
    const result = await create(mock).collect(range, config, signal);
    expect(mock.mock.calls.slice(3).map(([url]) => new URL(String(url)).pathname))
      .toEqual([1, 2, 3, 4, 5].map(n => '/user/home/private-' + n));
    expect(result.warnings).toHaveLength(4);
    expect(result.warnings.join()).toMatch(/403.*500.*404.*格式无效/);
    expect(result.warnings.join()).not.toMatch(/private|device-value/);
    expect(result.items.map(item => item.title)).toEqual(['<!DOCTYPE html> &amp; AB😀 <!DOCTYPE html>']);
  });

  it.each(['<!DOCTYPE multistatus>', '<!ENTITY name "private">'])('rejects prolog %s', async declaration => {
    const body = await principal('/user/').text();
    const mock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response('<?xml version="1.0"?><!-- comment -->' + declaration + body, { status: 207 }));
    expect((await create(mock).testConnection(config)).message).toContain('格式无效');
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('rejects excessive XML nesting without recursion', async () => {
    const mock = vi.fn<typeof fetch>().mockResolvedValueOnce(xml('<a>'.repeat(50000) + '</a>'.repeat(50000)));
    expect((await create(mock).testConnection(config)).message).toContain('格式无效');
  });

  it('stops all REPORTs on 401 or cancellation', async () => {
    const denied = multipleCalendars().mockResolvedValueOnce(new Response('private', { status: 401 }));
    expect((await create(denied).collect(range, config, signal)).warnings.join()).toContain('401');
    expect(denied).toHaveBeenCalledTimes(4);
    const aborted = multipleCalendars().mockRejectedValueOnce(new DOMException('private', 'AbortError'));
    await expect(create(aborted).collect(range, config, signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(aborted).toHaveBeenCalledTimes(4);
  });

  it.each(['webhook_only', 'app_credentials', 'user_token'] as const)('only pushes to primary in %s', async authMode => {
    const mock = vi.fn<typeof fetch>(async () => Response.json({ code: 0 }));
    const webhookUrl = 'https://open.feishu.cn/primary';
    const result = await create(mock).pushDigest('title', 'digest', {
      ...config, authMode, webhookUrl, extraWebhookUrls: [webhookUrl + '/extra']
    });
    expect(result.ok).toBe(true);
    expect(mock.mock.calls.map(([url]) => String(url))).toEqual([webhookUrl]);
  });

  it('only upgrades a leading webcal:// regardless of case', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('BEGIN:VCALENDAR\nEND:VCALENDAR'));
    const collector = new IcsCollector({ fetch, dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }] });
    const check = (url: string) => collector.testConnection({
      enabled: true, timeoutMs: 5000, feeds: [{ id: '1', name: 'work', enabled: true, url }]
    });
    expect((await check('WEBcal://calendar.example/webcal://x')).ok).toBe(true);
    expect((await check('webcal:calendar.example/invalid')).ok).toBe(false);
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual(['https://calendar.example/webcal://x']);
  });

  it('shares a scan budget across roots and stops with one warning', async () => {
    let count = 0;
    const open = vi.spyOn(fs, 'opendir').mockImplementation(async () => {
      let remaining = 3000;
      return {
        read: async () => {
          if (!remaining--) return null;
          count++;
          return { name: 'node_modules' };
        },
        close: async () => {}
      } as unknown as import('node:fs').Dir;
    });
    try {
      const local = { ...config, caldavEnabled: false, localExportDirs: [os.tmpdir(), process.cwd(), os.tmpdir()] };
      const res = await create(vi.fn()).collect(range, local, signal);
      expect(open).toHaveBeenCalledTimes(2);
      expect(count).toBe(5000);
      expect(res.warnings).toEqual([expect.stringContaining('5000')]);
    } finally {
      open.mockRestore();
    }
  });

  it('limits discovery to ten distinct calendar collections', async () => {
    const listing = Array.from({ length: 12 }, (_, i) =>
      `<D:href>/cal/${i}</D:href><D:resourcetype><x:calendar/></D:resourcetype>`
    ).join('</D:response><D:response>');
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(principal('/user/'))
      .mockResolvedValueOnce(xml('<x:calendar-home-set><D:href>/home/</D:href></x:calendar-home-set>'))
      .mockResolvedValueOnce(xml(listing));
    expect((await create(fetchMock).testConnection(config)).message).toContain('发现 10 个日历');
  });

  it.each([
    () => new Response('device-value', { status: 401 }),
    () => principal('//other.example/device-value'),
    () => principal('https://device-value@caldav.feishu.cn/'),
    () => new Response('<!DOCTYPE a [<!ENTITY e SYSTEM "file:///device-value">]><a/>', { status: 207 }),
    () => new Response('', { status: 302, headers: { Location: '/device-value' } }),
    () => { throw new Error('device-value'); }
  ])('rejects unsafe responses without exposing secrets %#', async (response) => {
    let status: number | undefined;
    const fetchMock = vi.fn(async () => {
      const res = response();
      status = res.status;
      return res;
    });
    const res = await create(fetchMock).testConnection(config);
    expect(res.ok).toBe(false);
    expect(res.message).not.toContain('device-value');
    if (status === 401) expect(res.message).toMatch(/用户名.*专用密码/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('limits local exports by depth, size, date, links and daily count', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'feishu-'));
    try {
      const nested = path.join(dir, '1/2/3');
      await fs.mkdir(path.join(nested, '4'), { recursive: true });
      const local = { ...config, caldavEnabled: false, localExportDirs: [dir, path.relative(process.cwd(), dir)] };
      for (const ignored of ['.git', 'node_modules']) {
        await fs.mkdir(path.join(dir, ignored));
        await fs.writeFile(path.join(dir, ignored, '2026-06-01.md'), 'ignored');
      }
      const collector = create(vi.fn());
      expect((await collector.testConnection(local)).ok).toBe(true);
      await fs.writeFile(path.join(nested, '2026-06-01 token=private.md'), 'secret=hidden');
      await fs.writeFile(path.join(nested, '4/2026-06-01.txt'), 'too deep');
      const file = path.join(dir, 'meeting.txt');
      await fs.writeFile(file, 'minutes');
      const now = new Date(range.startIso);
      await fs.utimes(file, now, now);
      await fs.symlink(file, path.join(dir, '2026-06-01-link.txt'));
      await fs.symlink(nested, path.join(dir, 'alias'));
      for (const invalid of [file, path.join(dir, 'alias'), path.join(dir, 'missing')]) {
        expect((await collector.testConnection({ ...local, localExportDirs: [invalid] })).ok).toBe(false);
      }
      await fs.writeFile(path.join(dir, '2026-06-01-big.md'), Buffer.alloc(5 * 1024 * 1024 + 1));
      await fs.writeFile(path.join(dir, 'old.md'), 'old');
      await fs.utimes(path.join(dir, 'old.md'), 1, 1);
      const res = await collector.collect(range, local, signal);
      expect(res.items).toHaveLength(2);
      expect(res.items.every(i => i.category === 'doc' && i.source === 'feishu')).toBe(true);
      expect(JSON.stringify(res)).not.toMatch(/hidden|private/);
      await Promise.all(Array.from({ length: 101 }, (_, i) => fs.writeFile(path.join(dir, '2026-06-01-' + i + '.md'), 'doc')));
      expect((await collector.collect(range, local, signal)).items).toHaveLength(100);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it.each([0, 42])('deduplicates groups, signs only the primary and keeps sending after code %i', async code => {
    const webhookUrl = 'https://open.feishu.cn/hook/private';
    const local = { ...config, caldavEnabled: false, webhookUrl,
      extraWebhookUrls: [' ', webhookUrl, webhookUrl + '2', webhookUrl + '3'] };
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ code: 0 }))
      .mockResolvedValueOnce(Response.json({ code, msg: webhookUrl }));
    const collector = create(fetchMock);
    expect((await collector.testConnection(local)).ok).toBe(true);
    expect((await collector.testConnection({ ...local, extraWebhookUrls: ['https://localhost/'] })).ok).toBe(false);
    expect((await collector.testConnection({ ...config, caldavEnabled: false })).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    const res = await collector.pushDigest('title', 'digest', local);
    expect(res.ok).toBe(code === 0);
    expect(res.message).toContain(code ? '2/3' : '3/3');
    expect(res.message).not.toContain('private');
    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies.map(b => Boolean(b.sign))).toEqual([true, false, false]);
    expect(bodies.every(b => b.msg_type === 'interactive')).toBe(true);
  });
});
