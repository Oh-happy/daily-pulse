import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, expect, vi } from 'vitest';
import { IPC_CHANNELS as C } from '@shared/ipc/channels';
import type { IpcDependencies } from '@main/ipc';
import { registerWikiIpcHandlers } from '@main/ipc/wiki.ipc';

const handlers = vi.hoisted(() => new Map<string, (event: unknown, arg?: unknown) => unknown>());
vi.mock('@main/ipc/index', () => ({
  trackRegisteredChannel: (name: string) => name,
  wrapIpc: (name: string, fn: () => unknown) => handlers.set(name, fn)
}));
it('scopes preview to sender and vault, rejects forged or reused tokens, handles local work without AI', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-ipc-'));
  try {
    let vaultPath = root;
    const deps = { vaultManager: { getVaultStatus: () => ({ exists: true, vaultPath }) } } as IpcDependencies;
    registerWikiIpcHandlers(deps);
    const call = (name: string, arg?: unknown, id = 1) => handlers.get(name)!({ sender: { id } }, arg);
    expect(call(C.WIKI_LIST)).toEqual([]);
    expect(await call(C.WIKI_LINT, false)).toMatchObject({ brokenLinks: [] });
    expect(() => call(C.WIKI_LINT, true)).toThrow();
    const content = JSON.stringify({
      indexSummary: '摘要',
      logEntry: '新建',
      createPages: [
        {
          title: '页面',
          slug: 'page',
          body: '正文',
          summary: '摘要',
          kind: 'concept',
          category: 'ai',
          tags: []
        }
      ],
      updatePages: []
    });
    deps.aiRouter = { generate: async () => ({ content }) } as unknown as IpcDependencies['aiRouter'];
    const plan = (await call(C.WIKI_PLAN_INGEST, [{ type: 'raw', title: '标题', content: '输入' }])) as {
      token: string;
    };
    expect(() => call(C.WIKI_APPLY_INGEST, plan.token, 2)).toThrow();
    expect(() => call(C.WIKI_APPLY_INGEST, 'fake')).toThrow();
    vaultPath = path.join(root, 'other');
    fs.mkdirSync(vaultPath);
    expect(() => call(C.WIKI_APPLY_INGEST, plan.token)).toThrow();
    expect(fs.readdirSync(vaultPath)).toEqual([]);
    vaultPath = root;
    expect(call(C.WIKI_APPLY_INGEST, plan.token)).toEqual(['page']);
    expect(() => call(C.WIKI_APPLY_INGEST, plan.token)).toThrow();
    expect(call(C.WIKI_READ, 'page')).toMatchObject({ body: '正文' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
