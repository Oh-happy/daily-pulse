import { apiDestination } from '@shared/constants/ai-presets';
import { safeCliArg, validateCliBinary, validateCliModel, buildCliArgs } from '../ai/cli.provider';
import { saveCollectors } from './app-tracker.ipc';
import { validatePromptsConfig } from './ai.ipc';
import { requireInput } from './collector.ipc';
import fs from 'node:fs';
import path from 'node:path';
import { isSecureLink, type FeishuWorkspaceConfig } from '@shared/types';
import { updateMobileConfig } from './mobile-bridge.ipc';
import { DEFAULT_APP_SETTINGS, DEFAULT_FEISHU_WORKSPACE_CONFIG } from '@shared/constants/defaults';
import { isDailyMood, isDailyScore, normalizeDailyScores, normalizeCompletedDates, type HabitsConfig } from '@shared/habits';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  AppError,
  fallbackProblem,
  isReasoningEffort,
  syncTopLevelFromActiveProfile,
  validateGitSync,
  ERROR_CODES,
  sanitizeSensitiveText,
  type AiConfig,
  type AiModelProfile,
  type AiProviderKind,
  type ApiProviderConfig,
  type AppSettingsMap,
  type CcSwitchAuthHeaderMode,
  type CcSwitchProviderConfig,
  type CliProviderConfig,
  type MagpieProviderConfig,
  type SettingsSectionKey,
  type SystemConfig,
  type VaultConfig
} from '@shared/types';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

const SECRET_KEY_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const PROFILE_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const MAX_SECRET_VALUE_LEN = 16_384;
const MAX_PROFILES = 50;
const VALID_AI_PROVIDERS: readonly AiProviderKind[] = ['magpie', 'cc_switch', 'api', 'cli'];
const VALID_AUTH_HEADER_MODES: readonly CcSwitchAuthHeaderMode[] = [
  'x-api-key',
  'bearer',
  'x-goog-api-key'
];

function validateMagpieSection(
  raw: unknown,
  base: MagpieProviderConfig
): MagpieProviderConfig {
  if (!isNonEmptyPlainObject(raw)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'ai.config.magpie must be a plain object.');
  }
  const next: MagpieProviderConfig = structuredClone(base);
  for (const [field, val] of Object.entries(raw)) {
    if (field === 'gatewayUrlOverride') {
      if (val === '' || val === undefined) {
        delete next.gatewayUrlOverride;
      } else if (typeof val === 'string' && isHttpOrHttpsUrl(val.trim())) {
        next.gatewayUrlOverride = val.trim();
      } else {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'magpie.gatewayUrlOverride must be a valid http(s) URL.'
        );
      }
    } else if (field === 'selectedModel') {
      if (typeof val !== 'string' || val.length > 512) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'magpie.selectedModel must be a string <= 512 chars.'
        );
      }
      next.selectedModel = val.trim();
    } else if (field === 'reasoningEffort') {
      requireInput(val === undefined || val === '' || isReasoningEffort(val), 'Magpie 推理强度无效');
      next.reasoningEffort = val as MagpieProviderConfig['reasoningEffort'];
    } else if (field === 'gatewaySecretRef') {
      if (val === '' || val === undefined) {
        delete next.gatewaySecretRef;
      } else {
        next.gatewaySecretRef = assertValidSecretKey(val);
      }
    } else {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        `Unsupported ai.config.magpie field: ${field}`
      );
    }
  }
  if (!next.selectedModel || (next.selectedModel !== base.selectedModel && !('reasoningEffort' in raw))) {
    delete next.reasoningEffort;
  }
  return next;
}

