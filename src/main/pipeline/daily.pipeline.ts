import { resolveRuntimeSystemPrompt } from '../ai/runtime-prompts';
import { dailySystem, dailyWork } from '@shared/constants/prompt-library';
import { markLocalWorkdeskReport } from '@shared/work-report';
import {
  requireWorkspace,
  writeSummary,
  type FeishuWorkspaceService
} from '../feishu/workspace.service';
import { DEFAULT_APP_SETTINGS, DEFAULT_DAILY_PROMPT_TEMPLATE } from '@shared/constants/defaults';
import { DEFAULT_HABITS_CONFIG, formatDailyScoreContext, formatMoodContext, formatHabitsContext } from '@shared/habits';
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
import type { AiRouter } from '../ai';
import type { FeishuCollector, NotionCollector, WeComCollector } from '../collectors/external';
import type { CollectorRegistry } from '../collectors/registry';
import { isValidDailyPeriodKey, type VaultManager } from '../markdown';
import type { NotesRepository, SettingsRepository, SummaryRepository } from '../storage';
import { buildDailyContext } from './context-builder';
import { assertWorkdeskDestination, formatWorkdeskFacts, readRoadmapForModel, type WorkdeskPrivatePlanSnapshot } from '../workdesk/materials';

import { actualReportUsage, renderReportTemplate, personalMaterialFacts, resolveReportMaterials, type ReportMaterialDependencies } from './report-materials';

const collectorLabels: Record<CollectorId, string> = {
  git: 'Git 提交',
  ai_sessions: 'AI 编程会话',
  app_tracker: '应用专注时长',
  quick_notes: '随手记',
  wechat: '消息记录（手动导入及微信导出）',
  wecom: '企业微信摘要',
  feishu: '飞书日程与任务',
  notion: 'Notion 页面与待办',
  ics: '日历订阅',
  todo: '待办清单'
};

