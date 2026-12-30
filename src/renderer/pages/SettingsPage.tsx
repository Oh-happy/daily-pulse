import { MaterialPermissions } from '../components/MaterialPermissions';
import { PromptLibrary as Prompts } from '../components/PromptLibrary';
import { ReasoningEffortPicker } from '../components/ReasoningEffortPicker';
import { WorkdeskPasteShortcutSettings } from '../components/WorkdeskPasteShortcutSettings';
import { CliModelPicker } from '../components/CliModelPicker';
import { MobileBridgeSettings } from '../components/MobileBridgeSettings';
import { FeishuWorkspaceSettings } from '../components/FeishuWorkspaceSettings';
import { MagpieFallbackModelPicker } from '../components/MagpieFallbackModelPicker';
import { AiServicePresetPicker } from '../components/AiServicePresetPicker';
import { useEffect, useRef, useState } from 'react';
import {
  CLI_TOOL_NAMES,
  applyMagpieFallbackModel,
  ensureAiProfiles,
  fallbackProblem,
  syncTopLevelFromActiveProfile,
  validateGitSync,
  type AiConfig,
  type AiModelOption,
  type ReasoningEffort,
  type AiModelProfile,
  type AiProviderKind,
  type CcSwitchDetectResult,
  type CcSwitchProviderSummary,
  type DataLocationInfo,
  type SystemConfig
} from '@shared/types';
import { AI_SERVICE_PRESETS, changeApiDestination } from '@shared/constants/ai-presets';
import { DEFAULT_APP_SETTINGS, DEFAULT_VAULT_GIT_SYNC_CONFIG } from '@shared/constants/defaults';
import {
  Action,
  api,
  canLeave,
  failure,
  Field,
  HeaderSlot,
  ipc,
  mod,
  notify,
  Num,
  Pick,
  Secret,
  stamp,
  syncLabels,
  Tabs,
  Toggle,
  useRead,
  useSpace,
  useSyncStatus
} from '../components/ui';
import { IpcClientError } from '../lib/ipc-client';

const cliSetup = {
  claude: {
    command: 'npm install -g @anthropic-ai/claude-code',
    docs: 'https://docs.anthropic.com/en/docs/claude-code'
  },
  codex: {
    command: 'npm install -g @openai/codex',
    docs: 'https://github.com/openai/codex'
  },
  dsh: {
    command: 'npm install -g @deepseek-ai/dsh',
    docs: 'https://github.com/deepseek-ai/deepseek-harness'
  }
};

const vendors = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  ollama: 'Ollama'
};
const urls = {
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com',
  ollama: 'http://127.0.0.1:11434'
};
const providerLabels: Record<AiProviderKind, string> = {
  magpie: 'Magpie',
  cc_switch: 'CC-Switch',
  api: '通用 API',
  cli: '本机 CLI'
};
const providerOrder: AiProviderKind[] = ['magpie', 'cc_switch', 'api', 'cli'];

