import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  sanitizeSensitiveText,
  type AiConfig,
  type AiGenerateRequest,
  type AiGenerateResponse,
  type AiModelOption,
  type AiProviderKind,
  type AiProviderTestResult,
  type CcSwitchAuthHeaderMode
} from '@shared/types';
import type { SecretStore } from '../storage';
import {
  combineSignals,
  isRedirectFetchError,
  readResponseTextWithLimit,
  type FetchLike
} from '../collectors/external/http-safety';

const REQUEST_TIMEOUT_MS = 180_000;
const MODELS_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const ANTHROPIC_VERSION = '2023-06-01';

const ANTHROPIC_PRESET_MODELS: AiModelOption[] = [
  { id: 'claude-3-5-sonnet-20241022', name: 'Claude 3.5 Sonnet', provider: 'api', ownedBy: 'anthropic' },
  { id: 'claude-3-7-sonnet-20250219', name: 'Claude 3.7 Sonnet', provider: 'api', ownedBy: 'anthropic' },
  { id: 'claude-3-5-haiku-20241022', name: 'Claude 3.5 Haiku', provider: 'api', ownedBy: 'anthropic' }
];

export interface ApiProviderDeps {
  fetch?: FetchLike;
}

export interface ResolvedApiCredentials {
  vendor: AiConfig['api']['vendor'];
  baseUrl: string;
  model: string;
  apiKey: string;
  authHeaderMode?: CcSwitchAuthHeaderMode;
}

function redactSecretLiteral(text: string, apiKey: string): string {
  const sanitized = sanitizeSensitiveText(text);
  return apiKey && apiKey.length >= 6 ? sanitized.split(apiKey).join('[REDACTED]') : sanitized;
}

function formatSafeErrorWithKey(error: unknown, apiKey: string): string {
  const msg = formatSafeError(error);
  return apiKey && apiKey.length >= 6 ? msg.split(apiKey).join('[REDACTED]') : msg;
}

function buildAnthropicAuthHeaders(
  apiKey: string,
  authHeaderMode?: CcSwitchAuthHeaderMode
): Record<string, string> {
  const headers: Record<string, string> = {
    'anthropic-version': ANTHROPIC_VERSION
  };
  if (!apiKey) return headers;
  if (authHeaderMode === 'bearer') {
    headers.Authorization = `Bearer ${apiKey}`;
  } else {
    headers['x-api-key'] = apiKey;
  }
  return headers;
}

function normalizeBaseUrl(baseUrl: string, vendor: AiConfig['api']['vendor']): string {
  const defaultUrls: Record<AiConfig['api']['vendor'], string> = {
    openai: 'https://api.openai.com',
    anthropic: 'https://api.anthropic.com',
    gemini: 'https://generativelanguage.googleapis.com',
    ollama: 'http://127.0.0.1:11434'
  };
  return (baseUrl?.trim() || defaultUrls[vendor]).replace(/\/+$/, '');
}

function buildOpenAiEndpoint(baseUrl: string, suffix: '/models' | '/chat/completions'): string {
  return `${/\/v\d+$/i.test(baseUrl) ? baseUrl : `${baseUrl}/v1`}${suffix}`;
}

function buildAnthropicEndpoint(baseUrl: string, suffix: '/models' | '/messages'): string {
  return `${baseUrl.replace(/\/v1$/i, '')}/v1${suffix}`;
}

