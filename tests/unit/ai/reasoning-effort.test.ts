import { expect, it } from 'vitest';
import { AiRouter, MagpieProvider } from '@main/ai';
import { validateAiConfig } from '@main/ipc/settings.ipc';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { applyMagpieFallbackModel } from '@shared/types';
import type { AiConfig } from '@shared/types';

const models = [
  { id: 'my-claude/kimi', reasoning_levels: ['low','medium','high','max','unsafe'] },
  { id: 'my-claude/glm', supported_reasoning_levels: [{ effort:'low' }, { effort:'high' }] },
  { id: 'my-claude/plain', reasoning_levels: [] }
];

function harness() {
  const requests: Record<string, unknown>[] = [];
  const provider = new MagpieProvider({} as never,{
    fetch: async (_input, init) => {
      if (init?.method === 'GET') return new Response(JSON.stringify({data:models}));
      requests.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({choices:[{message:{content:'mock answer'}}]}));
    }
  });
  const gateway = 'http://127.0.0.1:9145';
  return { requests, provider, gateway };
}
const request = {systemPrompt:'mock sys',userPrompt:'mock user'};

it('uses per-model gateway metadata and sends documented chat reasoning_effort only when explicitly selected', async () => {
  const { requests, provider, gateway } = harness();
  const config = {selectedModel:'my-claude/kimi',gatewayUrlOverride:gateway};
  const options = await provider.listModels(config);
  expect(options.map(x=>x.reasoningEfforts)).toEqual([['low','medium','high','max'],['low','high'],[]]);
  await provider.generate(request,{ ...config, reasoningEffort:'medium' });
  expect(requests[0]).toMatchObject({model:'my-claude/kimi',reasoning_effort:'medium'});
  await provider.generate(request, config);
  expect(requests[1]).not.toHaveProperty('reasoning_effort');
  await provider.generate({...request, model:'my-claude/glm'}, { ...config, reasoningEffort:'medium' });
  expect(requests[2]).not.toHaveProperty('reasoning_effort');
  await expect(provider.generate(request,{ selectedModel:'my-claude/glm',gatewayUrlOverride:gateway,reasoningEffort:'medium'})).rejects.toThrow(/推理强度/);
  expect(requests).toHaveLength(3);
});

it('keeps fallback profile effort independent and clears stale effort on model change', async () => {
  const { requests, gateway } = harness();
  const config = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  const primary = {id:'main',name:'Primary',provider:'magpie' as const,magpie:{selectedModel:'my-claude/kimi',reasoningEffort:'medium' as const,gatewayUrlOverride:gateway}};
  const backup = {id:'backup',name:'Backup',provider:'magpie' as const,magpie:{selectedModel:'my-claude/glm',reasoningEffort:'high' as const,gatewayUrlOverride:gateway}};
  config.profiles=[primary,backup];
  config.activeProfileId='main'; config.fallbackProfileId='backup';
  config.fallback={enabled:true,mode:'provider',provider:'magpie',magpieModel:''};
  config.activeProvider='magpie';
  config.magpie=primary.magpie;
  const provider = new MagpieProvider({} as never,{
    fetch: async (_input, init) => {
      if (init?.method === 'GET') return new Response(JSON.stringify({data:models}));
      requests.push(JSON.parse(String(init?.body)));
      if(requests.length === 1) return new Response('mock downstream error',{status:503});
      return new Response(JSON.stringify({choices:[{message:{content:'mock answer'}}]}));
    }
  });
  const router = new AiRouter({getSection:()=>config} as never,{} as never,{magpieProvider:provider});
  await router.generate(request);
  expect(requests.map(x=>[x.model,x.reasoning_effort])).toEqual([['my-claude/kimi','medium'],['my-claude/glm','high']]);
  const changed = applyMagpieFallbackModel(config.profiles!,{profileId:'backup',model:'my-claude/plain'});
  expect(changed[0]).toEqual(primary);
  expect(changed[1]).toMatchObject({magpie:{selectedModel:'my-claude/plain',reasoningEffort:''}});
});

it('validates reasoning effort shape in IPC settings and keeps compatibility for existing configs', () => {
  const base: AiConfig = structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  const saved = validateAiConfig({magpie:{selectedModel:'my-claude/kimi',reasoningEffort:'medium'}},base);
  expect(saved.magpie.reasoningEffort).toBe('medium');
  expect(validateAiConfig({magpie:{selectedModel:'my-claude/glm'}},saved).magpie.reasoningEffort).toBeUndefined();
  expect(()=>validateAiConfig({magpie:{reasoningEffort:'arbitrary'}},saved)).toThrow();
  expect(()=>validateAiConfig({cli:{tool:'codex',model:'gpt',reasoningEffort:'high'}},base)).toThrow();
  expect(validateAiConfig({cli:{tool:'claude',model:'my-claude/kimi',reasoningEffort:'medium'}},base).cli.reasoningEffort).toBe('medium');
  expect(()=>validateAiConfig({cli:{tool:'claude',model:'my-claude/kimi',reasoningEffort:'medium',extraArgs:['--effort','high']}},base)).toThrow();
});

it('traditional same-gateway fallback has its own effort instead of inheriting the primary model setting', async () => {
  const {requests,gateway}=harness();
  const config=structuredClone(DEFAULT_APP_SETTINGS['ai.config']);
  config.activeProvider='magpie';
  config.magpie={selectedModel:'my-claude/kimi',gatewayUrlOverride:gateway,reasoningEffort:'medium'};
  config.fallback={enabled:true,mode:'magpie_model',magpieModel:'my-claude/glm',magpieReasoningEffort:'high',provider:'magpie'};
  const provider=new MagpieProvider({} as never,{
    fetch:async(_input,init) => {
      if(init?.method==='GET') return new Response(JSON.stringify({data:models}));
      requests.push(JSON.parse(String(init?.body)));
      return requests.length===1 ? new Response('mock unavailable',{status:503}) : new Response(JSON.stringify({choices:[{message:{content:'mock'}}]}));
    }
  });
  await new AiRouter({getSection:()=>config} as never,{} as never,{magpieProvider:provider}).generate(request);
  expect(requests.map(x=>[x.model,x.reasoning_effort])).toEqual([['my-claude/kimi','medium'],['my-claude/glm','high']]);
});