function validateCcSwitchSection(
  raw: unknown,
  base: CcSwitchProviderConfig
): CcSwitchProviderConfig {
  if (!isNonEmptyPlainObject(raw)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'ai.config.ccSwitch must be a plain object.');
  }
  const next: CcSwitchProviderConfig = structuredClone(base);
  for (const [field, val] of Object.entries(raw)) {
    if (field === 'dbPath') {
      if (val === '' || val === undefined) {
        delete next.dbPath;
      } else if (
        typeof val === 'string' &&
        !val.includes('\0') &&
        val.length <= 4096 &&
        path.isAbsolute(val.trim())
      ) {
        next.dbPath = val.trim();
      } else {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'ccSwitch.dbPath must be an absolute path without null bytes.'
        );
      }
    } else if (field === 'appType') {
      if (typeof val !== 'string' || val.includes('\0') || val.length > 128) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'ccSwitch.appType must be a string <= 128 chars.'
        );
      }
      next.appType = val.trim();
    } else if (field === 'providerId') {
      if (typeof val !== 'string' || val.includes('\0') || val.length > 128) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'ccSwitch.providerId must be a string <= 128 chars.'
        );
      }
      next.providerId = val.trim();
    } else if (field === 'model') {
      if (typeof val !== 'string' || val.length > 512) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'ccSwitch.model must be a string <= 512 chars.'
        );
      }
      next.model = val.trim();
    } else if (field === 'useLocalProxy') {
      if (val === undefined) {
        delete next.useLocalProxy;
      } else if (typeof val === 'boolean') {
        next.useLocalProxy = val;
      } else {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'ccSwitch.useLocalProxy must be a boolean.'
        );
      }
    } else {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        `Unsupported ai.config.ccSwitch field: ${field}`
      );
    }
  }
  return next;
}

function validateApiSection(raw: unknown, base: ApiProviderConfig): ApiProviderConfig {
  if (!isNonEmptyPlainObject(raw)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'ai.config.api must be a plain object.');
  }
  const next: ApiProviderConfig = structuredClone(base);
  for (const [field, val] of Object.entries(raw)) {
    if (field === 'vendor') {
      if (!['openai', 'anthropic', 'gemini', 'ollama'].includes(String(val))) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'api.vendor must be openai, anthropic, gemini, or ollama.'
        );
      }
      next.vendor = val as ApiProviderConfig['vendor'];
    } else if (field === 'baseUrl') {
      if (typeof val !== 'string' || !isHttpOrHttpsUrl(val.trim())) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'api.baseUrl must be a valid http(s) URL.');
      }
      next.baseUrl = val.trim();
    } else if (field === 'model') {
      if (typeof val !== 'string' || val.length > 512) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'api.model must be a string <= 512 chars.');
      }
      next.model = val.trim();
    } else if (field === 'secretRef') {
      next.secretRef = assertValidSecretKey(val);
    } else if (field === 'authHeaderMode') {
      if (val === undefined || val === '') {
        delete next.authHeaderMode;
      } else if (
        typeof val === 'string' &&
        VALID_AUTH_HEADER_MODES.includes(val as CcSwitchAuthHeaderMode)
      ) {
        next.authHeaderMode = val as CcSwitchAuthHeaderMode;
      } else {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'api.authHeaderMode must be x-api-key, bearer, or x-goog-api-key.'
        );
      }
    } else {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `Unsupported ai.config.api field: ${field}`);
    }
  }
  return next;
}

