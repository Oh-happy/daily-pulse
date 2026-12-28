import { createHash } from 'node:crypto';
import type { WorkdeskEvent, WorkdeskMaterialItem, WorkdeskMaterialSourceRef, WorkdeskMaterialsInput, WorkdeskMaterialSource, WorkdeskTaskMeta, WorkdeskMaterialWorkStatus, WorkdeskMaterialQualifier } from '@shared/types/workdesk';
import type { CollectorId, CollectorResult } from '@shared/types/collector';
import type { ReadingItem } from '@shared/reading';
import { isDailyScore } from '@shared/habits';
import { canonicalGoalTaskId, type GoalItem, type GoalPlan } from '../../renderer/lib/goals';
import type { RoadmapTask } from '../../renderer/lib/roadmap';
import type { QuickNote } from '@shared/types/notes';
import {
  createMaterialPermissionResolver, MATERIAL_POLICY_DEFINITIONS, type MaterialAudience,
  type MaterialPermission, type MaterialPolicySnapshot, type MaterialPolicySource
} from '@shared/material-policy';
import { isValidDailyPeriodKey } from '../markdown';
import { containsSensitiveMaterial, materialDate } from './materials';

export const reportSourceLabels: Record<WorkdeskMaterialSource, string> = {
  outcome: '已授权成果', completed: '已完成待办', meeting: '会议日程',
  git: 'Git 提交', feishu: '飞书记录', note: '随手记'
};

const sourceOrder: readonly WorkdeskMaterialSource[] = ['outcome', 'completed', 'git', 'meeting', 'feishu', 'note'];
const privateTag = /^(?:私密|私人|个人|隐私|反思|private|personal|reflection)$/iu;
const onlySchedule = '仅有日程记录，未确认实际参会。';
const includesSchedule = '匹配来源含日程记录，不能据此认定实际参会。';
type ReportCandidateQuery = Pick<WorkdeskMaterialsInput, 'fromDate' | 'toDate' | 'excludeIds'>;
type CandidateSource = Exclude<WorkdeskMaterialSource, 'outcome'>;
type ReportCandidate = WorkdeskMaterialItem & { date: string; source: CandidateSource; sources: CandidateSource[] };

function normalizedTitle(title: string) {
  // Retain punctuation, words, and meaningful internal whitespace. Only remove
  // cosmetic terminal Chinese punctuation and normalize typography/spacing.
  return title.trim().normalize('NFKC').replace(/。$/u, '').toLowerCase()
    .replace(/\s+/gu, ' ').replace(/(\p{Script=Han}) (?=\p{Script=Han})/gu, '$1').trim();
}

function materialKey(date: string, title: string): string {
  return JSON.stringify([date, normalizedTitle(title)]);
}

function sortSources<T extends WorkdeskMaterialSource>(sources: T[]) {
  return [...new Set(sources)].sort((a, b) => sourceOrder.indexOf(a) - sourceOrder.indexOf(b));
}

export interface ReportSnapshotRow {
  target_date: string;
  collector_id: string;
  payload_json: string;
}

/** Ignore each malformed or mismatched persisted envelope without hiding all other sources. */
export function readReportSnapshots(rows: Iterable<ReportSnapshotRow>, workspaceId?: string): CollectorResult[] {
  const result: CollectorResult[] = [];
  for (const row of rows) {
    try {
      const value = JSON.parse(row.payload_json) as CollectorResult | null;
      if (value && value.targetDate === row.target_date && value.collectorId === row.collector_id &&
          Array.isArray(value.items) && (workspaceId === undefined || value.materialWorkspaceId === workspaceId)) result.push(value);
    } catch { /* An invalid stored snapshot is not evidence. */ }
  }
  return result;
}

