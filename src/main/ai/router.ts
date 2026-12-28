import crypto from 'node:crypto';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import {
  AppError,
  CLI_TOOL_NAMES,
  ensureAiProfiles,
  formatSafeError,
  isProfileSameAsLegacyPrimary,
  syncTopLevelFromActiveProfile,
  ERROR_CODES,
  type AiConfig,
  type AiGenerateRequest,
  type AiGenerateResponse,
  type AiModelOption,
  type AiModelProfile,
  type AiProviderKind,
  type AiProviderTestResult,
  type CcSwitchDetectResult,
  type CcSwitchProviderConfig,
  type ImportCcSwitchProfileInput,
  type ImportCcSwitchProfileResult,
  type MagpieDetectResult,
  type PipelineAiProgress,
  type PromptsConfig,
  type PromptsUpdate
} from '@shared/types';
import type { SecretStore, SettingsRepository } from '../storage';
import { ApiProvider } from './api.provider';
import { CcSwitchProvider } from './cc-switch.provider';
import { CliProvider } from './cli.provider';
import { MagpieProvider } from './magpie.provider';
import { PromptManager } from './prompts';

const MAX_PROFILES = 50;

export function shouldTriggerFallback(error: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) return false;
  const seen = new Set<unknown>();
  let eligible = false;
  while (error && !seen.has(error)) {
    seen.add(error);
    if (error instanceof AppError) {
      if (['SSRF_BLOCKED', 'INVALID_INPUT', 'RESPONSE_TOO_LARGE'].includes(error.code))
        return false;
      if (['AI_PROVIDER_UNAVAILABLE', 'AI_GENERATION_FAILED'].includes(error.code)) eligible = true;
    }
    const e = error as { name?: string; message?: string; code?: string; cause?: unknown };
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name))
      eligible = true;
    if (
      /HTTP\s+(429|5\d\d)\b|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|timeout|超时|rate limit/i.test(
        String(e.message ?? error) + ' ' + e.code
      )
    )
      eligible = true;
    error = e.cause;
  }
  return eligible;
}

export function resolveFallbackTarget(config: AiConfig, primaryModel: string) {
  const f = config.fallback;
  if (f?.enabled !== true) return null;
  if (f.mode === 'magpie_model' && config.activeProvider === 'magpie') {
    const modelOverride = f.magpieModel.trim();
    if (modelOverride && modelOverride !== primaryModel.trim())
      return { provider: 'magpie' as const, modelOverride };
  }
  if (f.mode === 'provider' && f.provider !== config.activeProvider) {
    return {
      provider: f.provider,
      modelOverride: f.provider === 'cli' ? undefined : f.providerModelOverride?.trim() || undefined
    };
  }
  return null;
}

interface ExecutionTarget {
  profile?: AiModelProfile;
  provider: AiProviderKind;
  modelOverride?: string;
}

function defaultCcSwitchConfig(config: AiConfig): CcSwitchProviderConfig {
  return config.ccSwitch ?? { appType: '', providerId: '', model: '', useLocalProxy: false };
}

function configuredModelForTarget(target: ExecutionTarget, config: AiConfig): string {
  if (target.profile) {
    switch (target.profile.provider) {
      case 'magpie':
        return target.profile.magpie.selectedModel.trim();
      case 'cc_switch':
        return target.profile.ccSwitch.model.trim();
      case 'api':
        return target.profile.api.model.trim();
      case 'cli':
        return target.profile.cli.model?.trim() || `${target.profile.cli.tool}-cli`;
    }
  }
  switch (target.provider) {
    case 'magpie':
      return config.magpie.selectedModel.trim();
    case 'cc_switch':
      return defaultCcSwitchConfig(config).model.trim();
    case 'api':
      return config.api.model.trim();
    case 'cli':
      return config.cli.model?.trim() || `${config.cli.tool}-cli`;
  }
}

