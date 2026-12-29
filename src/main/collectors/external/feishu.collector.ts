import { isSecureLink } from '@shared/types';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseIcsEvents, expandEventsForRange } from './ics.collector';
import crypto from 'node:crypto';
import {
  formatSafeError,
  sanitizeSensitiveText,
  type CollectDateRange,
  type CollectedItem,
  type CollectorPlugin,
  type CollectorResult,
  type CollectorTestResult,
  type ExternalPushResult,
  type FeishuCollectorConfig
} from '@shared/types';
import type { SecretStore } from '../../storage';
import { result } from '../registry';
import { safeFetchText, safeFetchJson, validateRemoteUrl, type DnsLookupFn, type FetchLike } from './http-safety';

const FEISHU_PERMISSION_CODES = new Set([99991672]);
const FEISHU_AUTH_ERROR_CODES = new Set([99991661, 99991663, 99991664, 99991668, 99991671]);
const MAX_FEISHU_PAGES = 5;
const MAX_FEISHU_RESPONSE_BYTES = 5 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const TOKEN_REFRESH_MARGIN_MS = 120_000;
const MAX_DIGEST_CHARS = 8_000;

class FeishuAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FeishuAuthError';
  }
}

export interface FeishuCollectorDeps {
  fetch?: FetchLike;
  dnsLookup?: DnsLookupFn;
  now?: () => number;
}

interface CachedTenantToken {
  token: string;
  expiresAtMs: number;
}

interface FeishuApiEnvelope<T> {
  code?: number;
  msg?: string;
  data?: T;
  tenant_access_token?: string;
  expire?: number;
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = (baseUrl || 'https://open.feishu.cn').trim().replace(/\/+$/, '');
  return trimmed || 'https://open.feishu.cn';
}

function toEpochMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e11 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return n > 1e11 ? n : n * 1000;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (raw && typeof raw === 'object' && 'timestamp' in raw) {
    return toEpochMs((raw as { timestamp?: unknown }).timestamp);
  }
  return null;
}

function isAuthError(status: number, code?: number): boolean {
  return status === 401 || (typeof code === 'number' && FEISHU_AUTH_ERROR_CODES.has(code));
}

function isPermissionError(status: number, code?: number): boolean {
  return !isAuthError(status, code) && (status === 403 || (typeof code === 'number' && FEISHU_PERMISSION_CODES.has(code)));
}

function positiveMs(ms: number | null): number | null {
  return ms !== null && ms > 0 ? ms : null;
}

function isInRange(epochMs: number | null, startMs: number, endMs: number): boolean {
  return epochMs !== null && epochMs >= startMs && epochMs <= endMs;
}

function computeFeishuSignature(timestampSec: string, secret: string): string {
  // Feishu custom bot webhook uses `${timestamp}\n${secret}` as HMAC-SHA256 key with empty body.
  const stringToSign = `${timestampSec}\n${secret}`;
  return crypto.createHmac('sha256', stringToSign).update('').digest('base64');
}

function webhookTargets(config: FeishuCollectorConfig): string[] {
  return [...new Set([config.webhookUrl ?? '', ...(config.authMode === 'no_app' ? config.extraWebhookUrls ?? [] : [])]
    .map(url => url.trim()).filter(Boolean))];
}

class DavError extends Error {}

function davErrorMessage(error: unknown): string {
  // Transport and XML errors may include request URLs, credentials or response bodies.
  return error instanceof DavError ? formatSafeError(error) : 'CalDAV 请求失败，请检查服务器和网络';
}

class DavAuthError extends DavError {}

function invalidXml(): never {
  throw new DavError('CalDAV 响应格式无效');
}

const xmlEntities = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['apos', "'"], ['quot', '"']
]);

function decodeXml(text: string): string {
  return text.replace(/&(?:(amp|lt|gt|apos|quot|#\d+|#x[\da-fA-F]+);)?/g, (_, key?: string) => {
    if (!key) invalidXml();
    if (key[0] !== '#') return xmlEntities.get(key)!;
    const code = Number(key.slice(1).replace(/^x/i, '0x'));
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ||
        (code < 32 && ![9, 10, 13].includes(code))) invalidXml();
    return String.fromCodePoint(code);
  });
}

interface DavProperties {
  principal?: string;
  home?: string;
  calendar?: boolean;
  data: string[];
  status?: string;
}

interface DavResponse extends DavProperties {
  href?: string;
}

function successful(props: DavProperties) {
  return props.status === undefined || /^HTTP\/[\d.]+\s+200(?:\s|$)/i.test(props.status);
}