function validateCliSection(raw: unknown, base: CliProviderConfig): CliProviderConfig {
  if (!isNonEmptyPlainObject(raw)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'ai.config.cli must be a plain object.');
  }
  const next: CliProviderConfig = structuredClone(base);
  for (const [field, val] of Object.entries(raw)) {
    if (field === 'tool') {
      const tool = typeof val === 'string' ? val.toLowerCase() : '';
      if (tool !== 'claude' && tool !== 'codex' && tool !== 'dsh') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'cli.tool must be claude, codex or dsh.');
      }
      next.tool = tool;
    } else if (field === 'model') {
      if (val === undefined) delete next.model;
      else next.model = validateCliModel(val);
    } else if (field === 'reasoningEffort') {
      requireInput(val === undefined || val === '' || isReasoningEffort(val), 'CLI 推理强度无效');
      next.reasoningEffort = val as CliProviderConfig['reasoningEffort'];
    } else if (field === 'binaryPath') {
      if (val === undefined || (typeof val === 'string' && !val.trim())) {
        delete next.binaryPath;
      } else if (typeof val === 'string') {
        next.binaryPath = validateCliBinary(val);
      } else {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'cli.binaryPath must be a string.');
      }
    } else if (field === 'extraArgs') {
      if (val === undefined) {
        delete next.extraArgs;
      } else if (
        !Array.isArray(val) ||
        val.length > 20 ||
        !val.every(safeCliArg)
      ) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'cli.extraArgs must be an array of safe strings.'
        );
      } else {
        next.extraArgs = [...val];
      }
    } else if (field === 'timeoutMs') {
      if (typeof val !== 'number' || !Number.isInteger(val) || val < 5_000 || val > 600_000) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          'cli.timeoutMs must be an integer between 5000 and 600000.'
        );
      }
      next.timeoutMs = val;
    } else {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `Unsupported ai.config.cli field: ${field}`);
    }
  }
  if (next.tool !== base.tool && !Object.prototype.hasOwnProperty.call(raw, 'model')) {
    delete next.model;
  }
  if ((next.tool !== base.tool || next.model !== base.model) && !('reasoningEffort' in raw)) delete next.reasoningEffort;
  buildCliArgs(next); // Validate conflict/unsupported model at save time as well as invocation.
  return next;
}

function validateProfiles(rawProfiles: unknown, defaults: AiConfig): AiModelProfile[] {
  if (!Array.isArray(rawProfiles)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'ai.config.profiles must be an array.');
  }
  if (rawProfiles.length > MAX_PROFILES) {
    throw new AppError(
      ERROR_CODES.INVALID_INPUT,
      `ai.config.profiles count must not exceed ${MAX_PROFILES}.`
    );
  }
  const seenIds = new Set<string>();
  const validated: AiModelProfile[] = [];
  for (const item of rawProfiles) {
    if (!isNonEmptyPlainObject(item)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'Each AI model profile must be a plain object.');
    }
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!PROFILE_ID_RE.test(id)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `Invalid AI model profile id: ${id}`);
    }
    if (seenIds.has(id)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `Duplicate AI model profile id: ${id}`);
    }
    seenIds.add(id);

    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (name.length < 1 || name.length > 80) {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        'AI model profile name must be 1..80 characters.'
      );
    }

    const provider = item.provider;
    if (typeof provider !== 'string' || !VALID_AI_PROVIDERS.includes(provider as AiProviderKind)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `Invalid profile provider: ${String(provider)}`);
    }

    const createdAt =
      typeof item.createdAt === 'string' && item.createdAt.length <= 64 ? item.createdAt : undefined;
    const updatedAt =
      typeof item.updatedAt === 'string' && item.updatedAt.length <= 64 ? item.updatedAt : undefined;
    const common = {
      id,
      name,
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {})
    };

    const allowedKeysByProvider: Record<AiProviderKind, string[]> = {
      magpie: ['id', 'name', 'provider', 'magpie', 'createdAt', 'updatedAt'],
      cc_switch: ['id', 'name', 'provider', 'ccSwitch', 'createdAt', 'updatedAt'],
      api: ['id', 'name', 'provider', 'api', 'createdAt', 'updatedAt'],
      cli: ['id', 'name', 'provider', 'cli', 'createdAt', 'updatedAt']
    };
    const allowedSet = new Set(allowedKeysByProvider[provider as AiProviderKind]);
    for (const key of Object.keys(item)) {
      if (!allowedSet.has(key)) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          `Unsupported field "${key}" for ${provider} profile.`
        );
      }
    }

    if (provider === 'magpie') {
      validated.push({
        ...common,
        provider: 'magpie',
        magpie: validateMagpieSection(item.magpie, defaults.magpie)
      });
    } else if (provider === 'cc_switch') {
      validated.push({
        ...common,
        provider: 'cc_switch',
        ccSwitch: validateCcSwitchSection(
          item.ccSwitch,
          defaults.ccSwitch ?? { appType: '', providerId: '', model: '', useLocalProxy: false }
        )
      });
    } else if (provider === 'api') {
      validated.push({
        ...common,
        provider: 'api',
        api: validateApiSection(item.api, defaults.api)
      });
    } else {
      validated.push({
        ...common,
        provider: 'cli',
        cli: validateCliSection(item.cli, defaults.cli)
      });
    }
  }
  return validated;
}

function isHttpOrHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) {
      return false;
    }
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function assertValidSecretKey(key: unknown): string {
  if (typeof key !== 'string' || !SECRET_KEY_RE.test(key.trim())) {
    throw new AppError(
      ERROR_CODES.INVALID_INPUT,
      '密钥键名格式无效（仅允许字母、数字、点、下划线、短横线）。'
    );
  }
  return key.trim();
}

export function validateAiConfig(raw: Record<string, unknown>, prev: AiConfig): AiConfig {
  const allowedTop = new Set([
    'activeProvider',
    'magpie',
    'ccSwitch',
    'api',
    'cli',
    'fallback',
    'profiles',
    'activeProfileId',
    'fallbackProfileId'
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedTop.has(key)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `Unsupported ai.config field: ${key}`);
    }
  }

  let next: AiConfig = structuredClone(prev);

  if (raw.activeProvider !== undefined) {
    if (
      typeof raw.activeProvider !== 'string' ||
      !VALID_AI_PROVIDERS.includes(raw.activeProvider as AiProviderKind)
    ) {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        'activeProvider must be magpie, cc_switch, api, or cli.'
      );
    }
    next.activeProvider = raw.activeProvider as AiProviderKind;
  }

  if (raw.magpie !== undefined) {
    next.magpie = validateMagpieSection(raw.magpie, next.magpie);
  }

  if (raw.ccSwitch !== undefined) {
    next.ccSwitch = validateCcSwitchSection(
      raw.ccSwitch,
      next.ccSwitch ?? { appType: '', providerId: '', model: '', useLocalProxy: false }
    );
  }

  if (raw.api !== undefined) {
    next.api = validateApiSection(raw.api, next.api);
  }

  if (raw.cli !== undefined) {
    next.cli = validateCliSection(raw.cli, next.cli);
  }

  if (raw.profiles !== undefined) {
    next.profiles = validateProfiles(raw.profiles, DEFAULT_APP_SETTINGS['ai.config']);
  }

  if (raw.activeProfileId !== undefined) {
    if (raw.activeProfileId === null || raw.activeProfileId === '') {
      next.activeProfileId = null;
    } else if (typeof raw.activeProfileId === 'string' && PROFILE_ID_RE.test(raw.activeProfileId.trim())) {
      const id = raw.activeProfileId.trim();
      if (!Array.isArray(next.profiles) || !next.profiles.some((p) => p.id === id)) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          `activeProfileId "${id}" does not exist in ai.config.profiles.`
        );
      }
      next.activeProfileId = id;
    } else {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'activeProfileId is invalid.');
    }
  } else if (
    next.activeProfileId &&
    (!Array.isArray(next.profiles) || !next.profiles.some((p) => p.id === next.activeProfileId))
  ) {
    next.activeProfileId = null;
  }

  if (raw.fallbackProfileId !== undefined) {
    if (raw.fallbackProfileId === null || raw.fallbackProfileId === '') {
      next.fallbackProfileId = null;
    } else if (
      typeof raw.fallbackProfileId === 'string' &&
      PROFILE_ID_RE.test(raw.fallbackProfileId.trim())
    ) {
      const id = raw.fallbackProfileId.trim();
      if (!Array.isArray(next.profiles) || !next.profiles.some((p) => p.id === id)) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          `fallbackProfileId "${id}" does not exist in ai.config.profiles.`
        );
      }
      next.fallbackProfileId = id;
    } else {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'fallbackProfileId is invalid.');
    }
  } else if (
    next.fallbackProfileId &&
    (!Array.isArray(next.profiles) || !next.profiles.some((p) => p.id === next.fallbackProfileId))
  ) {
    next.fallbackProfileId = null;
  }

  if (raw.fallback !== undefined) {
    const f = raw.fallback;
    requireInput(
      isNonEmptyPlainObject(f) &&
        Object.getPrototypeOf(f) === Object.prototype &&
        Object.keys(f).every((k) =>
          ['enabled', 'mode', 'magpieModel', 'provider', 'providerModelOverride', 'magpieReasoningEffort'].includes(k)
        ) &&
        typeof f.enabled === 'boolean' &&
        (f.mode === 'magpie_model' || f.mode === 'provider') &&
        typeof f.magpieModel === 'string' &&
        f.magpieModel.length <= 512 &&
        (f.magpieReasoningEffort === undefined || f.magpieReasoningEffort === '' || isReasoningEffort(f.magpieReasoningEffort)) &&
        typeof f.provider === 'string' &&
        VALID_AI_PROVIDERS.includes(f.provider as AiProviderKind) &&
        (f.providerModelOverride === undefined ||
          (typeof f.providerModelOverride === 'string' && f.providerModelOverride.length <= 512)),
      '备用引擎配置无效'
    );
    next.fallback = { ...f } as unknown as AiConfig['fallback'];
    if (next.fallback && (!next.fallback.magpieModel || (next.fallback.magpieModel !== prev.fallback?.magpieModel && !('magpieReasoningEffort' in f)))) {
      delete next.fallback.magpieReasoningEffort;
    }
  }

  next = syncTopLevelFromActiveProfile(next);
  // A profile switch also rewrites the legacy top-level API config.
  const destinations = new Map<string, string>();
  for (const config of [prev, next]) {
    const apis = [config.api, ...(config.profiles ?? []).flatMap(p => p.provider === 'api' ? [p.api] : [])];
    for (const api of apis) {
      const ref = api.secretRef.trim() || 'ai.apiKey';
      const destination = apiDestination(api);
      if (config === next && destinations.has(ref) && destinations.get(ref) !== destination) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '服务商或地址已变更，请使用独立密钥槽并重新填写 API Key。');
      }
      destinations.set(ref, destination);
    }
  }

  const problem = fallbackProblem(next);
  if (problem) throw new AppError(ERROR_CODES.INVALID_INPUT, problem);
  return next;
}