export interface AiRouterDeps {
  magpieProvider?: MagpieProvider;
  ccSwitchProvider?: CcSwitchProvider;
  apiProvider?: ApiProvider;
  cliProvider?: CliProvider;
  promptManager?: PromptManager;
}

export class AiRouter {
  private readonly settingsRepo: SettingsRepository;
  private readonly secretStore: SecretStore;
  private readonly magpieProvider: MagpieProvider;
  private readonly ccSwitchProvider: CcSwitchProvider;
  private readonly apiProvider: ApiProvider;
  private readonly cliProvider: CliProvider;
  private readonly promptManager: PromptManager;

  constructor(settingsRepo: SettingsRepository, secretStore: SecretStore, deps: AiRouterDeps = {}) {
    this.settingsRepo = settingsRepo;
    this.secretStore = secretStore;
    this.magpieProvider = deps.magpieProvider ?? new MagpieProvider(secretStore);
    this.apiProvider = deps.apiProvider ?? new ApiProvider(secretStore);
    this.ccSwitchProvider = deps.ccSwitchProvider ?? new CcSwitchProvider(this.apiProvider);
    this.cliProvider = deps.cliProvider ?? new CliProvider();
    this.promptManager = deps.promptManager ?? new PromptManager(settingsRepo);
  }

  getAiConfig(): AiConfig {
    return this.settingsRepo.getSection('ai.config', DEFAULT_APP_SETTINGS['ai.config']);
  }

  private findProfile(config: AiConfig, profileId: string): AiModelProfile | undefined {
    if (!Array.isArray(config.profiles)) return undefined;
    return config.profiles.find((p) => p.id === profileId);
  }

  private resolvePrimaryTarget(config: AiConfig): ExecutionTarget {
    if (config.activeProfileId) {
      const profile = this.findProfile(config, config.activeProfileId);
      if (profile) {
        return { profile, provider: profile.provider };
      }
    }
    return { provider: config.activeProvider };
  }

  private resolveFallbackExecution(
    config: AiConfig,
    primary: ExecutionTarget,
    primaryModel: string
  ): ExecutionTarget | null {
    const f = config.fallback;
    if (f?.enabled !== true) return null;

    if (config.fallbackProfileId) {
      const backupProfile = this.findProfile(config, config.fallbackProfileId);
      if (backupProfile && backupProfile.id !== primary.profile?.id) {
        if (!primary.profile && isProfileSameAsLegacyPrimary(backupProfile, config, primaryModel)) {
          return null;
        }
        return {
          profile: backupProfile,
          provider: backupProfile.provider,
          modelOverride: undefined
        };
      }
      return null;
    }

    const legacyTarget = resolveFallbackTarget(
      { ...config, activeProvider: primary.provider },
      primaryModel
    );
    if (!legacyTarget) return null;
    return {
      provider: legacyTarget.provider,
      modelOverride: legacyTarget.modelOverride
    };
  }

  detectMagpie(signal?: AbortSignal): Promise<MagpieDetectResult> {
    const config = this.getAiConfig();
    return this.magpieProvider.detect(config.magpie, signal);
  }

  detectCcSwitch(dbPath?: string): Promise<CcSwitchDetectResult> {
    return this.ccSwitchProvider.detect(dbPath);
  }

  async importCcSwitchProfile(
    input: ImportCcSwitchProfileInput
  ): Promise<ImportCcSwitchProfileResult> {
    const config = this.getAiConfig();
    const needsLegacyMigration = !Array.isArray(config.profiles) || config.profiles.length === 0;
    const ensured = needsLegacyMigration
      ? ensureAiProfiles(config)
      : {
          profiles: config.profiles!.map((p) => structuredClone(p)),
          activeProfileId: config.activeProfileId ?? null,
          fallbackProfileId: config.fallbackProfileId ?? null
        };
    if (ensured.profiles.length >= MAX_PROFILES) {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        `模型档案数量已达上限（最多 ${MAX_PROFILES} 个），请先删除不用的档案。`
      );
    }

