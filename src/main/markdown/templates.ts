import { initialReflection } from '@shared/initial-reflection';
import {
  AI_ZONE_END,
  AI_ZONE_START,
  USER_ZONE_END,
  USER_ZONE_START
} from '@shared/constants/markers';

export function buildDailyTemplate(
  date: string,
  aiContent = '',
  title?: string
): string {
  const heading = title ?? `# ${date} 每日总结`;
  const normalizedAi = aiContent.trim().length > 0 ? aiContent.trim() : '_暂未生成 AI 总结_';

  return [
    '---',
    'type: daily',
    `date: ${date}`,
    'generated_by: DailyPulse',
    '---',
    '',
    heading,
    '',
    AI_ZONE_START,
    normalizedAi,
    AI_ZONE_END,
    '',
    '---',
    '',
    USER_ZONE_START,
    initialReflection.daily,
    USER_ZONE_END,
    ''
  ].join('\n');
}

export function buildWeeklyTemplate(week: string, ai: string, title?: string) {
  return [
    '---', 'type: weekly', `week: ${week}`, 'generated_by: DailyPulse', '---', '',
    title ?? `# ${week} 周总结`, '',
    AI_ZONE_START, ai.trim() || '_暂未生成 AI 总结_', AI_ZONE_END, '', '---', '',
    USER_ZONE_START, initialReflection.weekly, USER_ZONE_END, ''
  ].join('\n');
}

export function buildMonthlyTemplate(
  month: string,
  aiContent = '',
  title?: string
): string {
  const heading = title ?? `# ${month} 月度成长大总结`;
  const normalizedAi = aiContent.trim().length > 0 ? aiContent.trim() : '_暂未生成月度 AI 总结_';

  return [
    '---',
    'type: monthly',
    `month: ${month}`,
    'generated_by: DailyPulse',
    '---',
    '',
    heading,
    '',
    AI_ZONE_START,
    normalizedAi,
    AI_ZONE_END,
    '',
    '---',
    '',
    USER_ZONE_START,
    initialReflection.monthly,
    USER_ZONE_END,
    ''
  ].join('\n');
}

export function buildRoadmapTemplate(): string {
  return [
    '---',
    'type: roadmap',
    'generated_by: DailyPulse',
    '---',
    '',
    '# 个人计划路线图',
    '',
    '## 长期目标',
    '',
    '- [ ] 在此记录季度或年度关键目标',
    '',
    '## 本月重点',
    '',
    '- [ ] 在此记录本月最重要的 3 件事',
    '',
    '## 本周待办',
    '',
    '- [ ] 在此记录本周优先推进事项',
    '',
    '## 待归档想法',
    '',
    '- 在此记录暂未排期的灵感与计划',
    ''
  ].join('\n');
}

export function buildMilestonesTemplate(): string {
  return [
    '---',
    'type: milestones',
    'generated_by: DailyPulse',
    '---',
    '',
    '# 个人成长里程碑档案',
    '',
    '> 已采纳的月度成长里程碑将按月份倒序追加在本文件中。',
    ''
  ].join('\n');
}