const CODE_KEY_MAP: Record<string, string> = {
  Space: 'Space',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`'
};

function normalizeShortcutKey(e: KeyboardEvent): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key) || e.key === 'Escape') {
    return null;
  }
  if (e.code.startsWith('Key') && e.code.length === 4) {
    return e.code.slice(3).toUpperCase();
  }
  if (e.code.startsWith('Digit') && e.code.length === 6) {
    return e.code.slice(5);
  }
  if (/^F([1-9]|1[0-2])$/.test(e.code)) {
    return e.code;
  }
  if (e.code.startsWith('Arrow')) {
    return e.code.slice(5);
  }
  if (CODE_KEY_MAP[e.code]) {
    return CODE_KEY_MAP[e.code];
  }
  if (e.key === 'Dead' || e.key === 'Unidentified') {
    return null;
  }
  return e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function describeProfileModel(profile: AiModelProfile): string {
  switch (profile.provider) {
    case 'magpie':
      return (profile.magpie.selectedModel || '自动选择模型') + (profile.magpie.reasoningEffort ? ' · ' + profile.magpie.reasoningEffort : '');
    case 'cc_switch':
      return profile.ccSwitch.model || profile.ccSwitch.providerId || '未选择 Provider';
    case 'api':
      return `${profile.api.vendor.toUpperCase()} · ${profile.api.model || '未填模型'}`;
    case 'cli':
      return `${CLI_TOOL_NAMES[profile.cli.tool]} CLI${profile.cli.model?.trim() ? ` · ${profile.cli.model.trim()}` : ''}`;
  }
}

function createProfileDraft(provider: AiProviderKind, id?: string): AiModelProfile {
  const now = new Date().toISOString();
  const profileId = id ?? `profile-${crypto.randomUUID().slice(0, 8)}`;
  switch (provider) {
    case 'magpie':
      return {
        id: profileId,
        name: '新建 Magpie 档案',
        provider: 'magpie',
        magpie: { selectedModel: '' },
        createdAt: now,
        updatedAt: now
      };
    case 'cc_switch':
      return {
        id: profileId,
        name: '新建 CC-Switch 档案',
        provider: 'cc_switch',
        ccSwitch: { appType: '', providerId: '', model: '', useLocalProxy: false },
        createdAt: now,
        updatedAt: now
      };
    case 'api':
      return {
        id: profileId,
        name: '新建 API 档案',
        provider: 'api',
        api: {
          vendor: 'openai',
          baseUrl: urls.openai,
          model: 'gpt-4o-mini',
          secretRef: `ai.profile.${crypto.randomUUID()}`
        },
        createdAt: now,
        updatedAt: now
      };
    case 'cli':
      return {
        id: profileId,
        name: '新建 CLI 档案',
        provider: 'cli',
        cli: { tool: 'claude', timeoutMs: 180_000 },
        createdAt: now,
        updatedAt: now
      };
  }
}

function switchProfileProvider(profile: AiModelProfile, nextProvider: AiProviderKind): AiModelProfile {
  if (profile.provider === nextProvider) return profile;
  const fresh = createProfileDraft(nextProvider, profile.id);
  return {
    ...fresh,
    name: profile.name,
    createdAt: profile.createdAt
  };
}

function magpiePickerKey(profile: Extract<AiModelProfile, { provider: 'magpie' }>): string {
  return JSON.stringify([profile.id, profile.magpie.gatewayUrlOverride, profile.magpie.gatewaySecretRef]);
}

function engineSyncKey(config: AiConfig): string {
  return JSON.stringify({
    p: config.profiles,
    a: config.activeProfileId,
    fp: config.fallbackProfileId,
    f: config.fallback,
    ap: config.activeProvider
  });
}

function Engine() {
  const { settings, refresh } = useSpace();
  const saved = settings['ai.config'];
  const ensured = ensureAiProfiles(saved);

  const [profiles, setProfiles] = useState<AiModelProfile[]>(ensured.profiles);
  const [activeProfileId, setActiveProfileId] = useState<string>(ensured.activeProfileId);
  const [fallbackProfileId, setFallbackProfileId] = useState<string | null>(
    ensured.fallbackProfileId
  );
  const [fallback, setFallback] = useState(
    saved.fallback ?? DEFAULT_APP_SETTINGS['ai.config'].fallback!
  );
  const [fallbackModelEdit, setFallbackModelEdit] = useState<{ profileId: string; model: string; effort?: ReasoningEffort | '' } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(ensured.activeProfileId);
  const [draft, setDraft] = useState<AiModelProfile | null>(() => {
    return ensured.profiles.find((p) => p.id === ensured.activeProfileId) ?? ensured.profiles[0] ?? null;
  });
  const [models, setModels] = useState<AiModelOption[]>([]);
  const [ccDetect, setCcDetect] = useState<CcSwitchDetectResult | null>(null);
  const [ccImportOpen, setCcImportOpen] = useState(false);
  const [ccImportDbPath, setCcImportDbPath] = useState('');
  const [ccImportDetect, setCcImportDetect] = useState<CcSwitchDetectResult | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const preserveDraftAt = useRef<string>();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const syncKey = engineSyncKey(saved);
  useEffect(() => {
    const next = ensureAiProfiles(saved);
    setProfiles(next.profiles);
    setActiveProfileId(next.activeProfileId);
    setFallbackProfileId(next.fallbackProfileId);
    setFallbackModelEdit(null);
    setFallback(saved.fallback ?? DEFAULT_APP_SETTINGS['ai.config'].fallback!);
    if (preserveDraftAt.current === syncKey) {
      preserveDraftAt.current = undefined;
    } else if (editingId) {
      const match = next.profiles.find((p) => p.id === editingId);
      if (match) setDraft(match);
    }
  }, [syncKey]);

  // Read the saved draft's own gateway catalog, never another active profile's list.
  const savedMagpie = draft?.provider === 'magpie' ? profiles.find(p => p.id === draft.id && p.provider === 'magpie') : undefined;
  const savedMagpieKey = savedMagpie?.provider === 'magpie' && draft?.provider === 'magpie' &&
    savedMagpie.magpie.gatewayUrlOverride === draft.magpie.gatewayUrlOverride ? magpiePickerKey(savedMagpie) : '';
  useEffect(() => {
    if (!savedMagpieKey || !savedMagpie) return;
    let current = true;
    void ipc(api.ai.listProfileModels(savedMagpie.id)).then(options => { if (current) setModels(options); }).catch(() => {});
    return () => { current = false; };
  }, [savedMagpieKey]);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;
  const fallbackProfile = fallbackProfileId
    ? profiles.find((p) => p.id === fallbackProfileId) ?? null
    : null;

  const isDirty = Boolean(
    JSON.stringify(profiles) !== JSON.stringify(ensured.profiles) ||
      activeProfileId !== ensured.activeProfileId ||
      fallbackProfileId !== ensured.fallbackProfileId ||
      fallbackModelEdit !== null ||
      JSON.stringify(fallback) !==
        JSON.stringify(saved.fallback ?? DEFAULT_APP_SETTINGS['ai.config'].fallback!) ||
      (draft &&
        JSON.stringify(draft) !==
          JSON.stringify(profiles.find((p) => p.id === draft.id) ?? null))
  );

  function buildConfigPayload(
    nextProfiles: AiModelProfile[],
    nextActiveId: string,
    nextFallbackId: string | null,
    nextFallback: typeof fallback
  ): AiConfig {
    const normalizedProfiles = nextProfiles.map((p) => {
      if (p.provider === 'cli') {
        const safeTimeout = Number.isFinite(p.cli.timeoutMs)
          ? Math.min(600_000, Math.max(5_000, Math.round(p.cli.timeoutMs)))
          : 180_000;
        return { ...p, cli: { ...p.cli, timeoutMs: safeTimeout } };
      }
      return p;
    });
    const base: AiConfig = {
      ...saved,
      profiles: normalizedProfiles,
      activeProfileId: nextActiveId,
      fallbackProfileId: nextFallback.enabled ? nextFallbackId : null,
      fallback: nextFallback
    };
    return syncTopLevelFromActiveProfile(base);
  }

  async function persistConfig(
    nextProfiles: AiModelProfile[],
    nextActiveId: string,
    nextFallbackId: string | null,
    nextFallback: typeof fallback,
    toastText?: string,
    keepProfileDraft = false
  ): Promise<AiConfig> {
    const payload = buildConfigPayload(nextProfiles, nextActiveId, nextFallbackId, nextFallback);
    const problem = fallbackProblem(payload);
    if (problem) throw new Error(problem);
    const savedNext = await ipc(api.settings.updateSection('ai.config', payload));
    if (mounted.current) {
      if (keepProfileDraft) {
        const savedKey = engineSyncKey(savedNext);
        preserveDraftAt.current = savedKey !== syncKey ? savedKey : undefined;
      }
      const normalized = ensureAiProfiles(savedNext);
      setProfiles(normalized.profiles);
      setActiveProfileId(normalized.activeProfileId);
      setFallbackProfileId(normalized.fallbackProfileId);
      setFallback(savedNext.fallback ?? DEFAULT_APP_SETTINGS['ai.config'].fallback!);
    }
    refresh();
    if (toastText) notify(toastText);
    return savedNext;
  }

  function mergeDraftIntoProfiles(currentDraft: AiModelProfile | null): AiModelProfile[] {
    if (!currentDraft) return profiles;
    const now = new Date().toISOString();
    const updated = { ...currentDraft, name: currentDraft.name.trim(), updatedAt: now };
    if (!updated.name) {
      throw new Error('请填写模型档案名称');
    }
    const idx = profiles.findIndex((p) => p.id === updated.id);
    if (idx === -1) {
      return [...profiles, updated];
    }
    return profiles.map((p, i) => (i === idx ? updated : p));
  }

  function editApi(next: Extract<AiModelProfile, { provider: 'api' }>) {
    if (draft?.provider !== 'api') return;
    const api = changeApiDestination(draft.api, next.api);
    setDraft({ ...next, api });
    setModels([]);
    if (api.secretRef !== draft.api.secretRef) {
      setMessage('服务商或地址已变更，已隔离原密钥。请重新填写并保存 API Key。');
    }
  }

  async function saveDraft(actionType: 'save' | 'test' | 'list' | 'detect_magpie' | 'detect_cc' | 'import_cc') {
    if (!draft) return;
    setBusy(true);
    setMessage('');
    try {
      const nextProfiles = mergeDraftIntoProfiles(draft);
      const savedConfig = await persistConfig(
        nextProfiles,
        activeProfileId || draft.id,
        fallbackProfileId,
        fallback,
        actionType === 'save' ? '模型档案已保存' : undefined
      );
      const persistedDraft =
        savedConfig.profiles?.find((p) => p.id === draft.id) ?? draft;
      if (mounted.current) setDraft(persistedDraft);

      if (actionType === 'detect_magpie') {
        const options = await ipc(api.ai.listProfileModels(persistedDraft.id));
        if (mounted.current) {
          setModels(options);
          setMessage(`当前档案的 Magpie 已连接 · ${options.length} 个可用模型`);
        }
      } else if (actionType === 'detect_cc' && persistedDraft.provider === 'cc_switch') {
        const r = await ipc(api.ai.detectCcSwitch(persistedDraft.ccSwitch.dbPath));
        if (mounted.current) {
          setCcDetect(r);
          setMessage(
            r.available
              ? `已探测到 ${r.providers.length} 个 CC-Switch Provider（${r.dbPath}）`
              : r.error || '未检测到 CC-Switch 数据库'
          );
        }
      } else if (actionType === 'list') {
        const options = await ipc(api.ai.listProfileModels(persistedDraft.id));
        if (mounted.current) {
          setModels(options);
          setMessage(`已获取 ${options.length} 个可用模型`);
        }
      } else if (actionType === 'test') {
        const result = await ipc(api.ai.testProfile(persistedDraft.id));
        if (mounted.current) {
          setMessage((result.ok ? '通过' : '失败') + ' · ' + result.message);
        }
      } else if (actionType === 'import_cc' && persistedDraft.provider === 'cc_switch') {
        if (!persistedDraft.ccSwitch.appType || !persistedDraft.ccSwitch.providerId) {
          throw new Error('请先探测并选择一个 CC-Switch Provider');
        }
        const imported = await ipc(
          api.ai.importCcSwitchProfile({
            dbPath: persistedDraft.ccSwitch.dbPath,
            appType: persistedDraft.ccSwitch.appType,
            providerId: persistedDraft.ccSwitch.providerId,
            model: persistedDraft.ccSwitch.model || undefined,
            importSecretToStore: true
          })
        );
        refresh();
        if (mounted.current) {
          setEditingId(imported.profile.id);
          setDraft(imported.profile);
          setMessage(
            imported.warning ||
              `已安全导入为独立 API 档案「${imported.profile.name}」（密钥已在主进程加密保存）`
          );
        }
        notify('已从 CC-Switch 安全导入模型档案');
      } else if (actionType === 'save' && mounted.current) {
        setMessage('档案已保存');
      }
    } catch (e) {
      if (mounted.current) setMessage(failure(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function deleteProfile(target: AiModelProfile) {
    if (profiles.length <= 1) {
      notify('至少需保留一个模型档案');
      return;
    }
    const isPrimary = target.id === activeProfileId;
    const confirmText = isPrimary
      ? `「${target.name}」是当前主总结引擎，删除后会自动切换到其他档案。确定删除？`
      : `确定删除模型档案「${target.name}」？`;
    if (!confirm(confirmText)) return;

    const remaining = profiles.filter((p) => p.id !== target.id);
    const nextActiveId = isPrimary ? remaining[0].id : activeProfileId;
    const nextFallbackId = fallbackProfileId === target.id ? null : fallbackProfileId;
    const nextFallback =
      fallbackProfileId === target.id ? { ...fallback, enabled: false } : fallback;

    const savedNext = await persistConfig(
      remaining,
      nextActiveId,
      nextFallbackId,
      nextFallback,
      '已删除模型档案'
    );

    // Only delete an API profile's secret if no other remaining profile references it.
    if (target.provider === 'api' && target.api.secretRef) {
      const ref = target.api.secretRef;
      const stillReferenced =
        Array.isArray(savedNext.profiles) && savedNext.profiles.length > 0
          ? savedNext.profiles.some((p) => p.provider === 'api' && p.api.secretRef === ref)
          : savedNext.api.secretRef === ref;
      if (!stillReferenced) {
        await api.settings.deleteSecret(ref).catch(() => {});
      }
    }

    if (editingId === target.id) {
      const fallbackEdit = savedNext.profiles?.[0] ?? null;
      setEditingId(fallbackEdit?.id ?? null);
      setDraft(fallbackEdit);
    }
  }

  const fallbackSelection = fallbackModelEdit?.profileId === fallbackProfileId ? fallbackModelEdit : null;
  const currentPayloadForFallback = buildConfigPayload(
    applyMagpieFallbackModel(profiles, fallbackSelection),
    activeProfileId,
    fallbackProfileId,
    fallback
  );
  const selectedCcProvider: CcSwitchProviderSummary | undefined =
    draft?.provider === 'cc_switch'
      ? ccDetect?.providers.find(
          (p) =>
            p.appType === draft.ccSwitch.appType &&
            p.providerId === draft.ccSwitch.providerId
        )
      : undefined;

  return (
    <section className="settings-engine-section" data-dirty={isDirty}>
      <div className="row settings-section-head">
        <h2>AI 总结引擎 · 多模型配置档案</h2>
        <div className="row settings-head-actions">
          <Action
            disabled={busy}
            run={async () => {
              setCcImportOpen((v) => !v);
              if (!ccImportOpen) {
                const r = await ipc(api.ai.detectCcSwitch(ccImportDbPath || undefined));
                if (mounted.current) setCcImportDetect(r);
              }
            }}
          >
            ⚡ 从 CC-Switch 导入
          </Action>
          <button
            className="primary"
            disabled={busy}
            onClick={() => {
              const fresh = createProfileDraft('api');
              setEditingId(fresh.id);
              setDraft(fresh);
              setModels([]);
              setMessage('正在新建档案，填写后点击「保存档案」生效');
            }}
          >
            ＋ 新建模型档案
          </button>
        </div>
      </div>

      <div className="settings-engine-overview">
        <div className="settings-overview-card" data-role="primary">
          <span className="settings-overview-label">当前主总结引擎</span>
          <strong>{activeProfile ? activeProfile.name : '未配置'}</strong>
          <small>
            {activeProfile
              ? `${providerLabels[activeProfile.provider]} · ${describeProfileModel(activeProfile)}`
              : '请在下方选择一个档案设为主引擎'}
          </small>
        </div>
        <div className="settings-overview-card" data-role="backup">
          <span className="settings-overview-label">备用兜底引擎</span>
          <strong>
            {!fallback.enabled
              ? '未开启自动兜底'
              : fallbackProfile
                ? fallbackProfile.name
                : fallback.mode === 'magpie_model'
                  ? 'Magpie 同网关模型'
                  : providerLabels[fallback.provider]}
          </strong>
          <small>
            {!fallback.enabled
              ? '默认不静默切换付费 API'
              : fallbackProfile
                ? `${providerLabels[fallbackProfile.provider]} · ${describeProfileModel(fallbackProfile)}`
                : fallback.mode === 'magpie_model'
                  ? fallback.magpieModel || '未填'
                  : fallback.providerModelOverride || '沿用其默认配置'}
          </small>
        </div>
      </div>

      {ccImportOpen && (
        <section style={{ background: 'var(--bg)' }}>
          <div className="row">
            <h3>从 CC-Switch 一键安全导入（密钥直存系统钥匙串，前端不接触明文）</h3>
            <button onClick={() => setCcImportOpen(false)}>收起</button>
          </div>
          <div className="row end">
            <Field
              label="CC-Switch 数据库或目录路径（可选）"
              hint="留空自动探测 ~/.cc-switch/cc-switch.db"
              value={ccImportDbPath}
              set={setCcImportDbPath}
            />
            <Action
              run={async () => {
                const dir = await ipc(
                  api.system.selectDirectory({ title: '选择 .cc-switch 目录' })
                );
                if (dir) setCcImportDbPath(dir);
              }}
            >
              选择目录
            </Action>
            <Action
              run={async () => {
                const r = await ipc(api.ai.detectCcSwitch(ccImportDbPath || undefined));
                if (mounted.current) setCcImportDetect(r);
              }}
            >
              重新探测
            </Action>
          </div>
          {ccImportDetect && !ccImportDetect.available && (
            <div className="notice warn">{ccImportDetect.error || '未检测到 CC-Switch'}</div>
          )}
          {ccImportDetect?.available && !ccImportDetect.providers.length && (
            <small>CC-Switch 数据库中暂无可用的 Provider。</small>
          )}
          {ccImportDetect?.providers.map((p) => (
            <div className="row entry" key={`${p.appType}:${p.providerId}`}>
              <div className="grow">
                <div className="row">
                  <b>{p.name}</b>
                  <em>{p.appType}</em>
                  <em>{p.protocol}</em>
                  {p.isCurrent && <em>当前使用</em>}
                  <em>{p.hasCredential ? '含凭据' : '无凭据'}</em>
                  {p.proxyEnabled && p.proxyUrl && <em>代理 {p.proxyUrl}</em>}
                </div>
                <small>
                  {p.supported ? p.baseUrlPreview : `不支持：${p.unsupportedReason}`}
                  {p.defaultModel ? ` · 默认模型 ${p.defaultModel}` : ''}
                </small>
              </div>
              <Action
                disabled={!p.supported}
                run={async () => {
                  const res = await ipc(
                    api.ai.importCcSwitchProfile({
                      dbPath: ccImportDbPath || undefined,
                      appType: p.appType,
                      providerId: p.providerId,
                      importSecretToStore: true
                    })
                  );
                  refresh();
                  setEditingId(res.profile.id);
                  setDraft(res.profile);
                  setCcImportOpen(false);
                  notify(res.warning || `已导入档案「${res.profile.name}」`);
                }}
              >
                导入为独立档案
              </Action>
              <Action
                disabled={!p.supported}
                run={() => {
                  const refProfile: AiModelProfile = {
                    id: `ccs-ref-${crypto.randomUUID().slice(0, 8)}`,
                    name: `${p.name} (CC-Switch)`,
                    provider: 'cc_switch',
                    ccSwitch: {
                      ...(ccImportDbPath ? { dbPath: ccImportDbPath } : {}),
                      appType: p.appType,
                      providerId: p.providerId,
                      model: p.defaultModel,
                      useLocalProxy: false
                    },
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                  };
                  setCcDetect(ccImportDetect);
                  setEditingId(refProfile.id);
                  setDraft(refProfile);
                  setCcImportOpen(false);
                  setMessage('已填入只读引用档案，点击「保存档案」后生效');
                }}
              >
                只读引用
              </Action>
            </div>
          ))}
        </section>
      )}

      <div className="stack settings-profile-list" style={{ gap: 10 }}>
        {profiles.map((p) => {
          const isPrimary = p.id === activeProfileId;
          const isBackup = fallback.enabled && fallbackProfileId === p.id;
          return (
            <div
              key={p.id}
              className="row settings-profile-card"
              data-role={isPrimary ? 'primary' : isBackup ? 'backup' : 'idle'}
              data-editing={editingId === p.id}
            >
              <div className="grow settings-profile-info">
                <div className="row" style={{ gap: 6 }}>
                  <b>{p.name}</b>
                  <em className="settings-provider-pill">{providerLabels[p.provider]}</em>
                  {isPrimary && <em className="settings-role-pill" data-role="primary">主引擎</em>}
                  {isBackup && <em className="settings-role-pill" data-role="backup">备用兜底</em>}
                </div>
                <small>{describeProfileModel(p)}</small>
              </div>
              <div className="row settings-profile-actions">
                {!isPrimary && (
                  <Action
                    disabled={busy}
                    run={async () => {
                      const nextFallbackId = fallbackProfileId === p.id ? null : fallbackProfileId;
                      const nextFallback =
                        fallbackProfileId === p.id ? { ...fallback, enabled: false } : fallback;
                      await persistConfig(profiles, p.id, nextFallbackId, nextFallback, `已将「${p.name}」设为主总结引擎`);
                    }}
                  >
                    设为主引擎
                  </Action>
                )}
                {!isPrimary && !isBackup && (
                  <Action
                    disabled={busy}
                    run={async () => {
                      const nextFallback = { ...fallback, enabled: true, mode: 'provider' as const, provider: p.provider };
                      await persistConfig(
                        profiles,
                        activeProfileId,
                        p.id,
                        nextFallback,
                        `已将「${p.name}」设为备用兜底引擎`
                      );
                    }}
                  >
                    设为备用兜底
                  </Action>
                )}
                <button
                  disabled={busy}
                  aria-pressed={editingId === p.id}
                  onClick={() => {
                    setEditingId(p.id);
                    setDraft(p);
                    setModels([]);
                    setMessage('');
                  }}
                >
                  编辑
                </button>
                <Action
                  disabled={busy}
                  run={async () => {
                    const copyId = `profile-${crypto.randomUUID().slice(0, 8)}`;
                    const cloned: AiModelProfile =
                      p.provider === 'api'
                        ? {
                            ...structuredClone(p),
                            id: copyId,
                            name: `${p.name} 副本`.slice(0, 80),
                            api: { ...p.api, secretRef: `ai.profile.${copyId}` },
                            createdAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString()
                          }
                        : {
                            ...structuredClone(p),
                            id: copyId,
                            name: `${p.name} 副本`.slice(0, 80),
                            createdAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString()
                          };
                    const nextProfiles = [...profiles, cloned];
                    await persistConfig(nextProfiles, activeProfileId, fallbackProfileId, fallback, '已复制模型档案');
                    setEditingId(cloned.id);
                    setDraft(cloned);
                    if (cloned.provider === 'api') {
                      setMessage('已复制档案（新档案使用独立密钥槽，请重新保存 API Key）');
                    }
                  }}
                >
                  复制
                </Action>
                <Action
                  disabled={busy}
                  run={async () => {
                    const result = await ipc(api.ai.testProfile(p.id));
                    setMessage(`[${p.name}] ` + (result.ok ? '通过' : '失败') + ' · ' + result.message);
                  }}
                >
                  测试
                </Action>
                <Action
                  className="settings-delete-btn"
                  disabled={busy || profiles.length <= 1}
                  run={() => deleteProfile(p)}
                >
                  删除
                </Action>
              </div>
            </div>
          );
        })}
      </div>

      {draft && (
        <fieldset disabled={busy} className="settings-profile-editor">
          <h3>{profiles.some((p) => p.id === draft.id) ? `编辑档案：${draft.name}` : '新建模型档案'}</h3>
          <div className="row end">
            <Field
              label="档案名称"
              value={draft.name}
              hint="例如：主力 DeepSeek、公司 CC-Switch"
              set={(name) => setDraft({ ...draft, name })}
            />
            <Pick
              label="引擎类型"
              value={draft.provider}
              options={providerLabels}
              set={(nextProvider) => {
                setDraft(switchProfileProvider(draft, nextProvider));
                setModels([]);
                setMessage(nextProvider === 'api' ? '请重新填写并保存 API Key。' : '');
              }}
            />
          </div>

          {draft.provider === 'magpie' && (
            <>
              <Field
                label="覆盖网关地址"
                value={draft.magpie.gatewayUrlOverride}
                hint="留空自动探测本机网关"
                set={(gatewayUrlOverride) =>
                  (setModels([]), setDraft({ ...draft, magpie: { ...draft.magpie, gatewayUrlOverride, reasoningEffort: '' } }))
                }
              />
              <div className="row end">
                <Field
                  label="模型 ID"
                  value={draft.magpie.selectedModel}
                  set={(selectedModel) =>
                    setDraft({ ...draft, magpie: { ...draft.magpie, selectedModel, reasoningEffort: '' } })
                  }
                />
                {!!models.length && (
                  <label>
                    可用模型
                    <select
                      value={draft.magpie.selectedModel}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          magpie: { ...draft.magpie, selectedModel: e.target.value, reasoningEffort: '' }
                        })
                      }
                    >
                      <option value="">自动选择首个可用模型</option>
                      {models.map((m) => (
                        <option value={m.id} key={m.id}>
                          {m.name === m.id ? m.id : `${m.name} (${m.id})`}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <ReasoningEffortPicker model={draft.magpie.selectedModel} models={models} value={draft.magpie.reasoningEffort ?? ''}
                onChange={(reasoningEffort) => setDraft({...draft, magpie: {...draft.magpie, reasoningEffort}})} disabled={busy}/>
              <div className="row">
                <Action run={() => saveDraft('detect_magpie')}>保存并探测本机 Magpie</Action>
                <Action run={() => saveDraft('list')}>保存并拉取模型列表</Action>
              </div>
            </>
          )}

          {draft.provider === 'cc_switch' && (
            <>
              <div className="row end">
                <Field
                  label="CC-Switch 数据库或目录路径（可选）"
                  hint="留空自动读取 ~/.cc-switch/cc-switch.db"
                  value={draft.ccSwitch.dbPath}
                  set={(dbPath) =>
                    setDraft({
                      ...draft,
                      ccSwitch: { ...draft.ccSwitch, dbPath: dbPath || undefined }
                    })
                  }
                />
                <Action
                  run={async () => {
                    const selected = await ipc(
                      api.system.selectDirectory({ title: '选择 .cc-switch 目录' })
                    );
                    if (selected) {
                      setDraft({
                        ...draft,
                        ccSwitch: { ...draft.ccSwitch, dbPath: selected }
                      });
                    }
                  }}
                >
                  选择目录
                </Action>
                <Action run={() => saveDraft('detect_cc')}>探测 CC-Switch</Action>
              </div>

              {ccDetect?.providers.length ? (
                <label>
                  选择 CC-Switch Provider
                  <select
                    value={
                      draft.ccSwitch.appType && draft.ccSwitch.providerId
                        ? `${draft.ccSwitch.appType}::${draft.ccSwitch.providerId}`
                        : ''
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      const sepIdx = val.indexOf('::');
                      if (sepIdx <= 0) return;
                      const appType = val.slice(0, sepIdx);
                      const providerId = val.slice(sepIdx + 2);
                      const found = ccDetect.providers.find(
                        (p) => p.appType === appType && p.providerId === providerId
                      );
                      setDraft({
                        ...draft,
                        ccSwitch: {
                          ...draft.ccSwitch,
                          appType,
                          providerId,
                          model: found?.defaultModel || ''
                        }
                      });
                    }}
                  >
                    <option value="">请选择 Provider</option>
                    {ccDetect.providers.map((p) => (
                      <option
                        key={`${p.appType}::${p.providerId}`}
                        value={`${p.appType}::${p.providerId}`}
                        disabled={!p.supported}
                      >
                        {p.name} [{p.appType}/{p.protocol}]
                        {p.isCurrent ? ' · 当前' : ''}
                        {p.hasCredential ? ' · 含凭据' : ' · 无凭据'}
                        {!p.supported ? ` · 不支持(${p.unsupportedReason})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <div className="row">
                  <Field
                    label="appType"
                    value={draft.ccSwitch.appType}
                    hint="claude / codex / gemini / dsh"
                    set={(appType) =>
                      setDraft({ ...draft, ccSwitch: { ...draft.ccSwitch, appType } })
                    }
                  />
                  <Field
                    label="providerId"
                    value={draft.ccSwitch.providerId}
                    set={(providerId) =>
                      setDraft({ ...draft, ccSwitch: { ...draft.ccSwitch, providerId } })
                    }
                  />
                </div>
              )}

              {selectedCcProvider && (
                <small>
                  端点预览：{selectedCcProvider.baseUrlPreview} · 协议：{selectedCcProvider.protocol} ·{' '}
                  {selectedCcProvider.hasCredential ? '主进程运行时只读读取凭据' : '未检测到凭据'}
                </small>
              )}

              <div className="row end">
                <Field
                  label="模型 ID"
                  value={draft.ccSwitch.model}
                  hint="留空使用 Provider 默认模型"
                  set={(model) => setDraft({ ...draft, ccSwitch: { ...draft.ccSwitch, model } })}
                />
                {!!(selectedCcProvider?.models.length || models.length) && (
                  <label>
                    候选模型
                    <select
                      value={draft.ccSwitch.model}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          ccSwitch: { ...draft.ccSwitch, model: e.target.value }
                        })
                      }
                    >
                      <option value="">使用默认模型</option>
                      {Array.from(
                        new Set([
                          ...(selectedCcProvider?.models ?? []),
                          ...models.map((m) => m.id)
                        ])
                      ).map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              {(selectedCcProvider?.proxyEnabled || draft.ccSwitch.useLocalProxy) && (
                <Toggle
                  label={`优先走 CC-Switch 本地代理${selectedCcProvider?.proxyUrl ? `（${selectedCcProvider.proxyUrl}）` : ''}`}
                  value={Boolean(draft.ccSwitch.useLocalProxy)}
                  set={(useLocalProxy) =>
                    setDraft({ ...draft, ccSwitch: { ...draft.ccSwitch, useLocalProxy } })
                  }
                />
              )}

              <div className="row">
                <Action run={() => saveDraft('list')}>保存并拉取模型</Action>
                <Action run={() => saveDraft('import_cc')}>一键转为独立 API 档案（加密导入密钥）</Action>
              </div>
            </>
          )}

          {draft.provider === 'api' && (
            <>
              <AiServicePresetPicker
                draft={draft}
                onChange={editApi}
              />
              <div className="row end">
                <Pick
                  label="服务商"
                  options={vendors}
                  value={draft.api.vendor}
                  set={(vendor) =>
                    editApi({
                      ...draft,
                      api: {
                        ...draft.api,
                        vendor,
                        baseUrl: urls[vendor],
                        model: '',
                        authHeaderMode: undefined
                      }
                    })
                  }
                />
                <Field
                  label="Base URL"
                  value={draft.api.baseUrl}
                  set={(baseUrl) => editApi({ ...draft, api: { ...draft.api, baseUrl } })}
                />
              </div>
              <Secret name={`API Key（槽位 ${draft.api.secretRef}）`} key={draft.api.secretRef} id={draft.api.secretRef} />
              <div className="row end">
                <Field
                  label="模型 ID"
                  value={draft.api.model}
                  hint={AI_SERVICE_PRESETS.find((preset) => preset.baseUrl === draft.api.baseUrl)?.modelHint ?? '输入模型 ID 或服务商接入点 ID'}
                  set={(model) => setDraft({ ...draft, api: { ...draft.api, model } })}
                />
                {!!models.length && (
                  <label>
                    可用模型
                    <select
                      value={draft.api.model}
                      onChange={(e) =>
                        setDraft({ ...draft, api: { ...draft.api, model: e.target.value } })
                      }
                    >
                      <option value="">请选择模型</option>
                      {models.map((m) => (
                        <option value={m.id} key={m.id}>
                          {m.name === m.id ? m.id : `${m.name} (${m.id})`}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <Action run={() => saveDraft('list')}>保存并拉取模型列表</Action>
              </div>
            </>
          )}

          {draft.provider === 'cli' && (
            <>
              <Pick
                label="命令行工具"
                options={{
                  claude: 'Claude Code (claude)',
                  codex: 'Codex (codex)',
                  dsh: 'DeepSeek Harness (dsh)'
                }}
                value={draft.cli.tool}
                set={(tool) =>
                  setDraft({ ...draft, cli: { ...draft.cli, tool, binaryPath: '', model: '', reasoningEffort: '', extraArgs: undefined } })
                }
              />
              <CliModelPicker key={draft.cli.tool} tool={draft.cli.tool} value={draft.cli.model ?? ''}
                onChange={(model) => setDraft({ ...draft, cli: { ...draft.cli, model, reasoningEffort: '' } })}
                effort={draft.cli.reasoningEffort ?? ''} onEffortChange={(reasoningEffort) => setDraft({...draft,cli:{...draft.cli, reasoningEffort}})} />
              <aside className="cli-setup">
                <strong>本机 CLI 可选，普通用户无需安装</strong>
                <span>切换到自定义 API，填写 DeepSeek、通义千问、智谱、OpenAI 等服务的 API Key，或连接本地 Ollama。</span>
                <div className="row">
                  <Action run={() => {
                    setDraft(switchProfileProvider(draft, 'api'));
                    setModels([]);
                    setMessage('请重新填写并保存 API Key。');
                  }}>切换到自定义 API</Action>
                </div>
                <span>如需使用 {CLI_TOOL_NAMES[draft.cli.tool]} CLI，请在终端运行</span>
                <div className="row">
                  <code>{cliSetup[draft.cli.tool].command}</code>
                  <Action run={async () => {
                    await navigator.clipboard.writeText(cliSetup[draft.cli.tool].command);
                    notify('已复制安装命令');
                  }}>复制安装命令</Action>
                  <Action run={() => ipc(api.system.openExternal(cliSetup[draft.cli.tool].docs))}>
                    安装文档
                  </Action>
                </div>
              </aside>
              <Field
                label="可执行文件路径（可选）"
                hint="留空自动探测 PATH、~/.local/bin、Homebrew、nvm 等常见目录"
                value={draft.cli.binaryPath}
                set={(binaryPath) =>
                  setDraft({ ...draft, cli: { ...draft.cli, binaryPath } })
                }
              />
              <Num
                label="超时（毫秒）"
                value={draft.cli.timeoutMs}
                min={5000}
                max={600000}
                set={(timeoutMs) =>
                  setDraft({ ...draft, cli: { ...draft.cli, timeoutMs } })
                }
              />
            </>
          )}

          <div className="row">
            <Action className="primary" run={() => saveDraft('save')}>
              保存档案
            </Action>
            <Action run={() => saveDraft('test')}>
              {draft.provider === 'cli' ? '保存并测试 CLI 可用性' : '保存并测试连接'}
            </Action>
          </div>
        </fieldset>
      )}

      <div className="settings-fallback-card stack">
        <h3>主备自动兜底（可选）</h3>
        <Toggle
          label="主引擎失败时自动切换备用模型（默认关闭）"
          value={fallback.enabled}
          disabled={busy}
          set={async (enabled) => {
            if (!enabled) {
              setBusy(true);
              setMessage('');
              try {
                await persistConfig(
                  profiles,
                  activeProfileId,
                  null,
                  { ...fallback, enabled: false },
                  '已关闭主备自动兜底'
                );
                if (mounted.current) {
                  setMessage('已关闭主备自动兜底');
                }
              } catch (e) {
                if (mounted.current) {
                  setMessage(failure(e));
                }
              } finally {
                if (mounted.current) {
                  setBusy(false);
                }
              }
              return;
            }
            setFallback({ ...fallback, enabled: true });
            setMessage('');
          }}
        />
        <small>
          仅在显式开启后，于主引擎超时、限流 (429) 或服务异常时自动重试一次。关闭时绝不静默切换付费
          API。
        </small>
        {fallback.enabled && (
          <div className="stack" style={{ marginTop: 10 }}>
            <label>
              选择备用兜底档案
              <select
                disabled={busy}
                value={fallbackProfileId ?? ''}
                onChange={(e) => {
                  const id = e.target.value || null;
                  setFallbackProfileId(id);
                  setFallbackModelEdit(null);
                  if (id) {
                    const target = profiles.find((p) => p.id === id);
                    if (target) {
                      setFallback({ ...fallback, mode: 'provider', provider: target.provider });
                    }
                  }
                }}
              >
                <option value="">（使用传统兜底模式）</option>
                {profiles
                  .filter((p) => p.id !== activeProfileId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}（{providerLabels[p.provider]} · {describeProfileModel(p)}）
                    </option>
                  ))}
              </select>
            </label>
            {fallbackProfile?.provider === 'magpie' && (
              <>
                <MagpieFallbackModelPicker
                  key={magpiePickerKey(fallbackProfile)}
                  profileId={fallbackProfile.id}
                  value={fallbackSelection?.model ?? fallbackProfile.magpie.selectedModel}
                  onChange={(model) => setFallbackModelEdit({ profileId: fallbackProfile.id, model, effort: '' })}
                  effort={fallbackSelection ? fallbackSelection.effort ?? '' : fallbackProfile.magpie.reasoningEffort ?? ''}
                  onEffortChange={(effort) => setFallbackModelEdit({ profileId: fallbackProfile.id, model: fallbackSelection?.model ?? fallbackProfile.magpie.selectedModel, effort })}
                  disabled={busy}
                />
                <small>选择将更新此备用档案的模型，不修改主引擎或 Magpie 全局设置。</small>
              </>
            )}
            {!fallbackProfileId && (
              <>
                {activeProfile?.provider === 'magpie' && (
                  <Pick
                    label="传统兜底模式"
                    value={fallback.mode}
                    options={{
                      magpie_model: '同 Magpie 网关备用模型',
                      provider: '切换至其他已配置引擎'
                    }}
                    set={(mode) => setFallback({ ...fallback, mode })}
                  />
                )}
                {fallback.mode === 'magpie_model' && activeProfile?.provider === 'magpie' ? (
                  <>
                    <MagpieFallbackModelPicker
                      key={magpiePickerKey(activeProfile)}
                      profileId={activeProfile.id}
                      value={fallback.magpieModel}
                      effort={fallback.magpieReasoningEffort ?? ''}
                      onEffortChange={(magpieReasoningEffort) => setFallback({ ...fallback, magpieReasoningEffort })}
                      onChange={(magpieModel) => setFallback({ ...fallback, magpieModel, magpieReasoningEffort: '' })}
                      disabled={busy}
                    />
                    <Field
                      label="备用模型 ID（也可手动填写）"
                      value={fallback.magpieModel}
                      set={(magpieModel) => setFallback({ ...fallback, magpieModel, magpieReasoningEffort: '' })}
                    />
                  </>
                ) : (
                  <Pick
                    label="备用引擎"
                    value={fallback.provider}
                    options={Object.fromEntries(
                      providerOrder
                        .filter((p) => p !== activeProfile?.provider)
                        .map((p) => [p, providerLabels[p]])
                    ) as Record<AiProviderKind, string>}
                    set={(provider) => setFallback({ ...fallback, mode: 'provider', provider })}
                  />
                )}
              </>
            )}
            {fallbackProblem(currentPayloadForFallback) && (
              <div className="notice warn">{fallbackProblem(currentPayloadForFallback)}</div>
            )}
            <div className="row">
              <Action
                className="primary"
                disabled={busy || Boolean(fallbackProblem(currentPayloadForFallback))}
                run={async () => {
                  setBusy(true);
                  try {
                    const savedConfig = await persistConfig(
                      applyMagpieFallbackModel(profiles, fallbackSelection),
                      activeProfileId,
                      fallbackProfileId,
                      fallback,
                      '主备兜底设置已保存',
                      true
                    );
                    if (!mounted.current) return;
                    const updatedBackup = savedConfig.profiles?.find((p) => p.id === fallbackSelection?.profileId);
                    if (updatedBackup?.provider === 'magpie') {
                      // Refresh the saved model in the editor without saving any other profile edits.
                      setDraft((current) =>
                        current?.id === updatedBackup.id && current.provider === 'magpie'
                          ? {
                              ...current,
                              magpie: {
                                ...current.magpie,
                                selectedModel: updatedBackup.magpie.selectedModel,
                                reasoningEffort: updatedBackup.magpie.reasoningEffort
                              },
                              updatedAt: updatedBackup.updatedAt
                            }
                          : current
                      );
                    }
                    setFallbackModelEdit(null);
                  } finally {
                    if (mounted.current) setBusy(false);
                  }
                }}
              >
                保存兜底设置
              </Action>
            </div>
          </div>
        )}
      </div>

      {message && <div className="notice">{message}</div>}
    </section>
  );
}

