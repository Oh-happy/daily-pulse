import {
  requireWorkspace,
  writeSummary,
  type FeishuWorkspaceService
} from '../feishu/workspace.service';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { DEFAULT_HABITS_CONFIG, formatHabitsContext } from '@shared/habits';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  type CollectorResult,
  type DailyPipelineOptions,
  type DailyPipelineResult,
  type ExternalPushResult,
  type PipelineStage,
  type PipelineProgressEvent,
  type CollectorId
} from '@shared/types';
import { renderTemplate, type AiRouter } from '../ai';
import type { FeishuCollector, NotionCollector, WeComCollector } from '../collectors/external';
import type { CollectorRegistry } from '../collectors/registry';
import { isValidDailyPeriodKey, type VaultManager } from '../markdown';
import type { NotesRepository, SettingsRepository, SummaryRepository } from '../storage';
import { buildDailyContext } from './context-builder';

const collectorLabels: Record<CollectorId, string> = {
  git: 'Git 提交',
  ai_sessions: 'AI 编程会话',
  app_tracker: '应用专注时长',
  quick_notes: '随手记',
  wechat: '微信聊天记录',
  wecom: '企业微信摘要',
  feishu: '飞书日程与任务',
  notion: 'Notion 页面与待办',
  ics: '日历订阅',
  todo: '待办清单'
};

export interface DailyPipelineDeps {
  collectorRegistry: CollectorRegistry;
  aiRouter: AiRouter;
  feishuWorkspace?: FeishuWorkspaceService;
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

  async run(options: DailyPipelineOptions): Promise<DailyPipelineResult> {
    const targetDate = options.targetDate?.trim();
    if (!targetDate || !isValidDailyPeriodKey(targetDate)) {
      throw new AppError(
        ERROR_CODES.INVALID_PERIOD_KEY,
        `无效的日报日期（期望 YYYY-MM-DD）：${String(options.targetDate)}`
      );
    }

    const mode =
      this.deps.settingsRepo?.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config'])
        ?.storageMode ?? 'local';
    const cloud = mode === 'feishu' ? requireWorkspace(this.deps.feishuWorkspace) : undefined;
    if (cloud) {
      await cloud.requireReady();
    } else {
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
    }

    if (this.runningDates.has(targetDate)) {
      throw new AppError(
        ERROR_CODES.JOB_ALREADY_RUNNING,
        `日期 ${targetDate} 的日报正在生成中，请勿重复触发`
      );
    }
    this.runningDates.add(targetDate);

    let currentStage: PipelineStage = 'collecting';
    const emit = (
      stage: PipelineStage,
      message: string,
      progress: number,
      extra: Pick<PipelineProgressEvent, 'collectors' | 'detail' | 'ai' | 'failedStage'> = {}
    ) => {
      if (stage !== 'completed' && stage !== 'failed') currentStage = stage;
      const event: PipelineProgressEvent = {
        kind: 'daily',
        periodKey: targetDate,
        stage,
        message,
        progress,
        timestamp: new Date().toISOString(),
        ...extra
      };
      try {
        options.onProgress?.(event);
      } catch {
        // 单次调用的监听器不能阻断全局通知。
      }
      try {
        this.deps.onProgress?.(event);
      } catch {
        // 全局监听器不能影响任务结果。
      }
    };

    try {
      emit('collecting', `正在采集 ${targetDate} 的工作轨迹...`, 15);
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

      emit('building_context', '正在组装日报上下文与计划参考...', 40, {
        collectors: snapshots
          .filter((s) => s.status !== 'skipped')
          .map((s) => ({
            id: s.collectorId,
            label: collectorLabels[s.collectorId] ?? s.collectorId,
            status: s.status,
            itemCount: s.items.length
          }))
      });
      const [roadmapFile, goalsFile] = await Promise.all([
        cloud
          ? cloud.context('plans', options.signal)
          : this.deps.vaultManager.readRawFile('Plans/roadmap.md').catch(() => null),
        cloud ? null : this.deps.vaultManager.readRawFile('Plans/goals.md').catch(() => null)
      ]);
      const quickNotes = this.deps.notesRepo.listByDate(targetDate);
      const habits = this.deps.settingsRepo.getSection('habits.config', DEFAULT_HABITS_CONFIG).items;
      const habitsText = formatHabitsContext(habits, targetDate);
      const goalsWithHabits = [goalsFile?.content?.trim(), habitsText].filter(Boolean).join('\n\n') || null;
      const context = buildDailyContext({
        targetDate,
        snapshots: snapshots.filter((s) => s.collectorId !== 'quick_notes'),
        quickNotes,
        roadmap: roadmapFile?.content ?? null,
        goals: goalsWithHabits
      });

      const prompts = this.deps.aiRouter.getPrompts();
      const userPrompt = renderTemplate(prompts.dailyTemplate, {
        date: targetDate,
        weekday: context.weekday,
        collected_context: context.collectedContext,
        existing_roadmap: context.existingRoadmap,
        user_notes: context.userNotes
      });

      emit('generating', '正在调用 AI 引擎生成每日总结...', 60);
      const generated = await this.deps.aiRouter.generate({
        systemPrompt:
          '你是 DailyPulse 的个人每日复盘助手。只输出结构化中文 Markdown 正文，不重复日期 H1 标题，不输出任何 DAILYPULSE 注释标记。',
        userPrompt,
        signal: options.signal,
        onProgress: (ai) => {
          const messages = {
            primary: '正在调用主引擎',
            fallback: '主引擎失败，自动切换备用模型',
            done: 'AI 生成完成',
            failed: 'AI 生成失败'
          };
          emit('generating', messages[ai.phase], 60, { ai });
        }
      });
      options.signal?.throwIfAborted();

      emit('writing', '正在以双区保护模式写入日报...', 82);
      const writeRes = await writeSummary(
        mode,
        this.deps.vaultManager,
        this.deps.feishuWorkspace,
        'daily',
        targetDate,
        generated.content,
        options.signal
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
        ...(generated.primaryProfileName
          ? { primaryProfileName: generated.primaryProfileName }
          : {}),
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
          ...writeRes.cloud,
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
          emit('pushing', '正在同步日报摘要到外部工具...', 92);
        }

        if (wantFeishu && this.deps.feishuCollector) {
          try {
            const pushRes = await this.deps.feishuCollector.pushDigest(
              `${targetDate} 每日总结`,
              generated.content,
              feishuConfig,
              options.signal,
              ...(writeRes.cloud.feishuDoc
                ? [
                    {
                      docUrl: writeRes.cloud.feishuDoc.documentUrl,
                      docTitle: targetDate + ' 每日总结'
                    }
                  ]
                : [])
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

      const vaultSyncResult = cloud
        ? undefined
        : await this.deps.vaultGitSync?.afterSummary('daily:' + targetDate);
      emit('completed', `${targetDate} 每日总结已生成`, 100);
      return {
        targetDate,
        ...writeRes.cloud,
        filePath: writeRes.filePath,
        relativePath: writeRes.relativePath,
        ...aiRouting,
        vaultSyncResult,
        collectorStats,
        externalPushResults,
        generatedAt
      };
    } catch (error) {
      const detail = formatSafeError(error);
      emit('failed', detail, 100, { failedStage: currentStage, detail });
      throw error;
    } finally {
      this.runningDates.delete(targetDate);
    }
  }
}