const VALID_SECTIONS = new Set<SettingsSectionKey>(
  Object.keys(DEFAULT_APP_SETTINGS) as SettingsSectionKey[]
);
const VALID_SYSTEM_CONFIG_KEYS = new Set<keyof SystemConfig>([
  'minimizeToTray',
  'autoStart',
  'quickNoteShortcut',
  'quickNotePasteShortcut',
  'theme',
  'language'
]);
const VALID_THEMES = new Set<SystemConfig['theme']>(['light', 'dark', 'system']);

function isNonEmptyPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  return Object.keys(value).length > 0;
}

function validateAndMergeSystemConfig(
  prev: SystemConfig,
  raw: Record<string, unknown>
): SystemConfig {
  const merged: SystemConfig = {
    ...DEFAULT_APP_SETTINGS['system.config'],
    ...prev
  };

  for (const [field, fieldValue] of Object.entries(raw)) {
    if (!VALID_SYSTEM_CONFIG_KEYS.has(field as keyof SystemConfig)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `Unsupported system.config field: ${field}`);
    }
    if (fieldValue === undefined) {
      continue;
    }

    switch (field as keyof SystemConfig) {
      case 'minimizeToTray':
        if (typeof fieldValue !== 'boolean') {
          throw new AppError(ERROR_CODES.INVALID_INPUT, 'minimizeToTray must be a boolean.');
        }
        merged.minimizeToTray = fieldValue;
        break;
      case 'autoStart':
        if (typeof fieldValue !== 'boolean') {
          throw new AppError(ERROR_CODES.INVALID_INPUT, 'autoStart must be a boolean.');
        }
        merged.autoStart = fieldValue;
        break;
      case 'quickNoteShortcut':
        if (typeof fieldValue !== 'string' || fieldValue.trim().length === 0) {
          throw new AppError(
            ERROR_CODES.INVALID_INPUT,
            'quickNoteShortcut must be a non-empty string.'
          );
        }
        merged.quickNoteShortcut = fieldValue.trim();
        break;
      case 'quickNotePasteShortcut':
        if (typeof fieldValue !== 'string' || fieldValue.length > 96) {
          throw new AppError(ERROR_CODES.INVALID_INPUT, '粘贴快捷键格式无效。');
        }
        merged.quickNotePasteShortcut = fieldValue.trim();
        break;
      case 'theme':
        if (
          typeof fieldValue !== 'string' ||
          !VALID_THEMES.has(fieldValue as SystemConfig['theme'])
        ) {
          throw new AppError(
            ERROR_CODES.INVALID_INPUT,
            "theme must be one of 'light', 'dark', or 'system'."
          );
        }
        merged.theme = fieldValue as SystemConfig['theme'];
        break;
      case 'language':
        if (typeof fieldValue !== 'string' || fieldValue.trim().length === 0) {
          throw new AppError(ERROR_CODES.INVALID_INPUT, 'language must be a non-empty string.');
        }
        merged.language = fieldValue.trim();
        break;
    }
  }

  return merged;
}