    const runtime = await this.ccSwitchProvider.resolveRuntime({
      dbPath: input.dbPath,
      appType: input.appType,
      providerId: input.providerId,
      model: input.model ?? ''
    });

    const profileId = `ccs-${crypto.randomUUID().slice(0, 8)}`;
    const secretRef = `ai.profile.${profileId}`;
    const shouldSaveSecret = input.importSecretToStore !== false;
    let secretSaved = false;
    let warning: string | undefined;

    if (shouldSaveSecret && runtime.apiKey) {
      await this.secretStore.setSecret(secretRef, runtime.apiKey);
      secretSaved = true;
    } else if (shouldSaveSecret && !runtime.apiKey) {
      warning = '该 CC-Switch Provider 未包含 API Key / Token，已创建档案但需手动填写密钥。';
    }

    const now = new Date().toISOString();
    const profileName =
      input.profileName?.trim() || `${runtime.summary.name} (${runtime.summary.appType})`;
    const profile: AiModelProfile = {
      id: profileId,
      name: profileName.slice(0, 80),
      provider: 'api',
      api: {
        vendor: runtime.protocol,
        baseUrl: runtime.baseUrl,
        model: input.model?.trim() || runtime.defaultModel,
        secretRef,
        authHeaderMode: runtime.authHeaderMode
      },
      createdAt: now,
      updatedAt: now
    };

    const nextConfig: AiConfig = syncTopLevelFromActiveProfile({
      ...config,
      profiles: [...ensured.profiles, profile],
      activeProfileId: ensured.activeProfileId,
      fallbackProfileId: ensured.fallbackProfileId
    });
    try {
      await this.settingsRepo.setSection('ai.config', nextConfig);
    } catch (error) {
      if (secretSaved) {
        await this.secretStore.deleteSecret(secretRef).catch(() => {});
      }
      throw error;
    }

