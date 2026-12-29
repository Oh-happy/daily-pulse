import { runtimeSystemPrompt } from '../ai/runtime-prompts';
import { markLocalWorkdeskReport } from '@shared/work-report';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { isDailyScore } from '@shared/habits';
import { isoWeek, validWeek, weekDates, weekStart } from '@shared/iso-week';
import { hasSubstantiveReflection } from '@shared/reflection-form';
import { scrubSensitiveText } from '@shared/web-safety';
import { AppError, ERROR_CODES, formatSafeError, type PipelineStage,
  type WeeklyPipelineRequest, type WeeklyPipelineResult } from '@shared/types';
import { tasks } from '../../renderer/lib/roadmap';
import type { MonthlyPipelineDeps } from './monthly.pipeline';
import { assertWorkdeskDestination, formatWorkdeskFacts, readRoadmapForModel } from '../workdesk/materials';

import { actualReportUsage, personalMaterialFacts, resolveReportMaterials, type ReportMaterialDependencies } from './report-materials';

type Dependencies = Pick<MonthlyPipelineDeps,
  'aiRouter' | 'vaultManager' | 'notesRepo' | 'appUsageRepo' | 'settingsRepo' | 'onProgress' | 'workdeskPrivatePlanSnapshot'> & ReportMaterialDependencies;

export class WeeklyPipeline {
  private running = new Set<string>();
  constructor(private deps: Dependencies) {}

