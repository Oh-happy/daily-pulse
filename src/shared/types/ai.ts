import type { AiModelProfile } from './settings';

export type AiProviderKind = 'magpie' | 'cc_switch' | 'api' | 'cli';
export type GenericApiVendor = 'openai' | 'anthropic' | 'gemini' | 'ollama';
export const CLI_TOOL_NAMES = {
  claude: 'Claude Code',
  codex: 'Codex',
  dsh: 'DeepSeek Harness'
} as const;
export type CliToolKind = keyof typeof CLI_TOOL_NAMES;
export type CcSwitchProtocol = 'anthropic' | 'openai' | 'gemini';
export type CcSwitchAuthHeaderMode = 'x-api-key' | 'bearer' | 'x-goog-api-key';

export interface CcSwitchProviderSummary {
  providerId: string;
  appType: string;
  name: string;
  protocol: CcSwitchProtocol;
  /** 仅展示脱敏后的协议 + 域名/路径前缀，绝不含 userinfo、query 密钥或 Token */
  baseUrlPreview: string;
  hasCredential: boolean;
  isCurrent: boolean;
  inFailoverQueue: boolean;
  sortIndex: number | null;
  defaultModel: string;
  models: string[];
  proxyEnabled: boolean;
  proxyUrl?: string;
  supported: boolean;
  unsupportedReason?: string;
}

export interface CcSwitchDetectResult {
  available: boolean;
  dbPath: string;
  isCustomPath: boolean;
  providers: CcSwitchProviderSummary[];
  hasUsageTable: boolean;
  error?: string;
}

export interface CcSwitchProviderConfig {
  /** 可选自定义 ~/.cc-switch 目录或 cc-switch.db 路径，留空走跨平台默认路径 */
  dbPath?: string;
  /** 复合键之一：如 'claude' | 'codex' | 'gemini' | 'dsh' */
  appType: string;
  /** 复合键之二：providers.id */
  providerId: string;
  /** 选定模型 ID；留空时使用该 Provider 默认模型 */
  model: string;
  /** 当 proxy_config 开启时，是否通过本地代理转发（默认 false，直连上游 baseUrl） */
  useLocalProxy?: boolean;
}

export interface ImportCcSwitchProfileInput {
  dbPath?: string;
  appType: string;
  providerId: string;
  /** 可选档案名称，留空默认 `${summary.name} (${summary.appType})` */
  profileName?: string;
  /** 可选默认模型，留空取 summary.defaultModel */
  model?: string;
  /** 是否在主进程直接把密钥加密写入 SecretStore（默认 true） */
  importSecretToStore?: boolean;
}

export interface ImportCcSwitchProfileResult {
  profile: AiModelProfile;
  secretSaved: boolean;
  warning?: string;
}

/** Magpie catalog vocabulary. Models advertise a subset, never assume all levels are supported. */
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] as const;
export type ReasoningEffort = typeof REASONING_EFFORTS[number];
export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === 'string' && (REASONING_EFFORTS as readonly string[]).includes(value);
}
export const CLAUDE_REASONING_EFFORTS: readonly ReasoningEffort[] = ['low','medium','high','xhigh','max'];

export interface AiModelOption {
  id: string;
  name: string;
  provider: AiProviderKind;
  ownedBy?: string;
  contextLength?: number;
  reasoningEfforts?: ReasoningEffort[];
}

interface ProgressEngine {
  provider: AiProviderKind;
  model?: string;
  profileName?: string;
}

export interface PipelineAiProgress extends ProgressEngine {
  phase: 'primary' | 'fallback' | 'done' | 'failed';
  fallbackFrom?: ProgressEngine & { reason: string };
}

export interface AiGenerateRequest {
  /** Internal hint for tool-free capture extraction. */
  captureSplit?: boolean;
  /** Isolate Wiki prompts from Claude Code tools and persisted coding sessions. */
  wikiJson?: boolean;
  /** 主进程内部使用，不传给 IPC 或模型提供方。 */
  onProgress?: (progress: PipelineAiProgress) => void;
  /** Revalidate the same approved data before the main or backup provider sends it. */
  beforeSend?: () => void;
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface AiRouting {
  fallbackUsed?: boolean;
  fallbackReason?: string;
  primaryProvider?: AiProviderKind;
  primaryModel?: string;
  providerUsed?: AiProviderKind;
  modelUsed?: string;
  /** v1.2 新增：档案级可观测性字段 */
  primaryProfileId?: string;
  primaryProfileName?: string;
  profileIdUsed?: string;
  profileNameUsed?: string;
}

export interface AiGenerateResponse extends AiRouting {
  content: string;
  provider: AiProviderKind;
  model: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export interface MagpieDetectResult {
  available: boolean;
  gatewayUrl: string | null;
  source: 'override' | 'gateway_json' | 'cli_status' | 'none';
  version?: string;
  models: AiModelOption[];
  error?: string;
}

export interface AiProviderTestResult {
  ok: boolean;
  provider: AiProviderKind;
  message: string;
  model?: string;
  details?: Record<string, unknown>;
}

export interface ListAiModelsOptions {
  provider?: AiProviderKind;
}
