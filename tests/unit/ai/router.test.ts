import { expect, it, vi } from 'vitest';
import { MagpieProvider } from '@main/ai/magpie.provider';
import { AiRouter, shouldTriggerFallback, resolveFallbackTarget } from '@main/ai/router';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { AppError, fallbackProblem, syncTopLevelFromActiveProfile } from '@shared/types';

const request = { systemPrompt: 's', userPrompt: 'u', model: 'primary' };
function fixture(error: Error) {
  const config = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  config.magpie.selectedModel = 'primary';
  const f = config.fallback!;
  f.magpieModel = 'backup';
  const magpie = vi
    .fn()
    .mockRejectedValueOnce(error)
    .mockResolvedValue({ content: 'ok', provider: 'magpie', model: 'backup' });
  const api = vi.fn(async (r) => ({
    content: 'ok',
    provider: 'api',
    model: r.model || config.api.model
  }));
  const cli = vi.fn().mockResolvedValue({ content: 'ok', provider: 'cli', model: 'claude-cli' });
  const router = new AiRouter({ getSection: () => config } as never, {} as never, {
    magpieProvider: { generate: magpie } as never,
    apiProvider: { generate: api } as never,
    cliProvider: { generate: cli } as never
  });
  return { router, config, f, magpie, api, cli };
}
it.each([
  'HTTP 429',
  'HTTP 503',
  'timeout',
  '超时',
  'fetch failed',
  'rate limit',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN'
])('opts in once for %s', async (message) => {
  const error = new Error(message);
  const off = fixture(error);
  await expect(off.router.generate(request)).rejects.toBe(error);
  expect(off.magpie).toHaveBeenCalledTimes(1);
  expect(off.api).not.toHaveBeenCalled();
  const { router, f, magpie } = fixture(error);
  f.enabled = true;
  expect(await router.generate(request)).toMatchObject({
    fallbackUsed: true,
    fallbackReason: message,
    primaryModel: 'primary',
    primaryProvider: 'magpie',
    providerUsed: 'magpie',
    modelUsed: 'backup'
  });
  expect(magpie).toHaveBeenCalledTimes(2);
  expect(magpie.mock.calls[1][0].model).toBe('backup');
});
it.each(['SSRF_BLOCKED', 'INVALID_INPUT', 'RESPONSE_TOO_LARGE'])('veto %s', async (code) => {
  const error = new AppError(code, 'HTTP 500');
  const { f, api, router } = fixture(error);
  f.enabled = true;
  f.mode = 'provider';
  await expect(router.generate(request)).rejects.toBe(error);
  expect(api).not.toHaveBeenCalled();
});
it('handles cancellation, timeouts and nested causes', async () => {
  const ctrl = new AbortController();
  const { router, f, api } = fixture(new AppError('AI_GENERATION_FAILED', 'timeout'));
  f.enabled = true;
  f.mode = 'provider';
  ctrl.abort();
  await expect(router.generate({ ...request, signal: ctrl.signal })).rejects.toThrow();
  expect(api).not.toHaveBeenCalled();
  for (const name of ['AbortError', 'TimeoutError'])
    expect(shouldTriggerFallback(Object.assign(new Error(), { name }))).toBe(true);
  expect(shouldTriggerFallback(new Error('wrapped', { cause: { code: 'EAI_AGAIN' } }))).toBe(true);
  expect(shouldTriggerFallback(new Error('HTTP 403'))).toBe(false);
});
it.each(['', 'override', 'cli'])('switches provider with explicit model %s', async (override) => {
  const { router, f, api, cli, config } = fixture(new AppError('AI_PROVIDER_UNAVAILABLE', 'down'));
  f.enabled = true;
  f.mode = 'provider';
  config.api.model = 'api-default';
  if (override === 'cli') {
    f.provider = 'cli';
    f.providerModelOverride = 'stale-model';
  } else f.providerModelOverride = override;
  const result = await router.generate(request);
  expect(result).toMatchObject({
    fallbackUsed: true,
    provider: f.provider,
    primaryModel: 'primary',
    model: override === 'cli' ? 'claude-cli' : override || 'api-default'
  });
  const call = override === 'cli' ? cli : api;
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][0].model).toBe(
    override === 'cli' ? undefined : f.providerModelOverride || undefined
  );
});
it('does not loop and sanitizes both failures', async () => {
  const { config, f, router, api } = fixture(
    new AppError('AI_GENERATION_FAILED', 'primary Basic abc123')
  );
  f.enabled = true;
  f.magpieModel = ' primary ';
  expect(fallbackProblem(config)).toBeTruthy();
  expect(resolveFallbackTarget(config, 'primary')).toBeNull();
  f.mode = 'provider';
  f.provider = 'magpie';
  expect(fallbackProblem(config)).toBeTruthy();
  expect(resolveFallbackTarget(config, 'primary')).toBeNull();
  f.provider = 'api';
  api.mockRejectedValueOnce(new Error('backup glpat-abcdef'));
  const failure = await router.generate(request).catch((e) => e);
  expect(failure.message).toMatch(/primary.*backup/);
  expect(failure.message + JSON.stringify(failure.details)).not.toMatch(/abc123|abcdef/);
  expect(api).toHaveBeenCalledTimes(1);
});
it('records successful primary without backup', async () => {
  const { magpie, router, f } = fixture(new Error());
  f.enabled = true;
  magpie.mockReset().mockResolvedValue({ provider: 'magpie', model: 'resolved', content: 'ok' });
  expect(await router.generate(request)).toMatchObject({
    primaryProvider: 'magpie',
    primaryModel: 'resolved',
    fallbackUsed: false
  });
});

