import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@shared/types';
import { ApiProvider } from '@main/ai';
import { DailyPulseDatabase, SecretStore } from '@main/storage';

async function createSecretStore() {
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
  return { db, secretStore };
}

describe('ApiProvider', () => {
  it('supports OpenAI, Anthropic, Gemini (key in header, never URL), and Ollama (/api/chat fallback)', async () => {
    const { db, secretStore } = await createSecretStore();
    try {
      await secretStore.setSecret('key.openai', 'sk-openai-1234567890');
      await secretStore.setSecret('key.anthropic', 'sk-ant-1234567890');
      await secretStore.setSecret('key.gemini', 'AIzaSyTestSecretKey1234567890');

      const seen: Array<{ url: string; headers: Headers }> = [];
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        seen.push({ url: target, headers: new Headers(init?.headers) });

        if (target === 'https://api.openai.com/v1/chat/completions') {
          return new Response(
            JSON.stringify({
              model: 'gpt-4o-mini',
              choices: [{ message: { content: 'openai-ok' } }],
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
            }),
            { status: 200 }
          );
        }
        if (target === 'https://api.anthropic.com/v1/messages') {
          return new Response(
            JSON.stringify({
              model: 'claude-3-5-sonnet-20241022',
              content: [{ type: 'text', text: 'anthropic-ok' }],
              usage: { input_tokens: 12, output_tokens: 8 }
            }),
            { status: 200 }
          );
        }
        if (target.includes(':generateContent')) {
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: 'gemini-ok' }] } }],
              usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 }
            }),
            { status: 200 }
          );
        }
        if (target === 'http://127.0.0.1:11434/v1/chat/completions') {
          return new Response('not found', { status: 404 });
        }
        if (target === 'http://127.0.0.1:11434/api/chat') {
          return new Response(
            JSON.stringify({
              model: 'qwen2.5:14b',
              message: { content: 'ollama-native-ok' },
              prompt_eval_count: 20,
              eval_count: 10
            }),
            { status: 200 }
          );
        }
        return new Response('bad', { status: 500 });
      });

      const provider = new ApiProvider(secretStore, { fetch: fetchMock as unknown as typeof fetch });

      const openai = await provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { vendor: 'openai', baseUrl: 'https://api.openai.com', model: 'gpt-4o-mini', secretRef: 'key.openai' }
      );
      expect(openai.content).toBe('openai-ok');
      expect(seen[0].headers.get('authorization')).toBe('Bearer sk-openai-1234567890');

      const anthropic = await provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { vendor: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-3-5-sonnet-20241022', secretRef: 'key.anthropic' }
      );
      expect(anthropic.content).toBe('anthropic-ok');
      expect(seen[1].headers.get('x-api-key')).toBe('sk-ant-1234567890');
      expect(seen[1].headers.get('anthropic-version')).toBe('2023-06-01');

      const gemini = await provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { vendor: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.0-flash', secretRef: 'key.gemini' }
      );
      expect(gemini.content).toBe('gemini-ok');
      expect(seen[2].url).not.toContain('AIzaSyTestSecretKey1234567890');
      expect(seen[2].headers.get('x-goog-api-key')).toBe('AIzaSyTestSecretKey1234567890');

      const ollama = await provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { vendor: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:14b', secretRef: 'key.missing' }
      );
      expect(ollama.content).toBe('ollama-native-ok');
      expect(ollama.usage?.totalTokens).toBe(30);
    } finally {
      await db.close();
    }
  });

  it('preserves OpenAI-compatible API versions for Ark, BigModel, DashScope and standard OpenAI URLs', async () => {
    const { db, secretStore } = await createSecretStore();
    try {
      await secretStore.setSecret('key.openai', 'fictional-test-key-123456');
      const seen: string[] = [];
      const provider = new ApiProvider(secretStore, {
        fetch: vi.fn(async (url: string | URL | Request) => {
          seen.push(String(url));
          return new Response(JSON.stringify({ model: 'test-model', choices: [{ message: { content: 'ok' } }] }), { status: 200 });
        }) as unknown as typeof fetch
      });
      const baseUrls = [
        'https://ark.cn-beijing.volces.com/api/v3',
        'https://open.bigmodel.cn/api/paas/v4',
        'https://dashscope.aliyuncs.com/compatible-mode/v1',
        'https://api.openai.com',
        'https://api.openai.com/v1'
      ];
      for (const baseUrl of baseUrls) {
        await provider.generate(
          { systemPrompt: 's', userPrompt: 'u' },
          { vendor: 'openai', baseUrl, model: 'test-model', secretRef: 'key.openai' }
        );
      }
      expect(seen).toEqual([
        'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
        'https://open.bigmodel.cn/api/paas/v4/chat/completions',
        'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
        'https://api.openai.com/v1/chat/completions',
        'https://api.openai.com/v1/chat/completions'
      ]);
    } finally {
      await db.close();
    }
  });

  it('redacts leaked API keys in HTTP error messages', async () => {
    const { db, secretStore } = await createSecretStore();
    try {
      const secret = 'AIzaSyVerySensitiveKeyValue99999';
      await secretStore.setSecret('key.gemini', secret);

      const provider = new ApiProvider(secretStore, {
        fetch: vi.fn(async () => new Response(`Invalid key ${secret}`, { status: 401 })) as unknown as typeof fetch
      });

      await expect(
        provider.generate(
          { systemPrompt: 's', userPrompt: 'u' },
          { vendor: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.0-flash', secretRef: 'key.gemini' }
        )
      ).rejects.toThrowError(/AIza\[REDACTED\]/);
    } finally {
      await db.close();
    }
  });

  it('sets redirect: error on every fetch, rejects redirects with SSRF_BLOCKED, deduplicates /v1 and /v1beta, and fails Anthropic testConnection on 401/403/network errors', async () => {
    const { db, secretStore } = await createSecretStore();
    try {
      await secretStore.setSecret('key.openai', 'sk-openai-1234567890');
      await secretStore.setSecret('key.anthropic', 'sk-ant-1234567890');
      await secretStore.setSecret('key.gemini', 'AIzaSyTestSecretKey1234567890');

      const seen: Array<{ url: string; redirect?: RequestRedirect }> = [];
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        seen.push({ url: target, redirect: init?.redirect });
        if (target.endsWith('/v1/models') && target.includes('anthropic')) {
          return new Response(JSON.stringify({ data: [{ id: 'claude-3-7-sonnet-20250219' }] }), {
            status: 200
          });
        }
        if (target.endsWith('/v1/messages')) {
          return new Response(
            JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }),
            { status: 200 }
          );
        }
        if (target.includes(':generateContent')) {
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }), { status: 200 });
      });

      const provider = new ApiProvider(secretStore, { fetch: fetchMock as unknown as typeof fetch });

      await provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { vendor: 'anthropic', baseUrl: 'https://api.anthropic.com/v1/', model: 'claude-3-7-sonnet-20250219', secretRef: 'key.anthropic' }
      );
      await provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { vendor: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash', secretRef: 'key.gemini' }
      );
      const okTest = await provider.testConnection({
        vendor: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-3-7-sonnet-20250219',
        secretRef: 'key.anthropic'
      });
      expect(okTest.ok).toBe(true);
      expect(seen.every((s) => s.redirect === 'error')).toBe(true);
      expect(seen.map((s) => s.url)).toEqual([
        'https://api.anthropic.com/v1/messages',
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent',
        'https://api.anthropic.com/v1/models'
      ]);

      const redirectErrorProvider = new ApiProvider(secretStore, {
        fetch: vi.fn(async () => {
          throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
        }) as unknown as typeof fetch
      });
      await expect(
        redirectErrorProvider.generate(
          { systemPrompt: 's', userPrompt: 'u' },
          { vendor: 'openai', baseUrl: 'https://api.openai.com', model: 'gpt-4o-mini', secretRef: 'key.openai' }
        )
      ).rejects.toMatchObject({ code: ERROR_CODES.SSRF_BLOCKED });

      for (const failureImpl of [
        async () => new Response('unauthorized', { status: 401 }),
        async () => new Response('forbidden', { status: 403 }),
        async () => {
          throw new Error('ECONNRESET');
        }
      ]) {
        const failProvider = new ApiProvider(secretStore, {
          fetch: vi.fn(failureImpl) as unknown as typeof fetch
        });
        const res = await failProvider.testConnection({
          vendor: 'anthropic',
          baseUrl: 'https://api.anthropic.com',
          model: 'claude-3-5-sonnet-20241022',
          secretRef: 'key.anthropic'
        });
        expect(res.ok).toBe(false);
      }
    } finally {
      await db.close();
    }
  });

  it('redacts raw non-prefixed apiKey when listModelsWithCredentials throws', async () => {
    const { db, secretStore } = await createSecretStore();
    try {
      const rawKey = 'relay-plain-key-without-prefix-998877';
      const provider = new ApiProvider(secretStore, {
        fetch: vi.fn(async () => {
          throw new Error(`network boom echoing ${rawKey}`);
        }) as unknown as typeof fetch
      });
      const err = await provider
        .listModelsWithCredentials({
          vendor: 'openai',
          baseUrl: 'https://relay.example.com',
          model: 'gpt-4o-mini',
          apiKey: rawKey
        })
        .catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err.message).not.toContain(rawKey);
      expect(err.message).toContain('[REDACTED]');
    } finally {
      await db.close();
    }
  });
});
