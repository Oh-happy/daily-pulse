export type AiProductCategory = 'coding' | 'office' | 'chat';

export interface AiProduct {
  id: string;
  label: string;
  category: AiProductCategory;
}

type ProductRule = AiProduct & { pattern: RegExp };

// CLI / coding products precede their broader chat product family.
const rules: readonly ProductRule[] = [
  { id: 'workbuddy', label: 'WorkBuddy / CodeBuddy', category: 'coding', pattern: /(?:work|code)buddy/i },
  { id: 'qwenCode', label: 'Qwen Code', category: 'coding', pattern: /qwen[\s._-]*code/i },
  { id: 'geminiCli', label: 'Gemini CLI', category: 'coding', pattern: /gemini[\s._-]*cli/i },
  { id: 'opencode', label: 'OpenCode', category: 'coding', pattern: /opencode/i },
  { id: 'doubao', label: '豆包', category: 'office', pattern: /doubao|豆包/i },
  { id: 'qianwen', label: '千问办公 / 通义千问', category: 'office', pattern: /千问|通义|tongyi|qwen/i },
  { id: 'yuanbao', label: '腾讯元宝', category: 'office', pattern: /元宝|yuanbao/i },
  { id: 'kimi', label: 'Kimi', category: 'office', pattern: /kimi|moonshot/i },
  { id: 'deepseek', label: 'DeepSeek', category: 'chat', pattern: /deepseek|深度求索/i },
  { id: 'zhipu', label: '智谱清言', category: 'office', pattern: /智谱|清言|chatglm|zhipu/i },
  { id: 'wenxin', label: '文心一言 / 文小言', category: 'office', pattern: /文心|文小言|yiyan/i },
  { id: 'metaso', label: '秘塔 AI', category: 'office', pattern: /秘塔|metaso/i },
  { id: 'chatgpt', label: 'ChatGPT', category: 'chat', pattern: /chatgpt|openai\.chat/i },
  { id: 'claude', label: 'Claude', category: 'chat', pattern: /claude/i },
  { id: 'cursor', label: 'Cursor', category: 'coding', pattern: /cursor/i },
  { id: 'trae', label: 'Trae', category: 'coding', pattern: /trae/i },
  { id: 'windsurf', label: 'Windsurf', category: 'coding', pattern: /windsurf/i },
  { id: 'antigravity', label: 'Antigravity', category: 'coding', pattern: /antigravity|\bagy(?:\.exe)?\b/i },
  { id: 'orca', label: 'Orca / Magpie', category: 'coding', pattern: /orca|magpie/i },
  { id: 'perplexity', label: 'Perplexity', category: 'office', pattern: /perplexity/i },
  { id: 'notebooklm', label: 'NotebookLM', category: 'office', pattern: /notebooklm/i },
  { id: 'gemini', label: 'Gemini', category: 'chat', pattern: /gemini/i },
  { id: 'copilot', label: 'Copilot', category: 'coding', pattern: /copilot/i }
];

export function detectAiProduct(appName: string, windowTitle?: string): AiProduct | null {
  if (typeof appName !== 'string') return null;
  const title = typeof windowTitle === 'string' ? windowTitle : '';
  const match = rules.find((rule) => rule.pattern.test(appName) || rule.pattern.test(title));
  if (match?.id === 'trae' && !/(?:^|[^a-z])trae(?:[^a-z]|$)/i.test(appName) && !title) return null;
  return match ? { id: match.id, label: match.label, category: match.category } : null;
}