function DataLocationCard() {
  const { version } = useSpace();
  const [info, setInfo] = useState<DataLocationInfo | null>(null);
  const [conflictDir, setConflictDir] = useState<string | null>(null);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetConflict, setResetConflict] = useState(false);
  const [msg, setMsg] = useState('');
  const [msgWarn, setMsgWarn] = useState(false);

  const load = async () => {
    const next = await ipc(api.system.getDataLocation());
    setInfo(next);
  };

  useEffect(() => {
    void load().catch((e) => {
      setMsgWarn(true);
      setMsg(failure(e));
    });
  }, [version]);

  async function handleChange(mode: 'migrate' | 'switch') {
    setConflictDir(null);
    setResetConfirmOpen(false);
    setResetConflict(false);
    setMsg('');
    const targetDir = await ipc(
      api.system.selectDataLocation({
        title: mode === 'migrate' ? '选择应用数据迁移目标目录' : '选择已有应用数据目录'
      })
    );
    if (!targetDir) return;
    try {
      const res = await ipc(api.system.changeDataLocation({ targetDir, mode }));
      setMsgWarn(false);
      setMsg(res.message);
      notify(res.message);
      await load();
    } catch (e) {
      if (e instanceof IpcClientError && e.code === 'DATA_LOCATION_TARGET_EXISTS') {
        setConflictDir(targetDir);
        setMsgWarn(true);
        setMsg('目标目录已存在 DailyPulse 数据库，请选择「直接切换使用已有数据」或「备份并覆盖迁移」。');
      } else {
        setMsgWarn(true);
        setMsg(failure(e));
      }
    }
  }

  async function handleReset(migrateBack: boolean, overwriteExisting = false) {
    setConflictDir(null);
    setMsg('');
    try {
      const res = await ipc(api.system.resetDataLocation({ migrateBack, overwriteExisting }));
      setResetConfirmOpen(false);
      setResetConflict(false);
      setMsgWarn(false);
      setMsg(res.message);
      notify(res.message);
      await load();
    } catch (e) {
      if (e instanceof IpcClientError && e.code === 'DATA_LOCATION_TARGET_EXISTS') {
        setResetConfirmOpen(false);
        setResetConflict(true);
        setMsgWarn(true);
        setMsg('系统默认目录已存在数据库，请选择「先备份默认库并覆盖迁回」或「仅切回默认目录」。');
      } else {
        setMsgWarn(true);
        setMsg(failure(e));
      }
    }
  }

  return (
    <section>
      <div className="row">
        <h2>应用数据保存位置</h2>
        {info && (
          <em>
            {info.activeDataDir === info.defaultUserDataDir ? '系统默认' : '自定义目录'}
          </em>
        )}
        {info?.isSameAsVault && (
          <em>与知识库同目录 · 已自动隔离至 .dailypulse-data/</em>
        )}
      </div>

      {!info ? (
        <small>正在读取数据存储位置…</small>
      ) : (
        <>
          <div className="stack" style={{ gap: 6 }}>
            <small>生效目录：{info.activeDataDir}</small>
            <small>
              数据库文件：{info.activeDatabasePath}（{formatBytes(info.databaseSizeBytes)}）
            </small>
            {info.pendingCustomDataDir && info.requiresRestart && (
              <small>待生效目录：{info.pendingCustomDataDir}</small>
            )}
          </div>

          {info.overriddenByEnvOrFlag && (
            <div className="notice warn">
              当前通过环境变量或启动参数覆写了 userData 目录，已禁用目录迁移与重启。
            </div>
          )}

          {info.warning && <div className="notice warn">{info.warning}</div>}

          {info.requiresRestart && (
            <div className="notice">
              <div className="row">
                <span className="grow">数据目录变更已写入引导指针，重启应用后正式生效。</span>
                <Action
                  className="primary"
                  disabled={info.overriddenByEnvOrFlag}
                  run={() => ipc(api.system.relaunchApp())}
                >
                  立即重启应用生效
                </Action>
              </div>
            </div>
          )}

          {conflictDir && (
            <div className="notice warn">
              <div className="stack" style={{ gap: 8 }}>
                <span>目标目录已存在数据库：{conflictDir}</span>
                <div className="row">
                  <Action
                    className="primary"
                    run={async () => {
                      const res = await ipc(
                        api.system.changeDataLocation({ targetDir: conflictDir, mode: 'switch' })
                      );
                      setConflictDir(null);
                      setMsgWarn(false);
                      setMsg(res.message);
                      await load();
                    }}
                  >
                    直接切换使用已有数据
                  </Action>
                  <Action
                    run={async () => {
                      const res = await ipc(
                        api.system.changeDataLocation({
                          targetDir: conflictDir,
                          mode: 'migrate',
                          overwriteExisting: true
                        })
                      );
                      setConflictDir(null);
                      setMsgWarn(false);
                      setMsg(res.message);
                      await load();
                    }}
                  >
                    先备份目标库并覆盖迁移
                  </Action>
                  <button onClick={() => setConflictDir(null)}>取消</button>
                </div>
              </div>
            </div>
          )}

          {resetConfirmOpen && (
            <div className="notice warn">
              <div className="stack" style={{ gap: 8 }}>
                <span>请选择恢复系统默认数据目录的方式：</span>
                <div className="row">
                  <Action className="primary" run={() => handleReset(true, false)}>
                    安全迁回数据库并恢复默认
                  </Action>
                  <Action run={() => handleReset(false, false)}>
                    仅切回默认目录（不拷贝数据库）
                  </Action>
                  <button onClick={() => setResetConfirmOpen(false)}>取消</button>
                </div>
              </div>
            </div>
          )}

          {resetConflict && (
            <div className="notice warn">
              <div className="stack" style={{ gap: 8 }}>
                <span>系统默认目录已存在数据库：{info.defaultUserDataDir}</span>
                <div className="row">
                  <Action className="primary" run={() => handleReset(true, true)}>
                    先备份默认库并覆盖迁回
                  </Action>
                  <Action run={() => handleReset(false, false)}>
                    仅切回默认目录（不拷贝数据库）
                  </Action>
                  <button onClick={() => setResetConflict(false)}>取消</button>
                </div>
              </div>
            </div>
          )}

          <div className="row">
            <Action
              disabled={info.overriddenByEnvOrFlag}
              run={() => handleChange('migrate')}
            >
              迁移到新目录
            </Action>
            <Action
              disabled={info.overriddenByEnvOrFlag}
              run={() => handleChange('switch')}
            >
              切换到已有目录
            </Action>
            <button
              disabled={
                info.overriddenByEnvOrFlag ||
                (info.activeDataDir === info.defaultUserDataDir && !info.pendingCustomDataDir)
              }
              onClick={() => {
                setConflictDir(null);
                setResetConflict(false);
                setMsg('');
                setResetConfirmOpen(true);
              }}
            >
              恢复系统默认位置
            </button>
            <Action run={() => ipc(api.system.openPath(info.activeDataDir))}>
              打开数据目录
            </Action>
          </div>

          <small>
            提示：API Key 与 Token 通过系统级安全存储（macOS 钥匙串 / Windows DPAPI）加密保存，与当前设备硬件/用户绑定。更换电脑或在新设备接入已有数据目录时，历史配置与随手记会完整保留，仅需在新设备重新保存一次各 API Key / Token。
          </small>
        </>
      )}

      {msg && <div className={msgWarn ? 'notice warn' : 'notice'}>{msg}</div>}
    </section>
  );
}

