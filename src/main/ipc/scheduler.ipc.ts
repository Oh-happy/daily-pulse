import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  normalizeCustomDates,
  parseScheduleNaturalLanguageLocal,
  type ParsedScheduledJobDraft,
  type ScheduleQuickMode,
  type ScheduleTaskKind
} from '@shared/scheduler-rules';
import {
  AppError,
  ERROR_CODES,
  type CronValidationResult,
  type JobRunRecord,
  type ListJobRunsFilter,
  type RunJobNowOptions,
  type ScheduledJob,
  type UpsertScheduledJobInput
} from '@shared/types';
import { validateCronExpression } from '../scheduler';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

function requireSchedulerEngine(deps: IpcDependencies) {
  if (!deps.schedulerEngine) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, '定时任务引擎尚未初始化。');
  }
  return deps.schedulerEngine;
}

function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, `${fieldName} 必须为非空字符串。`);
  }
  return value.trim();
}

export function registerSchedulerIpcHandlers(deps: IpcDependencies): void {
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_LIST_JOBS),
    async (): Promise<ScheduledJob[]> => {
      return requireSchedulerEngine(deps).listJobs();
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_UPSERT_JOB),
    async (_event, input: UpsertScheduledJobInput): Promise<ScheduledJob> => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '任务配置必须为对象。');
      }
      return requireSchedulerEngine(deps).upsertJob(input);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_DELETE_JOB),
    async (_event, jobId: string): Promise<boolean> => {
      const normalizedId = requireNonEmptyString(jobId, 'jobId');
      await requireSchedulerEngine(deps).deleteJob(normalizedId);
      return true;
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_TOGGLE_JOB),
    async (_event, jobId: string, enabled: boolean): Promise<ScheduledJob> => {
      const normalizedId = requireNonEmptyString(jobId, 'jobId');
      if (typeof enabled !== 'boolean') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'enabled 必须为布尔值。');
      }
      return requireSchedulerEngine(deps).toggleJob(normalizedId, enabled);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_RUN_NOW),
    async (_event, jobId: string, options?: RunJobNowOptions): Promise<JobRunRecord> => {
      const normalizedId = requireNonEmptyString(jobId, 'jobId');
      if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'options 必须为对象。');
      }
      if (options?.periodKey !== undefined && typeof options.periodKey !== 'string') {
        throw new AppError(ERROR_CODES.INVALID_PERIOD_KEY, 'periodKey 必须为字符串。');
      }
      return requireSchedulerEngine(deps).runNow(normalizedId, options);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_LIST_RUNS),
    async (_event, filter?: ListJobRunsFilter): Promise<JobRunRecord[]> => {
      if (filter !== undefined && (typeof filter !== 'object' || filter === null || Array.isArray(filter))) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'filter 必须为对象。');
      }
      if (filter?.jobId !== undefined && typeof filter.jobId !== 'string') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'filter.jobId 必须为字符串。');
      }
      return requireSchedulerEngine(deps).listRuns(filter);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_DELETE_RUN),
    (_event, runId: string) => requireSchedulerEngine(deps).deleteRun(requireNonEmptyString(runId, 'runId'))
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_GET_RUN_DETAIL),
    async (_event, runId: string): Promise<JobRunRecord | null> => {
      const normalizedId = requireNonEmptyString(runId, 'runId');
      return requireSchedulerEngine(deps).getRunDetail(normalizedId);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_RETRY_RUN),
    async (_event, runId: string): Promise<JobRunRecord> => {
      const normalizedId = requireNonEmptyString(runId, 'runId');
      return requireSchedulerEngine(deps).retryRun(normalizedId);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_VALIDATE_CRON),
    (_event, cronExpr: string, timezone?: string): CronValidationResult => {
      if (typeof cronExpr !== 'string') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'cronExpr 必须为字符串。');
      }
      if (timezone !== undefined && typeof timezone !== 'string') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'timezone 必须为字符串。');
      }
      const normalizedTimezone = (timezone ?? 'local').trim() || 'local';
      return validateCronExpression(cronExpr, normalizedTimezone);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.SCHEDULER_PARSE_NL),
    async (_event, prompt: string, today: string): Promise<ParsedScheduledJobDraft> => {
      const cleanPrompt = requireNonEmptyString(prompt, 'prompt');
      const baseDay = /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : new Date().toISOString().slice(0, 10);
      const fallback = parseScheduleNaturalLanguageLocal(cleanPrompt, baseDay);
      if (!deps.aiRouter) return fallback;

      try {
        const res = await deps.aiRouter.generate({
          systemPrompt: [
            '你是 DailyPulse 定时任务配置助手。将用户的自然语言需求解析为严格 JSON（不要输出 Markdown 代码块或多余解释）。',
            'JSON 字段要求：',
            '- name: string（简洁任务名称，4~20字）',
            '- description: string（一句话说明）',
            '- kind: "daily_summary" | "weekly_summary" | "monthly_summary" | "collect_only" | "custom_prompt"',
            '- scheduleMode: "daily" | "workday" | "non_workday" | "weekly" | "monthly_day" | "monthly" | "custom_dates"',
            '- time: "HH:MM"（24小时制，如 "20:30"）',
            '- weekday: 0~6（0=周日, 1=周一...6=周六，仅 weekly 使用）',
            '- monthDay: 1~31（仅 monthly_day 使用）',
            '- customDates: string[]（YYYY-MM-DD 格式数组，仅 custom_dates 使用，基于今天日期换算相对日期如“明天/下周一”）',
            '- customPrompt: string（当 kind 为 custom_prompt 时填写清晰可执行的提示词）',
            '- outputTarget: "quick_note" | "vault_custom"',
            '- explanation: string（用中文一句话向用户确认解析结果）'
          ].join('\n'),
          userPrompt: `今天是 ${baseDay}。\n用户需求：${cleanPrompt}`,
          temperature: 0.1,
          maxTokens: 500
        });
        const raw = (res.content ?? '').trim();
        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        if (!jsonMatch) return fallback;
        const parsed = JSON.parse(jsonMatch[0]) as Partial<ParsedScheduledJobDraft>;
        const validKinds: ScheduleTaskKind[] = [
          'daily_summary',
          'weekly_summary',
          'monthly_summary',
          'collect_only',
          'custom_prompt'
        ];
        const validModes: ScheduleQuickMode[] = [
          'daily',
          'workday',
          'non_workday',
          'weekly',
          'monthly_day',
          'monthly',
          'custom_dates'
        ];
        const kind = validKinds.includes(parsed.kind as ScheduleTaskKind)
          ? (parsed.kind as ScheduleTaskKind)
          : fallback.kind;
        const scheduleMode = validModes.includes(parsed.scheduleMode as ScheduleQuickMode)
          ? (parsed.scheduleMode as ScheduleQuickMode)
          : fallback.scheduleMode;
        const time =
          typeof parsed.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(parsed.time)
            ? parsed.time
            : fallback.time;
        const weekday =
          typeof parsed.weekday === 'number' && parsed.weekday >= 0 && parsed.weekday <= 6
            ? Math.round(parsed.weekday)
            : fallback.weekday;
        const monthDay =
          typeof parsed.monthDay === 'number' && parsed.monthDay >= 1 && parsed.monthDay <= 31
            ? Math.round(parsed.monthDay)
            : fallback.monthDay;
        const customDates = normalizeCustomDates(parsed.customDates);
        const resolvedDates =
          scheduleMode === 'custom_dates'
            ? customDates.length > 0
              ? customDates
              : fallback.customDates
            : [];
        const finalMode =
          scheduleMode === 'custom_dates' && resolvedDates.length === 0 ? fallback.scheduleMode : scheduleMode;
        return {
          name: (typeof parsed.name === 'string' && parsed.name.trim()) ? parsed.name.trim().slice(0, 60) : fallback.name,
          description:
            typeof parsed.description === 'string' && parsed.description.trim()
              ? parsed.description.trim().slice(0, 160)
              : fallback.description,
          kind,
          scheduleMode: finalMode,
          time,
          weekday,
          monthDay,
          customDates: resolvedDates,
          customPrompt:
            kind === 'custom_prompt'
              ? (typeof parsed.customPrompt === 'string' && parsed.customPrompt.trim())
                ? parsed.customPrompt.trim()
                : fallback.customPrompt || cleanPrompt
              : undefined,
          outputTarget: parsed.outputTarget === 'vault_custom' ? 'vault_custom' : 'quick_note',
          explanation:
            typeof parsed.explanation === 'string' && parsed.explanation.trim()
              ? parsed.explanation.trim()
              : fallback.explanation,
          usedAi: true
        };
      } catch {
        return fallback;
      }
    }
  );
}
