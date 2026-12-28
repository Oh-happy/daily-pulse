import { DEFAULT_APP_SETTINGS, DEFAULT_FEISHU_WORKSPACE_CONFIG } from '@shared/constants/defaults';
import {
  AppError,
  ERROR_CODES as E,
  formatSafeError,
  type FeishuWorkspaceStatus,
  type FeishuCheckItem,
  type FeishuWorkspaceConfig,
  type FeishuDocMapping,
  type FeishuDocListItem,
  type GrowthMilestone,
  type StorageBackendMode,
  type FeishuWriteResult
} from '@shared/types';
import type { SecretStore, SettingsRepository, FeishuDocMappingsRepository } from '../storage';
import type { VaultManager } from '../markdown';
import {
  FeishuApiClient,
  resolveFeishuAuthContext,
  assertSafeFeishuToken as id,
  SerialQueue
} from './client';
import { FeishuDocxService } from './docx.service';
import {
  FeishuBitableService,
  formatPlansAsRoadmapMarkdown,
  formatMilestonesAsMarkdown
} from './bitable.service';
type Draft = Partial<FeishuWorkspaceConfig>;
type Kind = FeishuDocMapping['periodType'];
function unconfigured(): never {
  throw new AppError(E.FEISHU_WORKSPACE_NOT_CONFIGURED, '请先配置飞书凭据与云文档容器');
}
export class FeishuWorkspaceService {
  private queue = new SerialQueue();
  private cache = new Map<string, { token: string; expires: number }>();
  constructor(
    private settings: SettingsRepository,
    private store: SecretStore,
    private repo: FeishuDocMappingsRepository,
    private vault: VaultManager
  ) {}
  private get config() {
    return this.settings.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
  }
  private client(draft?: Draft, signal?: AbortSignal) {
    return new FeishuApiClient(
      resolveFeishuAuthContext(this.settings, draft),
      this.store,
      { signal },
      this.cache
    );
  }
  private docs(signal?: AbortSignal) {
    return new FeishuDocxService(this.client(undefined, signal), this.repo, this.queue);
  }
  tables(draft?: Draft, signal?: AbortSignal) {
    return new FeishuBitableService(this.client(draft, signal), this.queue);
  }
  async getStatus(): Promise<FeishuWorkspaceStatus> {
    const { storageMode = 'local', vaultPath } = this.config;
    const local =
      storageMode === 'feishu' && !vaultPath
        ? { configured: false, exists: false }
        : this.vault.getVaultStatus();
    const issues: string[] = [];
    let feishuConfigured = false,
      feishuDocConfigured = false,
      feishuBitableConfigured = false,
      feishuBitableUrl,
      feishuDocUrlBase;
    try {
      const client = this.client(),
        c = client.config;
      const user = c.authMode === 'user_token';
      feishuConfigured =
        (user || !!c.appId.trim()) &&
        (await this.store.hasSecret(user ? c.userTokenRef : c.appSecretRef));
      if (!feishuConfigured) issues.push('飞书认证凭据未配置');
      feishuDocUrlBase = client.domain + '/docx/';
      const container = c.docContainerMode === 'wiki' ? c.wikiSpaceId : c.folderToken;
      feishuDocConfigured = feishuConfigured && !!container && !!id(container);
      if (!container) issues.push('缺少云文档容器');
      if (c.bitableAppToken) feishuBitableUrl = client.domain + '/base/' + id(c.bitableAppToken);
      feishuBitableConfigured =
        feishuConfigured && !!feishuBitableUrl && !!c.plansTableId && !!c.milestonesTableId;
      if (!feishuBitableConfigured) issues.push('请初始化飞书多维表格');
    } catch (e) {
      issues.push(formatSafeError(e));
    }
    return {
      storageMode,
      localConfigured: local.configured,
      localExists: local.exists,
      issues,
      feishuConfigured,
      feishuDocConfigured,
      feishuBitableConfigured,
      feishuBitableUrl,
      feishuDocUrlBase,
      effectiveReady:
        storageMode === 'feishu' ? feishuDocConfigured : local.configured && local.exists
    };
  }
  async requireReady() {
    if (!(await this.getStatus()).feishuDocConfigured) unconfigured();
  }
  async testConnection(draft?: Draft) {
    const checks: FeishuCheckItem[] = [];
    const wiki = (draft?.docContainerMode ?? this.config.feishuBase?.docContainerMode) === 'wiki';
    const recommendedScopes = [
      'docx:document',
      'drive:drive',
      'bitable:app',
      ...(wiki ? ['wiki:wiki'] : [])
    ];
    const check = async (
      key: FeishuCheckItem['key'],
      label: string,
      test: (client: FeishuApiClient, c: FeishuWorkspaceConfig) => Promise<unknown>
    ) => {
      try {
        const client = this.client(draft);
        await test(client, client.config);
        checks.push({ key, label, ok: true, message: '连接成功' });
      } catch (e) {
        checks.push({
          key,
          label,
          ok: false,
          message: formatSafeError(e),
          missingScopes:
            e instanceof AppError
              ? (e.details as { missingScopes?: string[] })?.missingScopes
              : undefined
        });
      }
    };
    const app = (c: FeishuWorkspaceConfig) =>
      '/open-apis/bitable/v1/apps/' + id(c.bitableAppToken, 'App Token');
    await check('auth', '认证', async (client, c) => {
      if (c.authMode === 'user_token')
        await client.request('GET', '/open-apis/authen/v1/user_info');
      else await client.access();
    });
    await check('doc_container', wiki ? '知识库' : '云文档目录', (client, c) =>
      client.request(
        'GET',
        wiki
          ? '/open-apis/wiki/v2/spaces/' +
              id(c.wikiSpaceId) +
              '/nodes?page_size=1' +
              (c.wikiParentNodeToken ? '&parent_node_token=' + id(c.wikiParentNodeToken) : '')
          : '/open-apis/drive/v1/files?page_size=1&folder_token=' + id(c.folderToken)
      )
    );
    await check('bitable_app', '多维表格', (client, c) => client.request('GET', app(c)));
    await check('plans_table', '未来计划', (client, c) =>
      client.request('GET', app(c) + '/tables/' + id(c.plansTableId) + '/fields?page_size=1')
    );
    await check('milestones_table', '成长里程碑', (client, c) =>
      client.request('GET', app(c) + '/tables/' + id(c.milestonesTableId) + '/fields?page_size=1')
    );
    const ok = checks.every((x) => x.ok);
    return {
      ok,
      message: ok ? '连接成功，请确认应用具有编辑权限' : '部分检查失败',
      checks,
      recommendedScopes
    };
  }
  initBitableTables(draft?: Draft) {
    return this.queue.run('init', async () => {
      const result = await this.tables(draft).initBitableTables();
      const current = this.config;
      await this.settings.setSection('vault.config', {
        ...current,
        feishuBase: {
          ...DEFAULT_FEISHU_WORKSPACE_CONFIG,
          ...current.feishuBase,
          bitableAppToken: result.appToken,
          plansTableId: result.plansTable.tableId,
          milestonesTableId: result.milestonesTable.tableId
        }
      });
      return result;
    });
  }
  listDocs(kind: Kind): FeishuDocListItem[] {
    const docs = this.docs();
    return this.repo
      .listByType(kind)
      .filter(m => docs.matchesContainer(m))
      .map(
        ({
          periodType,
          periodKey,
          documentId,
          documentUrl,
          title,
          lastRevisionId,
          lastSyncedAt
        }) => ({
          periodType,
          periodKey,
          documentId,
          documentUrl,
          title,
          lastRevisionId,
          lastSyncedAt
        })
      );
  }
  listDailyByMonth(month: string) {
    const docs = this.docs();
    return this.repo.listDailyByMonth(month).filter(m => docs.matchesContainer(m));
  }
  readDoc(kind: Kind, key: string, signal?: AbortSignal) {
    return this.docs(signal).readDoc(kind, key);
  }
  saveUserZone(kind: Kind, key: string, s: string, revision?: number) {
    return this.docs().writeUserZone(kind, key, s, revision);
  }
  writeDailyAiZone(key: string, s: string, signal?: AbortSignal, expected?: number | null, expectedDocumentId?: string | null) {
    return this.docs(signal).writeAiZone('daily', key, s, expected, expectedDocumentId);
  }
  writeMonthlyAiZone(key: string, s: string, signal?: AbortSignal, expected?: number | null, expectedDocumentId?: string | null) {
    return this.docs(signal).writeAiZone('monthly', key, s, expected, expectedDocumentId);
  }
  upsertMilestone(m: GrowthMilestone, date: string) {
    return this.tables().upsertMilestone(m, date);
  }
  async context(kind: 'plans' | 'milestones', signal?: AbortSignal) {
    const c = this.config.feishuBase;
    if (!c?.bitableAppToken || !(kind === 'plans' ? c.plansTableId : c.milestonesTableId))
      return null;
    try {
      const t = this.tables(undefined, signal);
      return {
        content:
          kind === 'plans'
            ? formatPlansAsRoadmapMarkdown(await t.listPlans())
            : formatMilestonesAsMarkdown(await t.listMilestones())
      };
    } catch (e) {
      signal?.throwIfAborted();
      console.warn('飞书上下文读取失败', formatSafeError(e));
      return null;
    }
  }
}

