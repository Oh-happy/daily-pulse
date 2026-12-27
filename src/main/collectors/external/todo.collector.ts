import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatSafeError,
  sanitizeSensitiveText,
  type CollectDateRange,
  type CollectedItem,
  type CollectorPlugin,
  type CollectorResult,
  type CollectorTestResult,
  type TodoCollectorConfig
} from '@shared/types';
import type { SecretStore } from '../../storage';
import { result } from '../registry';
import { safeFetchJson, type DnsLookupFn, type FetchLike } from './http-safety';

const TODOIST_TASKS_URL = 'https://api.todoist.com/rest/v2/tasks';
const MAX_MARKDOWN_BYTES = 5 * 1024 * 1024;
const MAX_ITEMS_PER_FILE = 200;
const MAX_WEBHOOK_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

export interface TodoCollectorDeps {
  fetch?: FetchLike;
  dnsLookup?: DnsLookupFn;
}

function extractDatePart(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

const ALLOWED_TODO_EXTENSIONS = new Set(['.md', '.txt']);

export function parseMarkdownTodoFile(
  content: string,
  filePath: string
): CollectedItem[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const fileName = path.basename(filePath);
  const pathHash = crypto
    .createHash('sha256')
    .update(path.resolve(filePath), 'utf8')
    .digest('hex')
    .slice(0, 10);
  const items: CollectedItem[] = [];
  let currentHeading = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const headingMatch = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (headingMatch) {
      currentHeading = headingMatch[1].trim();
      continue;
    }

    const todoMatch = line.match(/^\s*(?:[-*+]|\d+\.)\s+\[([ xX])\]\s+(.+?)\s*$/);
    if (!todoMatch) continue;

    const completed = todoMatch[1].toLowerCase() === 'x';
    const rawText = sanitizeSensitiveText(todoMatch[2].replace(/ <!-- plan-id:[a-f0-9-]{36} -->$/i, '').trim());
    const tags = [...rawText.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1]);

    items.push({
      id: `todo-md-${pathHash}-${fileName}-${i + 1}`,
      source: 'todo',
      category: 'task',
      title: rawText.slice(0, 120),
      summary: rawText,
      projectOrContext: currentHeading ? `${fileName} / ${currentHeading}` : fileName,
      tags: [...new Set([completed ? 'completed' : 'open', ...tags])],
      metrics: { completed: completed ? 1 : 0 },
      rawRef: filePath
    });

    if (items.length >= MAX_ITEMS_PER_FILE) {
      break;
    }
  }

  return items;
}

export class TodoCollector implements CollectorPlugin<TodoCollectorConfig> {
  readonly id = 'todo' as const;
  readonly displayName = '待办清单（Todo）';
  readonly description = '汇总本地 Markdown TODO、Todoist REST API 与通用 JSON Webhook 待办';
  readonly category = 'external' as const;

  private readonly secretStore: SecretStore;
  private readonly fetchImpl?: FetchLike;
  private readonly dnsLookup?: DnsLookupFn;

  constructor(secretStore: SecretStore, deps: TodoCollectorDeps = {}) {
    this.secretStore = secretStore;
    this.fetchImpl = deps.fetch;
    this.dnsLookup = deps.dnsLookup;
  }

  isEnabled(config: TodoCollectorConfig): boolean {
    return Boolean(config?.enabled);
  }

  private async collectMarkdownFiles(
    config: TodoCollectorConfig
  ): Promise<{ items: CollectedItem[]; warnings: string[] }> {
    const items: CollectedItem[] = [];
    const warnings: string[] = [];

    for (const rawPath of config.markdownFiles ?? []) {
      const filePath = rawPath.trim();
      if (!filePath) continue;
      try {
        if (!path.isAbsolute(filePath)) {
          throw new Error('路径必须为绝对路径');
        }
        const realPath = await fs.promises.realpath(filePath);
        const ext = path.extname(realPath).toLowerCase();
        if (!ALLOWED_TODO_EXTENSIONS.has(ext)) {
          throw new Error(`仅支持 .md 或 .txt 文件：${path.basename(realPath)}`);
        }
        const stat = await fs.promises.stat(realPath);
        if (!stat.isFile()) {
          throw new Error('目标不是普通文件');
        }
        if (stat.size > MAX_MARKDOWN_BYTES) {
          throw new Error(`文件超过大小限制（最大 ${MAX_MARKDOWN_BYTES} 字节）`);
        }
        const content = await fs.promises.readFile(realPath, 'utf8');
        items.push(...parseMarkdownTodoFile(content, realPath));
      } catch (error) {
        warnings.push(`Markdown TODO 读取失败（${path.basename(filePath)}）：${formatSafeError(error)}`);
      }
    }

    return { items, warnings };
  }

