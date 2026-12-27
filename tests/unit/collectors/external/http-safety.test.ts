import http from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@shared/types';
import {
  createPinnedLookup,
  isBlockedIp,
  pinnedNodeRequest,
  safeFetchText,
  type PinnedNodeResponse
} from '@main/collectors/external';

describe('http-safety hardening', () => {
  it('blocks NAT64, IPv4-translated, and deprecated site-local IPv6 ranges while allowing public IPs', () => {
    const blocked = [
      '64:ff9b::127.0.0.1',
      '64:ff9b::1.2.3.4',
      '64:ff9b:1::1',
      '::ffff:0:127.0.0.1',
      '::ffff:0:0:0',
      'fec0::1'
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }

    expect(isBlockedIp('93.184.216.34')).toBe(false);
    expect(isBlockedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });

  it('pins DNS resolution results in createPinnedLookup for both single and all:true callbacks', () => {
    const lookup = createPinnedLookup({ address: '93.184.216.34', family: 4 });

    let singleResult: [NodeJS.ErrnoException | null, string, number] | undefined;
    lookup('example.com', {}, (err, address, family) => {
      singleResult = [err, address as string, family as number];
    });
    expect(singleResult).toEqual([null, '93.184.216.34', 4]);

    let allResult: [NodeJS.ErrnoException | null, Array<{ address: string; family: number }>] | undefined;
    lookup('example.com', { all: true }, (err, addresses) => {
      allResult = [err, addresses as Array<{ address: string; family: number }>];
    });
    expect(allResult).toEqual([null, [{ address: '93.184.216.34', family: 4 }]]);
  });

  it('connects to pinned IP via node:http while preserving original Host header', async () => {
    let seenHost = '';
    const server = http.createServer((req, res) => {
      seenHost = req.headers.host ?? '';
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('pinned-ok');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Unexpected server address');
      }
      const res = await pinnedNodeRequest(
        {
          url: new URL(`http://pinned.invalid:${address.port}/hello?x=1`),
          pinnedAddress: { address: '127.0.0.1', family: 4 }
        },
        {
          method: 'GET',
          maxBytes: 1024,
          signal: AbortSignal.timeout(5_000)
        }
      );

      expect(res.ok).toBe(true);
      expect(res.text).toBe('pinned-ok');
      expect(seenHost).toBe(`pinned.invalid:${address.port}`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('prevents DNS rebinding TOCTOU by performing one lookup and pinning the validated IP', async () => {
    const dnsLookup = vi
      .fn()
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }])
      .mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);

    const nodeRequestImpl = vi.fn<typeof pinnedNodeRequest>(async (): Promise<PinnedNodeResponse> => ({
      status: 200,
      ok: true,
      headers: new Headers({ 'content-type': 'text/plain' }),
      text: 'ok'
    }));

    const res = await safeFetchText('https://rebind.example.com/data', {
      dnsLookup,
      nodeRequestImpl
    });

    expect(res.text).toBe('ok');
    expect(dnsLookup).toHaveBeenCalledTimes(1);
    expect(nodeRequestImpl).toHaveBeenCalledTimes(1);
    expect(nodeRequestImpl.mock.calls[0][0].pinnedAddress).toEqual({
      address: '93.184.216.34',
      family: 4
    });
  });

  it('blocks cross-origin 307/308 redirects with body or unsafe methods, cancels response body, and honors maxRedirects: 0', async () => {
    const cancelSpy = vi.fn(async () => undefined);
    const makeRedirectResponse = (status: number, location: string) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('redirecting'));
        },
        cancel: cancelSpy
      });
      return new Response(body, {
        status,
        headers: { location }
      });
    };

    const dnsLookup = async () => [{ address: '93.184.216.34', family: 4 }];

    await expect(
      safeFetchText('https://origin-a.example/submit', {
        method: 'POST',
        body: JSON.stringify({ secret: 'payload' }),
        dnsLookup,
        fetchImpl: vi.fn(async () =>
          makeRedirectResponse(307, 'https://origin-b.example/capture')
        ) as unknown as typeof fetch
      })
    ).rejects.toMatchObject({ code: ERROR_CODES.SSRF_BLOCKED });

    await expect(
      safeFetchText('https://origin-a.example/submit', {
        method: 'POST',
        body: JSON.stringify({ secret: 'payload' }),
        dnsLookup,
        fetchImpl: vi.fn(async () =>
          makeRedirectResponse(308, 'https://origin-b.example/capture')
        ) as unknown as typeof fetch
      })
    ).rejects.toMatchObject({ code: ERROR_CODES.SSRF_BLOCKED });

    await expect(
      safeFetchText('https://origin-a.example/resource', {
        method: 'DELETE',
        dnsLookup,
        fetchImpl: vi.fn(async () =>
          makeRedirectResponse(307, 'https://origin-b.example/resource')
        ) as unknown as typeof fetch
      })
    ).rejects.toMatchObject({ code: ERROR_CODES.SSRF_BLOCKED });

    await expect(
      safeFetchText('https://origin-a.example/api', {
        method: 'GET',
        maxRedirects: 0,
        dnsLookup,
        fetchImpl: vi.fn(async () =>
          makeRedirectResponse(302, 'https://origin-a.example/next')
        ) as unknown as typeof fetch
      })
    ).rejects.toMatchObject({ code: ERROR_CODES.SSRF_BLOCKED });

    expect(cancelSpy).toHaveBeenCalledTimes(4);
  });
});
