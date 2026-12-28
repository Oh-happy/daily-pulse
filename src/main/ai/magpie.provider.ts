import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  sanitizeSensitiveText,
  type AiConfig,
  type AiGenerateRequest,
  type AiGenerateResponse,
  type AiModelOption,
  isReasoningEffort,
  type AiProviderTestResult,
  type MagpieDetectResult
} from '@shared/types';
import type { SecretStore } from '../storage';
import {
  combineSignals,
  isRedirectFetchError,
  readResponseTextWithLimit,
  type FetchLike
} from '../collectors/external/http-safety';

const execFileAsync = promisify(execFile);
const DETECT_TIMEOUT_MS = 8_000;
const GENERATE_TIMEOUT_MS = 180_000;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

export interface MagpieProviderDeps {
  fetch?: FetchLike;
  execFile?: (
    file: string,
    args: string[],
    options: { timeout: number; shell: false; windowsHide: boolean; encoding: 'utf8' }
  ) => Promise<{ stdout: string; stderr: string }>;
  readFile?: (filePath: string) => Promise<string>;
  platform?: NodeJS.Platform;
  homedir?: () => string;
  env?: NodeJS.ProcessEnv;
}

function normalizeGatewayUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function parseModelsPayload(payload: unknown): AiModelOption[] {
  const list =
    payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : Array.isArray(payload)
        ? payload
        : [];

  const options: AiModelOption[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!id) continue;
    const name = String(
      obj.magpie_label ?? obj.display_name ?? obj.name ?? id
    ).trim() || id;
    const ownedBy = typeof obj.owned_by === 'string' ? obj.owned_by : undefined;
    const contextLength =
      typeof obj.context_length === 'number' && Number.isFinite(obj.context_length)
        ? obj.context_length
        : undefined;
    const rawEfforts = Array.isArray(obj.reasoning_levels)
      ? obj.reasoning_levels
      : Array.isArray(obj.supported_reasoning_levels)
        ? obj.supported_reasoning_levels.map((level: unknown) =>
            level && typeof level === 'object' ? (level as { effort?: unknown }).effort : undefined)
        : undefined;
    const reasoningEfforts = rawEfforts?.filter(isReasoningEffort);
    options.push({
      id,
      name,
      provider: 'magpie',
      ownedBy,
      contextLength,
      ...(reasoningEfforts ? { reasoningEfforts: [...new Set(reasoningEfforts)] } : {})
    });
  }
  return options;
}

// Never collapse a security veto into a retryable AI_PROVIDER_UNAVAILABLE.
function rethrowUnsafeDetection(error: unknown) {
  if (error instanceof AppError &&
      ['SSRF_BLOCKED', 'INVALID_INPUT', 'RESPONSE_TOO_LARGE'].includes(error.code)) {
    throw error;
  }
}

export class MagpieProvider {
  private readonly secretStore: SecretStore;
  private readonly fetchImpl: FetchLike;
  private readonly execFileImpl: NonNullable<MagpieProviderDeps['execFile']>;
  private readonly readFileImpl: NonNullable<MagpieProviderDeps['readFile']>;
  private readonly platform: NodeJS.Platform;
  private readonly homedirFn: () => string;
  private readonly env: NodeJS.ProcessEnv;

  constructor(secretStore: SecretStore, deps: MagpieProviderDeps = {}) {
    this.secretStore = secretStore;
    this.fetchImpl = deps.fetch ?? fetch;
    this.execFileImpl =
      deps.execFile ??
      (async (file, args, options) => {
        const out = await execFileAsync(file, args, options);
        return { stdout: out.stdout, stderr: out.stderr };
      });
    this.readFileImpl = deps.readFile ?? ((filePath) => fs.promises.readFile(filePath, 'utf8'));
    this.platform = deps.platform ?? process.platform;
    this.homedirFn = deps.homedir ?? os.homedir;
    this.env = deps.env ?? process.env;
  }

  private getGatewayJsonPaths(): string[] {
    const home = this.homedirFn();
    const paths = [path.join(home, '.config', 'magpie', 'gateway.json')];
    if (this.platform === 'win32') {
      const userProfile = this.env.USERPROFILE;
      if (userProfile) {
        paths.push(path.join(userProfile, '.config', 'magpie', 'gateway.json'));
      }
      const appData = this.env.APPDATA;
      if (appData) {
        paths.push(path.join(appData, 'magpie', 'gateway.json'));
      }
    }
    return [...new Set(paths)];
  }

