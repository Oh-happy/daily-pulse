import type { StorageBackendMode, FeishuWorkspaceConfig } from './feishu-workspace';
import { CLI_TOOL_NAMES, type CliToolKind } from './ai';
import type {
  AiProviderKind,
  ReasoningEffort,
  CcSwitchAuthHeaderMode,
  CcSwitchProviderConfig
} from './ai';
import type { VaultGitSyncConfig } from './vault-sync';
import type { AppTrackerConfig } from './app-tracker';
import type {
  AiSessionsCollectorConfig,
  FeishuCollectorConfig,
  GitCollectorConfig,
  IcsCollectorConfig,
  NotionCollectorConfig,
  QuickNotesCollectorConfig,
  TodoCollectorConfig,
  WeChatCollectorConfig,
  WeComCollectorConfig
} from './collector';

export interface VaultConfig {
  storageMode?: StorageBackendMode;
  feishuBase?: FeishuWorkspaceConfig;
  vaultPath: string | null;
  gitSync?: VaultGitSyncConfig;
  autoWatch: boolean;
  backupBeforeRepair: boolean;
}

export interface SystemConfig {
  minimizeToTray: boolean;
  autoStart: boolean;
  quickNoteShortcut: string;
  /** Opt-in OS shortcut. Empty or absent disables clipboard access through a shortcut. */
  quickNotePasteShortcut?: string;
  theme: 'light' | 'dark' | 'system';
  language: string;
}

export type AiFallbackMode = 'magpie_model' | 'provider';

export interface ApiProviderConfig {
  vendor: 'openai' | 'anthropic' | 'gemini' | 'ollama';
  baseUrl: string;
  model: string;
  secretRef: string;
  /** 可选认证头模式（默认随 vendor 推导；从 CC-Switch Claude AUTH_TOKEN 导入时为 'bearer'） */
  authHeaderMode?: CcSwitchAuthHeaderMode;
}

export interface MagpieProviderConfig {
  gatewayUrlOverride?: string;
  selectedModel: string;
  reasoningEffort?: ReasoningEffort | '';
  gatewaySecretRef?: string;
}

export interface CliProviderConfig {
  tool: CliToolKind;
  /** Per-run model override; empty keeps the CLI's configured default. */
  model?: string;
  reasoningEffort?: ReasoningEffort | '';
  binaryPath?: string;
  extraArgs?: string[];
  timeoutMs: number;
}

export type AiModelProfile =
  | {
      id: string;
      name: string;
      provider: 'magpie';
      magpie: MagpieProviderConfig;
      createdAt?: string;
      updatedAt?: string;
    }
  | {
      id: string;
      name: string;
      provider: 'cc_switch';
      ccSwitch: CcSwitchProviderConfig;
      createdAt?: string;
      updatedAt?: string;
    }
  | {
      id: string;
      name: string;
      provider: 'api';
      api: ApiProviderConfig;
      createdAt?: string;
      updatedAt?: string;
    }
  | {
      id: string;
      name: string;
      provider: 'cli';
      cli: CliProviderConfig;
      createdAt?: string;
      updatedAt?: string;
    };

export interface AiFallbackConfig {
  /** 默认 false；未显式开启时绝不静默切换至其他模型或付费 API */
  enabled: boolean;
  /** 'magpie_model': 同 Magpie 网关内切换备用模型；'provider': 切换至另一已配置 Provider */
  mode: AiFallbackMode;
  /** mode === 'magpie_model' 时生效 */
  magpieModel: string;
  magpieReasoningEffort?: ReasoningEffort | '';
  /** mode === 'provider' 时生效（不得与主引擎相同） */
  provider: AiProviderKind;
  /** mode === 'provider' 时可选覆写目标模型名（api / magpie / cc_switch 生效，留空沿用其自身配置） */
  providerModelOverride?: string;
}

export interface AiConfig {
  fallback?: AiFallbackConfig;
  activeProvider: AiProviderKind;
  magpie: MagpieProviderConfig;
  ccSwitch?: CcSwitchProviderConfig;
  api: ApiProviderConfig;
  cli: CliProviderConfig;
  /** v1.2 多模型配置档案（完全可选，老配置平滑升级） */
  profiles?: AiModelProfile[];
  /** 当前启用的主模型档案 ID（优先于 activeProvider） */
  activeProfileId?: string | null;
  /** 备用兜底模型档案 ID（当 fallback.enabled === true 时优先于传统 fallback 目标） */
  fallbackProfileId?: string | null;
}

export type PromptOverrideKey =
  | 'weeklyPersonal' | 'workDaily' | 'workWeekly' | 'workMonthly'
  | 'chatDaily' | 'chatWeekly' | 'chatMonthly' | 'chatGoal' | 'chatBrowser' | 'chatGlobal'
  | 'readingPart' | 'readingSummary' | 'captureSplit' | 'scheduledSystem';

export interface PromptsConfig {
  dailyTemplate: string;
  monthlyTemplate: string;
  /** Sparse user changes. Absent keys always use the built-in prompt. */
  overrides?: Partial<Record<PromptOverrideKey, string>>;
}

