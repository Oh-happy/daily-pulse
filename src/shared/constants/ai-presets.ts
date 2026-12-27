import type { ApiProviderConfig } from '../types/settings';

export interface AiServicePreset {
  id: string;
  label: string;
  vendor: ApiProviderConfig['vendor'];
  baseUrl: string;
  model: string;
  modelHint: string;
}

export const AI_SERVICE_PRESETS: readonly AiServicePreset[] = [
  { id: 'ark', label: '豆包 · 火山方舟（Ark）', vendor: 'openai', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-1-5-pro-32k', modelHint: '可填模型名或火山方舟接入点 Endpoint ID' },
  { id: 'dashscope', label: '通义千问 / 千问办公 · 阿里云百炼（DashScope）', vendor: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', modelHint: '例如 qwen-plus' },
  { id: 'deepseek', label: 'DeepSeek', vendor: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', modelHint: '例如 deepseek-chat' },
  { id: 'moonshot', label: 'Kimi · 月之暗面（Moonshot）', vendor: 'openai', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-auto', modelHint: '例如 moonshot-v1-auto' },
  { id: 'bigmodel', label: '智谱清言 / GLM（BigModel）', vendor: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-plus', modelHint: '例如 glm-4-plus' },
  { id: 'hunyuan', label: '腾讯混元（Hunyuan）', vendor: 'openai', baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'hunyuan-turbos-latest', modelHint: '例如 hunyuan-turbos-latest' },
  { id: 'minimax', label: 'MiniMax', vendor: 'openai', baseUrl: 'https://api.minimax.chat/v1', model: 'MiniMax-Text-01', modelHint: '例如 MiniMax-Text-01' },
  { id: 'siliconflow', label: '硅基流动（SiliconFlow）', vendor: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-72B-Instruct', modelHint: '例如 Qwen/Qwen2.5-72B-Instruct' },
  { id: 'openai', label: 'OpenAI 官方', vendor: 'openai', baseUrl: 'https://api.openai.com', model: 'gpt-4o-mini', modelHint: '例如 gpt-4o-mini' },
  { id: 'anthropic', label: 'Anthropic Claude', vendor: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-3-7-sonnet-20250219', modelHint: '例如 claude-3-7-sonnet-20250219' },
  { id: 'gemini', label: 'Google Gemini', vendor: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash', modelHint: '例如 gemini-2.5-flash' },
  { id: 'ollama', label: '本机 Ollama', vendor: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:14b', modelHint: '例如 qwen2.5:14b' }
];

export function apiDestination(api: ApiProviderConfig) {
  try {
    return api.vendor + ':' + new URL(api.baseUrl).origin;
  } catch {
    return api.vendor + ':invalid:' + api.baseUrl;
  }
}

export function changeApiDestination(previous: ApiProviderConfig, next: ApiProviderConfig) {
  if (apiDestination(previous) === apiDestination(next)) return next;
  return { ...next, secretRef: 'ai.profile.' + crypto.randomUUID(), authHeaderMode: undefined };
}