function buildGeminiEndpoint(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/v1beta$/i, '')}/v1beta${suffix}`;
}

export class ApiProvider {
  private readonly secretStore: SecretStore;
  private readonly fetchImpl: FetchLike;

  constructor(secretStore: SecretStore, deps: ApiProviderDeps = {}) {
    this.secretStore = secretStore;
    this.fetchImpl = deps.fetch ?? fetch;
  }

  private async resolveCredentials(config: AiConfig['api']): Promise<ResolvedApiCredentials> {
    const ref = config.secretRef?.trim() || 'ai.apiKey';
    const key = await this.secretStore.getSecret(ref);
    if (!key && config.vendor !== 'ollama') {
      throw new AppError(
        ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
        `未配置 ${config.vendor.toUpperCase()} API Key（secretRef: ${ref}）`
      );
    }
    return {
      vendor: config.vendor,
      baseUrl: config.baseUrl,
      model: config.model,
      apiKey: key ?? '',
      authHeaderMode: config.authHeaderMode
    };
  }

  private async fetchNoRedirect(url: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        ...init,
        redirect: 'error'
      });
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      if (isRedirectFetchError(error)) {
        throw new AppError(
          ERROR_CODES.SSRF_BLOCKED,
          '检测到未允许的 HTTP 重定向，已中止请求以防止 API Key 泄漏'
        );
      }
      throw error;
    }

    if (res.status >= 300 && res.status < 400) {
      try {
        await res.body?.cancel();
      } catch {
        // Ignore cancellation errors.
      }
      throw new AppError(
        ERROR_CODES.SSRF_BLOCKED,
        `检测到未允许的 HTTP ${res.status} 重定向，已中止请求以防止 API Key 泄漏`
      );
    }

    return res;
  }

  private async fetchAnthropicModelsStrict(
    baseUrl: string,
    apiKey: string,
    authHeaderMode?: CcSwitchAuthHeaderMode,
    signal?: AbortSignal,
    providerLabel: AiProviderKind = 'api'
  ): Promise<AiModelOption[]> {
    const res = await this.fetchNoRedirect(buildAnthropicEndpoint(baseUrl, '/models'), {
      method: 'GET',
      headers: buildAnthropicAuthHeaders(apiKey, authHeaderMode),
      signal: combineSignals(MODELS_TIMEOUT_MS, signal)
    });
    const rawText = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);
    if (!res.ok) {
      throw new Error(
        `Anthropic 模型接口错误（HTTP ${res.status}）：${redactSecretLiteral(rawText.slice(0, 300), apiKey)}`
      );
    }
    const data = JSON.parse(rawText) as {
      data?: Array<{ id?: string; display_name?: string }>;
    };
    return (data.data ?? [])
      .filter((m) => typeof m.id === 'string')
      .map((m) => ({
        id: m.id!,
        name: m.display_name || m.id!,
        provider: providerLabel,
        ownedBy: 'anthropic'
      }));
  }

  async listModels(config: AiConfig['api'], signal?: AbortSignal): Promise<AiModelOption[]> {
    const creds = await this.resolveCredentials(config);
    return this.listModelsWithCredentials(creds, signal, 'api');
  }

  async listModelsWithCredentials(
    creds: ResolvedApiCredentials,
    signal?: AbortSignal,
    providerLabel: AiProviderKind = 'api'
  ): Promise<AiModelOption[]> {
    const baseUrl = normalizeBaseUrl(creds.baseUrl, creds.vendor);
    const apiKey = creds.apiKey;

    try {
      if (creds.vendor === 'gemini') {
        const res = await this.fetchNoRedirect(buildGeminiEndpoint(baseUrl, '/models'), {
          method: 'GET',
          headers: apiKey ? { 'x-goog-api-key': apiKey } : {},
          signal: combineSignals(MODELS_TIMEOUT_MS, signal)
        });
        const rawText = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);
        if (!res.ok) {
          throw new Error(
            `Gemini 模型列表获取失败（HTTP ${res.status}）：${redactSecretLiteral(rawText.slice(0, 300), apiKey)}`
          );
        }
        const data = JSON.parse(rawText) as {
          models?: Array<{ name?: string; displayName?: string; inputTokenLimit?: number }>;
        };
        return (data.models ?? [])
          .filter((m) => typeof m.name === 'string')
          .map((m) => {
            const id = m.name!.replace(/^models\//, '');
            return {
              id,
              name: m.displayName || id,
              provider: providerLabel,
              ownedBy: 'google',
              contextLength: m.inputTokenLimit
            };
          });
      }

      if (creds.vendor === 'anthropic') {
        try {
          const list = await this.fetchAnthropicModelsStrict(
            baseUrl,
            apiKey,
            creds.authHeaderMode,
            signal,
            providerLabel
          );
          return list.length > 0
            ? list
            : ANTHROPIC_PRESET_MODELS.map((m) => ({ ...m, provider: providerLabel }));
        } catch (error) {
          if (error instanceof AppError) {
            throw error;
          }
          return ANTHROPIC_PRESET_MODELS.map((m) => ({ ...m, provider: providerLabel }));
        }
      }

      if (creds.vendor === 'ollama') {
        const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
        const tagsRes = await this.fetchNoRedirect(`${baseUrl}/api/tags`, {
          method: 'GET',
          headers,
          signal: combineSignals(MODELS_TIMEOUT_MS, signal)
        });
        if (tagsRes.ok) {
          const rawText = await readResponseTextWithLimit(tagsRes, MAX_RESPONSE_BYTES);
          const data = JSON.parse(rawText) as { models?: Array<{ name?: string; model?: string }> };
          return (data.models ?? [])
            .map((m) => m.name || m.model || '')
            .filter(Boolean)
            .map((id) => ({ id, name: id, provider: providerLabel, ownedBy: 'ollama' }));
        }
      }

      const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
      const res = await this.fetchNoRedirect(buildOpenAiEndpoint(baseUrl, '/models'), {
        method: 'GET',
        headers,
        signal: combineSignals(MODELS_TIMEOUT_MS, signal)
      });
      const rawText = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);
      if (!res.ok) {
        throw new Error(
          `模型列表获取失败（HTTP ${res.status}）：${redactSecretLiteral(rawText.slice(0, 300), apiKey)}`
        );
      }
      const data = JSON.parse(rawText) as {
        data?: Array<{ id?: string; owned_by?: string; context_length?: number }>;
      };
      return (data.data ?? [])
        .filter((m) => typeof m.id === 'string')
        .map((m) => ({
          id: m.id!,
          name: m.id!,
          provider: providerLabel,
          ownedBy: m.owned_by,
          contextLength: m.context_length
        }));
    } catch (error) {
      if (error instanceof AppError) {
        throw new AppError(error.code, formatSafeErrorWithKey(error, apiKey), error.details);
      }
      throw new AppError(
        ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
        formatSafeErrorWithKey(error, apiKey)
      );
    }
  }

  async generate(
    request: AiGenerateRequest,
    config: AiConfig['api']
  ): Promise<AiGenerateResponse> {
    const creds = await this.resolveCredentials(config);
    return this.generateWithCredentials(request, creds, 'api');
  }

  async generateWithCredentials(
    request: AiGenerateRequest,
    creds: ResolvedApiCredentials,
    providerLabel: AiProviderKind = 'api'
  ): Promise<AiGenerateResponse> {
    const baseUrl = normalizeBaseUrl(creds.baseUrl, creds.vendor);
    const apiKey = creds.apiKey;
    const model = request.model?.trim() || creds.model?.trim();
    if (!model) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '未指定 AI 模型名称');
    }

    const signal = combineSignals(REQUEST_TIMEOUT_MS, request.signal);

    try {
      request.beforeSend?.();
      if (creds.vendor === 'anthropic') {
        const res = await this.fetchNoRedirect(buildAnthropicEndpoint(baseUrl, '/messages'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...buildAnthropicAuthHeaders(apiKey, creds.authHeaderMode)
          },
          body: JSON.stringify({
            model,
            max_tokens: request.maxTokens ?? 4096,
            system: request.systemPrompt,
            temperature: request.temperature,
            messages: [{ role: 'user', content: request.userPrompt }]
          }),
          signal
        });
        const rawText = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);
        if (!res.ok) {
          throw new Error(
            `HTTP ${res.status}: ${redactSecretLiteral(rawText.slice(0, 400), apiKey)}`
          );
        }
        const data = JSON.parse(rawText) as {
          model?: string;
          content?: Array<{ type?: string; text?: string }>;
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        const content = (data.content ?? [])
          .filter((block) => block.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text!)
          .join('\n');
        if (!content.trim()) {
          throw new Error('Anthropic 返回了空内容');
        }
        const inputTokens = data.usage?.input_tokens;
        const outputTokens = data.usage?.output_tokens;
        return {
          content,
          provider: providerLabel,
          model: data.model || model,
          usage: data.usage
            ? {
                inputTokens,
                outputTokens,
                totalTokens:
                  inputTokens !== undefined && outputTokens !== undefined
                    ? inputTokens + outputTokens
                    : undefined
              }
            : undefined
        };
      }

      if (creds.vendor === 'gemini') {
        // Always pass Gemini API key via header, never in URL query string.
        const url = buildGeminiEndpoint(
          baseUrl,
          `/models/${encodeURIComponent(model)}:generateContent`
        );
        const generationConfig: Record<string, unknown> = {};
        if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
        if (request.maxTokens !== undefined) generationConfig.maxOutputTokens = request.maxTokens;

        const res = await this.fetchNoRedirect(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: request.systemPrompt }]
            },
            contents: [
              {
                role: 'user',
                parts: [{ text: request.userPrompt }]
              }
            ],
            generationConfig
          }),
          signal
        });
        const rawText = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);
        if (!res.ok) {
          throw new Error(
            `HTTP ${res.status}: ${redactSecretLiteral(rawText.slice(0, 400), apiKey)}`
          );
        }
        const data = JSON.parse(rawText) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            totalTokenCount?: number;
          };
        };
        const content = (data.candidates?.[0]?.content?.parts ?? [])
          .map((part) => part.text ?? '')
          .join('');
        if (!content.trim()) {
          throw new Error('Gemini 返回了空内容');
        }
        return {
          content,
          provider: providerLabel,
          model,
          usage: data.usageMetadata
            ? {
                inputTokens: data.usageMetadata.promptTokenCount,
                outputTokens: data.usageMetadata.candidatesTokenCount,
                totalTokens: data.usageMetadata.totalTokenCount
              }
            : undefined
        };
      }

      // OpenAI / Ollama (OpenAI-compatible endpoint with Ollama /api/chat fallback on 404).
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      const openAiBody: Record<string, unknown> = {
        model,
        stream: false,
        messages: [
          { role: 'system', content: request.systemPrompt },
          { role: 'user', content: request.userPrompt }
        ]
      };
      if (request.temperature !== undefined) openAiBody.temperature = request.temperature;
      if (request.maxTokens !== undefined) openAiBody.max_tokens = request.maxTokens;

      const res = await this.fetchNoRedirect(buildOpenAiEndpoint(baseUrl, '/chat/completions'), {
        method: 'POST',
        headers,
        body: JSON.stringify(openAiBody),
        signal
      });

      if (creds.vendor === 'ollama' && res.status === 404) {
        request.beforeSend?.();
        const nativeRes = await this.fetchNoRedirect(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            stream: false,
            messages: [
              { role: 'system', content: request.systemPrompt },
              { role: 'user', content: request.userPrompt }
            ]
          }),
          signal
        });
        const nativeText = await readResponseTextWithLimit(nativeRes, MAX_RESPONSE_BYTES);
        if (!nativeRes.ok) {
          throw new Error(
            `HTTP ${nativeRes.status}: ${redactSecretLiteral(nativeText.slice(0, 400), apiKey)}`
          );
        }
        const nativeData = JSON.parse(nativeText) as {
          model?: string;
          message?: { content?: string };
          prompt_eval_count?: number;
          eval_count?: number;
        };
        const nativeContent = nativeData.message?.content ?? '';
        if (!nativeContent.trim()) {
          throw new Error('Ollama 返回了空内容');
        }
        return {
          content: nativeContent,
          provider: providerLabel,
          model: nativeData.model || model,
          usage: {
            inputTokens: nativeData.prompt_eval_count,
            outputTokens: nativeData.eval_count,
            totalTokens:
              nativeData.prompt_eval_count !== undefined && nativeData.eval_count !== undefined
                ? nativeData.prompt_eval_count + nativeData.eval_count
                : undefined
          }
        };
      }

      const rawText = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);
      if (!res.ok) {
        throw new Error(
          `HTTP ${res.status}: ${redactSecretLiteral(rawText.slice(0, 400), apiKey)}`
        );
      }
      const data = JSON.parse(rawText) as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      const content = data.choices?.[0]?.message?.content ?? '';
      if (!content.trim()) {
        throw new Error('LLM API 返回了空内容');
      }
      return {
        content,
        provider: providerLabel,
        model: data.model || model,
        usage: data.usage
          ? {
              inputTokens: data.usage.prompt_tokens,
              outputTokens: data.usage.completion_tokens,
              totalTokens: data.usage.total_tokens
            }
          : undefined
      };
    } catch (error) {
      if (error instanceof AppError) {
        throw new AppError(error.code, formatSafeErrorWithKey(error, apiKey), error.details);
      }
      throw new AppError(
        ERROR_CODES.AI_GENERATION_FAILED,
        `${creds.vendor.toUpperCase()} API 调用失败：${formatSafeErrorWithKey(error, apiKey)}`
      );
    }
  }

  async testConnection(
    config: AiConfig['api'],
    signal?: AbortSignal
  ): Promise<AiProviderTestResult> {
    try {
      const creds = await this.resolveCredentials(config);
      return await this.testWithCredentials(creds, signal, 'api');
    } catch (error) {
      return {
        ok: false,
        provider: 'api',
        message: `${config.vendor.toUpperCase()} 连接失败：${formatSafeError(error)}`
      };
    }
  }

  async testWithCredentials(
    creds: ResolvedApiCredentials,
    signal?: AbortSignal,
    providerLabel: AiProviderKind = 'api'
  ): Promise<AiProviderTestResult> {
    try {
      const models =
        creds.vendor === 'anthropic'
          ? await this.fetchAnthropicModelsStrict(
              normalizeBaseUrl(creds.baseUrl, creds.vendor),
              creds.apiKey,
              creds.authHeaderMode,
              signal,
              providerLabel
            )
          : await this.listModelsWithCredentials(creds, signal, providerLabel);
      return {
        ok: true,
        provider: providerLabel,
        model: creds.model,
        message: `${creds.vendor.toUpperCase()} 连接正常（获取到 ${models.length} 个模型）`,
        details: { vendor: creds.vendor, modelCount: models.length }
      };
    } catch (error) {
      return {
        ok: false,
        provider: providerLabel,
        message: `${creds.vendor.toUpperCase()} 连接失败：${formatSafeErrorWithKey(error, creds.apiKey)}`
      };
    }
  }
}