export function requireWorkspace(service?: FeishuWorkspaceService) {
  return service ?? unconfigured();
}
export async function writeSummary(
  mode: StorageBackendMode,
  vault: VaultManager,
  service: FeishuWorkspaceService | undefined,
  kind: Kind,
  key: string,
  s: string,
  signal?: AbortSignal,
  scope?: { expectedVaultPath?: string; checkWriteScope?: () => void; localOnly?: boolean }
) {
  scope?.checkWriteScope?.();
  const local = mode === 'feishu' ? null : await (scope
    ? vault.writeAiZone(kind, key, s, undefined, scope)
    : vault.writeAiZone(kind, key, s));
  let feishuDoc: FeishuWriteResult | undefined, feishuSyncWarning: string | undefined;
  if (mode !== 'local') {
    try {
      if (scope?.localOnly || local?.localOnly) {
        throw new AppError(E.WORKDESK_PRIVATE_VAULT, '本地个人复盘不能同步到飞书。');
      }
      const workspace = requireWorkspace(service);
      if (mode === 'hybrid') await workspace.requireReady();
      scope?.checkWriteScope?.();
      feishuDoc =
        kind === 'daily'
          ? await workspace.writeDailyAiZone(key, s, signal)
          : await workspace.writeMonthlyAiZone(key, s, signal);
    } catch (e) {
      if (!local) throw e;
      feishuSyncWarning = formatSafeError(e);
      console.warn('飞书双写失败', feishuSyncWarning);
    }
  }
  const path = local?.filePath ?? 'feishu://docx/' + feishuDoc!.documentId;
  return {
    filePath: path,
    relativePath: local?.relativePath ?? path,
    cloud: mode === 'local' ? {} : { storageMode: mode, feishuDoc, feishuSyncWarning }
  };
}
