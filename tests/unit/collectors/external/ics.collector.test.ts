import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, type IcsCollectorConfig } from '@shared/types';
import {
  IcsCollector,
  expandEventsForRange,
  parseIcsEvents,
  validateRemoteUrl
} from '@main/collectors/external';
import { dateRange } from '@main/collectors/registry';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-pulse-ics-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('IcsCollector & RFC 5545 Parser', () => {
  it('unfolds lines, ignores VALARM fields, skips CANCELLED, and parses all-day/UTC/TZID events', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:ev-allday',
      'SUMMARY:年度峰会',
      'DTSTART;VALUE=DATE:20261227',
      'DTEND;VALUE=DATE:20261228',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-folded',
      'SUMMARY:架构评',
      ' 审会',
      'DESCRIPTION:讨论核心模块\\, 含换行\\n第二行',
      'DTSTART:20261227T020000Z',
      'DTEND:20261227T030000Z',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'SUMMARY:SHOULD_NOT_OVERWRITE',
      'DESCRIPTION:ALARM_DESC',
      'TRIGGER:-PT15M',
      'END:VALARM',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-tzid',
      'SUMMARY:台北同步会',
      'DTSTART;TZID=Asia/Taipei:20261227T140000',
      'DTEND;TZID=Asia/Taipei:20261227T150000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-cancelled',
      'SUMMARY:已取消会议',
      'STATUS:CANCELLED',
      'DTSTART:20261227T060000Z',
      'DTEND:20261227T070000Z',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');

    const events = parseIcsEvents(ics);
    expect(events).toHaveLength(3);

    const folded = events.find((e) => e.uid === 'ev-folded')!;
    expect(folded.summary).toBe('架构评审会');
    expect(folded.description).toBe('讨论核心模块, 含换行\n第二行');
    expect(folded.dtstart.epochMs).toBe(Date.parse('2026-12-27T02:00:00Z'));

    const tzid = events.find((e) => e.uid === 'ev-tzid')!;
    expect(tzid.dtstart.epochMs).toBe(Date.parse('2026-12-27T06:00:00Z'));

    expect(events.find((e) => e.uid === 'ev-cancelled')).toBeUndefined();
  });

  it('expands DAILY, WEEKLY;BYDAY, MONTHLY;BYMONTHDAY with UNTIL, COUNT, and EXDATE', () => {
    // 2026-12-27 is Sunday, 2026-12-28 is Monday, 2026-12-30 is Wednesday, 2027-01-01 is Friday
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:daily-1',
      'SUMMARY:每日站会',
      'DTSTART:20261225T013000Z',
      'DURATION:PT15M',
      'RRULE:FREQ=DAILY;COUNT=4',
      'EXDATE:20261226T013000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:weekly-mwf',
      'SUMMARY:周例会',
      'DTSTART:20261221T020000Z',
      'DTEND:20261221T030000Z',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261231T235959Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:monthly-27',
      'SUMMARY:月度复盘',
      'DTSTART:20261027T080000Z',
      'DTEND:20261027T090000Z',
      'RRULE:FREQ=MONTHLY;BYMONTHDAY=27',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\n');

    const events = parseIcsEvents(ics);

    const dec26 = expandEventsForRange(
      events,
      Date.parse('2026-12-26T00:00:00Z'),
      Date.parse('2026-12-26T23:59:59Z')
    );
    expect(dec26.map((e) => e.uid)).toEqual([]); // excluded by EXDATE

    const dec27 = expandEventsForRange(
      events,
      Date.parse('2026-12-27T00:00:00Z'),
      Date.parse('2026-12-27T23:59:59Z')
    );
    expect(dec27.map((e) => e.uid)).toEqual(['daily-1', 'monthly-27']);

    const dec28 = expandEventsForRange(
      events,
      Date.parse('2026-12-28T00:00:00Z'),
      Date.parse('2026-12-28T23:59:59Z')
    );
    // daily-1 COUNT=4 fires on Dec 25, 26 (excluded by EXDATE but counted), 27, 28.
    expect(dec28.map((e) => e.uid)).toEqual(['daily-1', 'weekly-mwf']);

    const dec30 = expandEventsForRange(
      events,
      Date.parse('2026-12-30T00:00:00Z'),
      Date.parse('2026-12-30T23:59:59Z')
    );
    expect(dec30.map((e) => e.uid)).toEqual(['weekly-mwf']);

    const jan01 = expandEventsForRange(
      events,
      Date.parse('2027-01-01T00:00:00Z'),
      Date.parse('2027-01-01T23:59:59Z')
    );
    expect(jan01).toEqual([]); // stopped by UNTIL
  });

  it('blocks SSRF targets (private IPs, IPv6 loopback, DNS private resolution, 302 redirect, oversized body, bad protocol)', async () => {
    await expect(validateRemoteUrl('http://127.0.0.1/cal.ics')).rejects.toMatchObject({
      code: ERROR_CODES.SSRF_BLOCKED
    });
    await expect(validateRemoteUrl('http://169.254.169.254/latest/meta-data')).rejects.toMatchObject({
      code: ERROR_CODES.SSRF_BLOCKED
    });
    await expect(validateRemoteUrl('http://[::1]/cal.ics')).rejects.toMatchObject({
      code: ERROR_CODES.SSRF_BLOCKED
    });
    await expect(validateRemoteUrl('http://[::ffff:127.0.0.1]/cal.ics')).rejects.toMatchObject({
      code: ERROR_CODES.SSRF_BLOCKED
    });
    await expect(validateRemoteUrl('ftp://example.com/cal.ics')).rejects.toMatchObject({
      code: ERROR_CODES.SSRF_BLOCKED
    });
    await expect(
      validateRemoteUrl('https://evil.example/cal.ics', {
        dnsLookup: async () => [{ address: '10.0.0.5', family: 4 }]
      })
    ).rejects.toMatchObject({ code: ERROR_CODES.SSRF_BLOCKED });

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target === 'https://cal.example.com/redirect.ics') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://192.168.1.10/secret.ics' }
        });
      }
      if (target === 'https://cal.example.com/huge.ics') {
        return new Response('x'.repeat(6 * 1024 * 1024), {
          status: 200,
          headers: { 'content-length': String(6 * 1024 * 1024) }
        });
      }
      return new Response('BEGIN:VCALENDAR\nEND:VCALENDAR', { status: 200 });
    });

    const collector = new IcsCollector({
      fetch: fetchMock as unknown as typeof fetch,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }]
    });

    const config: IcsCollectorConfig = {
      enabled: true,
      timeoutMs: 5000,
      feeds: [
        { id: 'f1', name: 'redirect-feed', url: 'https://cal.example.com/redirect.ics', enabled: true },
        { id: 'f2', name: 'huge-feed', url: 'https://cal.example.com/huge.ics', enabled: true }
      ]
    };
    const res = await collector.collect(dateRange('2026-12-27'), config, new AbortController().signal);
    expect(res.status).toBe('partial');
    expect(res.warnings).toHaveLength(2);
    expect(res.warnings[0]).toContain('拦截');
    expect(res.warnings[1]).toContain('超过大小限制');
  });

  it('supports local file:// .ics feeds and rejects non-.ics files', async () => {
    const dir = makeTempDir();
    const icsPath = path.join(dir, 'team.ics');
    const txtPath = path.join(dir, 'notes.txt');
    fs.writeFileSync(
      icsPath,
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:local-ev',
        'SUMMARY:本地日历事件',
        'DTSTART:20261227T040000Z',
        'DTEND:20261227T050000Z',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(txtPath, 'not an ics file', 'utf8');

    const collector = new IcsCollector();
    const config: IcsCollectorConfig = {
      enabled: true,
      timeoutMs: 5000,
      feeds: [
        { id: 'local', name: '本地日历', url: pathToFileURL(icsPath).toString(), enabled: true },
        { id: 'bad', name: '非法文件', url: pathToFileURL(txtPath).toString(), enabled: true }
      ]
    };

    const res = await collector.collect(dateRange('2026-12-27'), config, new AbortController().signal);
    expect(res.status).toBe('partial');
    expect(res.items).toHaveLength(1);
    expect(res.items[0].title).toBe('本地日历事件');
    expect(res.warnings[0]).toContain('.ics');

    // Symlink named .ics pointing to a non-.ics target must be rejected after realpath resolution.
    const secretTxt = path.join(dir, 'secret.txt');
    const symlinkIcs = path.join(dir, 'evil.ics');
    fs.writeFileSync(secretTxt, 'BEGIN:VCALENDAR\nEND:VCALENDAR', 'utf8');
    fs.symlinkSync(secretTxt, symlinkIcs);

    const symlinkRes = await collector.collect(
      dateRange('2026-12-27'),
      {
        enabled: true,
        timeoutMs: 5000,
        feeds: [{ id: 'sym', name: '软链绕过', url: pathToFileURL(symlinkIcs).toString(), enabled: true }]
      },
      new AbortController().signal
    );
    expect(symlinkRes.status).toBe('partial');
    expect(symlinkRes.items).toHaveLength(0);
    expect(symlinkRes.warnings[0]).toContain('.ics');
  });
});

it('upgrades webcal to HTTPS and retains private address protection', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => new Response('BEGIN:VCALENDAR\nEND:VCALENDAR'));
  const collector = new IcsCollector({ fetch: fetchMock, dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }] });
  const test = (url: string) => collector.testConnection({
    enabled: true, timeoutMs: 5000, feeds: [{ id: '1', name: 'work', enabled: true, url }]
  });
  expect((await test('webcal://calendar.example/feed.ics')).ok).toBe(true);
  expect(String(fetchMock.mock.calls[0][0])).toBe('https://calendar.example/feed.ics');
  expect((await test('webcal://127.0.0.1/feed.ics')).ok).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
