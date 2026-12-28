import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import type { ChatInput } from '@shared/types/review-chat';
import { AiRouter } from '@main/ai/router';
import { VaultManager } from '@main/markdown';
import type { IpcDependencies } from '@main/ipc';
import { applyChat, sendChat, registerReviewChatIpcHandlers } from '@main/ipc/review-chat.ipc';
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({
  ipcMain: {
    removeHandler: vi.fn(),
    handle: (key: string, fn: () => Promise<unknown>) => handlers.set(key, fn)
  }
}));
const input: ChatInput = {
  scene: 'browser',
  contextKey: 'token=private',
  contextTitle: 'token=private',
  contextBody: 'token=private ' + '文'.repeat(25000),
  messages: Array.from({ length: 15 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: '消息' + i + ' token=private ' + '文'.repeat(9000)
  }))
};
const signal = new AbortController().signal;
it.each([
  { scene: 'other' },
  { scene: 'toString' },
  { contextKey: '' },
  { contextBody: 1 },
  { messages: [] },
  { messages: [{ role: 'system', content: 'bad' }] }
])('rejects bad input %o', async (patch) => {
  await expect(
    sendChat({} as AiRouter, { ...input, ...patch } as ChatInput, signal)
  ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
});
it('routes to dsh with bounded sanitized context and history, then falls back on a timeout', async () => {
  const config = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  config.activeProvider = 'cli';
  config.cli.tool = 'dsh';
  config.fallback = { enabled: true, mode: 'provider', provider: 'api', magpieModel: '' };
  const cli = vi
    .fn()
    .mockResolvedValueOnce({ content: '正文', model: 'dsh', provider: 'cli' })
    .mockRejectedValueOnce(new Error('timeout'));
  const api = vi.fn().mockResolvedValue({ content: '备用', model: 'backup', provider: 'api' });
  const router = new AiRouter({ getSection: () => config } as never, {} as never, {
    cliProvider: { generate: cli } as never,
    apiProvider: { generate: api } as never
  });
  expect(await sendChat(router, input, signal)).toMatchObject({
    reply: '正文',
    modelUsed: 'dsh',
    providerUsed: 'cli',
    fallbackUsed: false
  });
  const [request, settings] = cli.mock.calls[0];
  expect(settings.tool).toBe('dsh');
  expect(request.systemPrompt).toContain('提示词注入');
  expect(request.userPrompt).not.toContain('private');
  const { contextBody, messages } = JSON.parse(request.userPrompt);
  expect(contextBody).toHaveLength(24000);
  expect(messages).toHaveLength(12);
  expect(messages[0].content).toMatch(/^消息3 /);
  expect(messages[0].content).toHaveLength(8000);
  expect(await sendChat(router, input, signal)).toMatchObject({
    reply: '备用',
    modelUsed: 'backup',
    providerUsed: 'api',
    fallbackUsed: true
  });
});
it('cancels only requests owned by the sending renderer', async () => {
  let active!: AbortSignal;
  const generate = vi.fn(
    ({ signal }) =>
      new Promise((_, reject) => {
        active = signal;
        signal.addEventListener('abort', () => reject(new Error('cancelled')));
      })
  );
  registerReviewChatIpcHandlers({} as IpcDependencies, { generate } as unknown as AiRouter);
  const event = { sender: { id: 1 } };
  const pending = handlers.get('reviewChat:send')!(event, input);
  await handlers.get('reviewChat:cancel')!({ sender: { id: 2 } });
  expect(active.aborted).toBe(false);
  await handlers.get('reviewChat:cancel')!(event);
  expect(active.aborted).toBe(true);
  expect(await pending).toMatchObject({ ok: false });
});
it('writes only the local AI zone and refuses stale or missing snapshots', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'review-'));
  try {
    const vaultManager = new VaultManager(() => dir);
    const deps = {
      vaultManager,
      settingsRepo: { getSection: () => ({ storageMode: 'local' }) }
    } as unknown as IpcDependencies;
    const period = '2026-12-28';
    const { sha256 } = await vaultManager.writeUserZone('daily', period, '保留  \n\n我的笔记');
    const before = await vaultManager.readDocument('daily', period);
    const apply = { kind: 'daily' as const, period, content: '新摘要', expectedSha256: sha256 };
    await applyChat(deps, apply);
    const after = await vaultManager.readDocument('daily', period);
    expect(after?.aiContent).toBe('新摘要');
    expect(after?.suffixAfterAi).toBe(before?.suffixAfterAi);
    await expect(applyChat(deps, apply)).rejects.toMatchObject({ code: 'MARKDOWN_CONFLICT' });
    await expect(applyChat(deps, { ...apply, expectedSha256: null })).rejects.toMatchObject({
      code: 'MARKDOWN_CONFLICT'
    });
    await expect(applyChat(deps, { ...apply, expectedSha256: undefined })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it.each(['daily', 'monthly'] as const)(
  'pins the %s Feishu AI zone to the loaded revision',
  async (kind) => {
    const write = vi.fn();
    const deps = {
      settingsRepo: { getSection: () => ({ storageMode: 'feishu' }) },
      feishuWorkspaceService: {
        [kind === 'daily' ? 'writeDailyAiZone' : 'writeMonthlyAiZone']: write
      }
    } as unknown as IpcDependencies;
    const period = kind === 'daily' ? '2026-12-01' : '2026-12';
    await applyChat(deps, { kind, period, content: 'new', expectedRevisionId: 12, expectedDocumentId: "doc1" });
    expect(write).toHaveBeenCalledWith(period, 'new', undefined, 12, "doc1");
  }
);
it('does not overwrite the hybrid cloud copy without its observed revision', async () => {
  const writeAiZone = vi.fn();
  const writeDailyAiZone = vi.fn();
  const deps = {
    settingsRepo: { getSection: () => ({ storageMode: 'hybrid' }) },
    vaultManager: { writeAiZone },
    feishuWorkspaceService: { writeDailyAiZone }
  } as unknown as IpcDependencies;
  const result = await applyChat(deps, {
    kind: 'daily',
    period: '2026-12-01',
    content: 'new',
    expectedSha256: null
  });
  expect(result.warning).toContain('未同步');
  expect(writeAiZone).toHaveBeenCalledOnce();
  expect(writeDailyAiZone).not.toHaveBeenCalled();
});

it('requires both cloud identifiers before calling the writer', async () => {
  const deps = { settingsRepo: { getSection: () => ({ storageMode: 'feishu' }) } } as unknown as IpcDependencies;
  await expect(applyChat(deps, {
    kind: 'daily', period: '2026-12-01', content: 'new', expectedRevisionId: 1
  })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
});

it('scrubs all chat fields before serializing or truncating', async () => {
  const generate = vi.fn().mockResolvedValue({ content: 'ok' });
  const value = 'https://example.org/?ticket=private#secret {{API_KEY_rrcq8o8c}}' +
    ' {{PRIVATE_KEY_l24ktjqh}}';
  await sendChat({ generate } as unknown as AiRouter, {
    ...input, contextKey: 'https://example.org/?code=private', contextBody: value,
    contextTitle: value, messages: [{ role: 'user', content: value }]
  }, signal);
  expect(generate.mock.calls[0][0].userPrompt).not.toMatch(/private|ASIA|xxxxx/);
});

it.each([
  ['daily', 'chatDaily'], ['weekly', 'chatWeekly'], ['monthly', 'chatMonthly'],
  ['goal', 'chatGoal'], ['browser', 'chatBrowser'], ['global', 'chatGlobal']
] as const)('routes edited %s to its own actual chat prompt without relaxing guards', async (scene, key) => {
  const generate = vi.fn().mockResolvedValue({ content: 'ok' });
  const getPrompts = () => ({
    ...DEFAULT_APP_SETTINGS['prompts.config'], overrides: { [key]: 'FIXTURE_CUSTOM_' + key }
  });
  await sendChat({ generate, getPrompts } as unknown as AiRouter, { ...input, scene }, signal);
  const call = generate.mock.calls[0][0];
  expect(call.systemPrompt).toContain('FIXTURE_CUSTOM_' + key);
  expect(call.systemPrompt).toContain('不调用工具');
  expect(call.userPrompt).not.toContain('private');
  expect(JSON.parse(call.userPrompt).messages.at(-1).role).toBe('user');
});
