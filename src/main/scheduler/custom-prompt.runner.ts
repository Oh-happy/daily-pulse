import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { markPersonalLocalReview } from '@shared/work-report';
import { stripGoalPlanMetadata } from '@shared/goal-plan-privacy';
import { runtimeSystemPrompt } from '../ai/runtime-prompts';
import { AppError, ERROR_CODES, sanitizeSensitiveText, type ScheduledJob } from '@shared/types';
import { scrubSensitiveText } from '@shared/web-safety';
import type { AiRouter } from '../ai';
import type { CollectorRegistry } from '../collectors/registry';
import type { VaultManager } from '../markdown';
import type { NotesRepository, SettingsRepository } from '../storage';
import { readRoadmapForModel, type WorkdeskPrivatePlanSnapshot } from '../workdesk/materials';

import { actualReportUsage, personalMaterialFacts, resolveReportMaterials, type ReportMaterialDependencies } from '../pipeline/report-materials';

export type CustomPromptOutputTarget = 'quick_note' | 'vault_custom';

export interface CustomPromptPayload {
  customPrompt: string;
  outputTarget: CustomPromptOutputTarget;
}

export function parseCustomPromptPayload(payload: Record<string, unknown> | undefined): CustomPromptPayload | null {
  if (!payload || typeof payload.customPrompt !== 'string') return null;
  const customPrompt = payload.customPrompt.trim();
  if (!customPrompt) return null;
  const outputTarget: CustomPromptOutputTarget =
    payload.outputTarget === 'vault_custom' ? 'vault_custom' : 'quick_note';
  return {
    customPrompt: customPrompt.slice(0, 4000),
    outputTarget
  };
}

function safeFileSlug(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || 'custom-task';
}

export interface CustomPromptRunnerDeps extends ReportMaterialDependencies {
  aiRouter: Pick<AiRouter, 'generate'> & Partial<Pick<AiRouter, 'getPrompts'>>;
  notesRepo: Pick<NotesRepository, 'listByDate' | 'create'>;
  settingsRepo?: Pick<SettingsRepository, 'getSection'>;
  collectorRegistry: Pick<CollectorRegistry, 'getSnapshots'>;
  vaultManager: Pick<VaultManager, 'getVaultStatus' | 'readRawFile' | 'writeRawFile'>;
  workdeskPrivatePlanSnapshot?: WorkdeskPrivatePlanSnapshot;
  onNotesChanged?: (event: { action: 'created'; noteDate: string; noteId: string; timestamp: string }) => void;
}