it.each(['redirect', 'oversized', 'same-model'])(
  'preserves Magpie discovery protections: %s',
  async (scenario) => {
    const { config, f, api } = fixture(new Error());
    config.magpie = { selectedModel: '', gatewayUrlOverride: 'http://127.0.0.1:3425' };
    f.enabled = true;
    f.mode = scenario === 'same-model' ? 'magpie_model' : 'provider';
    const fetch = vi.fn(async (url: unknown) => {
      if (scenario === 'redirect') return new Response(null, { status: 302 });
      if (scenario === 'oversized')
        return new Response(null, { headers: { 'content-length': '20000000' } });
      return String(url).endsWith('/models')
        ? Response.json({ data: [{ id: 'backup' }] })
        : new Response('unavailable', { status: 503 });
    });
    const router = new AiRouter({ getSection: () => config } as never, {} as never, {
      magpieProvider: new MagpieProvider({} as never, { fetch }),
      apiProvider: { generate: api } as never
    });
    await expect(router.generate({ ...request, model: undefined })).rejects.toMatchObject({
      code:
        scenario === 'redirect'
          ? 'SSRF_BLOCKED'
          : scenario === 'oversized'
            ? 'RESPONSE_TOO_LARGE'
            : 'AI_GENERATION_FAILED'
    });
    expect(api).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(scenario === 'same-model' ? 2 : 1);
  }
);

