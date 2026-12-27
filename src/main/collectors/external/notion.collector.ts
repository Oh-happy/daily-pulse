import {
  formatSafeError,
  sanitizeSensitiveText,
  type CollectDateRange,
  type CollectedItem,
  type CollectorPlugin,
  type CollectorResult,
  type CollectorTestResult,
  type ExternalPushResult,
  type NotionCollectorConfig
} from '@shared/types';
import type { SecretStore } from '../../storage';
import { result } from '../registry';
import { safeFetchJson, type DnsLookupFn, type FetchLike } from './http-safety';

const NOTION_API_BASE = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_PAGES_PER_SOURCE = 5;
const MAX_BLOCK_CHARS = 1_900;
const MAX_BLOCKS_PER_REQUEST = 100;

export interface NotionCollectorDeps {
  fetch?: FetchLike;
  dnsLookup?: DnsLookupFn;
}

interface NotionRichText {
  plain_text?: string;
}

interface NotionProperty {
  type?: string;
  title?: NotionRichText[];
  select?: { name?: string } | null;
  status?: { name?: string } | null;
  checkbox?: boolean;
}

interface NotionPage {
  id?: string;
  url?: string;
  last_edited_time?: string;
  created_time?: string;
  properties?: Record<string, NotionProperty>;
}

interface NotionQueryResponse {
  results?: NotionPage[];
  has_more?: boolean;
  next_cursor?: string | null;
  message?: string;
}

interface NotionBlock {
  object: 'block';
  type: 'paragraph' | 'heading_2' | 'heading_3' | 'bulleted_list_item';
  paragraph?: { rich_text: Array<{ type: 'text'; text: { content: string } }> };
  heading_2?: { rich_text: Array<{ type: 'text'; text: { content: string } }> };
  heading_3?: { rich_text: Array<{ type: 'text'; text: { content: string } }> };
  bulleted_list_item?: { rich_text: Array<{ type: 'text'; text: { content: string } }> };
}

function splitIntoChunks(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) {
    return [text];
  }
  const chunks: string[] = [];
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(text.length, offset + maxChars);
    if (end < text.length) {
      const prev = text.charCodeAt(end - 1);
      const next = text.charCodeAt(end);
      // Avoid splitting UTF-16 surrogate pairs (e.g. emojis).
      if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        if (end - 1 > offset) {
          end -= 1;
        } else {
          end += 1;
        }
      }
    }
    chunks.push(text.slice(offset, end));
    offset = end;
  }
  return chunks;
}

export function markdownToNotionBlocks(markdown: string, maxChars = MAX_BLOCK_CHARS): NotionBlock[] {
  const safeMax = Math.max(1, Math.min(2000, maxChars));
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: NotionBlock[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }

    let type: NotionBlock['type'] = 'paragraph';
    let content = trimmed;

    if (trimmed.startsWith('### ')) {
      type = 'heading_3';
      content = trimmed.slice(4).trim();
    } else if (trimmed.startsWith('## ')) {
      type = 'heading_2';
      content = trimmed.slice(3).trim();
    } else if (trimmed.startsWith('# ')) {
      type = 'heading_2';
      content = trimmed.slice(2).trim();
    } else if (/^[-*+]\s+/.test(trimmed)) {
      type = 'bulleted_list_item';
      content = trimmed.replace(/^[-*+]\s+/, '').trim();
    }

    if (!content) {
      continue;
    }

    for (const chunk of splitIntoChunks(content, safeMax)) {
      const richText = [{ type: 'text' as const, text: { content: chunk } }];
      blocks.push({
        object: 'block',
        type,
        [type]: { rich_text: richText }
      } as NotionBlock);
    }
  }

  if (blocks.length === 0) {
    blocks.push({
      object: 'block',
      type: 'paragraph',
      paragraph: { rich_text: [{ type: 'text', text: { content: '（暂无内容）' } }] }
    });
  }

  return blocks;
}