/** Partial saves merge at the main process, not from stale renderer snapshots. */
export type PromptsUpdate = Partial<PromptsConfig>;

export interface CollectorsConfig {
  git: GitCollectorConfig;
  aiSessions: AiSessionsCollectorConfig;
  appTracker: AppTrackerConfig;
  quickNotes: QuickNotesCollectorConfig;
  wechat: WeChatCollectorConfig;
  wecom: WeComCollectorConfig;
  feishu: FeishuCollectorConfig;
  notion: NotionCollectorConfig;
  ics: IcsCollectorConfig;
  todo: TodoCollectorConfig;
}

export interface AppSettingsMap {
  'vault.config': VaultConfig;
  'mobileBridge.config': import('./mobile').MobileBridgeConfig;
  'habits.config': import('../habits').HabitsConfig;
  'system.config': SystemConfig;
  'ai.config': AiConfig;
  'prompts.config': PromptsConfig;
  'collectors.config': CollectorsConfig;
}

export type SettingsSectionKey = keyof AppSettingsMap;

const DEFAULT_API_PROVIDER_CONFIG: ApiProviderConfig = {
  vendor: 'openai',
  baseUrl: 'https://api.openai.com',
  model: 'gpt-4o-mini',
  secretRef: 'ai.apiKey'
};

function normalizeComparableUrl(raw?: string): string {
  return (raw ?? '').trim().replace(/\/+$/, '');
}

export function isProfileSameAsLegacyPrimary(
  profile: AiModelProfile,
  config: AiConfig,
  resolvedPrimaryModel?: string
): boolean {
  if (profile.provider !== config.activeProvider) {
    return false;
  }
  switch (profile.provider) {
    case 'magpie': {
      if (
        normalizeComparableUrl(profile.magpie.gatewayUrlOverride) !==
        normalizeComparableUrl(config.magpie.gatewayUrlOverride)
      ) {
        return false;
      }
      const backupModel = profile.magpie.selectedModel.trim();
      const primaryModel = (resolvedPrimaryModel ?? config.magpie.selectedModel).trim();
      return !backupModel || backupModel === primaryModel;
    }
    case 'api':
      return (
        profile.api.vendor === config.api.vendor &&
        normalizeComparableUrl(profile.api.baseUrl) ===
          normalizeComparableUrl(config.api.baseUrl) &&
        profile.api.model.trim() === (resolvedPrimaryModel ?? config.api.model).trim()
      );
    case 'cc_switch': {
      const legacy = config.ccSwitch ?? {
        appType: '',
        providerId: '',
        model: '',
        useLocalProxy: false
      };
      return (
        profile.ccSwitch.appType.trim() === legacy.appType.trim() &&
        profile.ccSwitch.providerId.trim() === legacy.providerId.trim() &&
        profile.ccSwitch.model.trim() === (resolvedPrimaryModel ?? legacy.model).trim() &&
        Boolean(profile.ccSwitch.useLocalProxy) === Boolean(legacy.useLocalProxy) &&
        (profile.ccSwitch.dbPath ?? '').trim() === (legacy.dbPath ?? '').trim()
      );
    }
    case 'cli':
      return (
        profile.cli.tool === config.cli.tool &&
        (profile.cli.binaryPath ?? '').trim() === (config.cli.binaryPath ?? '').trim() &&
        (profile.cli.model ?? '').trim() === (config.cli.model ?? '').trim()
      );
  }
}

export function ensureAiProfiles(config: AiConfig): {
  profiles: AiModelProfile[];
  activeProfileId: string;
  fallbackProfileId: string | null;
} {
  if (Array.isArray(config.profiles) && config.profiles.length > 0) {
    const activeProfileId =
      config.activeProfileId && config.profiles.some((p) => p.id === config.activeProfileId)
        ? config.activeProfileId
        : (config.profiles.find((p) => p.provider === config.activeProvider)?.id ??
          config.profiles[0].id);
    const fallbackProfileId =
      config.fallbackProfileId &&
      config.profiles.some((p) => p.id === config.fallbackProfileId) &&
      config.fallbackProfileId !== activeProfileId
        ? config.fallbackProfileId
        : null;
    return {
      profiles: config.profiles.map((p) => structuredClone(p)),
      activeProfileId,
      fallbackProfileId
    };
  }

  const profiles: AiModelProfile[] = [
    {
      id: 'legacy-magpie',
      name: 'Magpie 本机直连',
      provider: 'magpie',
      magpie: structuredClone(config.magpie)
    },
    {
      id: 'legacy-api',
      name: `通用 API (${config.api.vendor.toUpperCase()})`,
      provider: 'api',
      api: structuredClone(config.api)
    },
    {
      id: 'legacy-cli',
      name: `${CLI_TOOL_NAMES[config.cli.tool]} CLI`,
      provider: 'cli',
      cli: structuredClone(config.cli)
    }
  ];

  const hasCcSwitch =
    Boolean(config.ccSwitch?.providerId?.trim()) ||
    config.activeProvider === 'cc_switch' ||
    (config.fallback?.enabled &&
      config.fallback.mode === 'provider' &&
      config.fallback.provider === 'cc_switch');
  if (hasCcSwitch) {
    profiles.push({
      id: 'legacy-cc-switch',
      name: config.ccSwitch?.providerId
        ? `CC-Switch (${config.ccSwitch.appType || 'auto'}/${config.ccSwitch.providerId})`
        : 'CC-Switch',
      provider: 'cc_switch',
      ccSwitch: config.ccSwitch
        ? structuredClone(config.ccSwitch)
        : { appType: '', providerId: '', model: '', useLocalProxy: false }
    });
  }

  const idByProvider: Record<AiProviderKind, string> = {
    magpie: 'legacy-magpie',
    cc_switch: 'legacy-cc-switch',
    api: 'legacy-api',
    cli: 'legacy-cli'
  };

  const activeProfileId =
    profiles.find((p) => p.id === idByProvider[config.activeProvider])?.id ?? profiles[0].id;

  let fallbackProfileId: string | null = null;
  if (config.fallback?.enabled && config.fallback.mode === 'provider') {
    const candidateId = idByProvider[config.fallback.provider];
    if (candidateId !== activeProfileId && profiles.some((p) => p.id === candidateId)) {
      fallbackProfileId = candidateId;
    }
  }

  return { profiles, activeProfileId, fallbackProfileId };
}

