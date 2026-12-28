import {
  formatSafeError,
  sanitizeSensitiveText,
  type CollectDateRange,
  type CollectedItem,
  type CollectorPlugin,
  type CollectorResult,
  type CollectorTestResult,
  type ExternalPushResult,
  type WeComCollectorConfig
} from '@shared/types';
import type { SecretStore } from '../../storage';
import { result } from '../registry';
import { safeFetchJson, type DnsLookupFn, type FetchLike } from './http-safety';

const WECOM_DEFAULT_SEND_ENDPOINT = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send';
const BARE_KEY_RE = /^[a-zA-Z0-9_-]{8,128}$/;
const WECOM_MARKDOWN_MAX_BYTES = 4096;
const WECOM_TEXT_MAX_BYTES = 2048;
const MAX_PUSH_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_FEED_RESPONSE_BYTES = 5 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const TRUNCATE_SUFFIX = '\n...(已截断，完整内容请查看本地报告)';

export interface WeComCollectorDeps {
  fetch?: FetchLike;
  dnsLookup?: DnsLookupFn;
  now?: () => number;
}

interface WeComWebhookResponse {
  errcode?: number;
  errmsg?: string;
}

export function truncateUtf8Bytes(
  text: string,
  maxBytes: number,
  suffix = TRUNCATE_SUFFIX
): string {
  if (maxBytes <= 0) {
    return '';
  }
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return text;
  }

  let effectiveSuffix = suffix;
  let suffixBytes = Buffer.byteLength(effectiveSuffix, 'utf8');
  if (suffixBytes >= maxBytes) {
    effectiveSuffix = '';
    suffixBytes = 0;
  }

  const budget = maxBytes - suffixBytes;
  let used = 0;
  let kept = '';
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (used + chBytes > budget) {
      break;
    }
    kept += ch;
    used += chBytes;
  }

  return `${kept}${effectiveSuffix}`;
}