export function collectReportMaterialSuggestions(
  approved: readonly WorkdeskMaterialItem[], local: readonly WorkdeskMaterialItem[],
  snapshots: Iterable<CollectorResult>, notes: readonly QuickNote[],
  events: readonly WorkdeskEvent[] = [], query?: ReportCandidateQuery
) {
  const inPeriod = (date: string) => isValidDailyPeriodKey(date) &&
    (!query || (date >= query.fromDate && date <= query.toDate));
  const excluded = new Set(query?.excludeIds ?? []);
  const approvedIndex = new Map<string, WorkdeskMaterialItem[]>();
  const items = approved.map((row): WorkdeskMaterialItem => ({
    ...row, source: 'outcome', sources: ['outcome']
  }));
  for (const row of items) {
    if (!row.date || !inPeriod(row.date)) continue;
    const key = materialKey(row.date, row.title);
    approvedIndex.set(key, [...(approvedIndex.get(key) ?? []), row]);
  }
  const candidates = new Map<string, ReportCandidate>();
  function add(date: string | undefined, source: CandidateSource, raw: unknown) {
    if (!date || !inPeriod(date) || typeof raw !== 'string' || !raw || containsSensitiveMaterial(raw)) return;
    const firstLine = raw.trim().split(/[\r\n]/u)[0]?.trim() ?? '';
    // Never use the display-truncated label to compare potentially unrelated long titles.
    const key = materialKey(date, firstLine);
    if (!normalizedTitle(firstLine)) return;
    const matched = approvedIndex.get(key);
    if (matched?.length) {
      // Multiple approved records with the same title may describe different work.
      // Preserve all approved rows and avoid claiming which one an unverified source refers to.
      if (matched.length === 1) matched[0].sources = sortSources(['outcome', ...(matched[0].sources ?? []), source]);
      return;
    }
    const id = 'suggest:' + createHash('sha256').update(key).digest('hex');
    if (excluded.has(id)) return;
    const previous = candidates.get(key);
    const title = [reportSourceLabels[source], firstLine.slice(0, 150)].join(' · ');
    const sources = sortSources([...(previous?.sources ?? []), source]);
    const primary = sources[0];
    const keepPrevious = previous?.source === primary &&
      (source !== primary || previous.title.localeCompare(title) <= 0);
    const candidate: ReportCandidate = keepPrevious
      ? { ...previous, sources }
      : { id, kind: source === 'completed' ? 'completed' : 'outcome', date, title, source, sources };
    candidate.description = sources.includes('meeting')
      ? sources.length === 1 ? onlySchedule : includesSchedule
      : undefined;
    candidates.set(key, candidate);
  }
  for (const row of local) {
    if (row.kind === 'completed') add(row.date, 'completed', row.title);
  }
  for (const snap of snapshots) {
    if (!['success', 'partial'].includes(snap.status) || !inPeriod(snap.targetDate) || !Array.isArray(snap.items)) continue;
    for (const item of snap.items) {
      if (!item || typeof item !== 'object') continue;
      // A collector envelope alone is not proof an event happened on this date.
      // Respect the timestamp when present; legacy title-only records use the collection day.
      const date = item.timestamp ? materialDate(item.timestamp) : snap.targetDate;
      if (snap.collectorId === 'git' && item.category === 'commit') add(date, 'git', item.title);
      if (['ics', 'feishu'].includes(snap.collectorId) && item.category === 'meeting') add(date, 'meeting', item.title);
      if (snap.collectorId === 'feishu' && ['doc', 'task'].includes(item.category)) add(date, 'feishu', item.title);
    }
  }
  for (const event of events) {
    if (event.state === 'scheduled') add(materialDate(event.startAt), 'meeting', event.title);
  }
  for (const note of notes) {
    if (note.category === 'memo' && !note.tags?.some(tag => privateTag.test(tag.trim()))) {
      add(note.noteDate, 'note', note.content);
    }
  }
  return {
    items,
    candidates: Array.from(candidates.values()).sort((a, b) =>
      b.date.localeCompare(a.date) ||
      sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source) ||
      a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  };
}

