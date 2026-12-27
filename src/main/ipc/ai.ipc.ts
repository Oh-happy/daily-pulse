import path from 'node:path';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  AppError,
  ERROR_CODES,
  type AiModelOption,
  type AiProviderKind,
  type AiProviderTestResult,
  type CcSwitchDetectResult,
  type ImportCcSwitchProfileInput,
  type ImportCcSwitchProfileResult,
  type MagpieDetectResult,
  type PromptsConfig
} from '@shared/types';
import type { AiRouter } from '../ai';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

const VALID_PROVIDERS = new Set<AiProviderKind>(['magpie', 'cc_switch', 'api', 'cli']);
const MAX_PROMPT_CHARS = 100_000;

function requireAiRouter(deps: IpcDependencies): AiRouter {
  if (!deps.aiRouter) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, 'AI 引擎尚未初始化。');
  }
  return deps.aiRouter;
}

function validateOptionalProvider(provider: unknown): AiProviderKind | undefined {
  if (provider === undefined) {
    return undefined;
  }
  if (typeof provider !== 'string' || !VALID_PROVIDERS.has(provider as AiProviderKind)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, `不支持的 AI Provider：${String(provider)}`);
  }
  return provider as AiProviderKind;
}

function validateOptionalDbPath(dbPath: unknown): string | undefined {
  if (dbPath === undefined || dbPath === null || dbPath === '') {
    return undefined;
  }
  if (typeof dbPath !== 'string' || dbPath.includes('\0') || dbPath.length > 4096) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'CC-Switch 数据库路径格式无效。');
  }
  const trimmed = dbPath.trim();
  if (!trimmed) return undefined;
  if (!path.isAbsolute(trimmed)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '自定义 CC-Switch 路径必须为绝对路径。');
  }
  return trimmed;
}

function validateProfileId(profileId: unknown): string {
  if (
    typeof profileId !== 'string' ||
    !/^[a-zA-Z0-9._-]{1,64}$/.test(profileId.trim())
  ) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '模型档案 ID 格式无效。');
  }
  return profileId.trim();
}

function validateImportCcSwitchInput(raw: unknown): ImportCcSwitchProfileInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '导入参数必须为对象。');
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set([
    'dbPath',
    'appType',
    'providerId',
    'profileName',
    'model',
    'importSecretToStore'
  ]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `不支持的导入字段：${key}`);
    }
  }
  const appType = typeof obj.appType === 'string' ? obj.appType.trim() : '';
  const providerId = typeof obj.providerId === 'string' ? obj.providerId.trim() : '';
  if (!appType || appType.length > 128 || appType.includes('\0')) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'appType 无效。');
  }
  if (!providerId || providerId.length > 128 || providerId.includes('\0')) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'providerId 无效。');
  }
  const dbPath = validateOptionalDbPath(obj.dbPath);
  let profileName: string | undefined;
  if (obj.profileName !== undefined) {
    if (typeof obj.profileName !== 'string' || obj.profileName.trim().length > 80) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'profileName 长度不得超过 80 字符。');
    }
    profileName = obj.profileName.trim() || undefined;
  }
  let model: string | undefined;
  if (obj.model !== undefined) {
    if (typeof obj.model !== 'string' || obj.model.length > 512) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'model 长度不得超过 512 字符。');
    }
    model = obj.model.trim() || undefined;
  }
  if (obj.importSecretToStore !== undefined && typeof obj.importSecretToStore !== 'boolean') {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'importSecretToStore 必须为布尔值。');
  }
  return {
    ...(dbPath ? { dbPath } : {}),
    appType,
    providerId,
    ...(profileName ? { profileName } : {}),
    ...(model ? { model } : {}),
    ...(obj.importSecretToStore !== undefined
      ? { importSecretToStore: obj.importSecretToStore }
      : {})
  };
}

export function validatePromptsConfig(raw: unknown): PromptsConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'Prompt 模板配置必须为对象。');
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key !== 'dailyTemplate' && key !== 'monthlyTemplate') {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `不支持的 Prompt 字段：${key}`);
    }
  }
  if (typeof obj.dailyTemplate !== 'string' || typeof obj.monthlyTemplate !== 'string') {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'dailyTemplate 与 monthlyTemplate 必须为字符串。');
  }
  if (obj.dailyTemplate.length > MAX_PROMPT_CHARS || obj.monthlyTemplate.length > MAX_PROMPT_CHARS) {
    throw new AppError(
      ERROR_CODES.INVALID_INPUT,
      `Prompt 模板长度不得超过 ${MAX_PROMPT_CHARS} 字符。`
    );
  }
  return {
    dailyTemplate: obj.dailyTemplate,
    monthlyTemplate: obj.monthlyTemplate
  };
}

export function registerAiIpcHandlers(deps: IpcDependencies): void {
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.AI_DETECT_MAGPIE),
    async (): Promise<MagpieDetectResult> => {
      return requireAiRouter(deps).detectMagpie();
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.AI_DETECT_CC_SWITCH),
    async (_event, dbPath?: string): Promise<CcSwitchDetectResult> => {
      return requireAiRouter(deps).detectCcSwitch(validateOptionalDbPath(dbPath));
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.AI_IMPORT_CC_SWITCH_PROFILE),
    async (_event, input: ImportCcSwitchProfileInput): Promise<ImportCcSwitchProfileResult> => {
      return requireAiRouter(deps).importCcSwitchProfile(validateImportCcSwitchInput(input));
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.AI_TEST_PROFILE),
    async (_event, profileId: string): Promise<AiProviderTestResult> => {
      return requireAiRouter(deps).testProfile(validateProfileId(profileId));
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.AI_LIST_PROFILE_MODELS),
    async (_event, profileId: string): Promise<AiModelOption[]> => {
      return requireAiRouter(deps).listProfileModels(validateProfileId(profileId));
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.AI_LIST_MODELS),
    async (_event, provider?: AiProviderKind): Promise<AiModelOption[]> => {
      return requireAiRouter(deps).listModels(validateOptionalProvider(provider));
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.AI_TEST_PROVIDER),
    async (_event, provider?: AiProviderKind): Promise<AiProviderTestResult> => {
      return requireAiRouter(deps).testProvider(validateOptionalProvider(provider));
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.AI_GET_PROMPTS),
    (): PromptsConfig => {
      return requireAiRouter(deps).getPrompts();
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.AI_SAVE_PROMPTS),
    async (_event, input: PromptsConfig): Promise<PromptsConfig> => {
      const validated = validatePromptsConfig(input);
      return requireAiRouter(deps).savePrompts(validated);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.AI_RESET_PROMPTS),
    async (): Promise<PromptsConfig> => {
      return requireAiRouter(deps).resetPrompts();
    }
  );
}
