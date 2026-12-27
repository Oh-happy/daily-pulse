import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@shared/types';
import { AiRouter, MagpieProvider } from '@main/ai';
import { DailyPulseDatabase, SecretStore, SettingsRepository } from '@main/storage';

async function setup() {
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  const settingsRepo = new SettingsRepository(db);
  const secretStore = new SecretStore(
    db,
    {
      isEncryptionAvailable: () => false,
      encryptString: (v) => Buffer.from(v),
      decryptString: (b) => b.toString('utf8')
    },
    { allowPlainFallbackForTests: true }
  );
  return { db, settingsRepo, secretStore };
}

describe('MagpieProvider & AiRouter', () => {
  it('auto-detects via gateway.json, parses /v1/models, and calls /v1/chat/completions', async () => {
    const { db, secretStore } = await setup();
    try {
      const fetchMock = vi.fn(async (url: string | URL | Request) => {
        const target = String(url);
        if (target === 'http://127.0.0.1:3425/v1/models') {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'gemini-3-pro',
                  magpie_label: 'Gemini 3 Pro',
                  owned_by: 'google',
                  context_length: 200000
                }
              ]
            }),
            { status: 200 }
          );
        }
        if (target === 'http://127.0.0.1:3425/v1/chat/completions') {
          return new Response(
            JSON.stringify({
              model: 'gemini-3-pro',
              choices: [{ message: { content: '## 今日核心成果\n- 完成阶段4' } }],
              usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
            }),
            { status: 200 }
          );
        }
        return new Response('not found', { status: 404 });
      });

      const execSpy = vi.fn();
      const provider = new MagpieProvider(secretStore, {
        fetch: fetchMock as unknown as typeof fetch,
        readFile: async () => JSON.stringify({ addr: '127.0.0.1:3425', version: '2.0.0' }),
        execFile: execSpy
      });

      const detected = await provider.detect({ selectedModel: '' });
      expect(detected.available).toBe(true);
      expect(detected.source).toBe('gateway_json');
      expect(execSpy).not.toHaveBeenCalled();
      expect(detected.gatewayUrl).toBe('http://127.0.0.1:3425');
      expect(detected.models[0]).toEqual({
        id: 'gemini-3-pro',
        name: 'Gemini 3 Pro',
        provider: 'magpie',
        ownedBy: 'google',
        contextLength: 200000
      });

      const generated = await provider.generate(
        { systemPrompt: 'sys', userPrompt: 'usr' },
        { selectedModel: '' }
      );
      expect(generated.provider).toBe('magpie');
      expect(generated.model).toBe('gemini-3-pro');
      expect(generated.usage?.totalTokens).toBe(150);
      expect(execSpy).not.toHaveBeenCalled();
    } finally {
      await db.close();
    }
  });

  it('requires running === true in CLI status, passes redirect: error, and wraps JSON.parse errors into AI_GENERATION_FAILED', async () => {
    const { db, secretStore } = await setup();
    try {
      const missingRunningFlag = new MagpieProvider(secretStore, {
        fetch: vi.fn() as unknown as typeof fetch,
        readFile: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        },
        execFile: async () => ({
          stdout: JSON.stringify({ url: 'http://127.0.0.1:4444' }),
          stderr: ''
        })
      });
      expect((await missingRunningFlag.detect({ selectedModel: '' })).available).toBe(false);

      const seenRedirects: Array<RequestRedirect | undefined> = [];
      const badJsonProvider = new MagpieProvider(secretStore, {
        readFile: async () => JSON.stringify({ url: 'http://127.0.0.1:3425' }),
        execFile: vi.fn(),
        fetch: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
          seenRedirects.push(init?.redirect);
          if (String(url).endsWith('/v1/models')) {
            return new Response(JSON.stringify({ data: [{ id: 'm1' }] }), { status: 200 });
          }
          return new Response('{broken-json', { status: 200 });
        }) as unknown as typeof fetch
      });

      await expect(
        badJsonProvider.generate({ systemPrompt: 's', userPrompt: 'u' }, { selectedModel: 'm1' })
      ).rejects.toMatchObject({ code: ERROR_CODES.AI_GENERATION_FAILED });
      expect(seenRedirects.length).toBeGreaterThanOrEqual(2);
      expect(seenRedirects.every((r) => r === 'error')).toBe(true);
    } finally {
      await db.close();
    }
  });

  it('falls back to magpie status --json when gateway.json is absent, and never silently switches to paid API', async () => {
    const { db, settingsRepo, secretStore } = await setup();
    try {
      const fetchMock = vi.fn(async (url: string | URL | Request) => {
        if (String(url) === 'http://127.0.0.1:4444/v1/models') {
          return new Response(JSON.stringify({ data: [{ id: 'local-model' }] }), { status: 200 });
        }
        return new Response('down', { status: 503 });
      });

      const cliProvider = new MagpieProvider(secretStore, {
        fetch: fetchMock as unknown as typeof fetch,
        readFile: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        },
        execFile: async () => ({
          stdout: JSON.stringify({ running: true, url: 'http://127.0.0.1:4444', version: '2.1' }),
          stderr: ''
        })
      });

      const detected = await cliProvider.detect({ selectedModel: '' });
      expect(detected.available).toBe(true);
      expect(detected.source).toBe('cli_status');
      expect(detected.gatewayUrl).toBe('http://127.0.0.1:4444');

      // Offline Magpie through AiRouter must throw AI_PROVIDER_UNAVAILABLE, NOT call API provider.
      const apiSpy = { generate: vi.fn(), listModels: vi.fn(), testConnection: vi.fn() };
      const offlineMagpie = new MagpieProvider(secretStore, {
        fetch: vi.fn(async () => {
          throw new Error('ECONNREFUSED');
        }) as unknown as typeof fetch,
        readFile: async () => {
          throw new Error('missing');
        },
        execFile: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        }
      });

      const router = new AiRouter(settingsRepo, secretStore, {
        magpieProvider: offlineMagpie,
        apiProvider: apiSpy as never
      });

      await expect(
        router.generate({ systemPrompt: 's', userPrompt: 'u' })
      ).rejects.toMatchObject({ code: ERROR_CODES.AI_PROVIDER_UNAVAILABLE });
      expect(apiSpy.generate).not.toHaveBeenCalled();
    } finally {
      await db.close();
    }
  });
});