  private async collectTodoist(
    range: CollectDateRange,
    config: TodoCollectorConfig,
    signal: AbortSignal
  ): Promise<CollectedItem[]> {
    const ref = config.todoistTokenRef || 'todo.todoistToken';
    const token = await this.secretStore.getSecret(ref);
    if (!token) {
      throw new Error(`未配置 Todoist API Token（secretRef: ${ref}）`);
    }

    const res = await safeFetchJson<
      Array<{
        id?: string;
        content?: string;
        description?: string;
        is_completed?: boolean;
        due?: { date?: string; datetime?: string } | null;
        created_at?: string;
        labels?: string[];
        priority?: number;
        url?: string;
        project_id?: string;
      }>
    >(TODOIST_TASKS_URL, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      fetchImpl: this.fetchImpl,
      dnsLookup: this.dnsLookup,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxBytes: MAX_WEBHOOK_BYTES,
      maxRedirects: 0,
      allowHttp: false,
      signal
    });

    if (!res.ok || !Array.isArray(res.data)) {
      throw new Error(`Todoist API 请求失败（HTTP ${res.status}）`);
    }

    const items: CollectedItem[] = [];
    for (const task of res.data) {
      if (!task || !task.content) continue;
      const dueDate = extractDatePart(task.due?.date ?? task.due?.datetime);
      if (dueDate && dueDate > range.targetDate) {
        // Exclude strictly future tasks.
        continue;
      }

      const completed = Boolean(task.is_completed);
      const tags = [completed ? 'completed' : 'open', ...(task.labels ?? [])];
      items.push({
        id: `todoist-${task.id ?? items.length}`,
        source: 'todo',
        category: 'task',
        title: sanitizeSensitiveText(task.content),
        summary: sanitizeSensitiveText(task.description || task.content),
        timestamp: task.due?.datetime ?? task.created_at,
        projectOrContext: task.project_id ? `todoist:${task.project_id}` : 'todoist',
        tags: [...new Set(tags)],
        metrics: {
          completed: completed ? 1 : 0,
          priority: task.priority ?? 1
        },
        rawRef: task.url
      });
    }