// Scan once, retaining only DAV fields. A propstat's status can follow its properties.
function parseDavXml(xml: string): DavResponse[] {
  const responses: DavResponse[] = [];
  const stack: { tag: string; name: string; text: string[] }[] = [];
  let response: DavResponse | undefined;
  let propstat: DavProperties | undefined;
  let rootSeen = false;
  let pos = 0;
  const tagName = /<\/?([^\s<>/!?="']+)/y;
  const attribute = /\s+[^\s<>/="']+\s*=\s*(?:"[^"<]*"|'[^'<]*')/y;
  const tagEnd = /\s*(\/?)>/y;

  function close(tag: string) {
    const node = stack.pop();
    if (!node || node.tag !== tag) invalidXml();
    const parent = stack.at(-1)?.name;
    const text = node.text.join('').trim();
    if (!response) return;
    const props = propstat ?? response;
    switch (node.name) {
      case 'href':
        if (parent === 'current-user-principal') props.principal ||= text;
        if (parent === 'calendar-home-set') props.home ||= text;
        if (parent === 'response') response.href ||= text;
        break;
      case 'calendar':
        if (parent === 'resourcetype') props.calendar = true;
        break;
      case 'calendar-data':
        if (text) props.data.push(text);
        break;
      case 'status':
        if (parent === 'propstat' || parent === 'response') props.status = text;
        break;
      case 'propstat':
        if (!propstat) invalidXml();
        if (propstat.status && successful(propstat)) {
          response.principal ||= propstat.principal;
          response.home ||= propstat.home;
          response.calendar ||= propstat.calendar;
          for (const data of propstat.data) response.data.push(data);
        }
        propstat = undefined;
        break;
      case 'response':
        if (successful(response)) responses.push(response);
        response = undefined;
    }
  }

  function delimited(start: string, end: string) {
    const from = pos + start.length;
    const until = xml.indexOf(end, from);
    if (until < 0) invalidXml();
    pos = until + end.length;
    return xml.slice(from, until);
  }

  while (pos < xml.length) {
    const current = stack.at(-1);
    if (xml[pos] !== '<') {
      const next = xml.indexOf('<', pos);
      const text = xml.slice(pos, next < 0 ? xml.length : next);
      if (!current && text.trim()) invalidXml();
      current?.text.push(decodeXml(text));
      pos += text.length;
      continue;
    }
    if (xml.startsWith('<!--', pos)) { delimited('<!--', '-->'); continue; }
    if (xml.startsWith('<?', pos)) { delimited('<?', '?>'); continue; }
    if (current && xml.startsWith('<![CDATA[', pos)) {
      current.text.push(delimited('<![CDATA[', ']]>'));
      continue;
    }
    // Never process declarations in the prolog. HTML in event descriptions is inert.
    if (xml.startsWith('<!', pos)) {
      if (current?.name !== 'calendar-data') invalidXml();
      current.text.push('<!' + delimited('<!', '>') + '>');
      continue;
    }
    const closing = xml[pos + 1] === '/';
    tagName.lastIndex = pos;
    const tag = tagName.exec(xml)?.[1];
    if (!tag) invalidXml();
    pos = tagName.lastIndex;
    if (!closing) {
      attribute.lastIndex = pos;
      while (attribute.test(xml)) pos = attribute.lastIndex;
    }
    tagEnd.lastIndex = pos;
    const end = tagEnd.exec(xml);
    if (!end || (closing && end[1])) invalidXml();
    pos = tagEnd.lastIndex;
    if (closing) { close(tag); continue; }

    const name = tag.slice(tag.lastIndexOf(':') + 1);
    if (stack.length >= 64) invalidXml();
    if (!current) {
      if (rootSeen || name !== 'multistatus') invalidXml();
      rootSeen = true;
    } else if (name === 'response') {
      if (stack.length !== 1) invalidXml();
      response = { data: [] };
    } else if (name === 'propstat') {
      if (current.name !== 'response') invalidXml();
      propstat = { data: [] };
    }
    stack.push({ name, tag, text: [] });
    if (end[1]) close(tag);
  }
  if (!rootSeen || stack.length) invalidXml();
  return responses;
}

function davUrl(raw: string | null | undefined, base?: URL): URL {
  if (!raw?.trim()) throw new DavError('CalDAV 缺少资源地址');
  const url = new URL(raw.trim(), base);
  if (url.protocol !== 'https:' || url.username || url.password || (base && url.origin !== base.origin)) {
    throw new DavError('已拒绝跨域或不安全的 CalDAV 地址');
  }
  return url;
}

function escapeXmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const DAV_NAMESPACES = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"';

function davTime(epoch: number) {
  return new Date(epoch).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

async function collectExports(dirs: string[], range: CollectDateRange, signal: AbortSignal,
  warnings: string[]): Promise<CollectedItem[]> {
  const docs: CollectedItem[] = [];
  const seen = new Set<string>();
  const ignored = new Set(['.git', '.svn', '.hg', 'node_modules', '.cache', 'dist', 'build', 'out', 'coverage']);
  const scanLimit = 5000;
  let scanned = 0;
  const start = Date.parse(range.startIso);
  const end = Date.parse(range.endIso);
  async function* entries(dir: string) {
    const handle = await fs.opendir(dir);
    try {
      while (scanned < scanLimit && docs.length < 100) {
        signal.throwIfAborted();
        const entry = await handle.read();
        if (!entry) return;
        scanned++;
        yield entry.name;
      }
    } finally {
      await handle.close();
    }
  }

  async function visit(dir: string, depth: number) {
    signal.throwIfAborted();
    if (!(await fs.lstat(dir)).isDirectory()) return;
    for await (const name of entries(dir)) {
      signal.throwIfAborted();
      const file = path.resolve(dir, name);
      if (ignored.has(name) || seen.has(file)) continue;
      try {
        const stat = await fs.lstat(file);
        if (stat.isDirectory() && depth < 3 && scanned < scanLimit) {
          await visit(file, depth + 1);
          continue;
        }
        if (!stat.isFile() || !/\.(md|txt)$/i.test(name) || stat.size > MAX_FEISHU_RESPONSE_BYTES) continue;
        const modified = isInRange(stat.mtimeMs, start, end);
        if (!modified && !name.includes(range.targetDate)) continue;
        const text = (await fs.readFile(file, { encoding: 'utf8', signal })).trim();
        seen.add(file);
        docs.push({
          id: 'feishu-doc-' + crypto.createHash('sha256').update(file).digest('hex'),
          source: 'feishu', category: 'doc',
          title: sanitizeSensitiveText(path.parse(name).name),
          summary: sanitizeSensitiveText(text.slice(0, 2048)).slice(0, 500),
          timestamp: modified ? stat.mtime.toISOString() : range.startIso
        });
      } catch {
        signal.throwIfAborted();
        if (!warnings.includes('部分飞书导出文件读取失败')) warnings.push('部分飞书导出文件读取失败');
      }
    }
  }
  for (const dir of dirs) {
    if (docs.length >= 100 || scanned >= scanLimit) break;
    try {
      await visit(dir, 0);
    } catch {
      signal.throwIfAborted();
      warnings.push('飞书导出目录读取失败');
    }
  }
  if (scanned >= scanLimit) warnings.push('飞书导出目录已扫描 5000 项，本次已停止扫描，可选择更小的目录。');
  return docs;
}

export class FeishuCollector implements CollectorPlugin<FeishuCollectorConfig> {
  readonly id = 'feishu' as const;
  readonly displayName = '飞书（Feishu / Lark）';
  readonly description = '采集飞书日历、任务与近期云文档，并支持群机器人日报卡片推送';
  readonly category = 'external' as const;

  private readonly secretStore: SecretStore;
  private readonly fetchImpl?: FetchLike;
  private readonly dnsLookup?: DnsLookupFn;
  private readonly now: () => number;
  private readonly tokenCache = new Map<string, CachedTenantToken>();

  constructor(secretStore: SecretStore, deps: FeishuCollectorDeps = {}) {
    this.secretStore = secretStore;
    this.fetchImpl = deps.fetch;
    this.dnsLookup = deps.dnsLookup;
    this.now = deps.now ?? (() => Date.now());
  }

  isEnabled(config: FeishuCollectorConfig): boolean {
    return Boolean(config?.enabled);
  }

  private async resolveAccessToken(
    config: FeishuCollectorConfig,
    signal?: AbortSignal
  ): Promise<string> {
    if (config.authMode === 'user_token') {
      const ref = config.userTokenRef || 'feishu.userToken';
      const token = await this.secretStore.getSecret(ref);
      if (!token) {
        throw new Error(`未配置飞书用户 Token（secretRef: ${ref}）`);
      }
      return token;
    }

    if (config.authMode === 'app_credentials') {
      const appId = config.appId?.trim();
      if (!appId) {
        throw new Error('未配置飞书 App ID');
      }
      const ref = config.appSecretRef || 'feishu.appSecret';
      const appSecret = await this.secretStore.getSecret(ref);
      if (!appSecret) {
        throw new Error(`未配置飞书 App Secret（secretRef: ${ref}）`);
      }

      const baseUrl = normalizeBaseUrl(config.baseUrl);
      const secretHash = crypto.createHash('sha256').update(appSecret, 'utf8').digest('hex');
      const cacheKey = `${baseUrl}|${appId}|${secretHash}`;
      const cached = this.tokenCache.get(cacheKey);
      const currentMs = this.now();
      if (cached && cached.expiresAtMs > currentMs) {
        return cached.token;
      }

      const res = await safeFetchJson<FeishuApiEnvelope<unknown>>(
        `${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
          fetchImpl: this.fetchImpl,
          dnsLookup: this.dnsLookup,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          maxBytes: MAX_FEISHU_RESPONSE_BYTES,
          maxRedirects: 0,
          allowHttp: false,
          signal
        }
      );

      if (!res.ok || !res.data || (res.data.code !== undefined && res.data.code !== 0)) {
        const msg = sanitizeSensitiveText(res.data?.msg || `HTTP ${res.status}`);
        throw new Error(`获取飞书 tenant_access_token 失败：${msg}`);
      }

      const token = res.data.tenant_access_token;
      if (!token) {
        throw new Error('飞书返回缺少 tenant_access_token');
      }

      const expireSec = typeof res.data.expire === 'number' ? res.data.expire : 7200;
      const ttlMs = Math.max(0, expireSec * 1000 - TOKEN_REFRESH_MARGIN_MS);
      this.tokenCache.set(cacheKey, {
        token,
        expiresAtMs: currentMs + ttlMs
      });
      return token;
    }

    throw new Error('当前飞书认证模式为 webhook_only，不支持拉取采集');
  }

  private async collectCalendar(
    baseUrl: string,
    token: string,
    calendarId: string,
    range: CollectDateRange,
    signal: AbortSignal
  ): Promise<{ items: CollectedItem[]; warning?: string }> {
    const startSec = Math.floor(Date.parse(range.startIso) / 1000);
    const endSec = Math.floor(Date.parse(range.endIso) / 1000);
    const items: CollectedItem[] = [];
    const seenTokens = new Set<string>();
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_FEISHU_PAGES; page++) {
      const tokenQuery = pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : '';
      const url = `${baseUrl}/open-apis/calendar/v4/calendars/${encodeURIComponent(calendarId)}/events?start_time=${startSec}&end_time=${endSec}&page_size=50${tokenQuery}`;

      const res = await safeFetchJson<
        FeishuApiEnvelope<{
          items?: Array<{
            event_id?: string;
            summary?: string;
            description?: string;
            status?: string;
            app_link?: string;
            start_time?: unknown;
            end_time?: unknown;
            location?: { name?: string };
          }>;
          has_more?: boolean;
          page_token?: string;
        }>
      >(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        fetchImpl: this.fetchImpl,
        dnsLookup: this.dnsLookup,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxBytes: MAX_FEISHU_RESPONSE_BYTES,
        maxRedirects: 0,
        allowHttp: false,
        signal
      });

      if (isAuthError(res.status, res.data?.code)) {
        this.tokenCache.clear();
        throw new FeishuAuthError(
          `飞书鉴权失败（code=${res.data?.code ?? res.status}）：${sanitizeSensitiveText(res.data?.msg || `HTTP ${res.status}`)}`
        );
      }
      if (isPermissionError(res.status, res.data?.code)) {
        return { items, warning: `飞书日历权限不足（code=${res.data?.code ?? res.status}），已跳过日历采集` };
      }
      if (!res.ok || (res.data?.code !== undefined && res.data.code !== 0)) {
        return {
          items,
          warning: `飞书日历采集失败：${sanitizeSensitiveText(res.data?.msg || `HTTP ${res.status}`)}`
        };
      }

      for (const ev of res.data?.data?.items ?? []) {
        if (!ev || ev.status === 'cancelled') continue;
        const startMs = toEpochMs(ev.start_time);
        const summaryParts: string[] = [];
        if (ev.description) summaryParts.push(sanitizeSensitiveText(ev.description));
        if (ev.location?.name) summaryParts.push(`地点: ${ev.location.name}`);
        items.push({
          id: `feishu-cal-${ev.event_id ?? items.length}`,
          source: 'feishu',
          category: 'meeting',
          title: ev.summary || '（无标题日程）',
          summary: summaryParts.join(' | ') || ev.summary || '飞书日程',
          timestamp: startMs ? new Date(startMs).toISOString() : range.startIso,
          projectOrContext: calendarId,
          rawRef: ev.app_link
        });
      }

      const nextToken = res.data?.data?.page_token;
      if (!res.data?.data?.has_more || !nextToken || seenTokens.has(nextToken)) {
        break;
      }
      seenTokens.add(nextToken);
      pageToken = nextToken;
    }

    return { items };
  }

  private async collectTasks(
    baseUrl: string,
    token: string,
    range: CollectDateRange,
    signal: AbortSignal
  ): Promise<{ items: CollectedItem[]; warning?: string }> {
    const startMs = Date.parse(range.startIso);
    const endMs = Date.parse(range.endIso);
    const items: CollectedItem[] = [];
    const seenTokens = new Set<string>();
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_FEISHU_PAGES; page++) {
      const tokenQuery = pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : '';
      const url = `${baseUrl}/open-apis/task/v2/tasks?page_size=50${tokenQuery}`;

      const res = await safeFetchJson<
        FeishuApiEnvelope<{
          items?: Array<{
            guid?: string;
            summary?: string;
            description?: string;
            url?: string;
            created_at?: unknown;
            updated_at?: unknown;
            completed_at?: unknown;
            due?: { timestamp?: unknown };
          }>;
          has_more?: boolean;
          page_token?: string;
        }>
      >(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        fetchImpl: this.fetchImpl,
        dnsLookup: this.dnsLookup,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxBytes: MAX_FEISHU_RESPONSE_BYTES,
        maxRedirects: 0,
        allowHttp: false,
        signal
      });

      if (isAuthError(res.status, res.data?.code)) {
        this.tokenCache.clear();
        throw new FeishuAuthError(
          `飞书鉴权失败（code=${res.data?.code ?? res.status}）：${sanitizeSensitiveText(res.data?.msg || `HTTP ${res.status}`)}`
        );
      }
      if (isPermissionError(res.status, res.data?.code)) {
        return { items, warning: `飞书任务权限不足（code=${res.data?.code ?? res.status}），已跳过任务采集` };
      }
      if (!res.ok || (res.data?.code !== undefined && res.data.code !== 0)) {
        return {
          items,
          warning: `飞书任务采集失败：${sanitizeSensitiveText(res.data?.msg || `HTTP ${res.status}`)}`
        };
      }

      for (const task of res.data?.data?.items ?? []) {
        if (!task) continue;
        const updatedMs = positiveMs(toEpochMs(task.updated_at));
        const completedMs = toEpochMs(task.completed_at);
        const completed = completedMs !== null && completedMs > 0;
        const validCompletedMs = completed ? completedMs : null;
        const dueMs = positiveMs(toEpochMs(task.due?.timestamp));
        const createdMs = positiveMs(toEpochMs(task.created_at));
        const hitsDay =
          isInRange(updatedMs, startMs, endMs) ||
          isInRange(validCompletedMs, startMs, endMs) ||
          isInRange(dueMs, startMs, endMs) ||
          isInRange(createdMs, startMs, endMs);
        if (!hitsDay) continue;

        const bestMs = validCompletedMs ?? updatedMs ?? dueMs ?? createdMs;
        items.push({
          id: `feishu-task-${task.guid ?? items.length}`,
          source: 'feishu',
          category: 'task',
          title: task.summary || '（无标题任务）',
          summary: sanitizeSensitiveText(task.description || task.summary || ''),
          timestamp: bestMs ? new Date(bestMs).toISOString() : undefined,
          metrics: { completed: completed ? 1 : 0 },
          tags: [completed ? 'completed' : 'open'],
          rawRef: task.url
        });
      }

      const nextToken = res.data?.data?.page_token;
      if (!res.data?.data?.has_more || !nextToken || seenTokens.has(nextToken)) {
        break;
      }
      seenTokens.add(nextToken);
      pageToken = nextToken;
    }

    return { items };
  }

  private async collectDocs(
    baseUrl: string,
    token: string,
    range: CollectDateRange,
    signal: AbortSignal
  ): Promise<{ items: CollectedItem[]; warning?: string }> {
    const startMs = Date.parse(range.startIso);
    const endMs = Date.parse(range.endIso);
    const items: CollectedItem[] = [];
    const seenTokens = new Set<string>();
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_FEISHU_PAGES; page++) {
      const tokenQuery = pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : '';
      const url = `${baseUrl}/open-apis/drive/v1/files?page_size=50&order_by=EditedTime&direction=DESC${tokenQuery}`;

      const res = await safeFetchJson<
        FeishuApiEnvelope<{
          files?: Array<{
            token?: string;
            name?: string;
            type?: string;
            url?: string;
            modified_time?: unknown;
          }>;
          has_more?: boolean;
          next_page_token?: string;
          page_token?: string;
        }>
      >(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        fetchImpl: this.fetchImpl,
        dnsLookup: this.dnsLookup,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxBytes: MAX_FEISHU_RESPONSE_BYTES,
        maxRedirects: 0,
        allowHttp: false,
        signal
      });

      if (isAuthError(res.status, res.data?.code)) {
        this.tokenCache.clear();
        throw new FeishuAuthError(
          `飞书鉴权失败（code=${res.data?.code ?? res.status}）：${sanitizeSensitiveText(res.data?.msg || `HTTP ${res.status}`)}`
        );
      }
      if (isPermissionError(res.status, res.data?.code)) {
        return { items, warning: `飞书云文档权限不足（code=${res.data?.code ?? res.status}），已跳过文档采集` };
      }
      if (!res.ok || (res.data?.code !== undefined && res.data.code !== 0)) {
        return {
          items,
          warning: `飞书云文档采集失败：${sanitizeSensitiveText(res.data?.msg || `HTTP ${res.status}`)}`
        };
      }

      let hitOlder = false;
      for (const file of res.data?.data?.files ?? []) {
        if (!file) continue;
        const modifiedMs = positiveMs(toEpochMs(file.modified_time));
        if (modifiedMs !== null && modifiedMs < startMs) {
          hitOlder = true;
          continue;
        }
        if (!isInRange(modifiedMs, startMs, endMs)) continue;
        items.push({
          id: `feishu-doc-${file.token ?? items.length}`,
          source: 'feishu',
          category: 'doc',
          title: file.name || '（无标题文档）',
          summary: `飞书${file.type || '文档'}：${file.name || ''}`,
          timestamp: modifiedMs ? new Date(modifiedMs).toISOString() : undefined,
          projectOrContext: file.type || 'doc',
          rawRef: file.url
        });
      }

      const nextToken = res.data?.data?.next_page_token || res.data?.data?.page_token;
      if (hitOlder || !res.data?.data?.has_more || !nextToken || seenTokens.has(nextToken)) {
        break;
      }
      seenTokens.add(nextToken);
      pageToken = nextToken;
    }

    return { items };
  }

  private async discoverCalendars(config: FeishuCollectorConfig, signal?: AbortSignal) {
    const server = davUrl(config.caldavServerUrl ?? 'https://caldav.feishu.cn');
    const username = config.caldavUsername?.trim();
    const password = await this.secretStore.getSecret(config.caldavPasswordRef || 'feishu.caldavPassword');
    if (!username || !password) throw new DavError('请配置 CalDAV 用户名和专用密码');
    const auth = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
    const request = async (url: URL, method: 'PROPFIND' | 'REPORT', depth: number, body: string) => {
      const res = await safeFetchText(url.href, {
        method, body, signal,
        headers: { Authorization: auth, Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' },
        fetchImpl: this.fetchImpl, dnsLookup: this.dnsLookup,
        allowHttp: false, maxRedirects: 0, timeoutMs: DEFAULT_TIMEOUT_MS, maxBytes: MAX_FEISHU_RESPONSE_BYTES
      });
      if (res.status === 401) throw new DavAuthError('CalDAV 认证失败（401），请检查用户名和专用密码');
      if (res.status !== 207) throw new DavError('CalDAV 请求失败 HTTP ' + res.status);
      return parseDavXml(res.text);
    };
    const find = (url: URL, property: string, depth = 0) =>
      request(url, 'PROPFIND', depth,
        `<d:propfind ${DAV_NAMESPACES}><d:prop><${property}/></d:prop></d:propfind>`);
    const findHref = async (url: URL, property: 'd:current-user-principal' | 'c:calendar-home-set') => {
      const field = property === 'd:current-user-principal' ? 'principal' : 'home';
      const responses = await find(url, property);
      return davUrl(responses.find(row => row[field])?.[field], url);
    };
    const principal = await findHref(server, 'd:current-user-principal');
    const home = await findHref(principal, 'c:calendar-home-set');
    const listing = await find(home, 'd:resourcetype', 1);
    const calendars = new Set<string>();
    for (const response of listing) {
      if (!response.calendar || !response.href) continue;
      calendars.add(davUrl(response.href, home).href);
      if (calendars.size >= 10) break;
    }
    return { calendars, request };
  }

  private async collectNoApp(range: CollectDateRange, config: FeishuCollectorConfig, signal: AbortSignal) {
    const items: CollectedItem[] = [];
    const warnings: string[] = [];
    if (config.caldavEnabled) {
      try {
        const { calendars, request } = await this.discoverCalendars(config, signal);
        const start = Date.parse(range.startIso);
        const end = Date.parse(range.endIso);
        const day = 86_400_000;
        const query = `<c:calendar-query ${DAV_NAMESPACES}>
          <d:prop><c:calendar-data/></d:prop>
          <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">
            <c:time-range start="${davTime(start - day)}" end="${davTime(end + day + 1)}"/>
          </c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
        for (const calendar of calendars) {
          signal.throwIfAborted();
          try {
            const calendarUrl = new URL(calendar);
            const report = await request(calendarUrl, 'REPORT', 1, query);
            const payloads = report.flatMap(row => row.data);
            const missingHrefs = [...new Set(
              report
                .filter(row => row.data.length === 0 && !!row.href)
                .map(row => davUrl(row.href, calendarUrl).pathname)
                .filter(p => p !== calendarUrl.pathname)
            )];
            // Feishu CalDAV returns event hrefs with 404 for inline calendar-data on calendar-query;
            // follow RFC 4791 two-step fetch with calendar-multiget.
            for (let i = 0; i < missingHrefs.length; i += 50) {
              signal.throwIfAborted();
              const batch = missingHrefs.slice(i, i + 50);
              const multiget = `<c:calendar-multiget ${DAV_NAMESPACES}><d:prop><d:getetag/><c:calendar-data/></d:prop>${batch.map(h => `<d:href>${escapeXmlText(h)}</d:href>`).join('')}</c:calendar-multiget>`;
              const fetched = await request(calendarUrl, 'REPORT', 1, multiget);
              payloads.push(...fetched.flatMap(row => row.data));
            }
            for (const data of payloads) {
              const events = parseIcsEvents(data);
              for (const event of expandEventsForRange(events, start, end)) {
                const id = crypto.createHash('sha256').update(JSON.stringify([calendar, event.uid, event.startMs])).digest('hex');
                items.push({
                  id: 'feishu-cal-' + id, source: 'feishu', category: 'meeting',
                  title: sanitizeSensitiveText(event.summary),
                  summary: sanitizeSensitiveText([event.description, event.location].filter(Boolean).join(' | ') || event.summary),
                  timestamp: new Date(event.startMs).toISOString(),
                  ...(event.location ? { projectOrContext: sanitizeSensitiveText(event.location) } : {}),
                  metrics: {
                    allDay: event.allDay ? 1 : 0,
                    durationMin: Math.max(0, Math.round((event.endMs - event.startMs) / 60_000))
                  }
                });
              }
            }
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof DavAuthError || (error instanceof Error && error.name === 'AbortError')) throw error;
            warnings.push(davErrorMessage(error));
          }
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Error && error.name === 'AbortError') throw error;
        warnings.push(davErrorMessage(error));
      }
    }
    const docs = await collectExports(config.localExportDirs ?? [], range, signal, warnings);
    const calendarCount = items.length;
    items.push(...docs);
    return result(this.id, range, items, { calendarCount, docCount: docs.length, count: items.length }, warnings);
  }

  async collect(
    range: CollectDateRange,
    config: FeishuCollectorConfig,
    signal: AbortSignal
  ): Promise<CollectorResult> {
    if (config.authMode === 'no_app') return this.collectNoApp(range, config, signal);
    if (config.authMode === 'webhook_only') {
      return result(this.id, range, [], { mode: 'webhook_only', count: 0 });
    }

    const baseUrl = normalizeBaseUrl(config.baseUrl);
    const token = await this.resolveAccessToken(config, signal);
    const warnings: string[] = [];
    const items: CollectedItem[] = [];
    const stats: Record<string, number | string> = {
      calendarCount: 0,
      taskCount: 0,
      docCount: 0
    };

    if (config.collectCalendar) {
      try {
        const res = await this.collectCalendar(
          baseUrl,
          token,
          config.calendarId || 'primary',
          range,
          signal
        );
        items.push(...res.items);
        stats.calendarCount = res.items.length;
        if (res.warning) warnings.push(res.warning);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof FeishuAuthError) throw error;
        warnings.push(`飞书日历采集异常：${formatSafeError(error)}`);
      }
    }

    if (config.collectTasks) {
      try {
        const res = await this.collectTasks(baseUrl, token, range, signal);
        items.push(...res.items);
        stats.taskCount = res.items.length;
        if (res.warning) warnings.push(res.warning);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof FeishuAuthError) throw error;
        warnings.push(`飞书任务采集异常：${formatSafeError(error)}`);
      }
    }

    if (config.collectDocs) {
      try {
        const res = await this.collectDocs(baseUrl, token, range, signal);
        items.push(...res.items);
        stats.docCount = res.items.length;
        if (res.warning) warnings.push(res.warning);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof FeishuAuthError) throw error;
        warnings.push(`飞书文档采集异常：${formatSafeError(error)}`);
      }
    }

    stats.count = items.length;
    return result(this.id, range, items, stats, warnings);
  }

  async pushDigest(
    title: string,
    digestMarkdown: string,
    config: FeishuCollectorConfig,
    signal?: AbortSignal,
    options?: { docUrl?: string; docTitle?: string }
  ): Promise<ExternalPushResult> {
    const targets = webhookTargets(config);
    if (!targets.length) {
      return { target: 'feishu', ok: false, message: '未配置飞书群机器人 Webhook URL' };
    }

    const url = isSecureLink(options?.docUrl) ? options.docUrl : undefined;
    const truncated =
      digestMarkdown.length > MAX_DIGEST_CHARS
        ? `${digestMarkdown.slice(0, MAX_DIGEST_CHARS)}\n\n...（已截断，完整内容请查看${url ? '飞书云文档' : '本地日报'}）`
        : digestMarkdown;

    const body: Record<string, unknown> = {
      msg_type: 'interactive',
      card: {
        header: {
          title: { tag: 'plain_text', content: title },
          template: 'blue'
        },
        elements: [
          {
            tag: 'markdown',
            content: truncated
          },
          ...(url ? [{
            tag: 'action',
            actions: [{ tag: 'button', type: 'primary', url,
              text: { tag: 'plain_text', content: '📄 在飞书中打开完整文档' } }]
          }] : [])
        ]
      }
    };

    const failures: string[] = [];
    for (const [index, url] of targets.entries()) {
      signal?.throwIfAborted();
      const label = `第 ${index + 1} 群`;
      try {
        const payload = { ...body };
        const secretRef = config.webhookSecretRef?.trim();
        if (url === config.webhookUrl?.trim() && secretRef) {
          const secret = await this.secretStore.getSecret(secretRef);
          if (secret) {
            const timestamp = String(Math.floor(this.now() / 1000));
            payload.timestamp = timestamp;
            payload.sign = computeFeishuSignature(timestamp, secret);
          }
        }
        const res = await safeFetchJson<FeishuApiEnvelope<unknown> & { StatusCode?: number }>(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          fetchImpl: this.fetchImpl,
          dnsLookup: this.dnsLookup,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          maxBytes: 1024 * 1024,
          maxRedirects: 0,
          allowHttp: false,
          signal
        });
        const code = res.data?.code ?? res.data?.StatusCode;
        if (!res.ok || code !== 0) {
          const detail = typeof code === 'number' ? '，业务码 ' + code : '';
          failures.push(`${label}失败（HTTP ${res.status}${detail}）`);
        }
      } catch {
        signal?.throwIfAborted();
        failures.push(label + '请求失败，请检查地址、签名和网络');
      }
    }
    const count = targets.length - failures.length;
    return {
      target: 'feishu', ok: failures.length === 0,
      message: [`飞书推送成功 ${count}/${targets.length} 个群`, ...failures].join('；')
    };
  }

  private async testNoApp(config: FeishuCollectorConfig): Promise<CollectorTestResult> {
    const targets = webhookTargets(config);
    const dirs = config.localExportDirs ?? [];
    if (!config.caldavEnabled && !targets.length && !dirs.length) {
      return { ok: false, message: '请至少配置 CalDAV、群机器人或本地导出目录中的一项' };
    }
    for (const [index, url] of targets.entries()) {
      try {
        await validateRemoteUrl(url, { allowHttp: false, dnsLookup: this.dnsLookup });
      } catch {
        return { ok: false, message: `第 ${index + 1} 个 Webhook 地址无效或不安全` };
      }
    }
    for (const dir of dirs) {
      try {
        if (!(await fs.lstat(dir)).isDirectory()) return { ok: false, message: '请选择普通目录' };
        await fs.access(dir, fs.constants.R_OK);
      } catch {
        return { ok: false, message: '飞书导出目录不存在或不可读' };
      }
    }
    if (config.caldavEnabled) {
      try {
        const { calendars } = await this.discoverCalendars(config);
        return { ok: true, message: `CalDAV 连接成功（发现 ${calendars.size} 个日历）` };
      } catch (error) {
        return { ok: false, message: davErrorMessage(error) };
      }
    }
    return { ok: true, message: '飞书配置检查通过（未发送真实群消息）' };
  }

  async testConnection(config: FeishuCollectorConfig): Promise<CollectorTestResult> {
    if (config.authMode === 'no_app') return this.testNoApp(config);
    if (config.authMode === 'webhook_only') {
      const webhookUrl = config.webhookUrl?.trim();
      if (!webhookUrl) {
        return { ok: false, message: 'webhook_only 模式下必须填写群机器人 Webhook URL' };
      }
      try {
        const parsed = await validateRemoteUrl(webhookUrl, {
          allowHttp: false,
          dnsLookup: this.dnsLookup
        });
        return {
          ok: true,
          message: '飞书 Webhook 配置格式有效（未发送真实群消息）',
          details: { host: parsed.host, authMode: config.authMode }
        };
      } catch (error) {
        return { ok: false, message: formatSafeError(error) };
      }
    }

    try {
      const baseUrl = normalizeBaseUrl(config.baseUrl);
      const token = await this.resolveAccessToken(config);
      if (config.authMode === 'user_token') {
        const res = await safeFetchJson<FeishuApiEnvelope<{ name?: string; open_id?: string }>>(
          `${baseUrl}/open-apis/authen/v1/user_info`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
            fetchImpl: this.fetchImpl,
            dnsLookup: this.dnsLookup,
            timeoutMs: DEFAULT_TIMEOUT_MS,
            maxBytes: 1024 * 1024,
            maxRedirects: 0,
            allowHttp: false
          }
        );
        if (isAuthError(res.status, res.data?.code)) {
          return {
            ok: false,
            message: `飞书用户 Token 鉴权失败（code=${res.data?.code ?? res.status}）：${sanitizeSensitiveText(res.data?.msg || `HTTP ${res.status}`)}`
          };
        }
        if (!res.ok || (res.data?.code !== undefined && res.data.code !== 0)) {
          return {
            ok: false,
            message: `飞书连接测试失败：${sanitizeSensitiveText(res.data?.msg || `HTTP ${res.status}`)}`
          };
        }
      }
      return {
        ok: true,
        message: '飞书鉴权连接成功',
        details: { authMode: config.authMode, baseUrl }
      };
    } catch (error) {
      return { ok: false, message: formatSafeError(error) };
    }
  }
}
