import { expect, it, vi } from 'vitest';
import { AiRouter, MagpieProvider } from '@main/ai';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { AppError, applyMagpieFallbackModel, ensureAiProfiles, syncTopLevelFromActiveProfile } from '@shared/types';

it('keeps the CLI primary and routes only an eligible failure to the saved Magpie profile model', async () => {
  const config = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  config.activeProvider = 'cli';
  config.magpie = { selectedModel: 'magpie/old', gatewayUrlOverride: 'http://127.0.0.1:9528' };
  const { profiles, activeProfileId } = ensureAiProfiles(config);
  const nextProfiles = applyMagpieFallbackModel(profiles, {
    profileId: 'legacy-magpie',
    model: 'magpie/next'
  });
  expect(nextProfiles).toMatchObject([
    { id: 'legacy-magpie', magpie: { ...config.magpie, selectedModel: 'magpie/next' } },
    { id: 'legacy-api', api: config.api },
    { id: 'legacy-cli', cli: config.cli }
  ]);
  expect(profiles[0]).toMatchObject({ magpie: { selectedModel: 'magpie/old' } });

  const saved = syncTopLevelFromActiveProfile({
    ...config,
    profiles: nextProfiles,
    activeProfileId,
    fallbackProfileId: 'legacy-magpie',
    fallback: { enabled: true, mode: 'provider', provider: 'magpie', magpieModel: '' }
  });
  expect(saved.activeProvider).toBe('cli');
  expect(saved.magpie.selectedModel).toBe('magpie/old');
  const cli = vi.fn()
    .mockResolvedValueOnce({ content: 'primary result', provider: 'cli', model: 'claude-cli' })
    .mockRejectedValueOnce(new AppError('AI_GENERATION_FAILED', 'HTTP 503'));
  const requestLog: Array<[string, string | undefined, string | undefined]> = [];
  const provider = new MagpieProvider({} as never, {
    fetch: async (input, init) => {
      const requestedModel = init?.body ? JSON.parse(String(init.body)).model : undefined;
      requestLog.push([String(input), init?.method, requestedModel]);
      return new Response(JSON.stringify(init?.method === 'GET'
        ? { data: [{ id: 'magpie/old' }, { id: 'magpie/next' }] }
        : { model: requestedModel, choices: [{ message: { content: 'mock result' } }] }));
    }
  });
  const router = new AiRouter({ getSection: () => saved } as never, {} as never, {
    cliProvider: { generate: cli } as never,
    magpieProvider: provider
  });
  const request = { systemPrompt: 'mock system', userPrompt: 'mock user' };
  await expect(router.generate(request)).resolves.toMatchObject({ fallbackUsed: false, providerUsed: 'cli' });
  expect(requestLog).toEqual([]);
  await expect(router.generate(request)).resolves.toMatchObject({
    fallbackUsed: true,
    profileIdUsed: 'legacy-magpie',
    modelUsed: 'magpie/next'
  });
  expect(requestLog).toEqual([
    ['http://127.0.0.1:9528/v1/models', 'GET', undefined],
    ['http://127.0.0.1:9528/v1/chat/completions', 'POST', 'magpie/next']
  ]);
});