    return items;
  }

  private async collectWebhook(
    range: CollectDateRange,
    config: TodoCollectorConfig,
    signal: AbortSignal
  ): Promise<CollectedItem[]> {
    const webhookUrl = config.webhookUrl?.trim();
    if (!webhookUrl) {
      throw new Error('未配置通用 Todo Webhook URL');
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    const authRef = config.webhookAuthHeaderRef?.trim();
    if (authRef) {
      const authHeader = await this.secretStore.getSecret(authRef);
      if (authHeader) {
        headers.Authorization = authHeader;
      }
    }

    const res = await safeFetchJson<unknown>(webhookUrl, {
      method: 'GET',
      headers,
      fetchImpl: this.fetchImpl,
      dnsLookup: this.dnsLookup,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxBytes: MAX_WEBHOOK_BYTES,
      allowHttp: true,
      signal
    });

    if (!res.ok) {
      throw new Error(`Todo Webhook 请求失败（HTTP ${res.status}）`);
    }

    const payload = res.data;
    const rawList: unknown[] = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && Array.isArray((payload as { items?: unknown }).items)
        ? (payload as { items: unknown[] }).items
        : payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
          ? (payload as { data: unknown[] }).data
          : [];

    const items: CollectedItem[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const row = rawList[i];
      if (!row || typeof row !== 'object') continue;
      const obj = row as Record<string, unknown>;
      const title = String(obj.title ?? obj.content ?? obj.name ?? '').trim();
      if (!title) continue;

      const dueDate = extractDatePart(obj.dueDate ?? obj.due_date ?? obj.due);
      if (dueDate && dueDate > range.targetDate) {
        continue;
      }

      const statusRaw = typeof obj.status === 'string' ? obj.status.toLowerCase() : '';
      const completed =
        typeof obj.completed === 'boolean'
          ? obj.completed
          : ['done', 'completed', 'closed', 'finished'].includes(statusRaw);

      items.push({
        id: `todo-webhook-${String(obj.id ?? i)}`,
        source: 'todo',
        category: 'task',
        title: sanitizeSensitiveText(title),
        summary: sanitizeSensitiveText(String(obj.description ?? obj.summary ?? title)),
        timestamp: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
        projectOrContext: typeof obj.project === 'string' ? obj.project : 'webhook',
        tags: [completed ? 'completed' : 'open', ...(statusRaw ? [statusRaw] : [])],
        metrics: { completed: completed ? 1 : 0 },
        rawRef: typeof obj.url === 'string' ? obj.url : undefined
      });
    }

    return items;
  }

  async collect(
    range: CollectDateRange,
    config: TodoCollectorConfig,
    signal: AbortSignal
  ): Promise<CollectorResult> {
    const warnings: string[] = [];
    const items: CollectedItem[] = [];
    const stats: Record<string, number | string> = {
      markdownCount: 0,
      todoistCount: 0,
      webhookCount: 0
    };

    const mdItems: CollectedItem[] = [];
    const todoistItems: CollectedItem[] = [];
    const webhookItems: CollectedItem[] = [];
    const tasks: Array<Promise<void>> = [];

    if ((config.markdownFiles ?? []).length > 0) {
      tasks.push(
        this.collectMarkdownFiles(config).then((md) => {
          mdItems.push(...md.items);
          stats.markdownCount = md.items.length;
          warnings.push(...md.warnings);
        })
      );
    }

    if (config.todoistEnabled) {
      tasks.push(
        this.collectTodoist(range, config, signal)
          .then((list) => {
            todoistItems.push(...list);
            stats.todoistCount = list.length;
          })
          .catch((error) => {
            signal.throwIfAborted();
            warnings.push(`Todoist 采集失败：${formatSafeError(error)}`);
          })
      );
    }

    if (config.webhookEnabled && config.webhookUrl?.trim()) {
      tasks.push(
        this.collectWebhook(range, config, signal)
          .then((list) => {
            webhookItems.push(...list);
            stats.webhookCount = list.length;
          })
          .catch((error) => {
            signal.throwIfAborted();
            warnings.push(`Todo Webhook 采集失败：${formatSafeError(error)}`);
          })
      );
    }

    await Promise.all(tasks);
    items.push(...mdItems, ...todoistItems, ...webhookItems);
    stats.count = items.length;
    return result(this.id, range, items, stats, warnings);
  }

  async testConnection(config: TodoCollectorConfig): Promise<CollectorTestResult> {
    const details: Record<string, unknown> = {};
    const okSources: string[] = [];
    const errors: string[] = [];

    const mdFiles = (config.markdownFiles ?? []).filter((p) => p.trim());
    if (mdFiles.length > 0) {
      const md = await this.collectMarkdownFiles(config);
      details.markdownCount = md.items.length;
      if (md.warnings.length > 0) {
        errors.push(...md.warnings);
      } else {
        okSources.push(`Markdown(${md.items.length})`);
      }
    }

    const dummyRange: CollectDateRange = {
      targetDate: '9999-12-31',
      startIso: '9999-12-31T00:00:00.000Z',
      endIso: '9999-12-31T23:59:59.999Z'
    };

    if (config.todoistEnabled) {
      try {
        const list = await this.collectTodoist(dummyRange, config, AbortSignal.timeout(DEFAULT_TIMEOUT_MS));
        details.todoistCount = list.length;
        okSources.push(`Todoist(${list.length})`);
      } catch (error) {
        errors.push(`Todoist: ${formatSafeError(error)}`);
      }
    }

    if (config.webhookEnabled && config.webhookUrl?.trim()) {
      try {
        const list = await this.collectWebhook(dummyRange, config, AbortSignal.timeout(DEFAULT_TIMEOUT_MS));
        details.webhookCount = list.length;
        okSources.push(`Webhook(${list.length})`);
      } catch (error) {
        errors.push(`Webhook: ${formatSafeError(error)}`);
      }
    }

    if (okSources.length === 0 && errors.length === 0) {
      return { ok: false, message: '未配置任何待办来源（Markdown 文件 / Todoist / Webhook）' };
    }

    return {
      ok: okSources.length > 0,
      message:
        okSources.length > 0
          ? `待办连接正常：${okSources.join('，')}${errors.length > 0 ? `；部分失败：${errors.join('；')}` : ''}`
          : `待办连接失败：${errors.join('；')}`,
      details: { ...details, errors }
    };
  }
}
