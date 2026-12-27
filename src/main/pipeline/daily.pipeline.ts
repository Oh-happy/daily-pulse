import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  type CollectorResult,
  type DailyPipelineOptions,
  type DailyPipelineResult,
  type ExternalPushResult,
  type PipelineProgressEvent
} from '@shared/types';
import { renderTemplate, type AiRouter } from '../ai';
import type { FeishuCollector, NotionCollector, WeComCollector } from '../collectors/external';
import type { CollectorRegistry } from '../collectors/registry';
import { isValidDailyPeriodKey, type VaultManager } from '../markdown';
import type { NotesRepository, SettingsRepository, SummaryRepository } from '../storage';
import { buildDailyContext } from './context-builder';

export interface DailyPipelineDeps {
  collectorRegistry: CollectorRegistry;
  aiRouter: AiRouter;
  vaultManager: VaultManager;
  settingsRepo: SettingsRepository;
  notesRepo: NotesRepository;
  vaultGitSync?: Pick<import('../markdown').VaultGitSyncService, 'afterSummary'>;
  summaryRepo: SummaryRepository;
  feishuCollector?: FeishuCollector;
  notionCollector?: NotionCollector;
  wecomCollector?: WeComCollector;
  onProgress?: (event: PipelineProgressEvent) => void;
}

export class DailyPipeline {
  private readonly deps: DailyPipelineDeps;
  private readonly runningDates = new Set<string>();

  constructor(deps: DailyPipelineDeps) {
    this.deps = deps;
  }

  private emit(
    options: DailyPipelineOptions,
    stage: PipelineProgressEvent['stage'],
    message: string,
    progress: number
  ): void {
    const event: PipelineProgressEvent = {
      kind: 'daily',
      periodKey: options.targetDate,
      stage,
      message,
      progress,
      timestamp: new Date().toISOString()
    };
    options.onProgress?.(event);
    this.deps.onProgress?.(event);
  }