/** Existing callers only interested in unapproved records. */
export function reportCandidates(
  approved: readonly WorkdeskMaterialItem[], local: readonly WorkdeskMaterialItem[],
  snapshots: Iterable<CollectorResult>, notes: readonly QuickNote[],
  events: readonly WorkdeskEvent[] = [], query?: ReportCandidateQuery
) {
  return collectReportMaterialSuggestions(approved, local, snapshots, notes, events, query).candidates;
}

/** Evidence projection is internal to the main process. Identities may contain raw metadata
 * and must be hashed before rendering; only an allowlisted title/description is returned. */
export interface ReportMaterialEvidence {
  date: string;
  policySource: MaterialPolicySource;
  identity: string;
  title: string;
  description?: string;
  collectorId?: CollectorId;
  projectIdentity?: string;
  projectLabel?: string;
  forceConfirm?: boolean;
  planId?: string;
  eventId?: string;
  workStatus?: WorkdeskMaterialWorkStatus;
  turnCount?: number;
  categoryLabel?: string;
  qualifier?: WorkdeskMaterialQualifier;
}

export function materialSourceId(source: MaterialPolicySource, identity: string, prefix = source.startsWith('ai_') && source !== 'ai_summary' ? 'session' : 'material') {
  return prefix + ':' + createHash('sha256').update(JSON.stringify([source, identity])).digest('hex');
}