it('routes via model profiles including cc_switch primary and backup fallback with profile observability', async () => {
  const config = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  config.profiles = [
    {
      id: 'p-ccs',
      name: '主力 CC-Switch',
      provider: 'cc_switch',
      ccSwitch: { appType: 'claude', providerId: 'main', model: 'claude-sonnet-4' }
    },
    {
      id: 'p-api',
      name: '备用 API',
      provider: 'api',
      api: {
        vendor: 'openai',
        baseUrl: 'https://api.openai.com',
        model: 'gpt-4o-mini',
        secretRef: 'ai.profile.p-api'
      }
    }
  ];
  config.activeProfileId = 'p-ccs';
  config.fallbackProfileId = 'p-api';
  config.fallback = {
    enabled: false,
    mode: 'provider',
    magpieModel: '',
    provider: 'api'
  };

  const ccSwitch = vi.fn().mockRejectedValue(new AppError('AI_GENERATION_FAILED', 'HTTP 503'));
  const api = vi.fn().mockResolvedValue({ content: 'backup-ok', provider: 'api', model: 'gpt-4o-mini' });
  const router = new AiRouter({ getSection: () => config } as never, {} as never, {
    ccSwitchProvider: { generate: ccSwitch } as never,
    apiProvider: { generate: api } as never
  });

  // Disabled fallback never triggers backup profile.
  await expect(router.generate({ systemPrompt: 's', userPrompt: 'u' })).rejects.toThrow('503');
  expect(api).not.toHaveBeenCalled();

  // Explicit abort never triggers backup profile.
  config.fallback.enabled = true;
  const ctrl = new AbortController();
  ctrl.abort();
  await expect(
    router.generate({ systemPrompt: 's', userPrompt: 'u', signal: ctrl.signal })
  ).rejects.toThrow();
  expect(api).not.toHaveBeenCalled();

  // Enabled fallback triggers backup profile once and emits profile metadata.
  const res = await router.generate({ systemPrompt: 's', userPrompt: 'u' });
  expect(res).toMatchObject({
    content: 'backup-ok',
    fallbackUsed: true,
    primaryProfileId: 'p-ccs',
    primaryProfileName: '主力 CC-Switch',
    primaryProvider: 'cc_switch',
    profileIdUsed: 'p-api',
    profileNameUsed: '备用 API',
    providerUsed: 'api',
    modelUsed: 'gpt-4o-mini'
  });
  expect(api).toHaveBeenCalledTimes(1);
});

it('migrates legacy config with empty profiles before importing CC-Switch profile and preserves active/fallback ids', async () => {
  const legacyConfig = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  legacyConfig.profiles = [];
  legacyConfig.activeProvider = 'api';
  legacyConfig.api = {
    vendor: 'openai',
    baseUrl: 'https://legacy.example.com',
    model: 'legacy-gpt',
    secretRef: 'ai.apiKey'
  };
  legacyConfig.fallback = {
    enabled: true,
    mode: 'provider',
    magpieModel: '',
    provider: 'cli'
  };

  let persistedConfig = structuredClone(legacyConfig);
  const setSection = vi.fn(async (_key: string, value: typeof legacyConfig) => {
    persistedConfig = structuredClone(value);
    return value;
  });
  const setSecret = vi.fn(async (_ref: string, _val: string) => {});
  const deleteSecret = vi.fn(async (_ref: string) => {});
  const resolveRuntime = vi.fn(async () => ({
    summary: {
      providerId: 'relay-1',
      appType: 'claude',
      name: 'Relay Claude',
      protocol: 'anthropic' as const,
      baseUrlPreview: 'https://relay.example.com',
      hasCredential: true,
      isCurrent: true,
      inFailoverQueue: false,
      sortIndex: 0,
      defaultModel: 'claude-sonnet-4',
      models: ['claude-sonnet-4'],
      proxyEnabled: false,
      supported: true
    },
    protocol: 'anthropic' as const,
    baseUrl: 'https://relay.example.com',
    apiKey: 'relay-secret-value-123456',
    authHeaderMode: 'bearer' as const,
    defaultModel: 'claude-sonnet-4'
  }));

  const router = new AiRouter(
    { getSection: () => persistedConfig, setSection } as never,
    { setSecret, deleteSecret } as never,
    { ccSwitchProvider: { resolveRuntime } as never }
  );

  const imported = await router.importCcSwitchProfile({
    appType: 'claude',
    providerId: 'relay-1',
    importSecretToStore: true
  });

  expect(setSection).toHaveBeenCalledTimes(1);
  expect(persistedConfig.profiles?.map((p) => p.id)).toEqual([
    'legacy-magpie',
    'legacy-api',
    'legacy-cli',
    imported.profile.id
  ]);
  expect(persistedConfig.activeProfileId).toBe('legacy-api');
  expect(persistedConfig.fallbackProfileId).toBe('legacy-cli');
  expect(persistedConfig.activeProvider).toBe('api');
  expect(persistedConfig.api.model).toBe('legacy-gpt');
  expect(setSecret).toHaveBeenCalledTimes(1);
  expect(deleteSecret).not.toHaveBeenCalled();

  // Roll back newly saved secret if settingsRepo.setSection fails.
  setSection.mockRejectedValueOnce(new Error('sqlite write failed'));
  await expect(
    router.importCcSwitchProfile({
      appType: 'claude',
      providerId: 'relay-1',
      importSecretToStore: true
    })
  ).rejects.toThrow('sqlite write failed');
  expect(deleteSecret).toHaveBeenCalledTimes(1);
  expect(deleteSecret).toHaveBeenCalledWith(setSecret.mock.calls[1][0]);
});

