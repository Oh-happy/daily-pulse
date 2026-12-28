import { monthlyPersonalSystemGuard, resolveRuntimeSystemPrompt } from '../ai/runtime-prompts';
import { monthlySystem, monthlyWork } from '@shared/constants/prompt-library';
import { markLocalWorkdeskReport } from '@shared/work-report';
import {
  requireWorkspace,
  writeSummary,
  type FeishuWorkspaceService
} from '../feishu/workspace.service';
import { DEFAULT_APP_SETTINGS, DEFAULT_MONTHLY_PROMPT_TEMPLATE } from '@shared/constants/defaults';
import { DEFAULT_HABITS_CONFIG, formatMonthlyScoresContext } from '@shared/habits';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  type ExternalPushResult,
  type GrowthMilestone,
  type MonthlyPipelineOptions,
  type MonthlyPipelineResult,
  type PipelineStage,
  type PipelineProgressEvent
} from '@shared/types';
import type { AiRouter } from '../ai';
import type { WeComCollector } from '../collectors/external';
import { buildMilestonesTemplate, isValidMonthlyPeriodKey, type VaultManager } from '../markdown';
import type {
  AppUsageRepository,
  GrowthRepository,
  NotesRepository,
  SettingsRepository,
  SummaryRepository
} from '../storage';
import {
  buildMonthlyContext,
  extractMilestonesFromOutput,
  getPreviousMonth,
  type DailyEntryForMonthly
} from './context-builder';
import { assertWorkdeskDestination, formatWorkdeskFacts, readRoadmapForModel, type WorkdeskPrivatePlanSnapshot } from '../workdesk/materials';

import { actualReportUsage, renderReportTemplate, personalMaterialFacts, resolveReportMaterials, type ReportMaterialDependencies } from './report-materials';

const CATEGORY_LABELS: Record<GrowthMilestone['category'], string> = {
  skill: '技能跃迁',
  delivery: '关键交付',
  breakthrough: '难题突破',
  habit: '习惯沉淀',
  leadership: '影响协同'
};

export interface MonthlyPipelineDeps extends ReportMaterialDependencies {
  aiRouter: AiRouter;
  feishuWorkspace?: FeishuWorkspaceService;
  vaultManager: VaultManager;
  appUsageRepo: AppUsageRepository;
  notesRepo: NotesRepository;
  growthRepo: GrowthRepository;
  workdeskPrivatePlanSnapshot?: WorkdeskPrivatePlanSnapshot;
  vaultGitSync?: Pick<import('../markdown').VaultGitSyncService, 'afterSummary'>;
  summaryRepo: SummaryRepository;
  settingsRepo?: SettingsRepository;
  wecomCollector?: WeComCollector;
  onProgress?: (event: PipelineProgressEvent) => void;
}

function getMonthDateBounds(targetMonth: string): { startDate: string; endDate: string } {
  const [yearStr, monthStr] = targetMonth.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    startDate: `${targetMonth}-01`,
    endDate: `${targetMonth}-${String(lastDay).padStart(2, '0')}`
  };
}

function formatMilestoneMarkdownBlock(milestone: GrowthMilestone, adoptedDate: string): string {
  const label = CATEGORY_LABELS[milestone.category] ?? milestone.category;
  const lines = [
    `<!-- milestone-id:${milestone.id} -->`,
    `### ${milestone.title}`,
    `- **月份**：${milestone.periodKey}　**类别**：${label}　**采纳日期**：${adoptedDate}`,
    `- **成长价值**：${milestone.description}`
  ];
  if (milestone.evidence.trim()) {
    lines.push(`- **证据来源**：${milestone.evidence.trim()}`);
  }
  lines.push('');
  return lines.join('\n');
}

