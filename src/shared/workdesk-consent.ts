import { MATERIAL_POLICY_DEFINITIONS } from './material-policy';
import type { WorkdeskMaterialItem } from './types/workdesk';

export const MAX_WORKDESK_EDIT_TITLE = 150;
export const MAX_WORKDESK_EDIT_DESCRIPTION = 1000;
export const MAX_WORKDESK_SUPPLEMENT = 1000;
export const MAX_WORKDESK_FACTS = 6000;

export interface WorkdeskGenerationEdit {
  id: string;
  title: string;
  /** An omitted or empty description clears the original for this generation only. */
  description?: string;
}

/** Source IDs and their original projection are checked again in the main process.
 * Only then may explicitly entered, screened edits and supplements be used. */
export interface WorkdeskGenerationConsent {
  workspaceId: string;
  fromDate: string;
  toDate: string;
  audience: 'work' | 'personal';
  ids: string[];
  snapshot: string;
  /** When present, the original material policy must still be current. */
  policyRevision?: number;
  contentRevision?: string;
  supplement?: string;
  edits?: WorkdeskGenerationEdit[];
}
export function workdeskSelectionSnapshot(items: readonly WorkdeskMaterialItem[]) {
  return JSON.stringify([...items].sort((a, b) => a.id.localeCompare(b.id)).map(item =>
    [item.id, item.title, item.description ?? null, item.date ?? null, item.kind, item.highlight ?? null, item.planId ?? null,
      item.source ?? null, [...new Set(item.sources ?? [])].sort(), item.policySource ?? null, item.sourceId ?? null,
      item.permission ?? null, item.projectSourceId ?? null, item.projectLabel ?? null, item.workStatus ?? null, item.turnCount ?? null, item.categoryLabel ?? null, item.qualifier ?? null, (item.relatedSources ?? []).map(ref =>
        [ref.source, ref.sourceId, ref.collectorId ?? null, ref.date ?? null, ref.planId ?? null, ref.eventId ?? null, ref.projectSourceId ?? null, ref.permission ?? null])
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))]));
}

const AI_WORK_QUALIFIERS: Record<NonNullable<WorkdeskMaterialItem['workStatus']>, string> = {
  discussion: '仅记录讨论，不据此认定已执行。',
  requested: '用户提出请求，未核实执行或交付。',
  implemented_unverified: '助手称已执行，尚未由用户或独立证据核实。',
  user_confirmed: '会话中有用户确认，不等于独立核验。',
  future: '仅为后续计划，不是本期已完成工作。',
  learning: '会话记录显示学习或求解，不据此认定已形成成果。'
};

const EVIDENCE_QUALIFIERS: Record<NonNullable<WorkdeskMaterialItem['qualifier']>, string> = {
  schedule_only: '仅有日程记录，未确认实际参会。',
  git_unverified_author: '作者归属未核实，不据此认定为本人贡献。',
  document_title_only: '仅文档标题，未核实撰写或交付情况。',
  task_status_only: '仅来源任务记录，未核实本期完成或本人贡献。',
  goal_activity_only: '按当前关联记录统计，不等于历史进度。',
  reading_bookmark: '仅收藏记录，未核实已阅读。'
};

/** Shared by the send preview and the outbound prompt. The evidence qualifier
 * cannot be removed when a user edits the generated description. */
export function workdeskFactLine(item: Pick<WorkdeskMaterialItem, 'date' | 'title' | 'description' | 'source' | 'sources' | 'policySource' | 'workStatus' | 'qualifier'>): string {
  let description = item.description;
  const realOutcome = item.source === 'outcome' && (!item.policySource || item.policySource === 'outcome');
  if ((item.policySource || item.source) && !realOutcome && (item.policySource === 'meeting' || item.source === 'meeting' || item.sources?.includes('meeting'))) {
    const note = item.sources?.length && item.sources.length > 1
      ? '匹配来源含日程记录，不能据此认定实际参会。' : '仅有日程记录，未确认实际参会。';
    if (!description?.includes(note)) description = [description, note].filter(Boolean).join('；');
  }
  const qualifiers = [
    item.workStatus && Object.hasOwn(AI_WORK_QUALIFIERS, item.workStatus) ? AI_WORK_QUALIFIERS[item.workStatus] : undefined,
    item.qualifier && Object.hasOwn(EVIDENCE_QUALIFIERS, item.qualifier) ? EVIDENCE_QUALIFIERS[item.qualifier] : undefined
  ];
  for (const qualifier of qualifiers) if (qualifier && !description?.includes(qualifier))
    description = [description, qualifier].filter(Boolean).join('；');
  const label = item.policySource && Object.hasOwn(MATERIAL_POLICY_DEFINITIONS, item.policySource)
    ? MATERIAL_POLICY_DEFINITIONS[item.policySource].label + '｜' : '';
  return `- ${item.date ?? '本期'}｜${label}${item.title}${description ? '：' + description : ''}`;
}

export function workdeskSupplementFact(fromDate: string, toDate: string, supplement: string): WorkdeskMaterialItem {
  return { id: 'manual', kind: 'outcome', date: fromDate === toDate ? fromDate : '本期', title: supplement.trim() };
}
