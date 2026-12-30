import type { PresetJobSeed } from '../storage';

export const BUILTIN_DAILY_SUMMARY_JOB_ID = 'builtin-daily-summary';
export const BUILTIN_WEEKLY_SUMMARY_JOB_ID = 'builtin-weekly-summary';
export const BUILTIN_MONTHLY_SUMMARY_JOB_ID = 'builtin-monthly-summary';

export const PRESET_SCHEDULED_JOBS: readonly PresetJobSeed[] = [
  {
    id: BUILTIN_DAILY_SUMMARY_JOB_ID,
    name: '每日总结',
    description: '每天自动汇总当日采集数据与随手记，生成双区保护的每日 Markdown 总结。',
    jobType: 'daily_summary',
    cronExpr: '0 21 * * *',
    timezone: 'local',
    enabled: true,
    isBuiltin: true,
    catchUpPolicy: 'run_latest',
    catchUpWindowHours: 36,
    payload: {}
  },
  {
    id: BUILTIN_WEEKLY_SUMMARY_JOB_ID,
    name: '每周复盘总结',
    description: '每周日自动汇总本周日报、待办推进与随手记，生成每周个人复盘总结。',
    jobType: 'daily_summary',
    cronExpr: '15 21 * * 0',
    timezone: 'local',
    enabled: true,
    isBuiltin: true,
    catchUpPolicy: 'run_latest',
    catchUpWindowHours: 72,
    payload: { summaryKind: 'weekly' }
  },
  {
    id: BUILTIN_MONTHLY_SUMMARY_JOB_ID,
    name: '每月成长大总结',
    description: '每月最后一天自动汇总整月日报、反思与精力分布，生成月度成长大总结与里程碑候选。',
    jobType: 'monthly_summary',
    cronExpr: '30 21 L * *',
    timezone: 'local',
    enabled: true,
    isBuiltin: true,
    catchUpPolicy: 'run_latest',
    catchUpWindowHours: 120,
    payload: {}
  }
];
