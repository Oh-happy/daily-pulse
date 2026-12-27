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
import { safeFetchJson, validateRemoteUrl, type DnsLookupFn, type FetchLike } from './http-safety';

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

  async collect(
    range: CollectDateRange,
    config: FeishuCollectorConfig,
    signal: AbortSignal
  ): Promise<CollectorResult> {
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
    signal?: AbortSignal
  ): Promise<ExternalPushResult> {
    const webhookUrl = config.webhookUrl?.trim();
    if (!webhookUrl) {
      return { target: 'feishu', ok: false, message: '未配置飞书群机器人 Webhook URL' };
    }

    const truncated =
      digestMarkdown.length > MAX_DIGEST_CHARS
        ? `${digestMarkdown.slice(0, MAX_DIGEST_CHARS)}\n\n...（已截断，完整内容请查看本地日报）`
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
          }
        ]
      }
    };

    const secretRef = config.webhookSecretRef?.trim();
    if (secretRef) {
      const secret = await this.secretStore.getSecret(secretRef);
      if (secret) {
        const timestamp = String(Math.floor(this.now() / 1000));
        body.timestamp = timestamp;
        body.sign = computeFeishuSignature(timestamp, secret);
      }
    }

    try {
      const res = await safeFetchJson<FeishuApiEnvelope<unknown>>(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        fetchImpl: this.fetchImpl,
        dnsLookup: this.dnsLookup,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxBytes: 1024 * 1024,
        maxRedirects: 0,
        allowHttp: false,
        signal
      });

      const bizCode = res.data?.code ?? (res.data as { StatusCode?: number } | null)?.StatusCode;
      if (!res.ok || (bizCode !== undefined && bizCode !== 0)) {
        const msg = sanitizeSensitiveText(res.data?.msg || `HTTP ${res.status}`);
        return { target: 'feishu', ok: false, message: `飞书推送失败：${msg}` };
      }

      return { target: 'feishu', ok: true, message: '已推送日报摘要到飞书群机器人' };
    } catch (error) {
      return { target: 'feishu', ok: false, message: `飞书推送失败：${formatSafeError(error)}` };
    }
  }

  async testConnection(config: FeishuCollectorConfig): Promise<CollectorTestResult> {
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
