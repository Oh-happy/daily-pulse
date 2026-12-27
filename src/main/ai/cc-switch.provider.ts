import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  type AiGenerateRequest,
  type AiGenerateResponse,
  type AiModelOption,
  type AiProviderTestResult,
  type CcSwitchDetectResult,
  type CcSwitchProviderConfig
} from '@shared/types';
import type { ApiProvider, ResolvedApiCredentials } from './api.provider';
import { CcSwitchReader, type ResolvedCcSwitchRuntime } from './cc-switch.reader';

export interface CcSwitchProviderDeps {
  reader?: CcSwitchReader;
}

function toCredentials(
  runtime: ResolvedCcSwitchRuntime,
  config: CcSwitchProviderConfig
): ResolvedApiCredentials {
  return {
    vendor: runtime.protocol,
    baseUrl: runtime.baseUrl,
    model: config.model?.trim() || runtime.defaultModel,
    apiKey: runtime.apiKey,
    authHeaderMode: runtime.authHeaderMode
  };
}

export class CcSwitchProvider {
  private readonly apiProvider: ApiProvider;
  readonly reader: CcSwitchReader;

  constructor(apiProvider: ApiProvider, deps: CcSwitchProviderDeps = {}) {
    this.apiProvider = apiProvider;
    this.reader = deps.reader ?? new CcSwitchReader();
  }

  detect(dbPath?: string): Promise<CcSwitchDetectResult> {
    return this.reader.detect(dbPath);
  }

  resolveRuntime(config: CcSwitchProviderConfig): Promise<ResolvedCcSwitchRuntime> {
    return this.reader.resolveRuntime(config);
  }

  async listModels(config: CcSwitchProviderConfig, signal?: AbortSignal): Promise<AiModelOption[]> {
    const runtime = await this.reader.resolveRuntime(config);
    const seen = new Set<string>();
    const options: AiModelOption[] = [];

    const pushOption = (opt: AiModelOption) => {
      const id = opt.id.trim();
      if (!id || seen.has(id)) return;
      seen.add(id);
      options.push({ ...opt, id, provider: 'cc_switch' });
    };

    for (const modelId of runtime.summary.models) {
      pushOption({
        id: modelId,
        name: modelId,
        provider: 'cc_switch',
        ownedBy: runtime.summary.appType
      });
    }

    if (runtime.summary.hasCredential) {
      try {
        const remoteModels = await this.apiProvider.listModelsWithCredentials(
          toCredentials(runtime, config),
          signal,
          'cc_switch'
        );
        for (const model of remoteModels) {
          pushOption(model);
        }
      } catch (error) {
        // Propagate SSRF/redirect errors; gracefully fall back to static list on other errors.
        if (error instanceof AppError && error.code === ERROR_CODES.SSRF_BLOCKED) {
          throw error;
        }
      }
    }

    return options;
  }

  async generate(
    request: AiGenerateRequest,
    config: CcSwitchProviderConfig
  ): Promise<AiGenerateResponse> {
    const runtime = await this.reader.resolveRuntime(config);
    if (!runtime.apiKey) {
      throw new AppError(
        ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
        `CC-Switch Provider「${runtime.summary.name}」未包含可用 API Key / Token`
      );
    }
    const creds = toCredentials(runtime, config);
    const model = request.model?.trim() || creds.model?.trim();
    if (!model) {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        `CC-Switch Provider「${runtime.summary.name}」未指定模型 ID`
      );
    }
    return this.apiProvider.generateWithCredentials(
      { ...request, model },
      creds,
      'cc_switch'
    );
  }

  async testConnection(
    config: CcSwitchProviderConfig,
    signal?: AbortSignal
  ): Promise<AiProviderTestResult> {
    try {
      const runtime = await this.reader.resolveRuntime(config);
      if (!runtime.apiKey) {
        return {
          ok: false,
          provider: 'cc_switch',
          message: `CC-Switch Provider「${runtime.summary.name}」缺少 API Key / Token 凭据`
        };
      }
      const creds = toCredentials(runtime, config);
      const testRes = await this.apiProvider.testWithCredentials(creds, signal, 'cc_switch');
      if (testRes.ok) {
        return {
          ...testRes,
          provider: 'cc_switch',
          message: `CC-Switch（${runtime.summary.name}）${testRes.message}`,
          details: {
            ...testRes.details,
            appType: runtime.summary.appType,
            providerId: runtime.summary.providerId,
            protocol: runtime.protocol
          }
        };
      }

      // Some relay gateways return 404/405/501 on /models while chat completions work normally.
      if (/HTTP\s+(404|405|501)\b/i.test(testRes.message) && creds.model.trim()) {
        try {
          const probe = await this.apiProvider.generateWithCredentials(
            {
              systemPrompt: 'Reply with OK.',
              userPrompt: 'ping',
              model: creds.model,
              maxTokens: 16,
              signal
            },
            creds,
            'cc_switch'
          );
          return {
            ok: true,
            provider: 'cc_switch',
            model: probe.model,
            message: `CC-Switch（${runtime.summary.name}）探活成功（模型：${probe.model}）`,
            details: {
              appType: runtime.summary.appType,
              providerId: runtime.summary.providerId,
              protocol: runtime.protocol,
              mode: 'minimal_completion'
            }
          };
        } catch (probeError) {
          return {
            ok: false,
            provider: 'cc_switch',
            message: `CC-Switch（${runtime.summary.name}）探活失败：${formatSafeError(probeError)}`
          };
        }
      }

      return {
        ...testRes,
        provider: 'cc_switch',
        message: `CC-Switch（${runtime.summary.name}）${testRes.message}`
      };
    } catch (error) {
      return {
        ok: false,
        provider: 'cc_switch',
        message: `CC-Switch 连接失败：${formatSafeError(error)}`
      };
    }
  }
}