export async function runCustomPromptJob(
  deps: CustomPromptRunnerDeps,
  options: { job: ScheduledJob; periodKey: string; signal: AbortSignal }
): Promise<{ summaryText: string; detail: Record<string, unknown> }> {
  const parsed = parseCustomPromptPayload(options.job.payload);
  if (!parsed) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '自定义 AI 任务缺少提示词内容');
  }

  const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(options.periodKey)
    ? options.periodKey
    : new Date().toISOString().slice(0, 10);

  const vaultStatus = deps.vaultManager.getVaultStatus();
  const report = await resolveReportMaterials(deps, undefined, {
    audience: 'personal', fromDate: targetDate, toDate: targetDate
  });
  const hasProtectedFacts = report.governed && Boolean(report.preview?.items.length);
  const assertScope = () => {
    report.assertAllowed();
    const current = deps.vaultManager.getVaultStatus();
    if (report.governed && current.vaultPath !== vaultStatus.vaultPath) {
      throw new AppError(ERROR_CODES.MARKDOWN_CONFLICT, '知识库已切换，请重新运行定时任务。');
    }
    if (!hasProtectedFacts) return;
    const config = deps.settingsRepo?.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
    if (parsed.outputTarget !== 'vault_custom' || !current.exists || !current.vaultPath || !config ||
        (config.storageMode ?? 'local') !== 'local' || config.gitSync?.enabled) {
      throw new AppError(ERROR_CODES.WORKDESK_PRIVATE_VAULT,
        '此定时任务包含受保护素材。请改为输出至非同步的本地知识库 Custom 目录，不能自动写入可共享随手记或同步文件。');
    }
  };
  const notes = report.governed ? [] : deps.notesRepo.listByDate(targetDate);
  const snapshots = report.governed ? [] : deps.collectorRegistry.getSnapshots(targetDate);
  const [roadmap, goals] = !report.governed && vaultStatus.exists
    ? await Promise.all([
        readRoadmapForModel(() => deps.vaultManager.readRawFile('Plans/roadmap.md').then(file => file?.content ?? null), deps.workdeskPrivatePlanSnapshot),
        deps.vaultManager.readRawFile('Plans/goals.md').catch(() => null)
      ])
    : [null, null];

  const contextSections: string[] = [
    `日期：${targetDate}`,
    `任务名称：${scrubSensitiveText(options.job.name)}`
  ];
  if (notes.length > 0) {
    contextSections.push(
      '### 今日随手记\n' +
        notes
          .slice(0, 30)
          .map((n) => `- [${n.category}] ${scrubSensitiveText(n.content).slice(0, 400)}`)
          .join('\n')
    );
  }
  if (snapshots.length > 0) {
    contextSections.push(
      '### 今日采集摘要\n' +
        snapshots
          .filter((s) => s.items.length > 0)
          .map(
            (s) =>
              `- ${s.collectorId}（${s.items.length} 条）：` +
              s.items
                .slice(0, 8)
                .map((item) => scrubSensitiveText(item.title).slice(0, 120))
                .join('；')
          )
          .join('\n')
    );
  }
  if (goals?.content?.trim()) {
    contextSections.push('### 长期目标\n' + scrubSensitiveText(stripGoalPlanMetadata(goals.content)).slice(0, 2500));
  }
  const visibleRoadmap = roadmap;
  if (visibleRoadmap?.trim()) {
    contextSections.push('### 待办与路线图\n' + scrubSensitiveText(visibleRoadmap).slice(0, 2500));
  }

  if (report.governed) contextSections.push(personalMaterialFacts(report.preview));
  assertScope();
  const aiResult = await deps.aiRouter.generate({
    systemPrompt:
      runtimeSystemPrompt(deps.aiRouter, 'scheduledSystem'),
    userPrompt:
      `【用户自定义任务指令】\n${scrubSensitiveText(parsed.customPrompt)}\n\n` +
      `【工作上下文】\n${contextSections.join('\n\n').slice(0, 16000)}`,
    signal: options.signal,
    ...(report.governed && { beforeSend: assertScope })
  });

  const cleanContent = sanitizeSensitiveText(aiResult.content.trim());
  if (!cleanContent) {
    throw new AppError(ERROR_CODES.AI_GENERATION_FAILED, '自定义 AI 任务未返回有效内容');
  }

  assertScope();
  let savedTo = 'quick_note';
  let relativePath: string | undefined;

  if (parsed.outputTarget === 'vault_custom' && vaultStatus.exists) {
    relativePath = `Custom/${safeFileSlug(options.job.name)}-${targetDate}.md`;
    const markdown = `# ${options.job.name}（${targetDate}）\n\n${cleanContent}\n`;
    if (report.governed) {
      await deps.vaultManager.writeRawFile(relativePath, hasProtectedFacts ? markPersonalLocalReview(markdown) : markdown, undefined, {
        expectedVaultPath: vaultStatus.vaultPath ?? undefined, checkWriteScope: assertScope
      });
    } else {
      await deps.vaultManager.writeRawFile(relativePath, markdown);
    }
    savedTo = relativePath;
  } else {
    const created = await deps.notesRepo.create({
      noteDate: targetDate,
      category: 'memo',
      tags: ['定时任务', options.job.name.slice(0, 32)],
      content: `【${options.job.name}】\n\n${cleanContent}`
    });
    deps.onNotesChanged?.({
      action: 'created',
      noteDate: created.noteDate,
      noteId: created.id,
      timestamp: new Date().toISOString()
    });
  }

  return {
    summaryText: `自定义 AI 任务「${options.job.name}」已生成并保存至 ${savedTo}`,
    detail: {
      savedTo,
      relativePath,
      providerUsed: aiResult.providerUsed ?? aiResult.provider,
      modelUsed: aiResult.modelUsed ?? aiResult.model,
      tokenUsage: actualReportUsage(aiResult.usage)
    }
  };
}