function formatLocalDate(date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export class MonthlyPipeline {
  private readonly deps: MonthlyPipelineDeps;
  private readonly runningMonths = new Set<string>();

  constructor(deps: MonthlyPipelineDeps) {
    this.deps = deps;
  }

  async run(options: MonthlyPipelineOptions): Promise<MonthlyPipelineResult> {
    const targetMonth = options.targetMonth?.trim();
    if (!targetMonth || !isValidMonthlyPeriodKey(targetMonth)) {
      throw new AppError(
        ERROR_CODES.INVALID_PERIOD_KEY,
        `无效的月报月份（期望 YYYY-MM）：${String(options.targetMonth)}`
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

    if (this.runningMonths.has(targetMonth)) {
      throw new AppError(
        ERROR_CODES.JOB_ALREADY_RUNNING,
        `月份 ${targetMonth} 的月报正在生成中，请勿重复触发`
      );
    }
    this.runningMonths.add(targetMonth);

    let currentStage: PipelineStage = 'collecting';
    const emit = (
      stage: PipelineStage,
      message: string,
      progress: number,
      extra: Pick<PipelineProgressEvent, 'collectors' | 'detail' | 'ai' | 'failedStage'> = {}
    ) => {
      if (stage !== 'completed' && stage !== 'failed') currentStage = stage;
      const event: PipelineProgressEvent = {
        kind: 'monthly',
        periodKey: targetMonth,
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
      emit('collecting', workReport ? '正在核对已确认的工作素材...' : '正在读取本期允许使用的复盘资料...', 20);
      const { startDate, endDate } = getMonthDateBounds(targetMonth);
      const materials = await resolveReportMaterials(this.deps, options.workdeskConsent, {
        fromDate: startDate, toDate: endDate, audience: workReport ? 'work' : 'personal'
      });
      const workFacts = materials.preview;
      const legacy = !materials.governed;
      // The personal AI zone is not a work source: it may paraphrase the user's private reflection.
      const allDailyFiles = !legacy ? [] : cloud
        ? cloud.listDailyByMonth(targetMonth)
        : await this.deps.vaultManager.listDocuments('daily');
      const monthDailyFiles = allDailyFiles
        .filter((item) => item.periodKey.startsWith(`${targetMonth}-`))
        .sort((a, b) => a.periodKey.localeCompare(b.periodKey));

      const dailyEntries: DailyEntryForMonthly[] = [];
      for (const item of monthDailyFiles) {
        try {
          const doc = cloud
            ? await cloud.readDoc('daily', item.periodKey, options.signal)
            : await this.deps.vaultManager.readDocument('daily', item.periodKey);
          if (!doc || ('exists' in doc && !doc.exists)) continue;
          dailyEntries.push({
            date: item.periodKey,
            aiSummary: doc.aiContent,
            userReflection: [doc.userContent, 'extraUserContent' in doc ? doc.extraUserContent : '']
              .filter(Boolean)
              .join('\n\n')
          });
        } catch {
          options.signal?.throwIfAborted();
          // Skip a single malformed daily document without aborting the monthly review.
        }
      }

      const prevMonth = getPreviousMonth(targetMonth);
      let prevMonthSummary: string | null = null;
      try {
        const prevDoc = !legacy ? null : cloud
          ? await cloud.readDoc('monthly', prevMonth, options.signal)
          : await this.deps.vaultManager.readDocument('monthly', prevMonth);
        if (prevDoc) {
          prevMonthSummary = [
            prevDoc.aiContent,
            prevDoc.userContent,
            ('extraUserContent' in prevDoc && prevDoc.extraUserContent) || ''
          ]
            .filter((part) => part.trim().length > 0)
            .join('\n\n');
        }
      } catch {
        options.signal?.throwIfAborted();
        prevMonthSummary = null;
      }

      const monthlyAppStats = !legacy ? { periodKey: targetMonth, totalActiveSec: 0, apps: [] }
        : this.deps.appUsageRepo.getMonthlyStats(targetMonth);
      const prevAppStatsRaw = !legacy ? null : this.deps.appUsageRepo.getMonthlyStats(prevMonth);
      const previousMonthAppStats = prevAppStatsRaw && prevAppStatsRaw.totalActiveSec > 0 ? prevAppStatsRaw : null;

      const monthNotes = !legacy ? [] : this.deps.notesRepo.listByRange(startDate, endDate);

      const [roadmap, goalsFile, milestonesFile, readingFile, existingMonthlyDoc] = await Promise.all([
        !legacy ? null : cloud
          ? cloud.context('plans', options.signal).then(file => file?.content ?? null)
          : readRoadmapForModel(() => this.deps.vaultManager.readRawFile('Plans/roadmap.md').then(file => file?.content ?? null), this.deps.workdeskPrivatePlanSnapshot),
        !legacy || cloud ? null : this.deps.vaultManager.readRawFile('Plans/goals.md').catch(() => null),
        !legacy ? null : cloud
          ? cloud.context('milestones', options.signal)
          : this.deps.vaultManager.readRawFile('Growth/milestones.md').catch(() => null),
        !legacy ? null : this.deps.vaultManager.readRawFile('Growth/reading.md').catch(() => null),
        !legacy
          ? null
          : cloud
            ? cloud.readDoc('monthly', targetMonth, options.signal).catch(() => null)
            : this.deps.vaultManager.readDocument('monthly', targetMonth).catch(() => null)
      ]);
      const currentMonthReflection = !legacy
        ? null
        : existingMonthlyDoc && (!('exists' in existingMonthlyDoc) || existingMonthlyDoc.exists)
          ? [
              existingMonthlyDoc.userContent,
              'extraUserContent' in existingMonthlyDoc ? existingMonthlyDoc.extraUserContent : ''
            ]
              .filter(Boolean)
              .join('\n\n')
          : null;
      const existingMilestones = !legacy ? [] : this.deps.growthRepo.listAll();

      emit('building_context', '正在聚合整月反思、上月对比与成长档案...', 45, {
        detail: `已读取 ${dailyEntries.length} 天日报 · 已有 ${existingMilestones.length} 条里程碑`
      });
      const context = buildMonthlyContext({
        targetMonth,
        dailyEntries,
        currentMonthReflection,
        previousMonthSummary: prevMonthSummary,
        monthlyAppStats,
        previousMonthAppStats,
        roadmap,
        readingMarkdown: !legacy ? undefined : readingFile?.content,
        goals: goalsFile?.content ?? null,
        existingMilestones: cloud ? [] : existingMilestones,
        existingMilestonesMarkdown: cloud
          ? [
              milestonesFile?.content,
              ...existingMilestones
                .filter((m) => m.status === 'accepted')
                .map((m) => `- [${m.periodKey}][${m.category}] ${m.title}：${m.description}`)
            ]
              .filter(Boolean)
              .join('\n')
          : (milestonesFile?.content ?? null),
        quickNotesCount: monthNotes.length
      });

      const assertWorkDestination = () => {
        if (!materials.governed) return;
        materials.assertAllowed();
        const current = this.deps.settingsRepo?.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
        if ((current?.storageMode ?? 'local') !== mode ||
            (mode !== 'feishu' && this.deps.vaultManager.getVaultStatus().vaultPath !== localPath))
          throw new AppError(ERROR_CODES.MARKDOWN_CONFLICT, '知识库已切换，请重新生成。');
        if (workReport || explicit) assertWorkdeskDestination(workFacts, workReport, current);
      };
      assertWorkDestination();
      const promptConfig = this.deps.aiRouter.getPrompts?.();
      const template = promptConfig?.monthlyTemplate ?? DEFAULT_MONTHLY_PROMPT_TEMPLATE;
      const facts = personalMaterialFacts(workFacts);
      const userPrompt = workReport
        ? monthlyWork(targetMonth, formatWorkdeskFacts(workFacts))
        : renderReportTemplate(template, 'daily_summaries', legacy ? undefined : facts, {
        month: targetMonth,
        daily_summaries: legacy ? context.dailySummaries : facts,
        user_reflections: legacy ? context.userReflections : '',
        previous_month_summary: legacy ? context.previousMonthSummary : '',
        monthly_app_stats: legacy ? context.monthlyAppStats : '',
        roadmap: legacy ? context.roadmap : '',
        existing_milestones: legacy ? context.existingMilestones : ''
      });

      const scores = !legacy ? undefined :
        this.deps.settingsRepo?.getSection('habits.config', DEFAULT_HABITS_CONFIG)?.scores;
      const monthlyScoresText = formatMonthlyScoresContext(scores, targetMonth);

      const enrichedUserPrompt = [userPrompt, monthlyScoresText].filter(Boolean).join('\n\n');

      emit('generating', '正在调用 AI 生成月度成长大总结与里程碑候选...', 65);
      assertWorkDestination();
      const generated = await this.deps.aiRouter.generate({
        systemPrompt:
          workReport ? resolveRuntimeSystemPrompt(promptConfig, 'workMonthly') : monthlyPersonalSystemGuard(monthlySystem(false), promptConfig, DEFAULT_MONTHLY_PROMPT_TEMPLATE),
        userPrompt: enrichedUserPrompt,
        signal: options.signal,
        ...(materials.governed && { beforeSend: assertWorkDestination }),
        onProgress: (ai) => {
          const messages = {
            primary: '正在调用主引擎',
            fallback: '主引擎失败，自动切换备用模型',
            done: 'AI 生成完成',
            failed: 'AI 生成失败'
          };
          emit('generating', messages[ai.phase], 65, { ai });
        }
      });
      options.signal?.throwIfAborted();

      const extracted = extractMilestonesFromOutput(generated.content);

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
        const file = await this.deps.vaultManager.writeWorkReport('monthly', targetMonth, markLocalWorkdeskReport(extracted.cleanMarkdown), {
          expectedVaultPath: localPath ?? undefined, checkWriteScope: assertWorkDestination
        });
        emit('completed', `${targetMonth} 工作汇报版已生成`, 100);
        return {
          targetMonth, ...file, ...aiRouting, generatedAt, storageMode: mode,
          dailyCountIncluded: dailyEntries.length,
          hasPreviousMonthComparison: Boolean(prevMonthSummary?.trim()),
          candidateMilestonesCount: 0, tokenUsage,
        };
      }

      assertWorkDestination();
      emit('writing', '正在写入月度成长总结并沉淀候选里程碑...', 85);
      const writeRes = await writeSummary(
        mode,
        this.deps.vaultManager,
        this.deps.feishuWorkspace,
        'monthly',
        targetMonth,
        extracted.cleanMarkdown,
        options.signal,
        materials.governed ? {
          expectedVaultPath: localPath ?? undefined, checkWriteScope: assertWorkDestination, localOnly: explicit
        } : undefined
      );

      // Replace only pending milestones; never alter accepted/dismissed rows.
      // Private generation stays in the local report. The generic growth list is
      // also exposed by the mobile bridge, so never persist these derived rows there.
      const savedCandidates = explicit ? [] : await this.deps.growthRepo.replacePendingForPeriod(
        targetMonth, extracted.milestones
      );

      await this.deps.summaryRepo.upsert({
        kind: 'monthly',
        periodKey: targetMonth,
        filePath: writeRes.relativePath,
        ...aiRouting,
        tokenUsage,
        sourceStats: {
          ...writeRes.cloud,
          aiRouting,
          dailyCountIncluded: dailyEntries.length,
          hasPreviousMonthComparison: Boolean(prevMonthSummary?.trim()),
          candidateMilestonesCount: savedCandidates.length,
          totalActiveSec: monthlyAppStats.totalActiveSec,
          quickNotesCount: monthNotes.length,
          milestoneParseWarning: extracted.parseWarning
        },
        generatedAt
      });

      const externalPushResults: ExternalPushResult[] = [];
      if (!explicit && this.deps.settingsRepo && this.deps.wecomCollector) {
        const collectorsConfig = this.deps.settingsRepo.getSection(
          'collectors.config',
          DEFAULT_APP_SETTINGS['collectors.config']
        );
        const wecomConfig = collectorsConfig.wecom;
        if (
          wecomConfig?.enabled &&
          wecomConfig?.webhookPushEnabled &&
          wecomConfig?.pushMonthlyDigest
        ) {
          emit('pushing', '正在推送月度摘要至企业微信群机器人...', 92);
          try {
            assertWorkDestination();
            const pushRes = await this.deps.wecomCollector.pushDigest(
              `${targetMonth} 月度成长大总结`,
              extracted.cleanMarkdown,
              wecomConfig,
              options.signal
            );
            externalPushResults.push(pushRes);
          } catch (error) {
            externalPushResults.push({
              target: 'wecom',
              ok: false,
              message: `企业微信月报推送失败：${formatSafeError(error)}`
            });
          }
        }
      }

      const vaultSyncResult = cloud
        ? undefined
        : explicit ? undefined : await this.deps.vaultGitSync?.afterSummary('monthly:' + targetMonth);
      emit('completed', `${targetMonth} 月度成长大总结已生成`, 100);
      return {
        targetMonth,
        ...writeRes.cloud,
        filePath: writeRes.filePath,
        relativePath: writeRes.relativePath,
        dailyCountIncluded: dailyEntries.length,
        hasPreviousMonthComparison: Boolean(prevMonthSummary?.trim()),
        candidateMilestonesCount: savedCandidates.length,
        ...aiRouting,
        tokenUsage,
        ...(externalPushResults.length > 0 ? { externalPushResults } : {}),
        vaultSyncResult,
        generatedAt
      };
    } catch (error) {
      const detail = formatSafeError(error);
      emit('failed', detail, 100, { failedStage: currentStage, detail });
      throw error;
    } finally {
      this.runningMonths.delete(targetMonth);
    }
  }

  async adoptMilestone(id: string): Promise<GrowthMilestone & { feishuSyncWarning?: string }> {
    const normalizedId = id.trim();
    if (!normalizedId) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '里程碑 ID 不能为空');
    }

    const milestone = this.deps.growthRepo.getById(normalizedId);
    if (!milestone) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到成长里程碑：${normalizedId}`);
    }

    if (milestone.status === 'accepted') {
      return milestone;
    }

    const mode =
      this.deps.settingsRepo?.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config'])
        ?.storageMode ?? 'local';
    const cloud = mode === 'feishu' ? requireWorkspace(this.deps.feishuWorkspace) : undefined;
    const adoptedDate = formatLocalDate();
    if (cloud) {
      await cloud.upsertMilestone(milestone, adoptedDate);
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

      const marker = `<!-- milestone-id:${milestone.id} -->`;
      const existing = await this.deps.vaultManager.readRawFile('Growth/milestones.md');
      const baseContent = existing?.content ?? buildMilestonesTemplate();

      // Write file first so DB only transitions to accepted once the archive is durably updated.
      if (!baseContent.includes(marker)) {
        const entry = formatMilestoneMarkdownBlock(milestone, adoptedDate);
        const separator = baseContent.endsWith('\n\n')
          ? ''
          : baseContent.endsWith('\n')
            ? '\n'
            : '\n\n';
        await this.deps.vaultManager.writeRawFile(
          'Growth/milestones.md',
          `${baseContent}${separator}${entry}`,
          existing?.sha256,
          { exclusiveCreate: !existing }
        );
      }
    }

    const updated = await this.deps.growthRepo.updateStatus(milestone.id, 'accepted');
    if (!updated) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到成长里程碑：${normalizedId}`);
    }
    if (mode === 'hybrid') {
      try {
        await requireWorkspace(this.deps.feishuWorkspace).upsertMilestone(milestone, adoptedDate);
      } catch (error) {
        const feishuSyncWarning = formatSafeError(error);
        console.warn('里程碑飞书同步失败', feishuSyncWarning);
        return { ...updated, feishuSyncWarning };
      }
    }
    return updated;
  }

  async dismissMilestone(id: string): Promise<GrowthMilestone> {
    const normalizedId = id.trim();
    if (!normalizedId) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '里程碑 ID 不能为空');
    }
    const existing = this.deps.growthRepo.getById(normalizedId);
    if (!existing) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到成长里程碑：${normalizedId}`);
    }
    if (existing.status === 'accepted') {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '已采纳并归档的成长里程碑不能被标记为忽略');
    }
    const updated = await this.deps.growthRepo.updateStatus(normalizedId, 'dismissed');
    if (!updated) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到成长里程碑：${normalizedId}`);
    }
    return updated;
  }
}