  async run(request: WeeklyPipelineRequest): Promise<WeeklyPipelineResult> {
    const key = request?.targetWeek;
    if (!validWeek(key)) throw new AppError(ERROR_CODES.INVALID_PERIOD_KEY, '周次无效');
    if (request.reportMode !== undefined && !['personal_review', 'work_report'].includes(request.reportMode))
      throw new AppError(ERROR_CODES.INVALID_INPUT, '周报模式无效');
    const { aiRouter, vaultManager: vault, notesRepo, appUsageRepo, settingsRepo } = this.deps;
    const path = vault.getVaultStatus().vaultPath;
    const config = () => settingsRepo?.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
    const mode = config()?.storageMode ?? 'local';
    const cloud = () => config()?.storageMode === 'feishu';
    if (cloud() || !path || !vault.getVaultStatus().exists)
      throw new AppError(ERROR_CODES.VAULT_NOT_CONFIGURED, '周总结需连接本地或混合模式知识库');
    if (this.running.has(key)) throw new AppError(ERROR_CODES.JOB_ALREADY_RUNNING, '本周总结正在生成');
    this.running.add(key);
    const emit = (stage: PipelineStage, message: string, progress: number) => {
      try {
        this.deps.onProgress?.({ kind: 'weekly', periodKey: key, stage, message, progress,
          timestamp: new Date().toISOString() });
      } catch { /* A closed window must not interrupt generation. */ }
    };
    try {
      const work = request.reportMode === 'work_report';
      emit('collecting', work ? '正在核对已确认的工作素材' : '正在汇总本周记录', 15);
      const dates = weekDates(weekStart(key));
      const materials = await resolveReportMaterials(this.deps, request.workdeskConsent, {
        fromDate: dates[0], toDate: dates[6], audience: work ? 'work' : 'personal'
      });
      const workFacts = materials.preview;
      const legacy = !materials.governed;
      const daily = [];
      for (const date of legacy ? dates : []) {
        const doc = await vault.readDocument('daily', date);
        if (doc) daily.push({ date, summary: doc.aiContent.slice(0, 4000),
          reflection: hasSubstantiveReflection(doc.userContent, 'daily')
            ? scrubSensitiveText(doc.userContent.slice(0, 2000))
            : undefined });
      }
      const existingWeekly = !legacy ? null : await vault.readDocument('weekly', key).catch(() => null);
      const currentReflection =
        existingWeekly && hasSubstantiveReflection(existingWeekly.userContent, 'weekly')
          ? scrubSensitiveText(existingWeekly.userContent.trim().slice(0, 4000))
          : undefined;
      const filteredRoadmap = !legacy ? null : await readRoadmapForModel(
        () => vault.readRawFile('Plans/roadmap.md').then(file => file?.content ?? null),
        this.deps.workdeskPrivatePlanSnapshot);
      const due = tasks(filteredRoadmap ?? '').filter(t => t.dueDate && dates.includes(t.dueDate))
        .map(({ displayName, dueDate, done }) => ({ displayName, dueDate, done }));
      const notes = (!legacy ? [] : notesRepo.listByRange(dates[0], dates[6]))
        .map(({ noteDate, content }) => ({ noteDate, content: content.slice(0, 1000) }));
      const previous = !legacy ? null : await vault.readDocument('weekly', isoWeek(weekStart(key, -1)));
      const scores = !legacy ? {} : settingsRepo?.getSection('habits.config', DEFAULT_APP_SETTINGS['habits.config']).scores ?? {};
      const usage = !legacy ? null : appUsageRepo.report(key);
      const assertScope = () => {
        materials.assertAllowed();
        const current = config();
        if ((current?.storageMode ?? 'local') !== mode || path !== vault.getVaultStatus().vaultPath)
          throw new AppError(ERROR_CODES.MARKDOWN_CONFLICT, '知识库已切换，请重新生成');
        if (work || request.workdeskConsent !== undefined) assertWorkdeskDestination(workFacts, work, current);
      };
      // Count only facts already authorized for this run. A day with facts does not imply a daily report.
      const dailyEvidence = dates.map(date => ({
        date, selectedFacts: workFacts?.items.filter(item => item.date === date).length ?? 0
      }));
      const context = work ? { week: key, dates, facts: formatWorkdeskFacts(workFacts) }
        : !legacy ? { week: key, dates, dailyEvidence, approvedFacts: personalMaterialFacts(workFacts) } : {
        week: key, dates, daily, due, notes: notes.slice(0, 100),
        ...(currentReflection && { currentReflection }),
        ...(previous && { previousReview: [previous.aiContent, previous.userContent].join('\n').slice(0, 8000) }),
        scores: dates.filter(d => isDailyScore(d, scores[d])).map(d => [d, scores[d]]),
        focusSeconds: usage?.apps.slice(0, 20).map(a => [a.appName, a.totalDurationSec])
      };
      emit('generating', '正在生成周总结', 55);
      assertScope();
      const generated = await aiRouter.generate({
        systemPrompt: runtimeSystemPrompt(aiRouter, work ? 'workWeekly' : 'weeklyPersonal'),
        userPrompt: JSON.stringify(context),
        ...(materials.governed && { beforeSend: assertScope })
      });
      if (!generated.content.trim() || /DAILYPULSE:(AI|USER):/i.test(generated.content))
        throw new AppError(ERROR_CODES.AI_GENERATION_FAILED, '周总结为空或含保留标记');
      assertScope();
      emit('writing', '正在保存周总结', 90);
      const writeOptions = materials.governed ? {
        expectedVaultPath: path, checkWriteScope: assertScope, localOnly: !work && request.workdeskConsent !== undefined
      } : undefined;
      const file = work ? await vault.writeWorkReport('weekly', key, markLocalWorkdeskReport(generated.content), writeOptions)
        : await vault.writeAiZone('weekly', key, generated.content, undefined, writeOptions);
      emit('completed', '周总结已生成', 100);
      return { ...file, targetWeek: key, dailyCountIncluded: daily.length,
        generatedAt: new Date().toISOString(), providerUsed: generated.provider, modelUsed: generated.model, tokenUsage: actualReportUsage(generated.usage) };
    } catch (error) {
      emit('failed', formatSafeError(error), 100);
      throw error;
    } finally {
      this.running.delete(key);
    }
  }
}
