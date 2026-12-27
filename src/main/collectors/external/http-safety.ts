import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { AppError, ERROR_CODES, formatSafeError } from '@shared/types';

export type FetchLike = typeof fetch;

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

export interface ResolvedRemoteTarget {
  url: URL;
  pinnedAddress?: PinnedAddress;
}

export const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({ address: entry.address, family: entry.family }));
};

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

function expandIpv6(ip: string): number[] | null {
  let normalized = ip.toLowerCase();
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) {
    normalized = normalized.slice(0, zoneIdx);
  }

  // Handle dotted IPv4 tail like ::ffff:127.0.0.1
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon === -1) return null;
    const ipv4Tail = normalized.slice(lastColon + 1);
    const octets = ipv4Tail.split('.').map((n) => Number(n));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(parseInt(token, 16));
    }
    return out;
  };

  const left = parseGroups(halves[0]);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseGroups(halves[1]);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '');
  const version = net.isIP(ip);
  if (version === 4) {
    return isBlockedIpv4(ip);
  }
  if (version === 6) {
    const groups = expandIpv6(ip);
    if (!groups) return true;
    // First 5 groups zero (::... prefix)
    const fiveZeroPrefix =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0;
    // :: (unspecified) or ::1 (loopback)
    if (fiveZeroPrefix && groups[5] === 0 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
      return true;
    }
    // IPv4-mapped IPv6 ::ffff:a.b.c.d (also hex form ::ffff:7f00:0001)
    if (fiveZeroPrefix && groups[5] === 0xffff) {
      const hi = groups[6];
      const lo = groups[7];
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isBlockedIpv4(v4);
    }
    // IPv4-translated / SIIT ::ffff:0:0:0/96
    if (
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0xffff &&
      groups[5] === 0
    ) {
      return true;
    }
    // Also handle IPv4-compatible IPv6 ::a.b.c.d
    if (fiveZeroPrefix && groups[5] === 0 && (groups[6] !== 0 || groups[7] > 1)) {
      const hi = groups[6];
      const lo = groups[7];
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      if (isBlockedIpv4(v4)) return true;
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if (
      groups[0] === 0x0064 &&
      groups[1] === 0xff9b &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0
    ) {
      return true;
    }
    // NAT64 local-use prefix 64:ff9b:1::/48
    if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001) {
      return true;
    }
    // fc00::/7 (unique local)
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local)
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (deprecated site-local)
    if ((groups[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (multicast)
    if ((groups[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.+$/, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.localhost')) return true;
  if (lower.endsWith('.local') || lower.endsWith('.internal')) return true;
  if (lower === 'metadata.google.internal' || lower === 'metadata.goog') return true;
  return false;
}

export interface ValidateRemoteUrlOptions {
  allowHttp?: boolean;
  allowPrivateNetwork?: boolean;
  dnsLookup?: DnsLookupFn;
}

export async function resolveAndValidateRemoteUrl(
  rawUrl: string,
  options: ValidateRemoteUrlOptions = {}
): Promise<ResolvedRemoteTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError(ERROR_CODES.SSRF_BLOCKED, '无效的 URL 地址');
  }

  const allowHttp = options.allowHttp ?? true;
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new AppError(
      ERROR_CODES.SSRF_BLOCKED,
      `不支持的 URL 协议：${parsed.protocol}`
    );
  }

  if (parsed.username || parsed.password) {
    throw new AppError(ERROR_CODES.SSRF_BLOCKED, '禁止在 URL 中嵌入用户名或密码');
  }

  if (options.allowPrivateNetwork) {
    return { url: parsed };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostname(hostname)) {
    throw new AppError(ERROR_CODES.SSRF_BLOCKED, `已拦截本地或内网主机地址：${hostname}`);
  }

  const ipFamily = net.isIP(hostname);
  if (ipFamily === 4 || ipFamily === 6) {
    if (isBlockedIp(hostname)) {
      throw new AppError(ERROR_CODES.SSRF_BLOCKED, `已拦截内网或保留 IP 地址：${hostname}`);
    }
    return {
      url: parsed,
      pinnedAddress: { address: hostname, family: ipFamily }
    };
  }

  const lookup = options.dnsLookup ?? defaultDnsLookup;
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(hostname);
  } catch (error) {
    throw new AppError(
      ERROR_CODES.SSRF_BLOCKED,
      `域名解析失败：${hostname} (${formatSafeError(error)})`
    );
  }

  if (!addresses.length) {
    throw new AppError(ERROR_CODES.SSRF_BLOCKED, `域名未解析到有效地址：${hostname}`);
  }

  let firstPinned: PinnedAddress | undefined;
  for (const record of addresses) {
    const family = net.isIP(record.address);
    if (family !== 4 && family !== 6) {
      throw new AppError(
        ERROR_CODES.SSRF_BLOCKED,
        `域名 ${hostname} 解析到无效 IP 地址，已拦截`
      );
    }
    if (isBlockedIp(record.address)) {
      throw new AppError(
        ERROR_CODES.SSRF_BLOCKED,
        `域名 ${hostname} 解析到受限内网地址，已拦截`
      );
    }
    if (!firstPinned) {
      firstPinned = { address: record.address, family };
    }
  }

  return {
    url: parsed,
    pinnedAddress: firstPinned
  };
}

export async function validateRemoteUrl(
  rawUrl: string,
  options: ValidateRemoteUrlOptions = {}
): Promise<URL> {
  const resolved = await resolveAndValidateRemoteUrl(rawUrl, options);
  return resolved.url;
}

export function createPinnedLookup(pinned: PinnedAddress): NonNullable<http.RequestOptions['lookup']> {
  return (_hostname, options, callback) => {
    const wantsAll = typeof options === 'object' && options !== null && Boolean(options.all);
    if (wantsAll) {
      (
        callback as (
          err: NodeJS.ErrnoException | null,
          addresses: dns.LookupAddress[]
        ) => void
      )(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    (
      callback as (
        err: NodeJS.ErrnoException | null,
        address: string,
        family: number
      ) => void
    )(null, pinned.address, pinned.family);
  };
}

export function combineSignals(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
}

export function isRedirectFetchError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (current instanceof Error) {
      if (/redirect/i.test(current.message)) {
        return true;
      }
      current = (current as { cause?: unknown }).cause;
    } else if (typeof current === 'string') {
      return /redirect/i.test(current);
    } else {
      break;
    }
  }
  return false;
}

function toNodeHeaders(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  new Headers(headers).forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function toWebHeaders(rawHeaders: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

function normalizeRequestBody(body: RequestInit['body']): Buffer | undefined {
  if (body === undefined || body === null) {
    return undefined;
  }
  if (typeof body === 'string') {
    return Buffer.from(body, 'utf8');
  }
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof ArrayBuffer) {
    return Buffer.from(body);
  }
  if (body instanceof URLSearchParams) {
    return Buffer.from(body.toString(), 'utf8');
  }
  throw new AppError(ERROR_CODES.INVALID_INPUT, '不支持的请求体类型');
}

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

export interface PinnedNodeRequestParams {
  method: string;
  headers?: HeadersInit;
  body?: RequestInit['body'];
  maxBytes: number;
  signal: AbortSignal;
}

export interface PinnedNodeResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  text: string;
}

export function pinnedNodeRequest(
  target: ResolvedRemoteTarget,
  params: PinnedNodeRequestParams
): Promise<PinnedNodeResponse> {
  return new Promise((resolve, reject) => {
    if (params.signal.aborted) {
      reject(
        params.signal.reason instanceof Error
          ? params.signal.reason
          : new Error('请求已取消')
      );
      return;
    }

    let settled = false;
    let bodyBuffer: Buffer | undefined;
    try {
      bodyBuffer = normalizeRequestBody(params.body);
    } catch (error) {
      reject(error);
      return;
    }

    const hostname = target.url.hostname.replace(/^\[|\]$/g, '');
    const isHttps = target.url.protocol === 'https:';
    const port = target.url.port ? Number(target.url.port) : isHttps ? 443 : 80;
    const reqPath = `${target.url.pathname || '/'}${target.url.search}`;

    const reqHeaders = toNodeHeaders(params.headers);
    reqHeaders.host = target.url.host;
    if (!reqHeaders['accept-encoding']) {
      reqHeaders['accept-encoding'] = 'identity';
    }
    if (bodyBuffer !== undefined && !reqHeaders['content-length']) {
      reqHeaders['content-length'] = String(bodyBuffer.byteLength);
    }

    const requestOptions: https.RequestOptions & { autoSelectFamily?: boolean } = {
      protocol: target.url.protocol,
      hostname,
      port,
      path: reqPath,
      method: params.method,
      headers: reqHeaders,
      agent: false,
      autoSelectFamily: false
    };

    if (target.pinnedAddress) {
      requestOptions.lookup = createPinnedLookup(target.pinnedAddress);
      requestOptions.family = target.pinnedAddress.family;
    }

    if (isHttps) {
      requestOptions.rejectUnauthorized = true;
      if (net.isIP(hostname) === 0) {
        requestOptions.servername = hostname;
      }
    }

    let activeReq: http.ClientRequest | undefined;
    let activeRes: http.IncomingMessage | undefined;
    let decompressor: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | undefined;

    const cleanup = () => {
      params.signal.removeEventListener('abort', onAbort);
    };

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const succeed = (value: PinnedNodeResponse) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const onAbort = () => {
      const reason =
        params.signal.reason instanceof Error
          ? params.signal.reason
          : new Error('请求已取消');
      decompressor?.destroy(reason);
      activeRes?.destroy(reason);
      activeReq?.destroy(reason);
      fail(reason);
    };

    params.signal.addEventListener('abort', onAbort, { once: true });

    const transport = isHttps ? https : http;
    const req = transport.request(requestOptions, (res) => {
      activeRes = res;
      const status = res.statusCode ?? 0;
      const headers = toWebHeaders(res.headers);

      if (REDIRECT_STATUS_CODES.has(status)) {
        res.resume();
        succeed({ status, ok: false, headers, text: '' });
        return;
      }

      const contentLengthHeader = headers.get('content-length');
      if (contentLengthHeader) {
        const contentLength = Number(contentLengthHeader);
        if (Number.isFinite(contentLength) && contentLength > params.maxBytes) {
          res.destroy();
          fail(
            new AppError(
              ERROR_CODES.RESPONSE_TOO_LARGE,
              `响应体超过大小限制（${contentLength} > ${params.maxBytes} 字节）`
            )
          );
          return;
        }
      }

      const encoding = (headers.get('content-encoding') ?? '').trim().toLowerCase();
      let rawBytes = 0;
      let outputBytes = 0;
      const chunks: Buffer[] = [];

      const failTooLarge = () => {
        const err = new AppError(
          ERROR_CODES.RESPONSE_TOO_LARGE,
          `响应体超过大小限制（最大 ${params.maxBytes} 字节）`
        );
        decompressor?.destroy();
        res.destroy();
        fail(err);
      };

      const onDecodedChunk = (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        outputBytes += buf.byteLength;
        if (outputBytes > params.maxBytes) {
          failTooLarge();
          return;
        }
        chunks.push(buf);
      };

      if (encoding === 'gzip' || encoding === 'x-gzip') {
        decompressor = zlib.createGunzip();
      } else if (encoding === 'deflate') {
        decompressor = zlib.createInflate();
      } else if (encoding === 'br') {
        decompressor = zlib.createBrotliDecompress();
      }

      res.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        rawBytes += buf.byteLength;
        if (rawBytes > params.maxBytes) {
          failTooLarge();
          return;
        }
        if (!decompressor) {
          onDecodedChunk(buf);
        }
      });

      res.on('error', (error) => {
        decompressor?.destroy();
        fail(error);
      });

      if (decompressor) {
        decompressor.on('data', onDecodedChunk);
        decompressor.on('error', (error) => {
          res.destroy();
          fail(error);
        });
        decompressor.on('end', () => {
          if (settled) return;
          succeed({
            status,
            ok: status >= 200 && status < 300,
            headers,
            text: Buffer.concat(chunks).toString('utf8')
          });
        });
        res.pipe(decompressor);
      } else {
        res.on('end', () => {
          if (settled) return;
          succeed({
            status,
            ok: status >= 200 && status < 300,
            headers,
            text: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    });

    activeReq = req;
    req.on('error', (error) => {
      fail(error);
    });

    if (bodyBuffer !== undefined) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

export async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number
): Promise<string> {
  const contentLengthHeader = response.headers?.get?.('content-length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // Ignore cancellation errors.
      }
      throw new AppError(
        ERROR_CODES.RESPONSE_TOO_LARGE,
        `响应体超过大小限制（${contentLength} > ${maxBytes} 字节）`
      );
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancellation errors.
          }
          throw new AppError(
            ERROR_CODES.RESPONSE_TOO_LARGE,
            `响应体超过大小限制（最大 ${maxBytes} 字节）`
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder('utf-8').decode(combined);
  }

  const text = await response.text();
  const byteLength = Buffer.byteLength(text, 'utf8');
  if (byteLength > maxBytes) {
    throw new AppError(
      ERROR_CODES.RESPONSE_TOO_LARGE,
      `响应体超过大小限制（${byteLength} > ${maxBytes} 字节）`
    );
  }
  return text;
}

export interface SafeFetchOptions extends Omit<RequestInit, 'redirect' | 'signal'> {
  fetchImpl?: FetchLike;
  nodeRequestImpl?: typeof pinnedNodeRequest;
  dnsLookup?: DnsLookupFn;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  allowHttp?: boolean;
  allowPrivateNetwork?: boolean;
  signal?: AbortSignal;
}

export interface SafeFetchTextResponse {
  status: number;
  ok: boolean;
  url: string;
  headers: Headers;
  text: string;
}

export async function safeFetchText(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchTextResponse> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 3;
  const allowHttp = options.allowHttp ?? true;
  const allowPrivateNetwork = options.allowPrivateNetwork ?? false;

  const {
    fetchImpl,
    nodeRequestImpl,
    dnsLookup,
    timeoutMs: _timeoutMs,
    maxBytes: _maxBytes,
    maxRedirects: _maxRedirects,
    allowHttp: _allowHttp,
    allowPrivateNetwork: _allowPrivateNetwork,
    signal: externalSignal,
    ...requestInit
  } = options;

  let currentTarget = await resolveAndValidateRemoteUrl(rawUrl, {
    allowHttp,
    allowPrivateNetwork,
    dnsLookup
  });
  const signal = combineSignals(timeoutMs, externalSignal);

  let method = (requestInit.method ?? 'GET').toUpperCase();
  let body = requestInit.body;
  let headers = requestInit.headers;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const currentUrl = currentTarget.url.toString();
    let status: number;
    let ok: boolean;
    let responseHeaders: Headers;
    let fetchResponse: Response | undefined;
    let nodeText: string | undefined;

    try {
      if (fetchImpl) {
        fetchResponse = await fetchImpl(currentUrl, {
          ...requestInit,
          method,
          body,
          headers,
          redirect: 'manual',
          signal
        });
        status = fetchResponse.status;
        ok = fetchResponse.ok;
        responseHeaders = fetchResponse.headers;
      } else {
        const runner = nodeRequestImpl ?? pinnedNodeRequest;
        const nodeRes = await runner(currentTarget, {
          method,
          headers,
          body,
          maxBytes,
          signal
        });
        status = nodeRes.status;
        ok = nodeRes.ok;
        responseHeaders = nodeRes.headers;
        nodeText = nodeRes.text;
      }
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new DOMException('请求已取消', 'AbortError');
      }
      throw new Error(formatSafeError(error));
    }

    if (REDIRECT_STATUS_CODES.has(status)) {
      if (fetchResponse) {
        try {
          await fetchResponse.body?.cancel();
        } catch {
          // Ignore cancellation errors.
        }
      }
      if (hop >= maxRedirects) {
        throw new AppError(ERROR_CODES.SSRF_BLOCKED, `重定向次数超过上限（${maxRedirects}）`);
      }
      const location = responseHeaders?.get?.('location');
      if (!location) {
        throw new Error(`HTTP ${status} 重定向缺少 Location 头`);
      }
      const nextUrlObj = new URL(location, currentTarget.url);
      const nextTarget = await resolveAndValidateRemoteUrl(nextUrlObj.toString(), {
        allowHttp,
        allowPrivateNetwork,
        dnsLookup
      });

      const isCrossOrigin = nextTarget.url.origin !== currentTarget.url.origin;
      if (
        isCrossOrigin &&
        (status === 307 || status === 308) &&
        ((body !== undefined && body !== null) || (method !== 'GET' && method !== 'HEAD'))
      ) {
        throw new AppError(
          ERROR_CODES.SSRF_BLOCKED,
          `已拦截跨源 ${status} 重定向（禁止跨源转发 ${method} 请求体）`
        );
      }

      const nextHeaders = new Headers(headers);
      // Downgrade method and drop body headers on 303 or 301/302 POST redirect.
      if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
        nextHeaders.delete('content-length');
        nextHeaders.delete('content-type');
      }
      if (isCrossOrigin) {
        nextHeaders.delete('authorization');
        nextHeaders.delete('x-api-key');
        nextHeaders.delete('x-goog-api-key');
        nextHeaders.delete('cookie');
        nextHeaders.delete('proxy-authorization');
      }
      headers = nextHeaders;
      currentTarget = nextTarget;
      continue;
    }

    const text = fetchResponse
      ? await readResponseTextWithLimit(fetchResponse, maxBytes)
      : (nodeText ?? '');
    return {
      status,
      ok,
      url: currentUrl,
      headers: responseHeaders,
      text
    };
  }

  throw new AppError(ERROR_CODES.SSRF_BLOCKED, `重定向次数超过上限（${maxRedirects}）`);
}

export async function safeFetchJson<T = unknown>(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<{ status: number; ok: boolean; url: string; headers: Headers; data: T | null; rawText: string }> {
  const res = await safeFetchText(rawUrl, options);
  let data: T | null = null;
  if (res.text.trim().length > 0) {
    try {
      data = JSON.parse(res.text) as T;
    } catch {
      data = null;
    }
  }
  return {
    status: res.status,
    ok: res.ok,
    url: res.url,
    headers: res.headers,
    data,
    rawText: res.text
  };
}