function Desktop() {
  const { vault, version, choose, settings, refresh } = useSpace();
  const sys = settings['system.config'];
  const vaultCfg = settings['vault.config'];
  const auto = useRead(api.system.getAutoStart, [version]),
    status = useRead(api.system.getQuickNoteShortcutStatus, [version]);
  const [keys, edit] = useState(sys.quickNoteShortcut),
    [appliedShortcut, setAppliedShortcut] = useState(sys.quickNoteShortcut),
    [msg, show] = useState(''),
    [msgWarn, setMsgWarn] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    edit(sys.quickNoteShortcut);
    setAppliedShortcut(sys.quickNoteShortcut);
  }, [sys.quickNoteShortcut]);
  const shortcutDirty = keys.trim() !== appliedShortcut.trim();
  async function update(patch: Partial<SystemConfig>) {
    const current = (await ipc(api.settings.getAll()))['system.config'];
    await ipc(api.settings.updateSection('system.config', { ...current, ...patch }));
    refresh();
  }
  return (
    <>
      <FeishuWorkspaceSettings>
      <section>
        <h2>Markdown 知识库</h2>
        <p>{vault.vaultPath || '未配置'}</p>
        <div className="row">
          {Object.entries(vault.directories).map(([k, v]) => (
            <em key={k}>
              {k[0].toUpperCase() + k.slice(1)}/ {v ? '就绪' : '缺失'}
            </em>
          ))}
        </div>
        <Toggle
          label="自动监听知识库外部文件变更"
          value={vaultCfg.autoWatch}
          set={async (autoWatch) => {
            await ipc(api.settings.updateSection('vault.config', { ...vaultCfg, autoWatch }));
            refresh();
            notify(autoWatch ? '已开启知识库自动监听' : '已关闭知识库自动监听');
          }}
        />
        <div className="row">
          <Action run={choose}>选择知识库</Action>
          <Action disabled={!vault.exists} run={() => ipc(api.system.openPath(vault.vaultPath!))}>
            打开目录
          </Action>
          <button onClick={refresh}>重新检测</button>
        </div>
        <GitSettings />
      </section>
      </FeishuWorkspaceSettings>
      <MobileBridgeSettings />
      <DataLocationCard />
      <section className="stack">
        <h2>内嵌浏览器缓存</h2>
        <small>清理网页资源和离线缓存，保留 Cookie、站点本地存储和阅读记录。打开的网页可能重新生成缓存。</small>
        <div className="row">
          <Action run={async () => {
            if (!confirm('清理内嵌浏览器的网页缓存？离线资源将被移除，下次打开网页时可能需要重新联网加载。')) return;
            await ipc(api.browser.clearCache());
            notify('已清理内嵌浏览器的网页缓存');
          }}>清理网页缓存</Action>
        </div>
      </section>
      <section>
        <h2>桌面偏好</h2>
        <Toggle
          label="关闭窗口时最小化到托盘"
          value={sys.minimizeToTray}
          set={(minimizeToTray) => update({ minimizeToTray })}
        />
        {!auto ? (
          <small>正在读取系统开机自启状态…</small>
        ) : (
          <>
            <Toggle
              label="开机自启动"
              value={auto.enabled}
              disabled={!auto.supported}
              set={async (b) => {
                const r = await ipc(api.system.setAutoStart(b));
                refresh();
                notify(r.reason || '自启动设置已更新');
              }}
            />
            {auto.reason && <small>{auto.reason}</small>}
          </>
        )}
        <Pick
          label="外观"
          options={{ light: '浅色', dark: '深色', system: '跟随系统' }}
          value={sys.theme}
          set={(theme) => {
            void update({ theme }).catch((e) => notify(failure(e)));
          }}
        />
        <div className="row end" data-dirty={shortcutDirty}>
          <label>
            随手记全局快捷键 · 按组合键录制（{mod}）
            <input
              value={keys}
              onChange={(e) => edit(e.target.value)}
              onKeyDown={(e) => {
                if (!(e.metaKey || e.ctrlKey || e.altKey)) return;
                const keyName = normalizeShortcutKey(e.nativeEvent);
                if (!keyName) return;
                e.preventDefault();
                edit(
                  [
                    e.metaKey || e.ctrlKey ? 'CommandOrControl' : '',
                    e.altKey ? 'Alt' : '',
                    e.shiftKey ? 'Shift' : '',
                    keyName
                  ]
                    .filter(Boolean)
                    .join('+')
                );
              }}
            />
          </label>
          <Action
            className={shortcutDirty ? 'primary' : undefined}
            run={async () => {
              try {
                const r = await ipc(api.system.setQuickNoteShortcut(keys));
                if (!r.registered) {
                  const current = await ipc(api.system.getQuickNoteShortcutStatus());
                  if (mounted.current) {
                    edit(current.registered ? current.shortcut : sys.quickNoteShortcut);
                    setMsgWarn(true);
                    show(r.error || '注册失败，请检查快捷键冲突');
                  }
                } else {
                  if (mounted.current) {
                    edit(r.shortcut);
                    setAppliedShortcut(r.shortcut);
                    setMsgWarn(false);
                    show('已注册 ' + r.shortcut);
                  }
                }
              } catch (e) {
                if (mounted.current) {
                  edit(sys.quickNoteShortcut);
                  setMsgWarn(true);
                  show(failure(e));
                }
              } finally {
                refresh();
              }
            }}
          >
            应用快捷键
          </Action>
        </div>
        {msg ? (
          <small className={msgWarn ? 'notice warn' : undefined}>{msg}</small>
        ) : (
          <small className={status?.error ? 'notice warn' : undefined}>
            {status?.error || status?.shortcut}
          </small>
        )}
        <WorkdeskPasteShortcutSettings configured={sys.quickNotePasteShortcut ?? ''}
          version={version} refresh={refresh} keyName={normalizeShortcutKey} />
        <small>
          快捷集成：支持文档「右键 → 打开方式 → DailyPulse」（MD / PDF / DOCX / TXT / HTML）自动导入总结，并支持{' '}
          <code>dailypulse://note?text=...&amp;category=memo&amp;tags=...</code> 与{' '}
          <code>dailypulse://open?url=...</code> 协议直达。
        </small>
      </section>
    </>
  );
}