export interface DailyPipelineDeps extends ReportMaterialDependencies {
  collectorRegistry: CollectorRegistry;
  aiRouter: AiRouter;
  feishuWorkspace?: FeishuWorkspaceService;
  vaultManager: VaultManager;
  settingsRepo: SettingsRepository;
  notesRepo: NotesRepository;
  vaultGitSync?: Pick<import('../markdown').VaultGitSyncService, 'afterSummary'>;
  summaryRepo: SummaryRepository;
  workdeskPrivatePlanSnapshot?: WorkdeskPrivatePlanSnapshot;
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
    const workReport = options.reportMode === 'work_report';
    const explicit = options.workdeskConsent !== undefined;
    const localPath = mode !== 'feishu' ? this.deps.vaultManager.getVaultStatus().vaultPath : null;
    if (workReport && mode === 'feishu') {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '工作汇报版需独立本地文件，请切换至本地或混合模式。飞书主文档不会被修改。');
    }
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
      emit('collecting', workReport ? '正在核对已确认的工作素材...' : `正在采集 ${targetDate} 的工作轨迹...`, 15);
      // Confirmed report generation never collects a different set after the preview.
      const snapshots: CollectorResult[] = workReport || explicit ? [] : options.skipCollect
        ? this.deps.collectorRegistry.getSnapshots(targetDate)
        : await this.deps.collectorRegistry.runAll(targetDate, options.signal, options.collectorIds);
      options.signal?.throwIfAborted();
      const materials = await resolveReportMaterials(this.deps, options.workdeskConsent, {
        fromDate: targetDate, toDate: targetDate, audience: workReport ? 'work' : 'personal'
      });
      const outcomes = materials.preview;
      const legacy = !materials.governed;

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
      const [roadmap, goalsFile, existingDailyDoc] = await Promise.all([
        !legacy ? null
          : cloud ? cloud.context('plans', options.signal).then(file => file?.content ?? null)
            : readRoadmapForModel(() => this.deps.vaultManager.readRawFile('Plans/roadmap.md').then(file => file?.content ?? null), this.deps.workdeskPrivatePlanSnapshot),
        !legacy || cloud ? null : this.deps.vaultManager.readRawFile('Plans/goals.md').catch(() => null),
        !legacy
          ? null
          : cloud
            ? cloud.readDoc('daily', targetDate, options.signal).catch(() => null)
            : this.deps.vaultManager.readDocument('daily', targetDate).catch(() => null)
      ]);
      const personalReflection = !legacy
        ? null
        : existingDailyDoc && (!('exists' in existingDailyDoc) || existingDailyDoc.exists)
          ? [
              existingDailyDoc.userContent,
              'extraUserContent' in existingDailyDoc ? existingDailyDoc.extraUserContent : ''
            ]
              .filter(Boolean)
              .join('\n\n')
          : null;
      const quickNotes = !legacy ? [] : this.deps.notesRepo.listByDate(targetDate);
      const habits = !legacy ? undefined : this.deps.settingsRepo.getSection('habits.config', DEFAULT_HABITS_CONFIG);
      const scoreText = formatDailyScoreContext(habits?.scores, targetDate);
      const context = buildDailyContext({
        targetDate,
        snapshots: legacy ? snapshots.filter((s) => s.collectorId !== 'quick_notes') : [],
        quickNotes,
        roadmap,
        goals: !legacy ? null : goalsFile?.content,
        personalReflection
      });

      const assertWorkDestination = () => {
        if (!materials.governed) return;
        materials.assertAllowed();
        const current = this.deps.settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
        if ((current.storageMode ?? 'local') !== mode ||
            (mode !== 'feishu' && this.deps.vaultManager.getVaultStatus().vaultPath !== localPath))
          throw new AppError(ERROR_CODES.MARKDOWN_CONFLICT, '知识库已切换，请重新生成。');
        if (workReport || explicit) assertWorkdeskDestination(outcomes, workReport, current);
      };
      assertWorkDestination();
      const promptConfig = this.deps.aiRouter.getPrompts?.();
      const template = promptConfig?.dailyTemplate ?? DEFAULT_DAILY_PROMPT_TEMPLATE;
      const facts = personalMaterialFacts(outcomes);
      const userPrompt = workReport
        ? dailyWork(targetDate, formatWorkdeskFacts(outcomes))
        : renderReportTemplate(template, 'collected_context', legacy ? undefined : facts, {
        date: targetDate,
        weekday: context.weekday,
        collected_context: legacy ? context.collectedContext : facts,
        existing_roadmap: legacy ? context.existingRoadmap : '',
        user_notes: legacy ? context.userNotes : ''
      });



      emit('generating', '正在调用 AI 引擎生成每日总结...', 60);
      assertWorkDestination();
      const generated = await this.deps.aiRouter.generate({
        systemPrompt:
          workReport ? resolveRuntimeSystemPrompt(promptConfig, 'workDaily') : dailySystem(false),
        userPrompt: [
          userPrompt,
          context.personalReflection,
          habits && formatHabitsContext(habits.items, targetDate),
          scoreText,
          formatMoodContext(habits?.moods, targetDate)
        ]
          .filter(Boolean).join('\n\n'),
        signal: options.signal,
        ...(materials.governed && { beforeSend: assertWorkDestination }),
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

      const collectorStats: Record<string, { status: string; itemCount: number }> = {};
      for (const snap of snapshots) {
        collectorStats[snap.collectorId] = {
          status: snap.status,
          itemCount: snap.items.length
        };
      }

      const generatedAt = new Date().toISOString();
      const tokenUsage = actualReportUsage(generated.usage);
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
      if (workReport) {
        assertWorkDestination();
        emit('writing', '正在写入本地工作汇报版...', 85);
        const file = await this.deps.vaultManager.writeWorkReport('daily', targetDate, markLocalWorkdeskReport(generated.content), {
          expectedVaultPath: localPath ?? undefined, checkWriteScope: assertWorkDestination
        });
        emit('completed', `${targetDate} 工作汇报版已生成`, 100);
        return {
          targetDate, ...file, ...aiRouting, generatedAt, storageMode: mode,
          collectorStats, externalPushResults: [], tokenUsage,
        };
      }

      assertWorkDestination();
      emit('writing', '正在以双区保护模式写入日报...', 82);
      const writeRes = await writeSummary(
        mode,
        this.deps.vaultManager,
        this.deps.feishuWorkspace,
        'daily',
        targetDate,
        generated.content,
        options.signal,
        materials.governed ? {
          expectedVaultPath: localPath ?? undefined, checkWriteScope: assertWorkDestination, localOnly: explicit
        } : undefined
      );

      await this.deps.summaryRepo.upsert({
        kind: 'daily',
        periodKey: targetDate,
        filePath: writeRes.relativePath,
        ...aiRouting,
        tokenUsage,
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

      const shouldPushExternal = options.pushExternal !== false && !explicit;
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
            assertWorkDestination();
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
            assertWorkDestination();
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
            assertWorkDestination();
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
        : explicit ? undefined : await this.deps.vaultGitSync?.afterSummary('daily:' + targetDate);
      emit('completed', `${targetDate} 每日总结已生成`, 100);
      return {
        targetDate,
        ...writeRes.cloud,
        filePath: writeRes.filePath,
        relativePath: writeRes.relativePath,
        ...aiRouting,
        vaultSyncResult,
        collectorStats,
        tokenUsage,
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