  async run(options: DailyPipelineOptions): Promise<DailyPipelineResult> {
    const targetDate = options.targetDate?.trim();
    if (!targetDate || !isValidDailyPeriodKey(targetDate)) {
      throw new AppError(
        ERROR_CODES.INVALID_PERIOD_KEY,
        `无效的日报日期（期望 YYYY-MM-DD）：${String(options.targetDate)}`
      );
    }

    const vaultStatus = this.deps.vaultManager.getVaultStatus();
    if (!vaultStatus.configured) {
      throw new AppError(ERROR_CODES.VAULT_NOT_CONFIGURED, '请先配置本地 Markdown Vault 目录');
    }
    if (!vaultStatus.exists) {
      throw new AppError(
        ERROR_CODES.VAULT_NOT_FOUND,
        `Markdown Vault 目录不存在：${vaultStatus.vaultPath ?? ''}`
      );
    }

    if (this.runningDates.has(targetDate)) {
      throw new AppError(
        ERROR_CODES.JOB_ALREADY_RUNNING,
        `日期 ${targetDate} 的日报正在生成中，请勿重复触发`
      );
    }
    this.runningDates.add(targetDate);

    try {
      this.emit(options, 'collecting', `正在采集 ${targetDate} 的工作轨迹...`, 15);
      let snapshots: CollectorResult[];
      if (options.skipCollect) {
        snapshots = this.deps.collectorRegistry.getSnapshots(targetDate);
      } else {
        snapshots = await this.deps.collectorRegistry.runAll(
          targetDate,
          options.signal,
          options.collectorIds
        );
      }
      options.signal?.throwIfAborted();

      this.emit(options, 'building_context', '正在组装日报上下文与计划参考...', 40);
      const roadmapFile = await this.deps.vaultManager
        .readRawFile('Plans/roadmap.md')
        .catch(() => null);
      const quickNotes = this.deps.notesRepo.listByDate(targetDate);
      const context = buildDailyContext({
        targetDate,
        snapshots: snapshots.filter((s) => s.collectorId !== 'quick_notes'),
        quickNotes,
        roadmap: roadmapFile?.content ?? null
      });

      const prompts = this.deps.aiRouter.getPrompts();
      const userPrompt = renderTemplate(prompts.dailyTemplate, {
        date: targetDate,
        weekday: context.weekday,
        collected_context: context.collectedContext,
        existing_roadmap: context.existingRoadmap,
        user_notes: context.userNotes
      });

      this.emit(options, 'generating', '正在调用 AI 引擎生成每日总结...', 60);
      const generated = await this.deps.aiRouter.generate({
        systemPrompt:
          '你是 DailyPulse 的个人每日复盘助手。只输出结构化中文 Markdown 正文，不重复日期 H1 标题，不输出任何 DAILYPULSE 注释标记。',
        userPrompt,
        signal: options.signal
      });
      options.signal?.throwIfAborted();

      this.emit(options, 'writing', '正在以双区保护模式写入本地日报...', 82);
      const writeRes = await this.deps.vaultManager.writeAiZone(
        'daily',
        targetDate,
        generated.content
      );

      const collectorStats: Record<string, { status: string; itemCount: number }> = {};
      for (const snap of snapshots) {
        collectorStats[snap.collectorId] = {
          status: snap.status,
          itemCount: snap.items.length
        };
      }

      const generatedAt = new Date().toISOString();
      const aiRouting = {
        primaryProvider: generated.primaryProvider ?? generated.provider,
        primaryModel: generated.primaryModel ?? generated.model,
        providerUsed: generated.provider,
        modelUsed: generated.model,
        fallbackUsed: Boolean(generated.fallbackUsed),
        fallbackReason: generated.fallbackReason,
        ...(generated.primaryProfileId ? { primaryProfileId: generated.primaryProfileId } : {}),
        ...(generated.primaryProfileName ? { primaryProfileName: generated.primaryProfileName } : {}),
        ...(generated.profileIdUsed ? { profileIdUsed: generated.profileIdUsed } : {}),
        ...(generated.profileNameUsed ? { profileNameUsed: generated.profileNameUsed } : {})
      };
      await this.deps.summaryRepo.upsert({
        kind: 'daily',
        periodKey: targetDate,
        filePath: writeRes.relativePath,
        ...aiRouting,
        tokenUsage: generated.usage ?? null,
        sourceStats: {
          aiRouting,
          collectors: collectorStats,
          quickNoteCount: quickNotes.length,
          totalItems: context.totalItems
        },
        generatedAt
      });

      const externalPushResults: ExternalPushResult[] = [];
      const collectorsConfig = this.deps.settingsRepo.getSection(
        'collectors.config',
        DEFAULT_APP_SETTINGS['collectors.config']
      );
      const feishuConfig = collectorsConfig.feishu;
      const notionConfig = collectorsConfig.notion;
      const wecomConfig = collectorsConfig.wecom;

      const shouldPushExternal = options.pushExternal !== false;
      if (shouldPushExternal) {
        const wantFeishu = Boolean(
          this.deps.feishuCollector && feishuConfig?.enabled && feishuConfig?.pushDailyDigest
        );
        const wantNotion = Boolean(
          this.deps.notionCollector &&
          notionConfig?.enabled &&
          notionConfig?.syncDailySummary &&
          notionConfig?.syncDailyToDatabaseId?.trim()
        );
        const wantWeCom = Boolean(
          this.deps.wecomCollector && wecomConfig?.enabled && wecomConfig?.webhookPushEnabled
        );

        if (wantFeishu || wantNotion || wantWeCom) {
          this.emit(options, 'pushing', '正在同步日报摘要到外部工具...', 92);
        }

        if (wantFeishu && this.deps.feishuCollector) {
          try {
            const pushRes = await this.deps.feishuCollector.pushDigest(
              `${targetDate} 每日总结`,
              generated.content,
              feishuConfig,
              options.signal
            );
            externalPushResults.push(pushRes);
          } catch (error) {
            externalPushResults.push({
              target: 'feishu',
              ok: false,
              message: `飞书推送失败：${formatSafeError(error)}`
            });
          }
        }

        if (wantNotion && this.deps.notionCollector) {
          try {
            const syncRes = await this.deps.notionCollector.syncDailyPage(
              targetDate,
              `${targetDate} 每日总结`,
              generated.content,
              notionConfig,
              options.signal
            );
            externalPushResults.push(syncRes);
          } catch (error) {
            externalPushResults.push({
              target: 'notion',
              ok: false,
              message: `Notion 同步失败：${formatSafeError(error)}`
            });
          }
        }

        if (wantWeCom && this.deps.wecomCollector) {
          try {
            const pushRes = await this.deps.wecomCollector.pushDigest(
              `${targetDate} 每日总结`,
              generated.content,
              wecomConfig,
              options.signal
            );
            externalPushResults.push(pushRes);
          } catch (error) {
            externalPushResults.push({
              target: 'wecom',
              ok: false,
              message: `企业微信推送失败：${formatSafeError(error)}`
            });
          }
        }
      }

      const vaultSyncResult = await this.deps.vaultGitSync?.afterSummary('daily:' + targetDate);
      this.emit(options, 'completed', `${targetDate} 每日总结已生成`, 100);
      return {
        targetDate,
        filePath: writeRes.filePath,
        relativePath: writeRes.relativePath,
        ...aiRouting,
        vaultSyncResult,
        collectorStats,
        externalPushResults,
        generatedAt
      };
    } catch (error) {
      this.emit(options, 'failed', formatSafeError(error), 100);
      throw error;
    } finally {
      this.runningDates.delete(targetDate);
    }
  }
}