    return {
      profile,
      secretSaved,
      ...(warning ? { warning } : {})
    };
  }

  listClaudeModels(signal?: AbortSignal): Promise<AiModelOption[]> {
    const collectors = this.settingsRepo.getSection('collectors.config', DEFAULT_APP_SETTINGS['collectors.config']);
    return this.cliProvider.listClaudeModels(signal, collectors.aiSessions?.magpieBinaryPath);
  }

  async listModels(provider?: AiProviderKind, signal?: AbortSignal): Promise<AiModelOption[]> {
    const config = this.getAiConfig();
    const target = provider ?? config.activeProvider;
    switch (target) {
      case 'magpie':
        return this.magpieProvider.listModels(config.magpie, signal);
      case 'cc_switch':
        return this.ccSwitchProvider.listModels(defaultCcSwitchConfig(config), signal);
      case 'api':
        return this.apiProvider.listModels(config.api, signal);
      case 'cli':
        return [
          {
            id: config.cli.model?.trim() || `${config.cli.tool}-cli`,
            name: `${CLI_TOOL_NAMES[config.cli.tool]} CLI`,
            provider: 'cli'
          }
        ];
      default:
        throw new AppError(ERROR_CODES.INVALID_INPUT, `不支持的 AI Provider：${String(target)}`);
    }
  }

  async listProfileModels(profileId: string, signal?: AbortSignal): Promise<AiModelOption[]> {
    const config = this.getAiConfig();
    // The settings UI exposes legacy profiles before first saving; discovery is read-only.
    const profile = ensureAiProfiles(config).profiles.find((p) => p.id === profileId);
    if (!profile) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到模型档案：${profileId}`);
    }
    switch (profile.provider) {
      case 'magpie':
        return this.magpieProvider.listModels(profile.magpie, signal);
      case 'cc_switch':
        return this.ccSwitchProvider.listModels(profile.ccSwitch, signal);
      case 'api':
        return this.apiProvider.listModels(profile.api, signal);
      case 'cli':
        return [
          {
            id: profile.cli.model?.trim() || `${profile.cli.tool}-cli`,
            name: `${CLI_TOOL_NAMES[profile.cli.tool]} CLI`,
            provider: 'cli'
          }
        ];
    }
  }

  async testProvider(
    provider?: AiProviderKind,
    signal?: AbortSignal
  ): Promise<AiProviderTestResult> {
    const config = this.getAiConfig();
    const target = provider ?? config.activeProvider;
    switch (target) {
      case 'magpie':
        return this.magpieProvider.testConnection(config.magpie, signal);
      case 'cc_switch':
        return this.ccSwitchProvider.testConnection(defaultCcSwitchConfig(config), signal);
      case 'api':
        return this.apiProvider.testConnection(config.api, signal);
      case 'cli':
        return this.cliProvider.testConnection(config.cli, signal);
      default:
        throw new AppError(ERROR_CODES.INVALID_INPUT, `不支持的 AI Provider：${String(target)}`);
    }
  }

  async testProfile(profileId: string, signal?: AbortSignal): Promise<AiProviderTestResult> {
    const config = this.getAiConfig();
    const profile = this.findProfile(config, profileId);
    if (!profile) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到模型档案：${profileId}`);
    }
    switch (profile.provider) {
      case 'magpie':
        return this.magpieProvider.testConnection(profile.magpie, signal);
      case 'cc_switch':
        return this.ccSwitchProvider.testConnection(profile.ccSwitch, signal);
      case 'api':
        return this.apiProvider.testConnection(profile.api, signal);
      case 'cli':
        return this.cliProvider.testConnection(profile.cli, signal);
    }
  }

  async generate({ onProgress, ...request }: AiGenerateRequest): Promise<AiGenerateResponse> {
    const beforeSend = request.beforeSend;
    const config = this.getAiConfig();
    const primaryTarget = this.resolvePrimaryTarget(config);
    const primaryProvider = primaryTarget.provider;
    let primaryModel = (primaryProvider !== 'cli' ? request.model?.trim() : undefined) || configuredModelForTarget(primaryTarget, config);

    const invokeCli = (input: AiGenerateRequest, cli: AiConfig['cli']) => cli.reasoningEffort
      ? this.cliProvider.generate(input, cli, this.settingsRepo.getSection('collectors.config', DEFAULT_APP_SETTINGS['collectors.config']).aiSessions?.magpieBinaryPath)
      : this.cliProvider.generate(input, cli);
    const invokeTarget = (target: ExecutionTarget, input: AiGenerateRequest) => {
      if (target.profile) {
        switch (target.profile.provider) {
          case 'magpie':
            if (input === request && !primaryModel) {
              return this.magpieProvider.generate(input, target.profile.magpie, (id) => {
                primaryModel = id;
              });
            }
            return this.magpieProvider.generate(input, target.profile.magpie);
          case 'cc_switch':
            return this.ccSwitchProvider.generate(input, target.profile.ccSwitch);
          case 'api':
            return this.apiProvider.generate(input, target.profile.api);
          case 'cli':
            return invokeCli(input, target.profile.cli);
        }
      }
      switch (target.provider) {
        case 'magpie': {
          // The traditional same-gateway fallback has its own chosen model/effort.
          if (input !== request && config.fallback?.mode === 'magpie_model' && target.modelOverride) {
            return this.magpieProvider.generate(input, {
              ...config.magpie, selectedModel: target.modelOverride,
              reasoningEffort: config.fallback.magpieReasoningEffort || ''
            });
          }
          if (input === request && !primaryModel) {
            return this.magpieProvider.generate(input, config.magpie, (id) => {
              primaryModel = id;
            });
          }
          return this.magpieProvider.generate(input, config.magpie);
        }
        case 'cc_switch':
          return this.ccSwitchProvider.generate(input, defaultCcSwitchConfig(config));
        case 'api':
          return this.apiProvider.generate(input, config.api);
        case 'cli':
          return invokeCli(input, config.cli);
        default:
          throw new AppError(ERROR_CODES.INVALID_INPUT, '不支持的 AI 引擎');
      }
    };

    const notifyProgress = (progress: PipelineAiProgress) => {
      try {
        onProgress?.(progress);
      } catch {
        // 进度通知失败不能触发回退或覆盖生成结果。
      }
    };
    const engine = (target: ExecutionTarget, model?: string) => ({
      provider: target.provider,
      model: model ? formatSafeError(model) : undefined,
      profileName: target.profile && formatSafeError(target.profile.name)
    });
    const primaryMeta = {
      primaryProvider,
      ...(primaryTarget.profile
        ? {
            primaryProfileId: primaryTarget.profile.id,
            primaryProfileName: primaryTarget.profile.name
          }
        : {})
    };

    notifyProgress({ phase: 'primary', ...engine(primaryTarget, primaryModel) });
    try {
      request.signal?.throwIfAborted();
      beforeSend?.();
      const res = await invokeTarget(primaryTarget, request);
      notifyProgress({ phase: 'done', ...engine(primaryTarget, res.model || primaryModel) });
      return {
        ...res,
        ...primaryMeta,
        providerUsed: res.provider,
        modelUsed: res.model,
        primaryModel: res.model || primaryModel,
        ...(primaryTarget.profile
          ? {
              profileIdUsed: primaryTarget.profile.id,
              profileNameUsed: primaryTarget.profile.name
            }
          : {}),
        fallbackUsed: false
      };
    } catch (error) {
      const fallbackTarget = shouldTriggerFallback(error, request.signal)
        ? this.resolveFallbackExecution(config, primaryTarget, primaryModel)
        : null;
      if (!fallbackTarget) {
        notifyProgress({ phase: 'failed', ...engine(primaryTarget, primaryModel) });
        throw error;
      }
      const primaryError = formatSafeError(error);
      const fallbackFrom = {
        ...engine(primaryTarget, primaryModel),
        reason: primaryError.slice(0, 240)
      };
      const fallbackModel =
        fallbackTarget.modelOverride || configuredModelForTarget(fallbackTarget, config);
      const reportBackup = (phase: PipelineAiProgress['phase'], model = fallbackModel) =>
        notifyProgress({ phase, ...engine(fallbackTarget, model), fallbackFrom });
      reportBackup('fallback');
      // A failure or async wait on the main engine does not preserve consent.
      // Surface a revoked policy directly, rather than treating it as a model error.
      request.signal?.throwIfAborted();
      beforeSend?.();
      try {
        const res = await invokeTarget(fallbackTarget, {
          ...request,
          model: fallbackTarget.modelOverride
        });
        reportBackup('done', res.model || fallbackModel);
        return {
          ...res,
          ...primaryMeta,
          providerUsed: res.provider,
          modelUsed: res.model,
          primaryModel: primaryModel || '(auto)',
          ...(fallbackTarget.profile
            ? {
                profileIdUsed: fallbackTarget.profile.id,
                profileNameUsed: fallbackTarget.profile.name
              }
            : {}),
          fallbackUsed: true,
          fallbackReason: fallbackFrom.reason
        };
      } catch (failure) {
        reportBackup('failed');
        const fallbackError = formatSafeError(failure);
        throw new AppError(
          ERROR_CODES.AI_GENERATION_FAILED,
          '主引擎失败：' + primaryError + '。备用引擎失败：' + fallbackError,
          {
            primaryProvider,
            primaryModel,
            primaryProfileId: primaryTarget.profile?.id,
            fallbackProvider: fallbackTarget.provider,
            fallbackProfileId: fallbackTarget.profile?.id,
            fallbackModel: fallbackTarget.modelOverride,
            primaryError,
            fallbackError
          }
        );
      }
    }
  }

  getPrompts(): PromptsConfig {
    return this.promptManager.getPrompts();
  }

  savePrompts(input: PromptsUpdate): Promise<PromptsConfig> {
    return this.promptManager.savePrompts(input);
  }

  resetPrompts(): Promise<PromptsConfig> {
    return this.promptManager.resetPrompts();
  }
}