  private async buildHeaders(config: AiConfig['magpie']): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    const secretRef = config.gatewaySecretRef?.trim();
    if (secretRef) {
      const secret = await this.secretStore.getSecret(secretRef);
      if (secret) {
        headers.Authorization = `Bearer ${secret}`;
      }
    }
    return headers;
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
          '检测到未允许的 HTTP 重定向，已中止 Magpie 请求以防止凭据泄漏'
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
        `检测到未允许的 HTTP ${res.status} 重定向，已中止 Magpie 请求以防止凭据泄漏`
      );
    }

    return res;
  }

  private async fetchModels(
    gatewayUrl: string,
    config: AiConfig['magpie'],
    signal?: AbortSignal
  ): Promise<AiModelOption[]> {
    const headers = await this.buildHeaders(config);
    const res = await this.fetchNoRedirect(`${gatewayUrl}/v1/models`, {
      method: 'GET',
      headers,
      signal: combineSignals(DETECT_TIMEOUT_MS, signal)
    });
    const rawText = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${sanitizeSensitiveText(rawText.slice(0, 300))}`);
    }
    const parsed: unknown = JSON.parse(rawText);
    return parseModelsPayload(parsed);
  }

  private async readFromGatewayJson(): Promise<{ url: string; version?: string } | null> {
    for (const filePath of this.getGatewayJsonPaths()) {
      try {
        const raw = await this.readFileImpl(filePath);
        const json = JSON.parse(raw) as Record<string, unknown>;
        const addrCandidate =
          (typeof json.url === 'string' && json.url) ||
          (typeof json.gatewayUrl === 'string' && json.gatewayUrl) ||
          (typeof json.addr === 'string' && json.addr) ||
          '';
        const url = normalizeGatewayUrl(addrCandidate);
        if (!url) continue;
        return {
          url,
          version: typeof json.version === 'string' ? json.version : undefined
        };
      } catch {
        // Try next candidate path.
      }
    }
    return null;
  }

  private async readFromCliStatus(): Promise<{ url: string; version?: string } | null> {
    const home = this.homedirFn();
    const binaries = [
      'magpie',
      path.join(home, '.local', 'bin', this.platform === 'win32' ? 'magpie.exe' : 'magpie')
    ];

    for (const binary of binaries) {
      try {
        const { stdout } = await this.execFileImpl(binary, ['status', '--json'], {
          timeout: DETECT_TIMEOUT_MS,
          shell: false,
          windowsHide: true,
          encoding: 'utf8'
        });
        const status = JSON.parse(stdout) as Record<string, unknown>;
        if (status.running !== true) {
          return null;
        }
        const addrCandidate =
          (typeof status.url === 'string' && status.url) ||
          (typeof status.gatewayUrl === 'string' && status.gatewayUrl) ||
          (typeof status.addr === 'string' && status.addr) ||
          (status.gateway && typeof status.gateway === 'object'
            ? String((status.gateway as Record<string, unknown>).url ?? (status.gateway as Record<string, unknown>).addr ?? '')
            : '');
        const url = normalizeGatewayUrl(addrCandidate);
        if (!url) continue;
        return {
          url,
          version: typeof status.version === 'string' ? status.version : undefined
        };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT') {
          continue;
        }
        return null;
      }
    }
    return null;
  }

  async detect(config: AiConfig['magpie'], signal?: AbortSignal): Promise<MagpieDetectResult> {
    if (config.gatewayUrlOverride?.trim()) {
      const normalized = normalizeGatewayUrl(config.gatewayUrlOverride);
      if (!normalized) {
        return {
          available: false,
          gatewayUrl: null,
          source: 'override',
          models: [],
          error: 'Magpie 网关覆盖地址格式无效'
        };
      }
      try {
        const models = await this.fetchModels(normalized, config, signal);
        return {
          available: true,
          gatewayUrl: normalized,
          source: 'override',
          models
        };
      } catch (error) {
        rethrowUnsafeDetection(error);
        return {
          available: false,
          gatewayUrl: normalized,
          source: 'override',
          models: [],
          error: formatSafeError(error)
        };
      }
    }

    let lastError: string | undefined;
    let firstGatewayUrl: string | null = null;
    let firstSource: MagpieDetectResult['source'] = 'none';

    const fromJson = await this.readFromGatewayJson();
    if (fromJson) {
      firstGatewayUrl = fromJson.url;
      firstSource = 'gateway_json';
      try {
        const models = await this.fetchModels(fromJson.url, config, signal);
        return {
          available: true,
          gatewayUrl: fromJson.url,
          source: 'gateway_json',
          version: fromJson.version,
          models
        };
      } catch (error) {
        rethrowUnsafeDetection(error);
        lastError = formatSafeError(error);
      }
    }

    const fromCli = await this.readFromCliStatus();
    if (fromCli && fromCli.url !== fromJson?.url) {
      if (!firstGatewayUrl) {
        firstGatewayUrl = fromCli.url;
        firstSource = 'cli_status';
      }
      try {
        const models = await this.fetchModels(fromCli.url, config, signal);
        return {
          available: true,
          gatewayUrl: fromCli.url,
          source: 'cli_status',
          version: fromCli.version,
          models
        };
      } catch (error) {
        rethrowUnsafeDetection(error);
        lastError = formatSafeError(error);
      }
    }

    return {
      available: false,
      gatewayUrl: firstGatewayUrl,
      source: firstSource,
      models: [],
      error:
        lastError ??
        '未检测到运行中的本机 Magpie 网关（请确认 Magpie 已启动或检查 gateway.json）'
    };
  }

  async listModels(config: AiConfig['magpie'], signal?: AbortSignal): Promise<AiModelOption[]> {
    const detected = await this.detect(config, signal);
    if (!detected.available) {
      throw new AppError(
        ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
        detected.error ?? 'Magpie 网关不可用'
      );
    }
    return detected.models;
  }

  async generate(
    request: AiGenerateRequest,
    config: AiConfig['magpie'],
    onModelSelected?: (model: string) => void
  ): Promise<AiGenerateResponse> {
    const detected = await this.detect(config, request.signal);
    if (!detected.available || !detected.gatewayUrl) {
      throw new AppError(
        ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
        detected.error ?? 'Magpie 网关不可用，未静默切换至其他付费 API'
      );
    }

    const model =
      request.model?.trim() ||
      config.selectedModel?.trim() ||
      detected.models[0]?.id ||
      '';
    if (!model) {
      throw new AppError(
        ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
        'Magpie 网关未返回可用模型，且未指定默认模型'
      );
    }

    onModelSelected?.(model);
    const headers = await this.buildHeaders(config);
    const body: Record<string, unknown> = {
      model,
      stream: false,
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt }
      ]
    };
    // Explicit effort applies only to its configured model, never an unrelated request override.
    const effort = model === config.selectedModel?.trim() ? config.reasoningEffort : '';
    if (effort) {
      const selected = detected.models.find((item) => item.id === model);
      if (!isReasoningEffort(effort) || !selected?.reasoningEfforts?.includes(effort)) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '所选 Magpie 模型已不支持该推理强度，请刷新模型目录并重新设置。');
      }
      // Magpie's integration docs define reasoning_effort for OpenAI Chat Completions.
      body.reasoning_effort = effort;
    }
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;

    let payload: {
      model?: string;
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    try {
      request.beforeSend?.();
      const res = await this.fetchNoRedirect(`${detected.gatewayUrl}/v1/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: combineSignals(GENERATE_TIMEOUT_MS, request.signal)
      });
      const status = res.status;
      const rawText = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);
      if (!res.ok) {
        throw new AppError(
          ERROR_CODES.AI_GENERATION_FAILED,
          `Magpie 生成失败（HTTP ${status}）：${sanitizeSensitiveText(rawText.slice(0, 400))}`
        );
      }
      payload = JSON.parse(rawText) as typeof payload;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        ERROR_CODES.AI_GENERATION_FAILED,
        `Magpie 调用失败：${formatSafeError(error)}`
      );
    }
    const rawContent = payload.choices?.[0]?.message?.content;
    const content =
      typeof rawContent === 'string'
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent
              .map((part) => (typeof part === 'string' ? part : (part as { text?: string })?.text ?? ''))
              .join('')
          : '';

    if (!content.trim()) {
      throw new AppError(ERROR_CODES.AI_GENERATION_FAILED, 'Magpie 返回了空内容');
    }

    return {
      content,
      provider: 'magpie',
      model: payload.model || model,
      usage: payload.usage
        ? {
            inputTokens: payload.usage.prompt_tokens,
            outputTokens: payload.usage.completion_tokens,
            totalTokens: payload.usage.total_tokens
          }
        : undefined
    };
  }

  async testConnection(
    config: AiConfig['magpie'],
    signal?: AbortSignal
  ): Promise<AiProviderTestResult> {
    const detected = await this.detect(config, signal);
    if (!detected.available) {
      return {
        ok: false,
        provider: 'magpie',
        message: detected.error ?? 'Magpie 网关不可用'
      };
    }
    const chosenModel = config.selectedModel?.trim() || detected.models[0]?.id;
    return {
      ok: true,
      provider: 'magpie',
      model: chosenModel,
      message: `Magpie 网关连接正常（${detected.gatewayUrl}，共 ${detected.models.length} 个模型）`,
      details: {
        gatewayUrl: detected.gatewayUrl,
        source: detected.source,
        modelCount: detected.models.length,
        version: detected.version
      }
    };
  }
}