it('does not leak legacy fallback.providerModelOverride when routing to a fallbackProfileId', async () => {
  const config = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  config.profiles = [
    {
      id: 'p-magpie',
      name: '主力 Magpie',
      provider: 'magpie',
      magpie: { selectedModel: 'primary-model' }
    },
    {
      id: 'p-api',
      name: '备用 API',
      provider: 'api',
      api: {
        vendor: 'openai',
        baseUrl: 'https://api.openai.com',
        model: 'gpt-4o-mini',
        secretRef: 'ai.profile.p-api'
      }
    }
  ];
  config.activeProfileId = 'p-magpie';
  config.fallbackProfileId = 'p-api';
  config.fallback = {
    enabled: true,
    mode: 'provider',
    magpieModel: '',
    provider: 'api',
    providerModelOverride: 'stale-legacy-override'
  };

  const magpie = vi.fn().mockRejectedValue(new AppError('AI_GENERATION_FAILED', 'HTTP 503'));
  const api = vi.fn(async (req: { model?: string }) => ({
    content: 'ok',
    provider: 'api',
    model: req.model || 'gpt-4o-mini'
  }));
  const router = new AiRouter({ getSection: () => config } as never, {} as never, {
    magpieProvider: { generate: magpie } as never,
    apiProvider: { generate: api } as never
  });

  const res = await router.generate({ systemPrompt: 's', userPrompt: 'u' });
  expect(res.fallbackUsed).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
  expect(api.mock.calls[0][0].model).toBeUndefined();
});

it('resets stale top-level api.secretRef in syncTopLevelFromActiveProfile when switching away from deleted api profile', () => {
  const deletedRefConfig = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  deletedRefConfig.api = {
    vendor: 'openai',
    baseUrl: 'https://deleted.example.com',
    model: 'deleted-model',
    secretRef: 'ai.profile.deleted'
  };
  deletedRefConfig.profiles = [
    {
      id: 'p-magpie',
      name: 'Magpie',
      provider: 'magpie',
      magpie: { selectedModel: 'm1' }
    }
  ];
  deletedRefConfig.activeProfileId = 'p-magpie';

  const syncedDefault = syncTopLevelFromActiveProfile(deletedRefConfig);
  expect(syncedDefault.api.secretRef).toBe('ai.apiKey');
  expect(syncedDefault.api.baseUrl).toBe('https://api.openai.com');

  const withRemainingApi = structuredClone(deletedRefConfig);
  withRemainingApi.profiles = [
    {
      id: 'p-magpie',
      name: 'Magpie',
      provider: 'magpie',
      magpie: { selectedModel: 'm1' }
    },
    {
      id: 'p-api-2',
      name: 'Remaining API',
      provider: 'api',
      api: {
        vendor: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        model: 'claude-3-7-sonnet',
        secretRef: 'ai.profile.p-api-2'
      }
    }
  ];
  const syncedFirstApi = syncTopLevelFromActiveProfile(withRemainingApi);
  expect(syncedFirstApi.api.secretRef).toBe('ai.profile.p-api-2');
  expect(syncedFirstApi.api.vendor).toBe('anthropic');
});