export function safeMaterialTitle(value: unknown, limit = 150): string | undefined {
  if (typeof value !== 'string' || /[`<>]|(?:https?|file|ssh|smb):\/\//iu.test(value) ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) || containsSensitiveMaterial(value)) return;
  const clean = value.replace(/\s+/gu, ' ').trim();
  return clean ? clean.length <= limit ? clean : clean.slice(0, limit - 1) + '…' : undefined;
}

const calendarTime = (s?: string) => {
  if (!s || !/T\d\d:\d\d/.test(s) || !Number.isFinite(Date.parse(s))) return;
  const d = new Date(s);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(v => String(v).padStart(2, '0')).join(':');
};
const scheduleInfo = (start?: string, end?: string, allDay?: boolean) => {
  const t1 = calendarTime(start), t2 = calendarTime(end);
  return allDay ? '全天日程' : t1 ? '计划时间 ' + t1 + (t2 ? '–' + t2 : '') : undefined;
};

export function scopedSnapshotEvidence(snapshots: readonly CollectorResult[], events: readonly WorkdeskEvent[]): ReportMaterialEvidence[] {
  const evidence: ReportMaterialEvidence[] = [];
  for (const event of events) {
    if (event.state !== 'scheduled') continue;
    const date = materialDate(event.startAt);
    if (date) evidence.push({ date, policySource: 'meeting', identity: 'event:' + event.id, eventId: event.id,
      title: event.title, description: scheduleInfo(event.startAt, event.endAt) });
  }
  for (const snap of snapshots) {
    if (!['success', 'partial'].includes(snap.status) || !isValidDailyPeriodKey(snap.targetDate) || !Array.isArray(snap.items)) continue;
    if (snap.collectorId === 'app_tracker') {
      const seconds = snap.stats?.totalActiveSec;
      if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 && seconds <= 90_000) {
        evidence.push({ date: snap.targetDate, policySource: 'app_usage', identity: 'app-usage:' + snap.targetDate,
          title: '活跃使用约 ' + Math.max(1, Math.round(seconds / 60)) + ' 分钟', collectorId: 'app_tracker' });
      }
      continue;
    }
    for (const item of snap.items) {
      if (!item || item.source !== snap.collectorId || typeof item.id !== 'string' || !item.id || item.id.length > 4096 ||
          typeof item.title !== 'string' || (item.tags !== undefined && (!Array.isArray(item.tags) ||
            item.tags.some(tag => typeof tag !== 'string' || privateTag.test(tag.trim()))))) continue;
      const date = materialDate(item.timestamp);
      // Never pass off collection day as completion/modification day.
      if (!date || date !== snap.targetDate) continue;
      const base = { date, title: item.title, identity: snap.collectorId + ':' + item.id, collectorId: snap.collectorId };
      if (snap.collectorId === 'git' && item.category === 'commit') {
        const confirmedAuthor = item.metrics?.authorMatched === 1;
        const projectLabel = typeof item.projectOrContext === 'string'
          ? safeMaterialTitle(item.projectOrContext.split(/[\\/]/u).pop(), 70) : undefined;
        evidence.push({ ...base, policySource: 'git', forceConfirm: !confirmedAuthor,
          qualifier: confirmedAuthor ? undefined : 'git_unverified_author',
          description: (confirmedAuthor ? '作者匹配当前采集配置' : '作者归属未核实，不据此认定为本人贡献') +
            (projectLabel ? '；项目：' + projectLabel : '') });
      } else if ((snap.collectorId === 'ics' || snap.collectorId === 'feishu') && item.category === 'meeting') {
        evidence.push({ ...base, policySource: 'meeting',
          description: scheduleInfo(item.timestamp, undefined, item.metrics?.allDay === 1) });
      } else if (snap.collectorId === 'feishu' && item.category === 'doc') {
        const localImport = item.id.startsWith('feishu-export-') || item.projectOrContext === '本地导出';
        evidence.push({ ...base, policySource: 'feishu_doc', qualifier: 'document_title_only',
          description: localImport ? '本地导出文档标题，不代表本人撰写' : '文档记录，仅标题，不代表本人撰写' });
      } else if (snap.collectorId === 'feishu' && item.category === 'task') {
        // A task may have been collected because its due/create/update date matched,
        // even when completion was in another period. Do not overstate completion.
        evidence.push({ ...base, policySource: 'feishu_task', qualifier: 'task_status_only', description: item.metrics?.completed === 1
          ? '飞书记录状态：已完成；不据此认定本期完成或本人贡献' : '飞书任务记录，未核实实际完成' });
      } else if (snap.collectorId === 'wecom' && item.metrics?.explicitWorkTitle === 1 && (item.category === 'task' || item.category === 'meeting')) {
        const time = item.category === 'meeting' ? scheduleInfo(item.timestamp) : undefined;
        evidence.push({ ...base, policySource: 'wecom', qualifier: item.category === 'meeting' ? 'schedule_only' : 'task_status_only',
          description: item.category === 'meeting' ? [time, onlySchedule].filter(Boolean).join('；') : '企业微信工作待办标题，未核实实际完成' });
      }
    }
  }
  return evidence;
}

const fallbackSource = (source: MaterialPolicySource): WorkdeskMaterialSource =>
  source === 'outcome' || source === 'meeting' || source === 'git' ? source :
  source === 'completed' || source === 'timed_completed' ? 'completed' :
  source === 'feishu_doc' || source === 'feishu_task' ? 'feishu' : 'note';

const permissionRank: Record<MaterialPermission, number> = { auto_select: 0, confirm_each_time: 1, deny: 2 };
const orderCandidate = (a: WorkdeskMaterialItem, b: WorkdeskMaterialItem) =>
  Number(b.kind === 'completed') - Number(a.kind === 'completed') ||
  permissionRank[a.permission ?? 'deny'] - permissionRank[b.permission ?? 'deny'] ||
  (a.policySource ?? '').localeCompare(b.policySource ?? '') ||
  (a.sourceId ?? '').localeCompare(b.sourceId ?? '');

/** Apply grants before joining evidence. The dedup pass never copies another
 * source's content or decision into the independently selectable primary. */
export function projectReportMaterialEvidence(
  approved: readonly WorkdeskMaterialItem[], evidence: readonly ReportMaterialEvidence[],
  audience: MaterialAudience, policy: MaterialPolicySnapshot, query: ReportCandidateQuery
) {
  const allow = createMaterialPermissionResolver(policy);
  const excluded = new Set(query.excludeIds ?? []);
  const refs = new Map<string, WorkdeskMaterialSourceRef>();
  let excludedByPolicy = 0;
  const within = (date?: string): date is string => !!date && isValidDailyPeriodKey(date) &&
    date >= query.fromDate && date <= query.toDate;

  function add(row: WorkdeskMaterialItem, keyTitle: string, ref: WorkdeskMaterialSourceRef) {
    refs.set(row.id, ref);
    const group = materialKey(row.date!, keyTitle);
    const bucket = groups.get(group);
    if (bucket) bucket.push(row);
    else groups.set(group, [row]);
  }

  const groups = new Map<string, WorkdeskMaterialItem[]>();
  for (const row of approved) {
    if (!within(row.date) || excluded.has(row.id) || row.kind !== 'outcome' || !row.title ||
        containsSensitiveMaterial([row.title, row.description].filter(Boolean).join(' '))) continue;
    const sourceId = materialSourceId('outcome', row.id);
    const permission = allow({ source: 'outcome', audience, sourceId });
    if (permission === 'deny') { excludedByPolicy++; continue; }
    add({ ...row, kind: 'outcome', source: 'outcome', policySource: 'outcome', sourceId, permission, sources: ['outcome'] },
      row.title, { source: 'outcome', sourceId, date: row.date, ...(row.planId ? { planId: row.planId } : {}) });
  }
  // Repeated collection of one record/day is not independent evidence.
  const seen = new Map<string, ReportMaterialEvidence | null>();
  for (const entry of evidence) {
    if (!within(entry.date) || !entry.identity || entry.identity.length > 8192 || !entry.title ||
        !Object.hasOwn(MATERIAL_POLICY_DEFINITIONS, entry.policySource)) continue;
    const sourceId = materialSourceId(entry.policySource, entry.identity);
    const id = materialSourceId(entry.policySource, JSON.stringify([entry.date, sourceId]), 'suggest');
    if (excluded.has(id)) continue;
    const prev = seen.get(id);
    if (!seen.has(id)) seen.set(id, entry);
    else if (prev && JSON.stringify(prev) !== JSON.stringify(entry)) seen.set(id, null);
  }
  for (const [id, entry] of seen) {
    if (!entry) continue; // The same source/day conflicts; don't guess which version is true.
    const title = safeMaterialTitle(entry.title);
    const projectedDescription = safeMaterialTitle(entry.description, 360);
    if (!title || (entry.description && !projectedDescription)) continue;
    const policySource = entry.policySource;
    // These sources have no safe evidence adapter yet. A configurable preference
    // must not authorize raw imported chats, attachments or credentials.
    if (['private_chat', 'attachment', 'credential'].includes(policySource)) { excludedByPolicy++; continue; }
    const sourceId = materialSourceId(policySource, entry.identity);
    const projectSourceId = entry.projectIdentity ? materialSourceId(policySource, entry.projectIdentity, 'project') : undefined;
    const projectLabel = safeMaterialTitle(entry.projectLabel, 80);
    const granted = allow({ source: policySource, audience, sourceId, projectSourceId });
    if (granted === 'deny') { excludedByPolicy++; continue; }
    const permission = entry.forceConfirm ? 'confirm_each_time' : granted;
    const source = fallbackSource(policySource);
    const ref = { source: policySource, sourceId, date: entry.date, collectorId: entry.collectorId,
      ...(entry.planId ? { planId: entry.planId } : {}), ...(entry.eventId ? { eventId: entry.eventId } : {}),
      ...(projectSourceId ? { projectSourceId } : {}), permission };
    add({ id, kind: source === 'completed' ? 'completed' : 'outcome', date: entry.date,
      title, description: policySource === 'meeting'
        ? [projectedDescription, onlySchedule].filter(Boolean).join('；') : projectedDescription,
      source, sources: [source], policySource, permission, sourceId, projectSourceId, projectLabel, planId: entry.planId,
      workStatus: entry.workStatus, turnCount: Number.isSafeInteger(entry.turnCount) && entry.turnCount! > 0 ? entry.turnCount : undefined,
      categoryLabel: safeMaterialTitle(entry.categoryLabel, 30), qualifier: entry.qualifier },
    entry.title, ref);
  }

  const items: WorkdeskMaterialItem[] = [];
  const candidates: WorkdeskMaterialItem[] = [];
  for (const rows of groups.values()) {
    const outcomes = rows.filter(r => r.policySource === 'outcome');
    const permissions = new Set(rows.map(r => r.permission));
    const uniqueSource = new Set(rows.map(r => r.policySource)).size === rows.length;
    // Same-title rows from the same category are plausibly distinct events/tasks.
    // Mixed grants stay separate so a confirmation-required source remains selectable,
    // while an automatic fact cannot silently inherit its provenance or wording.
    if (rows.length > 1 && uniqueSource && permissions.size === 1 && outcomes.length <= 1) {
      const primary = outcomes[0] ?? rows.sort(orderCandidate)[0];
      const relatedSources = rows.map(row => refs.get(row.id)!).sort((a, b) =>
        a.source.localeCompare(b.source) || a.sourceId.localeCompare(b.sourceId));
      const sources = sortSources(rows.map(row => row.source!));
      const combined = { ...primary, sources, relatedSources };
      (primary.policySource === 'outcome' ? items : candidates).push(combined);
    } else for (const row of rows) {
      const expanded = { ...row, relatedSources: [refs.get(row.id)!] };
      (row.policySource === 'outcome' ? items : candidates).push(expanded);
    }
  }
  const byDate = (a: WorkdeskMaterialItem, b: WorkdeskMaterialItem) =>
    b.date!.localeCompare(a.date!) || orderCandidate(a, b) || a.id.localeCompare(b.id);
  return { items: items.sort(byDate), candidates: candidates.sort(byDate), excludedByPolicy };
}

export interface ReportNoteRow {
  id: string;
  note_date: string;
  content: string;
  source: string;
  tags_json: string;
}

const originLooksPrivate = /^(?:微信(?:个人|聊天)?|个人微信|聊天(?:原文|导入)?|wechat|chat|clipboard)$/iu;

function parseMaterialTags(value: string): string[] | null {
  try {
    const tags: unknown = JSON.parse(value);
    return Array.isArray(tags) && tags.every(tag => typeof tag === 'string') ? tags.map(tag => tag.trim()) : null;
  } catch { return null; }
}

export function isPrivateMaterialOrigin(source: string, tagsJson: string) {
  const tags = parseMaterialTags(tagsJson);
  return !tags || originLooksPrivate.test(source.trim()) || tags.some(tag =>
    privateTag.test(tag) || /^(?:聊天原文|附件|账号|凭证|密钥)$/u.test(tag));
}

export function scopedNoteEvidence(notes: readonly ReportNoteRow[], audience: MaterialAudience): ReportMaterialEvidence[] {
  const evidence: ReportMaterialEvidence[] = [];
  for (const row of notes) {
    if (isPrivateMaterialOrigin(row.source, row.tags_json) || containsSensitiveMaterial(row.content)) continue;
    const tags = parseMaterialTags(row.tags_json)!;
    if (!tags.includes('工作素材') && (audience !== 'personal' || !tags.includes('个人复盘'))) continue;
    const content = row.content.trim();
    const firstLine = content.split(/\r?\n/u)[0];
    if (!firstLine) continue;
    if (tags.includes('复盘反思')) {
      if (tags.includes('工作素材') || (audience === 'personal' && tags.includes('个人复盘'))) {
        evidence.push({ date: row.note_date, policySource: 'reflection', identity: row.id,
          title: firstLine, forceConfirm: true });
      }
      continue;
    }
    const ai = tags.some(tag => /^(?:AI摘要|AI编程摘要)$/iu.test(tag));
    evidence.push({ date: row.note_date, policySource: ai ? 'ai_summary' : 'note', identity: row.id,
      title: firstLine, forceConfirm: ai, description: ai ? '人工添加并标注的 AI 摘要，不代表交付已独立验证' : undefined });
  }
  return evidence;
}

export function completedTaskEvidence(
  roadmap: readonly RoadmapTask[], metadata: readonly WorkdeskTaskMeta[], goals: readonly GoalItem[],
  privateSourceIds: ReadonlySet<string>, policy: MaterialPolicySnapshot, audience: MaterialAudience,
  fromDate: string, toDate: string
): ReportMaterialEvidence[] {
  const evidence: ReportMaterialEvidence[] = [];
  const byTask = new Map<string, RoadmapTask | null>();
  for (const task of roadmap) {
    const id = canonicalGoalTaskId(task.planId);
    if (id) byTask.set(id, byTask.has(id) ? null : task);
  }
  const progressMap = new Map<string, { date: string; goal: string; plan: string; id: string; count: number; forceConfirm: boolean }>();
  const taskLinks = new Map<string, { goal: GoalItem; plan: GoalPlan } | null>();
  for (const goal of goals) for (const plan of goal.plans ?? []) {
    for (const taskId of new Set(plan.taskIds)) {
      const id = canonicalGoalTaskId(taskId);
      if (id) taskLinks.set(id, taskLinks.has(id) ? null : { goal, plan });
    }
  }
  const allow = createMaterialPermissionResolver(policy);
  for (const meta of metadata) {
    const id = canonicalGoalTaskId(meta.planId);
    const task = id ? byTask.get(id) : undefined;
    const date = materialDate(meta.completedAt);
    if (!id || !task?.done || meta.state !== 'done' || !date || date < fromDate || date > toDate ||
        (meta.sourceRecordId !== null && privateSourceIds.has(meta.sourceRecordId))) continue;
    if (!safeMaterialTitle(task.displayName)) continue;
    const source = meta.dueTime ? 'timed_completed' : 'completed';
    const title = task.displayName;
    const time = calendarTime(meta.completedAt ?? undefined);
    const description = time ? '实际完成时间 ' + time : '已记录实际完成日期';
    evidence.push({ date, policySource: source, identity: id, title, description, planId: id });
    const link = taskLinks.get(id);
    const permission = allow({ source, audience, sourceId: materialSourceId(source, id) });
    if (!link || permission === 'deny') continue;
    const goal = safeMaterialTitle(link.goal.title, 80), plan = safeMaterialTitle(link.plan.title, 60);
    if (!goal || !plan) continue;
    const progressId = JSON.stringify([link.goal.id, link.plan.id]);
    const progressKey = JSON.stringify([date, progressId]);
    const old = progressMap.get(progressKey);
    if (old) {
      old.count++;
      old.forceConfirm ||= permission === 'confirm_each_time';
    } else progressMap.set(progressKey, { id: progressId, date, goal, plan, count: 1, forceConfirm: permission === 'confirm_each_time' });
  }
  for (const progress of progressMap.values()) {
    evidence.push({ date: progress.date, policySource: 'goal_progress', identity: progress.id, title: progress.goal + ' / ' + progress.plan,
      qualifier: 'goal_activity_only', description: '根据当前关联记录，此日实际完成相关待办 ' + progress.count + ' 项；不等于历史完成率', forceConfirm: progress.forceConfirm });
  }
  return evidence;
}

export function personalMiscEvidence(reading: readonly ReadingItem[], habitScores: Record<string, number | undefined> | undefined):
ReportMaterialEvidence[] {
  const result: ReportMaterialEvidence[] = [];
  for (const item of reading) {
    if (item.tags.some(tag => privateTag.test(tag.trim()))) continue;
    result.push({ date: item.date, policySource: 'reading', identity: item.id, title: item.title,
      qualifier: 'reading_bookmark', description: '当日收藏；不据此认定已读完' });
  }
  for (const [date, score] of Object.entries(habitScores ?? {})) {
    if (isDailyScore(date, score)) result.push({ date, policySource: 'habit', identity: date,
      title: '个人状态自评 ' + score + '/10' });
  }
  return result;
}