function extractPageTitle(page: NotionPage): string {
  const props = page.properties ?? {};
  for (const prop of Object.values(props)) {
    if (prop?.type === 'title' && Array.isArray(prop.title)) {
      const title = prop.title.map((t) => t.plain_text ?? '').join('').trim();
      if (title) return title;
    }
  }
  return '（无标题页面）';
}

function extractPageMeta(page: NotionPage): { statusText?: string; completed?: boolean } {
  const props = page.properties ?? {};
  let statusText: string | undefined;
  let completed: boolean | undefined;

  for (const prop of Object.values(props)) {
    if (!statusText && prop?.type === 'status' && prop.status?.name) {
      statusText = prop.status.name;
    } else if (!statusText && prop?.type === 'select' && prop.select?.name) {
      statusText = prop.select.name;
    }
    if (completed === undefined && prop?.type === 'checkbox' && typeof prop.checkbox === 'boolean') {
      completed = prop.checkbox;
    }
  }
  return { statusText, completed };
}

export class NotionCollector implements CollectorPlugin<NotionCollectorConfig> {
  readonly id = 'notion' as const;
  readonly displayName = 'Notion';
  readonly description = '采集当日更新的 Notion 页面/数据库待办，并支持日报自动同步回写';
  readonly category = 'external' as const;

  private readonly secretStore: SecretStore;
  private readonly fetchImpl?: FetchLike;
  private readonly dnsLookup?: DnsLookupFn;

  constructor(secretStore: SecretStore, deps: NotionCollectorDeps = {}) {
    this.secretStore = secretStore;
    this.fetchImpl = deps.fetch;
    this.dnsLookup = deps.dnsLookup;
  }

  isEnabled(config: NotionCollectorConfig): boolean {
    return Boolean(config?.enabled);
  }

  private async getToken(config: NotionCollectorConfig): Promise<string> {
    const ref = config.tokenRef || 'notion.token';
    const token = await this.secretStore.getSecret(ref);
    if (!token) {
      throw new Error(`未配置 Notion Integration Token（secretRef: ${ref}）`);
    }
    return token;
  }

