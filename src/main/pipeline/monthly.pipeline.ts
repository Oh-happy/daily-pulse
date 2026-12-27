import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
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
import { renderTemplate, type AiRouter } from '../ai';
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

const CATEGORY_LABELS: Record<GrowthMilestone['category'], string> = {
  skill: '技能跃迁',
  delivery: '关键交付',
  breakthrough: '难题突破',
  habit: '习惯沉淀',
  leadership: '影响协同'
};

export interface MonthlyPipelineDeps {
  aiRouter: AiRouter;
  vaultManager: VaultManager;
  appUsageRepo: AppUsageRepository;
  notesRepo: NotesRepository;
  growthRepo: GrowthRepository;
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
      emit('collecting', `正在读取 ${targetMonth} 全部日报与精力分布数据...`, 20);
      const allDailyFiles = await this.deps.vaultManager.listDocuments('daily');
      const monthDailyFiles = allDailyFiles
        .filter((item) => item.periodKey.startsWith(`${targetMonth}-`))
        .sort((a, b) => a.periodKey.localeCompare(b.periodKey));

      const dailyEntries: DailyEntryForMonthly[] = [];
      for (const item of monthDailyFiles) {
        try {
          const doc = await this.deps.vaultManager.readDocument('daily', item.periodKey);
          if (!doc) continue;
          dailyEntries.push({
            date: item.periodKey,
            aiSummary: doc.aiContent,
            userReflection: doc.userContent
          });
        } catch {
          // Skip a single malformed daily document without aborting the monthly review.
        }
      }

      const prevMonth = getPreviousMonth(targetMonth);
      let prevMonthSummary: string | null = null;
      try {
        const prevDoc = await this.deps.vaultManager.readDocument('monthly', prevMonth);
        if (prevDoc) {
          prevMonthSummary = [prevDoc.aiContent, prevDoc.userContent]
            .filter((part) => part.trim().length > 0)
            .join('\n\n');
        }
      } catch {
        prevMonthSummary = null;
      }

      const monthlyAppStats = this.deps.appUsageRepo.getMonthlyStats(targetMonth);
      const prevAppStatsRaw = this.deps.appUsageRepo.getMonthlyStats(prevMonth);
      const previousMonthAppStats = prevAppStatsRaw.totalActiveSec > 0 ? prevAppStatsRaw : null;

      const { startDate, endDate } = getMonthDateBounds(targetMonth);
      const monthNotes = this.deps.notesRepo.listByRange(startDate, endDate);

      const [roadmapFile, goalsFile, milestonesFile] = await Promise.all([
        this.deps.vaultManager.readRawFile('Plans/roadmap.md').catch(() => null),
        this.deps.vaultManager.readRawFile('Plans/goals.md').catch(() => null),
        this.deps.vaultManager.readRawFile('Growth/milestones.md').catch(() => null)
      ]);
      const existingMilestones = this.deps.growthRepo.listAll();

      emit('building_context', '正在聚合整月反思、上月对比与成长档案...', 45, {
        detail: `已读取 ${dailyEntries.length} 天日报 · 已有 ${existingMilestones.length} 条里程碑`
      });
      const context = buildMonthlyContext({
        targetMonth,
        dailyEntries,
        previousMonthSummary: prevMonthSummary,
        monthlyAppStats,
        previousMonthAppStats,
        roadmap: roadmapFile?.content ?? null,
        goals: goalsFile?.content ?? null,
        existingMilestones,
        existingMilestonesMarkdown: milestonesFile?.content ?? null,
        quickNotesCount: monthNotes.length
      });

      const prompts = this.deps.aiRouter.getPrompts();
      const userPrompt = renderTemplate(prompts.monthlyTemplate, {
        month: targetMonth,
        daily_summaries: context.dailySummaries,
        user_reflections: context.userReflections,
        previous_month_summary: context.previousMonthSummary,
        monthly_app_stats: context.monthlyAppStats,
        roadmap: context.roadmap,
        existing_milestones: context.existingMilestones
      });

      emit('generating', '正在调用 AI 生成月度成长大总结与里程碑候选...', 65);
      const generated = await this.deps.aiRouter.generate({
        systemPrompt:
          '你是 DailyPulse 的个人成长教练。请输出结构化中文 Markdown 月度成长大总结，并在末尾按要求包裹候选里程碑 JSON 数组。不重复月份 H1 标题，不输出 AI/USER 双区标记。',
        userPrompt,
        signal: options.signal,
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

      emit('writing', '正在写入月度成长总结并沉淀候选里程碑...', 85);
      const writeRes = await this.deps.vaultManager.writeAiZone(
        'monthly',
        targetMonth,
        extracted.cleanMarkdown
      );

      // Replace only pending milestones; never alter accepted/dismissed rows.
      const savedCandidates = await this.deps.growthRepo.replacePendingForPeriod(
        targetMonth,
        extracted.milestones
      );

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
        kind: 'monthly',
        periodKey: targetMonth,
        filePath: writeRes.relativePath,
        ...aiRouting,
        tokenUsage: generated.usage ?? null,
        sourceStats: {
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
      if (this.deps.settingsRepo && this.deps.wecomCollector) {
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

      const vaultSyncResult = await this.deps.vaultGitSync?.afterSummary('monthly:' + targetMonth);
      emit('completed', `${targetMonth} 月度成长大总结已生成`, 100);
      return {
        targetMonth,
        filePath: writeRes.filePath,
        relativePath: writeRes.relativePath,
        dailyCountIncluded: dailyEntries.length,
        hasPreviousMonthComparison: Boolean(prevMonthSummary?.trim()),
        candidateMilestonesCount: savedCandidates.length,
        ...aiRouting,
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

  async adoptMilestone(id: string): Promise<GrowthMilestone> {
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
      const adoptedDate = formatLocalDate();
      const entry = formatMilestoneMarkdownBlock(milestone, adoptedDate);
      const separator = baseContent.endsWith('\n\n')
        ? ''
        : baseContent.endsWith('\n')
          ? '\n'
          : '\n\n';
      await this.deps.vaultManager.writeRawFile(
        'Growth/milestones.md',
        `${baseContent}${separator}${entry}`,
        existing?.sha256
      );
    }

    const updated = await this.deps.growthRepo.updateStatus(milestone.id, 'accepted');
    if (!updated) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `未找到成长里程碑：${normalizedId}`);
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