export default function Preferences() {
  const [index, set] = useState(() => (sessionStorage.getItem('vault-settings') ? 3 : 0));
  useEffect(() => {
    sessionStorage.removeItem('vault-settings');
    const open = () => set(3);
    window.addEventListener('vault-settings', open);
    return () => window.removeEventListener('vault-settings', open);
  }, []);
  return (
    <div className="settings-page stack">
      <HeaderSlot>
        <Tabs
          items={['AI 引擎', 'Prompt 模板', '素材授权', '知识库与桌面']}
          index={index}
          set={(i) => {
            if (i !== index && canLeave()) set(i);
          }}
        />
      </HeaderSlot>
      {[<Engine />, <Prompts />, <MaterialPermissions />, <Desktop />][index]}
    </div>
  );
}

function GitSettings() {
  const { settings, version, refresh } = useSpace();
  const vault = settings['vault.config'];
  const saved = vault.gitSync ?? DEFAULT_VAULT_GIT_SYNC_CONFIG;
  const [draft, set] = useState(saved);
  const patch = (changes: Partial<typeof draft>) => set({ ...draft, ...changes });
  const status = useSyncStatus(version);
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const busy = status?.state === 'syncing';
  const validated = () => validateGitSync(draft, DEFAULT_VAULT_GIT_SYNC_CONFIG);
  async function save() {
    const result = await ipc(
      api.settings.updateSection('vault.config', { ...vault, gitSync: validated() })
    );
    set(result.gitSync!);
    refresh();
  }
  return (
    <div data-dirty={dirty}>
      <h3>Git 双机自动同步</h3>
      <small>请使用专用私有仓库。同步会提交整个知识库中所有未忽略的文件，包括手写笔记。</small>
      <Toggle
        label="启用 Git 私有仓库双向同步"
        value={draft.enabled}
        set={(enabled) => patch({ enabled })}
      />
      <Field
        label="远程 Git 仓库地址"
        hint="https://github.com/user/vault.git 或 git@github.com:user/vault.git"
        value={draft.remoteUrl}
        set={(remoteUrl) => patch({ remoteUrl })}
      />
      <div className="row">
        <Field label="同步分支" value={draft.branch} set={(branch) => patch({ branch })} />
        <Pick
          label="认证方式"
          value={draft.authMode}
          options={{
            system: '系统默认 Git 凭据',
            https_token: 'HTTPS 访问令牌 (PAT)',
            ssh: '本机 SSH 密钥'
          }}
          set={(authMode) => patch({ authMode })}
        />
      </div>
      {draft.authMode === 'https_token' && (
        <Secret name="Git 访问令牌 (PAT)" id={draft.tokenSecretRef || 'vault.gitSync.token'} />
      )}
      <Toggle
        label="启动软件时自动拉取最新笔记"
        value={draft.autoPullOnStart}
        set={(autoPullOnStart) => patch({ autoPullOnStart })}
      />
      <Toggle
        label="生成日报/月报后自动提交并推送"
        value={draft.autoPushAfterSummary}
        set={(autoPushAfterSummary) => patch({ autoPushAfterSummary })}
      />
      <div className="row">
        <Field
          label="提交作者名"
          value={draft.commitAuthorName}
          set={(commitAuthorName) => patch({ commitAuthorName })}
        />
        <Field
          label="提交邮箱"
          value={draft.commitAuthorEmail}
          set={(commitAuthorEmail) => patch({ commitAuthorEmail })}
        />
      </div>
      {status && (
        <>
          <p>
            {status.gitVersion || 'Git 不可用'} · {syncLabels[status.state]} · 领先 {status.ahead} /
            落后 {status.behind} / 未提交 {status.dirtyFilesCount} · 最近同步{' '}
            {stamp(status.lastSyncAt)}
          </p>
          {(status.state === 'error' || status.state === 'conflict') && (
            <div className="notice warn">
              {status.lastError} {status.conflictFiles.join('、')} {status.guidance}
            </div>
          )}
        </>
      )}
      <div className="row">
        <Action
          className="primary"
          disabled={busy}
          run={async () => {
            await save();
            notify('同步配置已保存');
          }}
        >
          保存同步配置
        </Action>
        <Action
          run={async () => notify((await ipc(api.vaultSync.testConnection(validated()))).message)}
        >
          测试连接
        </Action>
        <Action
          disabled={busy || !draft.enabled}
          run={async () => {
            await save();
            notify((await ipc(api.vaultSync.initOrConnect())).message);
          }}
        >
          初始化 / 关联仓库
        </Action>
        <Action
          disabled={busy || dirty || !draft.enabled}
          run={async () =>
            notify((await ipc(api.vaultSync.syncNow({ direction: 'both' }))).message)
          }
        >
          一键立即同步
        </Action>
      </div>
    </div>
  );
}