  private buildHeaders(token: string): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      'Notion-Version': NOTION_VERSION,
      'Content-Type': 'application/json'
    };
  }

  private toCollectedItem(page: NotionPage, dbId?: string): CollectedItem {
    const title = extractPageTitle(page);
    const { statusText, completed } = extractPageMeta(page);
    const tags: string[] = [];
    if (statusText) tags.push(statusText);
    if (completed !== undefined) tags.push(completed ? 'completed' : 'open');

    return {
      id: `notion-${page.id ?? title}`,
      source: 'notion',
      category: completed !== undefined ? 'task' : 'doc',
      title,
      summary: statusText ? `${title}（状态：${statusText}）` : title,
      timestamp: page.last_edited_time ?? page.created_time,
      projectOrContext: dbId ? `database:${dbId}` : 'notion_workspace',
      tags: tags.length > 0 ? tags : undefined,
      metrics: completed !== undefined ? { completed: completed ? 1 : 0 } : undefined,
      rawRef: page.url
    };
  }

  private async queryDatabasePages(
    databaseId: string,
    token: string,
    range: CollectDateRange,
    signal: AbortSignal
  ): Promise<NotionPage[]> {
    const startMs = Date.parse(range.startIso);
    const endMs = Date.parse(range.endIso);
    const collected: NotionPage[] = [];
    let cursor: string | undefined;

    for (let pageIndex = 0; pageIndex < MAX_PAGES_PER_SOURCE; pageIndex++) {
      const body: Record<string, unknown> = {
        filter: {
          and: [
            {
              timestamp: 'last_edited_time',
              last_edited_time: {
                on_or_after: range.startIso
              }
            },
            {
              timestamp: 'last_edited_time',
              last_edited_time: {
                on_or_before: range.endIso
              }
            }
          ]
        },
        sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }],
        page_size: 50
      };
      if (cursor) {
        body.start_cursor = cursor;
      }

      const res = await safeFetchJson<NotionQueryResponse>(
        `${NOTION_API_BASE}/databases/${encodeURIComponent(databaseId)}/query`,
        {
          method: 'POST',
          headers: this.buildHeaders(token),
          body: JSON.stringify(body),
          fetchImpl: this.fetchImpl,
          dnsLookup: this.dnsLookup,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          maxBytes: MAX_RESPONSE_BYTES,
          maxRedirects: 0,
          allowHttp: false,
          signal
        }
      );

      if (!res.ok) {
        throw new Error(sanitizeSensitiveText(res.data?.message || `HTTP ${res.status}`));
      }

      for (const page of res.data?.results ?? []) {
        const editedMs = page.last_edited_time ? Date.parse(page.last_edited_time) : NaN;
        if (Number.isFinite(editedMs) && editedMs >= startMs && editedMs <= endMs) {
          collected.push(page);
        }
      }

      if (!res.data?.has_more || !res.data.next_cursor) {
        break;
      }
      cursor = res.data.next_cursor;
    }

    return collected;
  }

  private async searchRecentPages(
    token: string,
    range: CollectDateRange,
    signal: AbortSignal
  ): Promise<NotionPage[]> {
    const startMs = Date.parse(range.startIso);
    const endMs = Date.parse(range.endIso);
    const collected: NotionPage[] = [];
    let cursor: string | undefined;

    for (let pageIndex = 0; pageIndex < MAX_PAGES_PER_SOURCE; pageIndex++) {
      const body: Record<string, unknown> = {
        filter: { property: 'object', value: 'page' },
        sort: { direction: 'descending', timestamp: 'last_edited_time' },
        page_size: 50
      };
      if (cursor) {
        body.start_cursor = cursor;
      }

      const res = await safeFetchJson<NotionQueryResponse>(`${NOTION_API_BASE}/search`, {
        method: 'POST',
        headers: this.buildHeaders(token),
        body: JSON.stringify(body),
        fetchImpl: this.fetchImpl,
        dnsLookup: this.dnsLookup,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxBytes: MAX_RESPONSE_BYTES,
        maxRedirects: 0,
        allowHttp: false,
        signal
      });

      if (!res.ok) {
        throw new Error(sanitizeSensitiveText(res.data?.message || `HTTP ${res.status}`));
      }

      let hitOlder = false;
      for (const page of res.data?.results ?? []) {
        const editedMs = page.last_edited_time ? Date.parse(page.last_edited_time) : NaN;
        if (!Number.isFinite(editedMs)) continue;
        if (editedMs < startMs) {
          hitOlder = true;
          continue;
        }
        if (editedMs <= endMs) {
          collected.push(page);
        }
      }

      if (hitOlder || !res.data?.has_more || !res.data.next_cursor) {
        break;
      }
      cursor = res.data.next_cursor;
    }

    return collected;
  }

  async collect(
    range: CollectDateRange,
    config: NotionCollectorConfig,
    signal: AbortSignal
  ): Promise<CollectorResult> {
    const token = await this.getToken(config);
    const warnings: string[] = [];
    const itemsById = new Map<string, CollectedItem>();
    const databaseIds = (config.databaseIds ?? []).map((id) => id.trim()).filter(Boolean);

    if (databaseIds.length > 0) {
      for (const dbId of databaseIds) {
        try {
          const pages = await this.queryDatabasePages(dbId, token, range, signal);
          for (const page of pages) {
            const item = this.toCollectedItem(page, dbId);
            itemsById.set(item.id, item);
          }
        } catch (error) {
          signal.throwIfAborted();
          warnings.push(`Notion 数据库 ${dbId} 查询失败：${formatSafeError(error)}`);
        }
      }
    } else {
      const pages = await this.searchRecentPages(token, range, signal);
      for (const page of pages) {
        const item = this.toCollectedItem(page);
        itemsById.set(item.id, item);
      }
    }

    const items = [...itemsById.values()];
    return result(
      this.id,
      range,
      items,
      { count: items.length, databaseCount: databaseIds.length },
      warnings
    );
  }

  private async resolveTitlePropertyName(
    databaseId: string,
    token: string,
    signal?: AbortSignal
  ): Promise<string> {
    try {
      const res = await safeFetchJson<{
        properties?: Record<string, { type?: string }>;
      }>(`${NOTION_API_BASE}/databases/${encodeURIComponent(databaseId)}`, {
        method: 'GET',
        headers: this.buildHeaders(token),
        fetchImpl: this.fetchImpl,
        dnsLookup: this.dnsLookup,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxBytes: MAX_RESPONSE_BYTES,
        maxRedirects: 0,
        allowHttp: false,
        signal
      });
      if (res.ok && res.data?.properties) {
        for (const [name, schema] of Object.entries(res.data.properties)) {
          if (schema?.type === 'title') {
            return name;
          }
        }
      }
    } catch {
      // Fallback to default 'Name' property.
    }
    return 'Name';
  }

  private async findExistingDailyPage(
    databaseId: string,
    titleProperty: string,
    title: string,
    token: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const res = await safeFetchJson<NotionQueryResponse>(
      `${NOTION_API_BASE}/databases/${encodeURIComponent(databaseId)}/query`,
      {
        method: 'POST',
        headers: this.buildHeaders(token),
        body: JSON.stringify({
          filter: {
            property: titleProperty,
            title: { equals: title }
          },
          page_size: 1
        }),
        fetchImpl: this.fetchImpl,
        dnsLookup: this.dnsLookup,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxBytes: MAX_RESPONSE_BYTES,
        maxRedirects: 0,
        allowHttp: false,
        signal
      }
    );
    if (!res.ok) {
      return null;
    }
    return res.data?.results?.[0]?.id ?? null;
  }

  private async clearPageChildren(
    pageId: string,
    token: string,
    signal?: AbortSignal
  ): Promise<void> {
    let cursor: string | undefined;
    const blockIds: string[] = [];

    for (let i = 0; i < MAX_PAGES_PER_SOURCE; i++) {
      const query = cursor ? `?page_size=100&start_cursor=${encodeURIComponent(cursor)}` : '?page_size=100';
      const res = await safeFetchJson<{
        results?: Array<{ id?: string }>;
        has_more?: boolean;
        next_cursor?: string | null;
      }>(`${NOTION_API_BASE}/blocks/${encodeURIComponent(pageId)}/children${query}`, {
        method: 'GET',
        headers: this.buildHeaders(token),
        fetchImpl: this.fetchImpl,
        dnsLookup: this.dnsLookup,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxBytes: MAX_RESPONSE_BYTES,
        maxRedirects: 0,
        allowHttp: false,
        signal
      });
      if (!res.ok) {
        break;
      }
      for (const block of res.data?.results ?? []) {
        if (block?.id) blockIds.push(block.id);
      }
      if (!res.data?.has_more || !res.data.next_cursor) {
        break;
      }
      cursor = res.data.next_cursor;
    }

    for (const blockId of blockIds) {
      await safeFetchJson(`${NOTION_API_BASE}/blocks/${encodeURIComponent(blockId)}`, {
        method: 'DELETE',
        headers: this.buildHeaders(token),
        fetchImpl: this.fetchImpl,
        dnsLookup: this.dnsLookup,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxBytes: 1024 * 1024,
        maxRedirects: 0,
        allowHttp: false,
        signal
      });
    }
  }

  private async appendBlocks(
    pageId: string,
    blocks: NotionBlock[],
    token: string,
    signal?: AbortSignal
  ): Promise<void> {
    for (let i = 0; i < blocks.length; i += MAX_BLOCKS_PER_REQUEST) {
      const batch = blocks.slice(i, i + MAX_BLOCKS_PER_REQUEST);
      const res = await safeFetchJson<{ message?: string }>(
        `${NOTION_API_BASE}/blocks/${encodeURIComponent(pageId)}/children`,
        {
          method: 'PATCH',
          headers: this.buildHeaders(token),
          body: JSON.stringify({ children: batch }),
          fetchImpl: this.fetchImpl,
          dnsLookup: this.dnsLookup,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          maxBytes: MAX_RESPONSE_BYTES,
          maxRedirects: 0,
          allowHttp: false,
          signal
        }
      );
      if (!res.ok) {
        throw new Error(
          `追加 Notion 内容块失败：${sanitizeSensitiveText(res.data?.message || `HTTP ${res.status}`)}`
        );
      }
    }
  }

  async syncDailyPage(
    date: string,
    title: string,
    aiMarkdown: string,
    config: NotionCollectorConfig,
    signal?: AbortSignal
  ): Promise<ExternalPushResult> {
    const databaseId = config.syncDailyToDatabaseId?.trim();
    if (!databaseId) {
      return { target: 'notion', ok: false, message: '未配置 Notion 日报同步目标 Database ID' };
    }

    try {
      const token = await this.getToken(config);
      const pageTitle = title.trim() || `${date} 每日总结`;
      const titleProp = await this.resolveTitlePropertyName(databaseId, token, signal);
      const blocks = markdownToNotionBlocks(aiMarkdown, MAX_BLOCK_CHARS);
      const existingPageId = await this.findExistingDailyPage(
        databaseId,
        titleProp,
        pageTitle,
        token,
        signal
      );

      if (existingPageId) {
        await this.clearPageChildren(existingPageId, token, signal);
        await this.appendBlocks(existingPageId, blocks, token, signal);
        return {
          target: 'notion',
          ok: true,
          message: `已更新 Notion 日报页面（${blocks.length} 个内容块）`
        };
      }

      const firstBatch = blocks.slice(0, MAX_BLOCKS_PER_REQUEST);
      const remainingBlocks = blocks.slice(MAX_BLOCKS_PER_REQUEST);
      const createRes = await safeFetchJson<{ id?: string; message?: string }>(
        `${NOTION_API_BASE}/pages`,
        {
          method: 'POST',
          headers: this.buildHeaders(token),
          body: JSON.stringify({
            parent: { database_id: databaseId },
            properties: {
              [titleProp]: {
                title: [{ type: 'text', text: { content: pageTitle } }]
              }
            },
            children: firstBatch
          }),
          fetchImpl: this.fetchImpl,
          dnsLookup: this.dnsLookup,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          maxBytes: MAX_RESPONSE_BYTES,
          maxRedirects: 0,
          allowHttp: false,
          signal
        }
      );

      if (!createRes.ok || !createRes.data?.id) {
        throw new Error(
          sanitizeSensitiveText(createRes.data?.message || `HTTP ${createRes.status}`)
        );
      }

      if (remainingBlocks.length > 0) {
        await this.appendBlocks(createRes.data.id, remainingBlocks, token, signal);
      }

      return {
        target: 'notion',
        ok: true,
        message: `已创建 Notion 日报页面（${blocks.length} 个内容块）`
      };
    } catch (error) {
      return { target: 'notion', ok: false, message: `Notion 同步失败：${formatSafeError(error)}` };
    }
  }

  async testConnection(config: NotionCollectorConfig): Promise<CollectorTestResult> {
    try {
      const token = await this.getToken(config);
      const res = await safeFetchJson<{ name?: string; type?: string; message?: string }>(
        `${NOTION_API_BASE}/users/me`,
        {
          method: 'GET',
          headers: this.buildHeaders(token),
          fetchImpl: this.fetchImpl,
          dnsLookup: this.dnsLookup,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          maxBytes: 1024 * 1024,
          maxRedirects: 0,
          allowHttp: false
        }
      );
      if (!res.ok) {
        return {
          ok: false,
          message: `Notion 连接失败：${sanitizeSensitiveText(res.data?.message || `HTTP ${res.status}`)}`
        };
      }
      return {
        ok: true,
        message: `Notion 连接成功（${res.data?.name ?? 'Integration'}）`,
        details: { type: res.data?.type, databaseCount: (config.databaseIds ?? []).length }
      };
    } catch (error) {
      return { ok: false, message: formatSafeError(error) };
    }
  }
}
