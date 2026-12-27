import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TodoCollectorConfig } from '@shared/types';
import { TodoCollector, parseMarkdownTodoFile } from '@main/collectors/external';
import { dateRange } from '@main/collectors/registry';
import { DailyPulseDatabase, SecretStore } from '@main/storage';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-pulse-todo-'));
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

describe('TodoCollector', () => {
  it('parses local Markdown checkboxes with heading context and tags', () => {
    const md = [
      '# 工作清单',
      '## 研发任务',
      '- [x] 完成接口单测 #testing',
      '- [ ] 补充文档 #docs',
      '## 个人成长',
      '* [X] 阅读架构书'
    ].join('\n');

    const items = parseMarkdownTodoFile(md, '/vault/todo.md');
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      projectOrContext: 'todo.md / 研发任务',
      metrics: { completed: 1 }
    });
    expect(items[0].tags).toEqual(['completed', 'testing']);
    expect(items[1].metrics).toEqual({ completed: 0 });
    expect(items[2].projectOrContext).toBe('todo.md / 个人成长');
  });

  it('collects Markdown, Todoist, and JSON Webhook concurrently with future filtering and partial error isolation', async () => {
    const dir = makeTempDir();
    const mdFile = path.join(dir, 'tasks.md');
    fs.writeFileSync(mdFile, '## 今日\n- [ ] 检查日志\n- [x] 提交代码\n', 'utf8');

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

    try {
      await secretStore.setSecret('todo.todoistToken', 'todoist-secret');
      await secretStore.setSecret('todo.webhookAuthHeader', 'Bearer webhook-secret');

      let capturedWebhookAuth: string | null = null;
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        if (target.includes('api.todoist.com')) {
          return new Response(
            JSON.stringify([
              { id: 't1', content: '今日到期', due: { date: '2026-12-27' }, is_completed: false },
              { id: 't2', content: '未来任务', due: { date: '2026-12-30' }, is_completed: false }
            ]),
            { status: 200 }
          );
        }
        if (target.includes('webhook.example.com/items')) {
          capturedWebhookAuth = new Headers(init?.headers).get('authorization');
          return new Response(
            JSON.stringify({
              items: [
                { id: 'w1', title: 'Webhook 已完成', status: 'done', dueDate: '2026-12-27' },
                { id: 'w2', title: 'Webhook 未来', completed: false, dueDate: '2027-01-05' }
              ]
            }),
            { status: 200 }
          );
        }
        return new Response('server error', { status: 500 });
      });

      const collector = new TodoCollector(secretStore, {
        fetch: fetchMock as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }]
      });

      const config: TodoCollectorConfig = {
        enabled: true,
        markdownFiles: [mdFile],
        todoistEnabled: true,
        todoistTokenRef: 'todo.todoistToken',
        webhookEnabled: true,
        webhookUrl: 'https://webhook.example.com/items',
        webhookAuthHeaderRef: 'todo.webhookAuthHeader'
      };

      const res = await collector.collect(dateRange('2026-12-27'), config, new AbortController().signal);
      expect(res.status).toBe('success');
      expect(res.items.map((i) => i.title)).toEqual([
        '检查日志',
        '提交代码',
        '今日到期',
        'Webhook 已完成'
      ]);
      expect(capturedWebhookAuth).toBe('Bearer webhook-secret');

      // Failing webhook does not fail Markdown or Todoist.
      const partialRes = await collector.collect(
        dateRange('2026-12-27'),
        { ...config, webhookUrl: 'https://webhook.example.com/broken' },
        new AbortController().signal
      );
      expect(partialRes.status).toBe('partial');
      expect(partialRes.items).toHaveLength(3);
      expect(partialRes.warnings[0]).toContain('Webhook');
    } finally {
      await db.close();
    }
  });

  it('hashes full path to avoid ID collisions across same-named Markdown files and rejects non-.md/.txt or escaping symlinks', async () => {
    const dir = makeTempDir();
    const subA = path.join(dir, 'a');
    const subB = path.join(dir, 'b');
    fs.mkdirSync(subA);
    fs.mkdirSync(subB);
    const fileA = path.join(subA, 'TODO.md');
    const fileB = path.join(subB, 'TODO.md');
    const envFile = path.join(dir, 'secret.env');
    const jsonFile = path.join(dir, 'data.json');
    const symlinkMd = path.join(dir, 'fake.md');
    fs.writeFileSync(fileA, '- [ ] 任务A\n', 'utf8');
    fs.writeFileSync(fileB, '- [ ] 任务B\n', 'utf8');
    fs.writeFileSync(envFile, '- [ ] 泄密\n', 'utf8');
    fs.writeFileSync(jsonFile, '[]', 'utf8');
    fs.symlinkSync(envFile, symlinkMd);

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
    try {
      const collector = new TodoCollector(secretStore);
      const res = await collector.collect(
        dateRange('2026-12-27'),
        {
          enabled: true,
          markdownFiles: [fileA, fileB, jsonFile, symlinkMd],
          todoistEnabled: false,
          todoistTokenRef: 'todo.todoistToken',
          webhookEnabled: false
        },
        new AbortController().signal
      );

      expect(res.status).toBe('partial');
      expect(res.items).toHaveLength(2);
      expect(res.items[0].id).not.toBe(res.items[1].id);
      expect(res.warnings).toHaveLength(2);
      expect(res.warnings.every((w) => w.includes('.md') || w.includes('.txt'))).toBe(true);
    } finally {
      await db.close();
    }
  });
});
