import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  AppError,
  ERROR_CODES,
  type CollectorId,
  type DailyPipelineRequest,
  type DailyPipelineResult,
  type GrowthMilestone,
  type GrowthMilestoneStatus,
  type ListMilestonesFilter,
  type ListSummariesFilter,
  type WeeklyPipelineRequest,
  type MonthlyPipelineRequest,
  type MonthlyPipelineResult,
  type SummaryKind,
  type SummaryRecord
} from '@shared/types';
import { isValidDailyPeriodKey, isValidMonthlyPeriodKey } from '../markdown';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

const VALID_COLLECTOR_IDS = new Set<CollectorId>([
  'git',
  'ai_sessions',
  'app_tracker',
  'quick_notes',
  'wechat',
  'wecom',
  'feishu',
  'notion',
  'ics',
  'todo'
]);
const VALID_SUMMARY_KINDS = new Set<SummaryKind>(['daily', 'monthly']);
const VALID_MILESTONE_STATUSES = new Set<GrowthMilestoneStatus>(['pending', 'accepted', 'dismissed']);
const VALID_REPORT_MODES = new Set(['personal_review', 'work_report']);

function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, `${fieldName} 必须为非空字符串。`);
  }
  return value.trim();
}

export function registerPipelineIpcHandlers(deps: IpcDependencies): void {
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.PIPELINE_GENERATE_DAILY),
    async (_event, request: DailyPipelineRequest): Promise<DailyPipelineResult> => {
      if (!deps.dailyPipeline) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '日报流水线尚未初始化。');
      }
      if (!request || typeof request !== 'object' || Array.isArray(request)) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '日报生成参数必须为对象。');
      }
      const targetDate = requireNonEmptyString(request.targetDate, 'targetDate');
      if (!isValidDailyPeriodKey(targetDate)) {
        throw new AppError(ERROR_CODES.INVALID_PERIOD_KEY, `无效的日报日期：${targetDate}`);
      }
      if (request.skipCollect !== undefined && typeof request.skipCollect !== 'boolean') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'skipCollect 必须为布尔值。');
      }
      if (request.pushExternal !== undefined && typeof request.pushExternal !== 'boolean') {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'pushExternal 必须为布尔值。');
      }
      let collectorIds: CollectorId[] | undefined;
      if (request.collectorIds !== undefined) {
        if (!Array.isArray(request.collectorIds)) {
          throw new AppError(ERROR_CODES.INVALID_INPUT, 'collectorIds 必须为数组。');
        }
        for (const id of request.collectorIds) {
          if (typeof id !== 'string' || !VALID_COLLECTOR_IDS.has(id as CollectorId)) {
            throw new AppError(ERROR_CODES.INVALID_INPUT, `未知采集器 ID：${String(id)}`);
          }
        }
        collectorIds = request.collectorIds;
      }

      if (
        request.reportMode !== undefined &&
        (typeof request.reportMode !== 'string' || !VALID_REPORT_MODES.has(request.reportMode))
      ) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'reportMode 必须为 personal_review 或 work_report。');
      }
      return deps.dailyPipeline.run({
        targetDate,
        reportMode: request.reportMode,
        skipCollect: request.skipCollect,
        collectorIds,
        pushExternal: request.pushExternal
      });
    }
  );

  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.PIPELINE_GENERATE_WEEKLY),
    (_event, request: WeeklyPipelineRequest) => {
      if (!deps.weeklyPipeline) throw new AppError(ERROR_CODES.INTERNAL_ERROR, '周总结流水线尚未初始化');
      return deps.weeklyPipeline.run(request);
    });

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.PIPELINE_GENERATE_MONTHLY),
    async (_event, request: MonthlyPipelineRequest): Promise<MonthlyPipelineResult> => {
      if (!deps.monthlyPipeline) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '月度总结流水线尚未初始化。');
      }
      if (!request || typeof request !== 'object' || Array.isArray(request)) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '月报生成参数必须为对象。');
      }
      const targetMonth = requireNonEmptyString(request.targetMonth, 'targetMonth');
      if (!isValidMonthlyPeriodKey(targetMonth)) {
        throw new AppError(ERROR_CODES.INVALID_PERIOD_KEY, `无效的月报月份：${targetMonth}`);
      }

      if (
        request.reportMode !== undefined &&
        (typeof request.reportMode !== 'string' || !VALID_REPORT_MODES.has(request.reportMode))
      ) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'reportMode 必须为 personal_review 或 work_report。');
      }
      return deps.monthlyPipeline.run({ targetMonth, reportMode: request.reportMode });
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.PIPELINE_LIST_SUMMARIES),
    (_event, filter?: ListSummariesFilter): SummaryRecord[] => {
      if (!deps.summaryRepo) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '总结记录存储尚未初始化。');
      }
      if (filter !== undefined && (typeof filter !== 'object' || filter === null || Array.isArray(filter))) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'filter 必须为对象。');
      }
      if (
        filter?.kind !== undefined &&
        (typeof filter.kind !== 'string' || !VALID_SUMMARY_KINDS.has(filter.kind))
      ) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, `无效的总结类型：${String(filter.kind)}`);
      }
      if (
        filter?.limit !== undefined &&
        (typeof filter.limit !== 'number' || !Number.isFinite(filter.limit))
      ) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'filter.limit 必须为有效数字。');
      }
      return deps.summaryRepo.list(filter);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.PIPELINE_LIST_MILESTONES),
    (_event, filter?: ListMilestonesFilter): GrowthMilestone[] => {
      if (!deps.growthRepo) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '成长里程碑存储尚未初始化。');
      }
      if (filter !== undefined && (typeof filter !== 'object' || filter === null || Array.isArray(filter))) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'filter 必须为对象。');
      }
      if (filter?.periodKey !== undefined) {
        if (typeof filter.periodKey !== 'string' || !isValidMonthlyPeriodKey(filter.periodKey.trim())) {
          throw new AppError(ERROR_CODES.INVALID_PERIOD_KEY, `无效的月份筛选：${String(filter.periodKey)}`);
        }
      }
      if (
        filter?.status !== undefined &&
        (typeof filter.status !== 'string' || !VALID_MILESTONE_STATUSES.has(filter.status))
      ) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, `无效的里程碑状态：${String(filter.status)}`);
      }
      return deps.growthRepo.list({
        periodKey: filter?.periodKey?.trim(),
        status: filter?.status
      });
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.PIPELINE_ADOPT_MILESTONE),
    async (_event, id: string): Promise<GrowthMilestone> => {
      if (!deps.monthlyPipeline) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '月度总结流水线尚未初始化。');
      }
      return deps.monthlyPipeline.adoptMilestone(requireNonEmptyString(id, 'id'));
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.PIPELINE_DISMISS_MILESTONE),
    async (_event, id: string): Promise<GrowthMilestone> => {
      if (!deps.monthlyPipeline) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '月度总结流水线尚未初始化。');
      }
      return deps.monthlyPipeline.dismissMilestone(requireNonEmptyString(id, 'id'));
    }
  );
}