export function registerSettingsIpcHandlers(deps: IpcDependencies): void {
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.SETTINGS_GET_ALL), (): AppSettingsMap => {
    return deps.settingsRepo.getAll();
  });

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SETTINGS_UPDATE_SECTION),
    async <K extends SettingsSectionKey>(
      _event: Electron.IpcMainInvokeEvent,
      key: K,
      value: AppSettingsMap[K],
      ...extra: unknown[]
    ): Promise<AppSettingsMap[K]> => {
      if (!VALID_SECTIONS.has(key)) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          `Unsupported settings section: ${String(key)}`
        );
      }
      if (!isNonEmptyPlainObject(value)) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          `Settings value for section "${String(key)}" must be a non-empty plain object.`
        );
      }

      if (key === 'mobileBridge.config') {
        requireInput(extra.length === 0);
        return await updateMobileConfig(deps, value as AppSettingsMap['mobileBridge.config']) as AppSettingsMap[K];
      }
      if (key === 'collectors.config') {
        requireInput(extra.length === 0);
        const saved = await saveCollectors(deps.settingsRepo, deps.appTracker, value);
        deps.onCollectorsUpdated?.();
        return saved as AppSettingsMap[K];
      }

      const prevSystemConfig =
        key === 'system.config'
          ? deps.settingsRepo.getSection('system.config', DEFAULT_APP_SETTINGS['system.config'])
          : null;

      let valueToSave: AppSettingsMap[K] = value;
      if (key === 'habits.config') {
        requireInput(extra.length === 0);
        const rawObj = value as Record<string, unknown>;
        const rawItems = rawObj.items;
        requireInput(Array.isArray(rawItems) && rawItems.length <= 50);
        const seen = new Set<string>();
        const cleaned: HabitsConfig['items'] = [];
        for (const item of rawItems) {
          requireInput(item && typeof item === 'object' && !Array.isArray(item));
          const row = item as Record<string, unknown>;
          requireInput(
            typeof row.id === 'string' &&
              row.id.trim().length > 0 &&
              row.id.length <= 80 &&
              !seen.has(row.id) &&
              typeof row.title === 'string' &&
              row.title.trim().length > 0 &&
              row.title.length <= 120 &&
              typeof row.createdAt === 'string' &&
              row.createdAt.length <= 64 &&
              Array.isArray(row.completedDates) &&
              row.completedDates.every((d) => typeof d === 'string')
          );
          seen.add(row.id);
          cleaned.push({
            id: row.id.trim(),
            title: row.title.replace(/\s+/g, ' ').trim().slice(0, 120),
            createdAt: row.createdAt,
            completedDates: normalizeCompletedDates(row.completedDates as string[])
          });
        }
        // Older habit editors send only items. An explicit {} clears the scores.
        const existing = deps.settingsRepo.getSection('habits.config', DEFAULT_APP_SETTINGS['habits.config']);
        const scores = rawObj.scores === undefined ? existing.scores ?? {} : rawObj.scores;
        const moods = rawObj.moods === undefined ? existing.moods : rawObj.moods;
        const cleanMoods: Record<string, string> = {};
        if (moods !== undefined) {
          requireInput(moods && typeof moods === 'object' && !Array.isArray(moods));
          for (const [date, mood] of Object.entries(moods)) {
            requireInput(isDailyMood(date, mood), '请选择有效日期和预设情绪');
            cleanMoods[date] = mood;
          }
        }
        requireInput(scores && typeof scores === 'object' && !Array.isArray(scores));
        for (const [date, score] of Object.entries(scores)) {
          requireInput(isDailyScore(date, score), '状态分须使用有效日期和 1–10 的整数');
        }
        return (await deps.settingsRepo.setSection('habits.config', {
          items: cleaned,
          ...(moods !== undefined ? { moods: cleanMoods } : {}),
          scores: normalizeDailyScores(scores as Record<string, unknown>)
        })) as AppSettingsMap[K];
      }
      if (key === 'vault.config') {
        const nextVault = validateVaultConfig(
          value as Record<string, unknown>,
          deps.settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config'])
        );
        if (nextVault.gitSync?.enabled) deps.workdesk?.assertVaultShareable?.(nextVault.vaultPath, 'git');
        if (nextVault.storageMode && nextVault.storageMode !== 'local') {
          deps.workdesk?.assertVaultShareable?.(nextVault.vaultPath, 'cloud');
        }
        valueToSave = nextVault as AppSettingsMap[K];
      } else if (key === 'ai.config') {
        const prevAiConfig = deps.settingsRepo.getSection(
          'ai.config',
          DEFAULT_APP_SETTINGS['ai.config']
        );
        valueToSave = validateAiConfig(
          value as Record<string, unknown>,
          prevAiConfig
        ) as AppSettingsMap[K];
      } else if (key === 'prompts.config') {
        valueToSave = validatePromptsConfig(value) as AppSettingsMap[K];
      } else if (key === 'system.config' && prevSystemConfig) {
        let merged = validateAndMergeSystemConfig(
          prevSystemConfig,
          value as Record<string, unknown>
        );
        if (
          merged.quickNoteShortcut !== prevSystemConfig.quickNoteShortcut &&
          deps.setQuickNoteShortcut
        ) {
          const shortcutResult = deps.setQuickNoteShortcut(merged.quickNoteShortcut);
          if (!shortcutResult.registered) {
            console.warn(
              '[SettingsIPC] Updated QuickNote shortcut failed:',
              sanitizeSensitiveText(shortcutResult.error ?? 'Unknown error')
            );
            const status = deps.getQuickNoteShortcutStatus?.();
            merged = {
              ...merged,
              quickNoteShortcut:
                status?.registered && status.shortcut
                  ? status.shortcut
                  : prevSystemConfig.quickNoteShortcut
            };
          }
        }
        if (
          merged.quickNotePasteShortcut !== (prevSystemConfig.quickNotePasteShortcut ?? '') &&
          deps.setQuickNotePasteShortcut
        ) {
          const configured = merged.quickNotePasteShortcut ?? '';
          const result = deps.setQuickNotePasteShortcut(configured);
          merged.quickNotePasteShortcut = result.registered || !configured
            ? result.shortcut : (prevSystemConfig.quickNotePasteShortcut ?? '');
        }
        valueToSave = merged as AppSettingsMap[K];
      }

      const saved = await deps.settingsRepo.setSection(key, valueToSave);

      if (key === 'vault.config') {
        const vaultConfig = saved as VaultConfig;
        const trimmedPath = vaultConfig.vaultPath?.trim() || null;
        if (vaultConfig.storageMode !== 'feishu' && trimmedPath && fs.existsSync(trimmedPath) && fs.statSync(trimmedPath).isDirectory()) {
          await deps.vaultManager.ensureVaultStructure();
          if (vaultConfig.autoWatch) {
            deps.vaultWatcher.restart(trimmedPath);
          } else {
            deps.vaultWatcher.stop();
          }
        } else {
          deps.vaultWatcher.stop();
        }
      } else if (key === 'system.config' && prevSystemConfig) {
        await deps.onSystemConfigUpdated?.(saved as SystemConfig, prevSystemConfig);
      }

      return saved;
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SETTINGS_SET_SECRET),
    async (_event, key: string, value: string): Promise<void> => {
      const normalizedKey = assertValidSecretKey(key);
      if (typeof value !== 'string' || value.length === 0 || value.length > MAX_SECRET_VALUE_LEN) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          `密钥内容必须为 1..${MAX_SECRET_VALUE_LEN} 字符的字符串。`
        );
      }
      await deps.secretStore.setSecret(normalizedKey, value);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SETTINGS_HAS_SECRET),
    async (_event, key: string): Promise<boolean> => {
      const normalizedKey = assertValidSecretKey(key);
      return deps.secretStore.hasSecret(normalizedKey);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SETTINGS_DELETE_SECRET),
    async (_event, key: string): Promise<void> => {
      const normalizedKey = assertValidSecretKey(key);
      await deps.secretStore.deleteSecret(normalizedKey);
    }
  );
}

