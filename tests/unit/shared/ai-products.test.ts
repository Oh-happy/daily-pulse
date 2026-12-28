import { describe, expect, it } from 'vitest';
import { AI_SERVICE_PRESETS } from '@shared/constants/ai-presets';
import { AI_SESSION_LOCAL_SOURCES } from '@shared/constants/ai-local-sources';
import { detectAiProduct } from '@shared/constants/ai-products';

describe('mainstream AI presets and product detection', () => {
  it('provides all specified service presets with existing storage-compatible vendors', () => {
    expect(AI_SERVICE_PRESETS).toHaveLength(12);
    expect(AI_SERVICE_PRESETS.map((preset) => preset.baseUrl)).toEqual(expect.arrayContaining([
      'https://ark.cn-beijing.volces.com/api/v3',
      'https://dashscope.aliyuncs.com/compatible-mode/v1',
      'https://open.bigmodel.cn/api/paas/v4',
      'https://api.hunyuan.cloud.tencent.com/v1',
      'https://api.minimax.chat/v1',
      'https://api.siliconflow.cn/v1'
    ]));
    expect(new Set(AI_SERVICE_PRESETS.map((preset) => preset.vendor))).toEqual(new Set(['openai', 'anthropic', 'gemini', 'ollama']));
    expect(AI_SERVICE_PRESETS.every((preset) => preset.label && preset.model && preset.modelHint)).toBe(true);
  });

  it('enables every local source for legacy defaults and covers all listed products', () => {
    expect(Object.keys(AI_SESSION_LOCAL_SOURCES)).toEqual([
      'orca', 'claudeCode', 'codex', 'antigravity', 'cursor', 'workbuddy', 'trae', 'windsurf',
      'qwenCode', 'geminiCli', 'opencode', 'doubao', 'qianwen', 'chatgpt', 'claudeDesktop'
    ]);
    expect(Object.values(AI_SESSION_LOCAL_SOURCES).every(Boolean)).toBe(true);
    for (const [appName, id] of [
      ['CodeBuddy', 'workbuddy'], ['通义千问', 'qianwen'], ['腾讯元宝', 'yuanbao'],
      ['Moonshot Kimi', 'kimi'], ['深度求索', 'deepseek'], ['智谱清言', 'zhipu'],
      ['文小言', 'wenxin'], ['秘塔 AI', 'metaso'], ['ChatGPT', 'chatgpt'],
      ['Claude Desktop', 'claude'], ['Trae', 'trae'], ['Windsurf', 'windsurf'],
      ['Antigravity', 'antigravity'], ['agy.exe', 'antigravity'], ['Perplexity', 'perplexity'], ['NotebookLM', 'notebooklm'],
      ['Gemini', 'gemini'], ['GitHub Copilot', 'copilot'], ['Qwen Code', 'qwenCode'],
      ['Gemini CLI', 'geminiCli'], ['OpenCode', 'opencode']
    ] as const) expect(detectAiProduct(appName)?.id).toBe(id);
    expect(detectAiProduct('浏览器', '豆包 - AI 助手')?.id).toBe('doubao');
    expect(detectAiProduct('')).toBeNull();
  });
});