export function syncTopLevelFromActiveProfile(config: AiConfig): AiConfig {
  if (!Array.isArray(config.profiles) || !config.profiles.length || !config.activeProfileId) {
    return config;
  }
  const active = config.profiles.find((p) => p.id === config.activeProfileId);
  if (!active) {
    return config;
  }
  const next: AiConfig = {
    ...config,
    activeProvider: active.provider
  };
  switch (active.provider) {
    case 'magpie':
      next.magpie = structuredClone(active.magpie);
      break;
    case 'cc_switch':
      next.ccSwitch = structuredClone(active.ccSwitch);
      break;
    case 'api':
      next.api = structuredClone(active.api);
      break;
    case 'cli':
      next.cli = structuredClone(active.cli);
      break;
  }
  if (active.provider !== 'api') {
    const stillReferenced = config.profiles.some(
      (p) => p.provider === 'api' && p.api.secretRef === next.api.secretRef
    );
    if (!stillReferenced) {
      const firstApi = config.profiles.find((p) => p.provider === 'api');
      next.api = firstApi
        ? structuredClone(firstApi.api)
        : structuredClone(DEFAULT_API_PROVIDER_CONFIG);
    }
  }
  return next;
}

/** Update only the chosen Magpie profile; the router already uses its saved model on fallback. */
export function applyMagpieFallbackModel(
  profiles: AiModelProfile[],
  selection: { profileId: string; model: string; effort?: ReasoningEffort | '' } | null
): AiModelProfile[] {
  if (!selection) return profiles;
  return profiles.map((profile) => {
    if (profile.id !== selection.profileId || profile.provider !== 'magpie') return profile;
    const effort = selection.effort ?? (profile.magpie.selectedModel === selection.model ? profile.magpie.reasoningEffort : undefined);
    if (profile.magpie.selectedModel === selection.model && effort === profile.magpie.reasoningEffort) return profile;
    return {
      ...profile,
      magpie: { ...profile.magpie, selectedModel: selection.model, reasoningEffort: effort || '' },
      updatedAt: new Date().toISOString()
    };
  });
}

export function fallbackProblem(config: AiConfig): string | undefined {
  const f = config.fallback;
  if (!f) return;
  if (f.magpieModel.length > 512 || (f.providerModelOverride?.length ?? 0) > 512)
    return '备用模型 ID 不得超过 512 字符';
  if (!f.enabled) return;

  const activeProfile =
    Array.isArray(config.profiles) && config.activeProfileId
      ? config.profiles.find((p) => p.id === config.activeProfileId)
      : undefined;
  const primaryProvider = activeProfile?.provider ?? config.activeProvider;
  const primaryMagpieModel =
    activeProfile?.provider === 'magpie'
      ? activeProfile.magpie.selectedModel
      : config.magpie.selectedModel;

  if (config.fallbackProfileId) {
    if (!Array.isArray(config.profiles) || config.profiles.length === 0) {
      return '未找到指定的备用兜底模型档案';
    }
    const backupProfile = config.profiles.find((p) => p.id === config.fallbackProfileId);
    if (!backupProfile) return '未找到指定的备用兜底模型档案';
    if (backupProfile.id === config.activeProfileId) return '备用兜底档案不能与当前主档案相同';
    if (!activeProfile && isProfileSameAsLegacyPrimary(backupProfile, config)) {
      return '备用兜底档案不能与当前主引擎相同';
    }
    return;
  }

  if (f.mode === 'magpie_model') {
    if (primaryProvider !== 'magpie')
      return '仅当主引擎为 Magpie 时才能使用同网关备用模型模式';
    if (!f.magpieModel.trim()) return '请填写备用模型 ID';
    if (f.magpieModel.trim() === primaryMagpieModel.trim())
      return '备用模型不能与主模型相同';
  } else if (primaryProvider === f.provider) {
    return '备用引擎不能与当前主引擎相同';
  }
}