export function validateVaultConfig(raw: Record<string, unknown>, prev: VaultConfig): VaultConfig {
  requireInput(
    Object.keys(raw).every((k) =>
      ['vaultPath', 'autoWatch', 'backupBeforeRepair', 'gitSync', 'storageMode', 'feishuBase'].includes(k)
    ),
    '知识库设置字段无效'
  );
  const next = { ...prev, ...raw };
  requireInput(
    (next.vaultPath === null || typeof next.vaultPath === 'string') &&
      typeof next.autoWatch === 'boolean' &&
      typeof next.backupBeforeRepair === 'boolean',
    '知识库配置无效'
  );
  requireInput(next.storageMode === undefined || ['local', 'feishu', 'hybrid'].includes(next.storageMode), '存储模式无效');
  if (Object.hasOwn(raw, 'feishuBase')) {
    next.feishuBase = { ...DEFAULT_FEISHU_WORKSPACE_CONFIG, ...prev.feishuBase, ...validateFeishuWorkspaceConfig(raw.feishuBase) };
  }
  next.gitSync = validateGitSync(
    raw.gitSync === undefined ? {} : raw.gitSync,
    prev.gitSync ?? DEFAULT_APP_SETTINGS['vault.config'].gitSync!
  );
  return next;
}

export function validateFeishuWorkspaceConfig(raw: unknown): Partial<FeishuWorkspaceConfig> {
  requireInput(raw && typeof raw === 'object' && !Array.isArray(raw), '飞书配置无效');
  for (const [key, value] of Object.entries(raw)) {
    requireInput(Object.hasOwn(DEFAULT_FEISHU_WORKSPACE_CONFIG, key), '未知飞书配置项');
    if (key === 'timeoutMs') {
      requireInput(typeof value === 'number' && Number.isInteger(value) && value >= 3000 && value <= 30000);
      continue;
    }
    requireInput(typeof value === 'string');
    switch (key) {
      case 'credentialSource': requireInput(['reuse_collector', 'dedicated'].includes(value)); break;
      case 'authMode': requireInput(['app_credentials', 'user_token'].includes(value)); break;
      case 'docContainerMode': requireInput(['folder', 'wiki'].includes(value)); break;
      case 'baseUrl': requireInput(isSecureLink(value) && !/[?#]/.test(value), '请输入不含凭据和参数的 HTTPS 地址'); break;
      case 'appId': requireInput(value.length <= 128); break;
      case 'userTokenRef':
      case 'appSecretRef': requireInput(SECRET_KEY_RE.test(value)); break;
      case 'docTitlePrefix': requireInput(value.length <= 64 && !/[\r\n\0]/.test(value)); break;
      default: requireInput(!value || /^[a-zA-Z0-9_-]{1,128}$/.test(value), '飞书标识格式无效');
    }
  }
  return raw;
}