export function resolveWeComWebhookUrl(secretValue: string): string {
  const trimmed = secretValue.trim();
  if (!trimmed) {
    throw new Error('企业微信群机器人 Webhook URL 或 Key 不能为空');
  }

  if (BARE_KEY_RE.test(trimmed)) {
    return `${WECOM_DEFAULT_SEND_ENDPOINT}?key=${encodeURIComponent(trimmed)}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('企业微信群机器人 Webhook 配置无效（请填写完整 https:// Webhook URL 或 8–128 位机器人 Key）');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('企业微信群机器人 Webhook URL 必须使用 https:// 协议');
  }
  if (parsed.username || parsed.password) {
    throw new Error('禁止在企业微信 Webhook URL 中嵌入用户名或密码');
  }
  const key = parsed.searchParams.get('key')?.trim();
  if (!key) {
    throw new Error('企业微信群机器人 Webhook URL 缺少有效的 key 查询参数');
  }

  return parsed.toString();
}

function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/\r\n/g, '\n')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeFeedUrlWithDate(rawUrl: string, targetDate: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('企业微信摘要拉取 URL 无效');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('企业微信摘要拉取 URL 必须使用 https:// 协议');
  }
  if (parsed.username || parsed.password) {
    throw new Error('禁止在企业微信摘要拉取 URL 中嵌入用户名或密码');
  }
  if (!parsed.searchParams.has('date')) {
    parsed.searchParams.set('date', targetDate);
  }
  return parsed.toString();
}

function extractFeedItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }
  if (!payload || typeof payload !== 'object') {
    return [];
  }
  const obj = payload as Record<string, unknown>;
  for (const key of ['items', 'todos', 'tasks', 'schedules', 'events', 'data']) {
    const val = obj[key];
    if (Array.isArray(val)) {
      return val;
    }
  }
  return [];
}

function mapFeedCategory(raw: unknown): 'task' | 'meeting' | 'message' {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (['meeting', 'schedule', 'calendar', 'event', '日程', '会议'].includes(val)) {
    return 'meeting';
  }
  if (['task', 'todo', '待办', '任务'].includes(val)) {
    return 'task';
  }
  return 'message';
}

export class WeComCollector implements CollectorPlugin<WeComCollectorConfig> {
  readonly id = 'wecom' as const;
  readonly displayName = '企业微信（WeCom）';
  readonly description = '通过企业微信群机器人推送每日/月度摘要，并可选拉取待办与日程摘要 Webhook';
  readonly category = 'external' as const;

  private readonly secretStore: SecretStore;
  private readonly fetchImpl?: FetchLike;
  private readonly dnsLookup?: DnsLookupFn;
  private readonly now: () => number;

  constructor(secretStore: SecretStore, deps: WeComCollectorDeps = {}) {
    this.secretStore = secretStore;
    this.fetchImpl = deps.fetch;
    this.dnsLookup = deps.dnsLookup;
    this.now = deps.now ?? (() => Date.now());
  }

  isEnabled(config: WeComCollectorConfig): boolean {
    return Boolean(config?.enabled);
  }

  private async buildFeedHeaders(config: WeComCollectorConfig): Promise<Record<string, string>> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const authRef = config.feedAuthSecretRef?.trim();
    if (!authRef) {
      return headers;
    }
    const secret = await this.secretStore.getSecret(authRef);
    if (!secret) {
      return headers;
    }
    const trimmed = secret.trim();
    if (!trimmed) {
      return headers;
    }
    if (/[\r\n]/.test(trimmed)) {
      throw new Error('企业微信摘要拉取认证头包含非法换行字符');
    }
    headers.Authorization = /\s/.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
    return headers;
  }

  async pushDigest(
    title: string,
    digestMarkdown: string,
    config: WeComCollectorConfig,
    signal?: AbortSignal
  ): Promise<ExternalPushResult> {
    const secretRef = config.webhookSecretRef?.trim() || 'wecom.webhookUrl';
    try {
      const secretValue = await this.secretStore.getSecret(secretRef);
      if (!secretValue) {
        return {
          target: 'wecom',
          ok: false,
          message: `未配置企业微信群机器人密钥（secretRef: ${secretRef}）`
        };
      }
      const webhookUrl = resolveWeComWebhookUrl(secretValue);
      const timeoutMs = Math.max(1000, Math.min(60_000, config.timeoutMs || DEFAULT_TIMEOUT_MS));

      const body =
        config.pushFormat === 'text'
          ? {
              msgtype: 'text',
              text: {
                content: truncateUtf8Bytes(
                  markdownToPlainText(`${title}\n\n${digestMarkdown}`),
                  WECOM_TEXT_MAX_BYTES
                )
              }
            }
          : {
              msgtype: 'markdown',
              markdown: {
                content: truncateUtf8Bytes(
                  `### ${title}\n\n${digestMarkdown}`,
                  WECOM_MARKDOWN_MAX_BYTES
                )
              }
            };

      const res = await safeFetchJson<WeComWebhookResponse>(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        fetchImpl: this.fetchImpl,
        dnsLookup: this.dnsLookup,
        timeoutMs,
        maxBytes: MAX_PUSH_RESPONSE_BYTES,
        maxRedirects: 0,
        allowHttp: false,
        allowPrivateNetwork: false,
        signal
      });

      if (!res.ok) {
        const errmsg = sanitizeSensitiveText(res.data?.errmsg || `HTTP ${res.status}`);
        return {
          target: 'wecom',
          ok: false,
          message: `企业微信推送失败（HTTP ${res.status}）：${errmsg}`
        };
      }
      if (!res.data || res.data.errcode !== 0) {
        const errcode = res.data?.errcode ?? 'unknown';
        const errmsg = sanitizeSensitiveText(res.data?.errmsg || '未返回 errcode=0');
        return {
          target: 'wecom',
          ok: false,
          message: `企业微信推送失败（errcode=${errcode}）：${errmsg}`
        };
      }

      return { target: 'wecom', ok: true, message: '已推送摘要至企业微信群机器人' };
    } catch (error) {
      return {
        target: 'wecom',
        ok: false,
        message: `企业微信推送失败：${formatSafeError(error)}`
      };
    }
  }

  async collect(
    range: CollectDateRange,
    config: WeComCollectorConfig,
    signal: AbortSignal
  ): Promise<CollectorResult> {
    if (!config.feedEnabled || !config.feedWebhookUrl?.trim()) {
      return result(this.id, range, [], { mode: 'push_only', count: 0 });
    }

    const feedUrl = normalizeFeedUrlWithDate(config.feedWebhookUrl, range.targetDate);
    const headers = await this.buildFeedHeaders(config);
    const timeoutMs = Math.max(1000, Math.min(60_000, config.timeoutMs || DEFAULT_TIMEOUT_MS));

    const res = await safeFetchJson<unknown>(feedUrl, {
      method: 'GET',
      headers,
      fetchImpl: this.fetchImpl,
      dnsLookup: this.dnsLookup,
      timeoutMs,
      maxBytes: MAX_FEED_RESPONSE_BYTES,
      maxRedirects: 0,
      allowHttp: false,
      allowPrivateNetwork: false,
      signal
    });

    if (!res.ok) {
      throw new Error(`企业微信摘要拉取失败（HTTP ${res.status}）`);
    }

    const rawItems = extractFeedItems(res.data);
    const items: CollectedItem[] = [];
    for (let i = 0; i < rawItems.length; i++) {
      const row = rawItems[i];
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const obj = row as Record<string, unknown>;
      const explicitWorkTitle = typeof obj.title === 'string' && obj.title.trim() || typeof obj.name === 'string' && obj.name.trim() || undefined;
      const title = sanitizeSensitiveText(String(explicitWorkTitle ?? obj.summary ?? obj.content ?? '').trim());
      if (!title) continue;
      const dateRaw = String(obj.date ?? obj.localDate ?? obj.startTime ?? obj.dueDate ?? '').trim();
      if (dateRaw && /^\d{4}-\d{2}-\d{2}/.test(dateRaw) && !dateRaw.startsWith(range.targetDate)) {
        continue;
      }
      const summary = sanitizeSensitiveText(
        String(obj.description ?? obj.content ?? obj.summary ?? title).trim()
      );
      const category = mapFeedCategory(obj.category ?? obj.type);
      items.push({
        id: `wecom-${String(obj.id ?? i)}`,
        source: this.id,
        category,
        title: title.slice(0, 120),
        summary: summary.slice(0, 1000),
        timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : dateRaw || undefined,
        metrics: { explicitWorkTitle: explicitWorkTitle ? 1 : 0 },
        projectOrContext: typeof obj.project === 'string' ? sanitizeSensitiveText(obj.project) : 'wecom'
      });
    }

    return result(this.id, range, items, { mode: 'feed', count: items.length });
  }

  async testConnection(config: WeComCollectorConfig): Promise<CollectorTestResult> {
    if (!config.webhookPushEnabled && !config.feedEnabled) {
      return { ok: false, message: '请先开启群机器人推送或待办摘要拉取' };
    }

    const messages: string[] = [];
    const details: Record<string, unknown> = {};
    let allOk = true;

    if (config.webhookPushEnabled) {
      const timestamp = new Date(this.now()).toLocaleString('zh-CN');
      const pushRes = await this.pushDigest(
        'DailyPulse 连接测试',
        `> 企业微信群机器人配置正常（${timestamp}）`,
        config
      );
      details.webhook = { ok: pushRes.ok, message: sanitizeSensitiveText(pushRes.message) };
      messages.push(pushRes.ok ? '群机器人推送测试成功' : pushRes.message);
      if (!pushRes.ok) allOk = false;
    }

    if (config.feedEnabled) {
      const rawFeedUrl = config.feedWebhookUrl?.trim() ?? '';
      if (!rawFeedUrl) {
        details.feed = { ok: false, message: '未填写摘要拉取 Webhook URL' };
        messages.push('摘要拉取失败：未填写 Webhook URL');
        allOk = false;
      } else {
        try {
          const today = new Date(this.now()).toISOString().slice(0, 10);
          const feedUrl = normalizeFeedUrlWithDate(rawFeedUrl, today);
          const headers = await this.buildFeedHeaders(config);
          const timeoutMs = Math.max(1000, Math.min(60_000, config.timeoutMs || DEFAULT_TIMEOUT_MS));
          const res = await safeFetchJson<unknown>(feedUrl, {
            method: 'GET',
            headers,
            fetchImpl: this.fetchImpl,
            dnsLookup: this.dnsLookup,
            timeoutMs,
            maxBytes: MAX_FEED_RESPONSE_BYTES,
            maxRedirects: 0,
            allowHttp: false,
            allowPrivateNetwork: false
          });
          if (!res.ok || res.data === null) {
            const msg = `摘要拉取探测失败（HTTP ${res.status} 或非 JSON 响应）`;
            details.feed = { ok: false, message: msg };
            messages.push(msg);
            allOk = false;
          } else {
            const count = extractFeedItems(res.data).length;
            details.feed = { ok: true, count };
            messages.push(`摘要拉取连接成功（返回 ${count} 条）`);
          }
        } catch (error) {
          const msg = `摘要拉取测试失败：${formatSafeError(error)}`;
          details.feed = { ok: false, message: msg };
          messages.push(msg);
          allOk = false;
        }
      }
    }

    return {
      ok: allOk,
      message: messages.join('；'),
      details
    };
  }
}
