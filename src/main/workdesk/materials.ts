import { isIP } from 'node:net';
import {
  MAX_WORKDESK_EDIT_DESCRIPTION, MAX_WORKDESK_EDIT_TITLE, MAX_WORKDESK_FACTS, MAX_WORKDESK_SUPPLEMENT,
  workdeskFactLine, workdeskSelectionSnapshot, workdeskSupplementFact,
  type WorkdeskGenerationConsent, type WorkdeskGenerationEdit
} from '@shared/workdesk-consent';
import { isBlockedIp } from '../collectors/external/http-safety';
import { AppError, ERROR_CODES } from '@shared/types';
import {
  type WorkdeskMaterialItem,
  type WorkdeskMaterialsInput,
  type WorkdeskMaterialsPreview,
  type WorkdeskOutcome,
  type WorkdeskTaskMeta
} from '@shared/types/workdesk';
import { scrubSensitiveText, validateBrowserUrl } from '@shared/web-safety';
import { isValidDailyPeriodKey, type VaultManager } from '../markdown';
import { tasks, type RoadmapTask } from '../../renderer/lib/roadmap';

export type WorkdeskMaterialsReader = (input: WorkdeskMaterialsInput) => Promise<WorkdeskMaterialsPreview>;
interface MaterialsRepository {
  listOutcomes(workspaceId: string, filter: {
    fromDate?: string; toDate?: string; limit?: number; offset?: number;
  }): WorkdeskOutcome[];
  listTaskMeta(workspaceId: string): WorkdeskTaskMeta[];
}

const audienceName = { local: '本地素材', personal: '个人复盘素材', work: '工作汇报素材' };
const groupName = { outcome: '成果', completed: '已完成任务', follow_up: '待跟进' };
const PAGE = 500;

export function materialDate(value?: string | null): string | undefined {
  if (!value) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return isValidDailyPeriodKey(value) ? value : undefined;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return undefined;
  return [String(time.getFullYear()).padStart(4, '0'), String(time.getMonth() + 1).padStart(2, '0'),
    String(time.getDate()).padStart(2, '0')].join('-');
}

/** No network resolution: the material preview is entirely offline. */
export function containsSensitiveMaterial(raw: string): boolean {
  const scrubbed = scrubSensitiveText(raw);
  if (/\[REDACTED(?:_\w+)?\]/i.test(raw)) return true;
  if (scrubbed !== raw &&
      // Normalization of a plain HTTP(S) URL is not in itself a sensitive value.
      /\[REDACTED(?:_\w+)?\]/i.test(scrubbed)) return true;
  if (/(?:\bapi\s+key|密码|口令|密钥|访问令牌|身份证)\s*[:=：]\s*\S/i.test(raw)) return true;
  if (/(?:\blocalhost\b|\b[a-z0-9.-]+\.(?:local|lan|internal|intranet)\b)/i.test(raw)) return true;
  const bareIps = raw.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? [];
  if (bareIps.some(ip => isIP(ip) !== 0 && isBlockedIp(ip))) return true;
  if (/\b(?:file|ssh|smb):\/\/|(?:^|[\s("'《])(?:\/(?:Users|home|Volumes|private)\/|[A-Z]:\\)/i.test(raw)) return true;
  if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(raw) ||
      /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/.test(raw) ||
      /(?<!\d)\d{17}[\dXx](?!\d)/.test(raw)) return true;
  const addresses = raw.match(/https?:\/\/[^\s<>"'）)\]，、；。]+/gi) ?? [];
  return addresses.some(address => {
    try {
      const url = new URL(validateBrowserUrl(address));
      const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (url.protocol !== 'https:' ||
        (isIP(host) !== 0 && isBlockedIp(host)) ||
        (!host.includes('.') && isIP(host) === 0) ||
        /(?:^|\.)(?:localhost|local|lan|internal|corp|intranet)$/.test(host)) return true;
      return Array.from(url.searchParams.keys()).some(key =>
        /token|auth|code|sig|ticket|key|secret|session|password|credential|jwt|cookie|nonce|state|sso|expires/i.test(key));
    } catch { return true; }
  });
}

function compact(value: string, limit: number) {
  const clean = scrubSensitiveText(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length <= limit ? clean : clean.slice(0, limit - 1) + '…';
}

const markdownEscape = (value: string) => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/[\\`*_{}\[\]|]/g, '\\$&');

export function selectWorkdeskMaterials(
  input: WorkdeskMaterialsInput,
  outcomes: readonly WorkdeskOutcome[],
  taskMeta: readonly WorkdeskTaskMeta[] = [],
  roadmap: readonly RoadmapTask[] = []
): WorkdeskMaterialsPreview {
  if (!input || !isValidDailyPeriodKey(input.fromDate) || !isValidDailyPeriodKey(input.toDate) ||
      input.fromDate > input.toDate || !Object.hasOwn(audienceName, input.audience))
    throw new AppError(ERROR_CODES.INVALID_INPUT, '素材日期范围或可见性无效');
  const within = (date?: string): date is string =>
    Boolean(date && date >= input.fromDate && date <= input.toDate);
  const excluded = new Set(input.excludeIds ?? []);
  const blocked: NonNullable<WorkdeskMaterialsPreview['blocked']> = [];
  const items: WorkdeskMaterialItem[] = [];
  const seen = new Set<string>();
  const withOutcome = new Set<string>();
  for (const outcome of outcomes) {
    const date = materialDate(outcome.occurredAt);
    if (!within(date)) continue; // Never guess historic dates from creation time.
    if (input.audience === 'work' && outcome.visibility !== 'work') continue;
    if (input.audience === 'personal' && !['personal', 'work'].includes(outcome.visibility)) continue;
    const id = outcome.id;
    if (seen.has(id)) continue;
    seen.add(id);
    if (outcome.planId) withOutcome.add(outcome.planId);
    if (excluded.has(id)) continue;

    // Explicit allowlist: no sourceRecordId, original messages, background, private reflections or attachments.
    const fields: [string, string][] = [
      ['标题', outcome.title], ['贡献', outcome.contribution], ['效果', outcome.result],
      ['证据', outcome.evidence ?? ''], ['单位', outcome.metric?.unit ?? ''],
      ['统计口径', outcome.metric?.basis ?? '']
    ];
    const sensitive = fields.filter(([, value]) => containsSensitiveMaterial(value)).map(([key]) => key);
    if (sensitive.length) { blocked.push({ id, fields: sensitive, planId: outcome.planId }); continue; }
    const metric = outcome.metric;
    const parts = [compact(outcome.contribution, 420), compact(outcome.result, 420)];
    if (metric && Number.isFinite(metric.before) && Number.isFinite(metric.after)) {
      parts.push(`量化：${metric.before} → ${metric.after}${compact(metric.unit, 28)}${metric.basis ? '（' + compact(metric.basis, 120) + '）' : ''}`);
    }
    if (outcome.evidence) parts.push('证据：' + compact(outcome.evidence, 200));
    items.push({
      id, kind: 'outcome', date, title: compact(outcome.title, 150),
      description: [...new Set(parts.filter(Boolean))].join('；'),
      highlight: outcome.highlight, planId: outcome.planId
    });
  }

  // Bare plans have no outbound visibility grants. Only today's local view may show them.
  if (input.audience === 'local') {
    const byPlan = new Map<string, RoadmapTask>();
    const duplicate = new Set<string>();
    for (const task of roadmap) {
      if (!task.planId) continue;
      if (byPlan.has(task.planId)) duplicate.add(task.planId);
      byPlan.set(task.planId, task);
    }
    for (const meta of taskMeta) {
      const task = byPlan.get(meta.planId);
      if (!task || duplicate.has(meta.planId)) continue;
      const completed = task.done;
      const date = materialDate(completed ? meta.completedAt : meta.followUpAt);
      if (!within(date) || (!completed && meta.state !== 'waiting') || (completed && withOutcome.has(meta.planId))) continue;
      const kind = completed ? 'completed' : 'follow_up';
      const id = kind + ':' + meta.planId;
      if (excluded.has(id) || seen.has(id)) continue;
      seen.add(id);
      if (containsSensitiveMaterial(task.displayName)) { blocked.push({ id, fields: ['标题'], planId: meta.planId }); continue; }
      items.push({ id, title: compact(task.displayName, 150), date, kind, planId: meta.planId });
    }
  }

  items.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || a.id.localeCompare(b.id));
  return { items, ...formatMaterialsPreview(input, items), blocked };
}

export function formatMaterialsPreview(input: WorkdeskMaterialsInput, items: WorkdeskMaterialItem[]) {
  const header = `${audienceName[input.audience]} · ${input.fromDate}${input.fromDate !== input.toDate ? ' 至 ' + input.toDate : ''}`;
  const markdown = ['# ' + header];
  const text = [header];
  const groups: { kind: WorkdeskMaterialItem['kind']; label: string; rows: WorkdeskMaterialItem[] }[] = [
    { kind: 'outcome', label: '成果 · 亮点', rows: items.filter(i => i.kind === 'outcome' && i.highlight) },
    { kind: 'outcome', label: '成果 · 未分类', rows: items.filter(i => i.kind === 'outcome' && !i.highlight) },
    ...(['completed', 'follow_up'] as const).map(kind => ({ kind, label: groupName[kind], rows: items.filter(i => i.kind === kind) }))
  ];
  for (const { label, rows } of groups) {
    if (!rows.length) continue;
    markdown.push('', '## ' + label);
    text.push('', label);
    for (const item of rows) {
      const line = `${item.date ?? ''}｜${item.title}${item.description ? '：' + item.description : ''}`;
      text.push(line);
      markdown.push('- ' + markdownEscape(line));
    }
  }
  return { markdown: markdown.join('\n'), text: text.join('\n') };
}

export async function previewWorkdeskMaterials(
  repo: MaterialsRepository,
  vaultManager: Pick<VaultManager, 'readRawFile'> | undefined,
  workspaceId: string,
  input: WorkdeskMaterialsInput
): Promise<WorkdeskMaterialsPreview> {
  const outcomes: WorkdeskOutcome[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = repo.listOutcomes(workspaceId, { fromDate: input.fromDate, toDate: input.toDate, limit: PAGE, offset });
    outcomes.push(...page);
    if (page.length < PAGE) break;
  }
  if (input.audience !== 'local' || !vaultManager) return selectWorkdeskMaterials(input, outcomes);
  const file = await vaultManager.readRawFile('Plans/roadmap.md');
  return selectWorkdeskMaterials(input, outcomes, repo.listTaskMeta(workspaceId), tasks(file?.content ?? ''));
}

/** Enforce a deterministic budget after projection; never include private rows at this boundary. */
export function formatWorkdeskFacts(preview?: WorkdeskMaterialsPreview, maxChars = MAX_WORKDESK_FACTS): string {
  if (preview?.blocked?.length) {
    const fields = [...new Set(preview.blocked.flatMap(item => item.fields))].join('、');
    throw new AppError(ERROR_CODES.INVALID_INPUT, `工作素材有 ${preview.blocked.length} 项命中隐私检查（${fields}）。请在「查看素材」定位并修改成果后再生成。`);
  }
  if (!preview?.items.length) return '本期暂无已授权的工作成果素材。缺失的工作事实不得推测。';
  const lines: string[] = [];
  let remaining = maxChars;
  for (const item of preview.items) {
    const line = workdeskFactLine(item);
    if (line.length + 1 > remaining) break;
    lines.push(line);
    remaining -= line.length + 1;
  }
  const omitted = preview.items.length - lines.length;
  if (omitted) lines.push(`- 其余 ${omitted} 项按长度预算省略。`);
  return lines.join('\n');
}

export interface WorkdeskPrivateSnapshot {
  workspaceId: string;
  planIds: ReadonlySet<string>;
  /** Current workspace's live tracked plans (not unrelated or deleted historical IDs). */
  expectedPlanIds?: ReadonlySet<string>;
}
export type WorkdeskPrivatePlanSnapshot = () => WorkdeskPrivateSnapshot | Promise<WorkdeskPrivateSnapshot>;

function projectSafeRoadmap(markdown: string, privateIds: ReadonlySet<string>, expectedIds: ReadonlySet<string>) {
  const ids = new Set([...privateIds].map(id => id.toLowerCase()));
  const expected = new Set([...expectedIds].map(id => id.toLowerCase()));
  const marker = /<!--\s*plan-id:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\s*-->/gi;
  const lines = markdown.split(/\r?\n/);
  const counts = new Map<string, number>();
  const parsed = tasks(markdown);
  for (const row of parsed) {
    if (!row.planId) continue;
    const id = row.planId.toLowerCase();
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  // A live private row lost its stable ID, was externally duplicated or is malformed.
  if ([...expected].some(id => counts.get(id) !== 1)) return null;
  const projected: string[] = [];
  for (const row of parsed) {
    const markers = [...lines[row.index].matchAll(marker)].map(m => m[1].toLowerCase());
    const id = row.planId?.toLowerCase();
    if (markers.some(m => ids.has(m)) || (id && ids.has(id))) continue;
    if (id && counts.get(id) !== 1) continue;
    if (markers.length > 1 || (markers.length && markers[0] !== id)) continue;
    // Unmarked rows are ambiguous if private tasks exist elsewhere (removed/replaced marker).
    if (!id && ids.size) continue;
    // Never send the group heading, comment, continuation lines or arbitrary Markdown.
    const rawTitle = row.displayName;
    if (/<!--[\s\S]*?-->|<!--|-->|plan-id\s*:/i.test(rawTitle) || containsSensitiveMaterial(rawTitle)) continue;
    const title = compact(rawTitle, 300);
    if (title) projected.push(`- [${row.done ? 'x' : ' '}] ${title}${row.dueDate ? ' 📅 '+row.dueDate : ''}`);
  }
  return projected.join('\n') || null;
}

/** Snapshot before reading, snapshot after reading, fail closed on scope drift. */
export async function readRoadmapForModel(
  readMarkdown: () => Promise<string | null>,
  snapshot?: WorkdeskPrivatePlanSnapshot
): Promise<string | null> {
  try {
    if (!snapshot) return await readMarkdown();
    const start = await snapshot();
    const before = { workspaceId: start.workspaceId, ids: new Set(start.planIds), expected: new Set(start.expectedPlanIds ?? []) };
    const markdown = await readMarkdown();
    const after = await snapshot();
    if (before.workspaceId !== after.workspaceId || !markdown) return null;
    return projectSafeRoadmap(markdown,
      new Set([...before.ids, ...after.planIds]), new Set([...before.expected, ...(after.expectedPlanIds ?? [])]));
  } catch {
    return null; // Privacy lookup or data read failure must not expose the unfiltered file.
  }
}

/** Work material authorization does not authorize Git publication. */
export function assertWorkdeskWorkReportLocal(
  preview: WorkdeskMaterialsPreview | undefined,
  gitEnabled: boolean | undefined
) {
  if (preview?.items.length && gitEnabled) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '当前知识库已启用 Git 同步。为避免自动发布工作素材，请使用「查看素材」复制或导出到本地，不在该知识库生成工作汇报。');
  }
}

export function validateWorkdeskGenerationConsent(value: unknown): WorkdeskGenerationConsent | undefined {
  if (value === undefined) return;
  const v = value as Partial<WorkdeskGenerationConsent> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) ||
      typeof v.workspaceId !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(v.workspaceId) ||
      typeof v.fromDate !== 'string' || !isValidDailyPeriodKey(v.fromDate) ||
      typeof v.toDate !== 'string' || !isValidDailyPeriodKey(v.toDate) || v.fromDate > v.toDate ||
      (v.audience !== 'work' && v.audience !== 'personal') ||
      !Array.isArray(v.ids) || v.ids.length > 500 ||
      !Array.from(v.ids).every(id => typeof id === 'string' && /^[a-zA-Z0-9._:@-]{1,128}$/.test(id)) ||
      new Set(v.ids).size !== v.ids.length ||
      typeof v.snapshot !== 'string' || v.snapshot.length > 300_000 ||
      (v.policyRevision !== undefined && (!Number.isSafeInteger(v.policyRevision) || v.policyRevision < 0)))
    throw new AppError(ERROR_CODES.INVALID_INPUT, '素材确认参数无效');
  // Allow normal tabs and paragraph breaks in descriptions, not control characters.
  const invalidControl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
  if (v.supplement !== undefined && (typeof v.supplement !== 'string' || v.supplement.length > MAX_WORKDESK_SUPPLEMENT ||
      invalidControl.test(v.supplement) || containsSensitiveMaterial(v.supplement)))
    throw new AppError(ERROR_CODES.INVALID_INPUT, '请检查补充成果的长度和敏感信息');
  let edits: WorkdeskGenerationEdit[] | undefined;
  if (v.edits !== undefined) {
    if (!Array.isArray(v.edits) || v.edits.length > v.ids.length)
      throw new AppError(ERROR_CODES.INVALID_INPUT, '编辑素材必须属于本次已选项');
    const selected = new Set(v.ids);
    const seen = new Set<string>();
    edits = Array.from(v.edits, edit => {
      if (!edit || typeof edit !== 'object' || Array.isArray(edit) ||
          typeof edit.id !== 'string' || !selected.has(edit.id) || seen.has(edit.id))
        throw new AppError(ERROR_CODES.INVALID_INPUT, '编辑素材必须唯一且属于本次已选项');
      if (typeof edit.title !== 'string' || !edit.title.trim() || edit.title.length > MAX_WORKDESK_EDIT_TITLE ||
          /[\r\n\u2028\u2029]/.test(edit.title) || invalidControl.test(edit.title) ||
          (edit.description !== undefined && (typeof edit.description !== 'string' ||
            edit.description.length > MAX_WORKDESK_EDIT_DESCRIPTION || invalidControl.test(edit.description))))
        throw new AppError(ERROR_CODES.INVALID_INPUT, '请检查素材标题和描述的长度及格式');
      const title = edit.title.trim();
      const description = edit.description?.trim() || undefined;
      if (containsSensitiveMaterial([title, description].filter(Boolean).join(' ')))
        throw new AppError(ERROR_CODES.INVALID_INPUT, '编辑素材命中敏感信息检查，请修改后重试');
      seen.add(edit.id);
      return { id: edit.id, title, description };
    });
  }
  if (v.contentRevision !== undefined && (typeof v.contentRevision !== 'string' ||
      v.contentRevision.length < 1 || v.contentRevision.length > 128 || !/^[a-zA-Z0-9:_-]+$/.test(v.contentRevision)))
    throw new AppError(ERROR_CODES.INVALID_INPUT, '素材内容版本无效，请重新打开素材中心。');
  return {
    supplement: v.supplement?.trim(), workspaceId: v.workspaceId, fromDate: v.fromDate, toDate: v.toDate,
    audience: v.audience, ids: v.ids, snapshot: v.snapshot, ...(edits ? { edits } : {}),
    ...(v.policyRevision !== undefined ? { policyRevision: v.policyRevision } : {}),
    ...(v.contentRevision !== undefined ? { contentRevision: v.contentRevision } : {})
  };
}

export async function materialsForGeneration(
  reader: WorkdeskMaterialsReader | undefined,
  consentValue: WorkdeskGenerationConsent | undefined,
  query: WorkdeskMaterialsInput
): Promise<WorkdeskMaterialsPreview | undefined> {
  const consent = validateWorkdeskGenerationConsent(consentValue);
  if (!consent) {
    if (query.audience === 'work')
      throw new AppError(ERROR_CODES.INVALID_INPUT, '请先确认本次工作汇报素材，至少选择或补充一项成果');
    return undefined;
  }
  if (query.audience === 'local' || consent.audience !== query.audience)
    throw new AppError(ERROR_CODES.INVALID_INPUT, '素材用途已变化，请重新选择');
  if (!reader || consent.fromDate !== query.fromDate || consent.toDate !== query.toDate)
    throw new AppError(ERROR_CODES.INVALID_INPUT, '素材确认的范围已变化，请重新选择');
  if (!consent.ids.length && !consent.supplement)
    throw new AppError(ERROR_CODES.INVALID_INPUT, '请至少选择或补充一项成果');
  // Preview may attach duplicate provenance even to approved outcomes, so re-read
  // the same projection for every selected ID (manual-only requests need no candidates).
  const preview = await reader(consent.ids.length ? { ...query, suggestions: true } : query);
  if (preview.workspaceId !== consent.workspaceId)
    throw new AppError(ERROR_CODES.INVALID_INPUT, '素材工作区已变化，请重新选择');
  if ((preview.policyRevision !== undefined || consent.policyRevision !== undefined) && preview.policyRevision !== consent.policyRevision)
    throw new AppError(ERROR_CODES.INVALID_INPUT, '素材授权已变化，请重新选择');
  if (consent.contentRevision !== undefined && preview.contentRevision !== consent.contentRevision)
    throw new AppError(ERROR_CODES.INVALID_INPUT, '素材内容已变化，请重新选择');
  const ids = new Set(consent.ids);
  const original = [...preview.items, ...(preview.candidates ?? [])].filter(item => ids.has(item.id) && item.permission !== 'deny' && item.date && item.date >= query.fromDate && item.date <= query.toDate &&
    (preview.policyRevision === undefined || item.permission === 'auto_select' || item.permission === 'confirm_each_time'));
  const originalsById = new Map(original.map(item => [item.id, item]));
  const blocked = (preview.blocked ?? []).some(item => ids.has(item.id));
  if (blocked || original.length !== ids.size || originalsById.size !== ids.size ||
      workdeskSelectionSnapshot(original) !== consent.snapshot)
    throw new AppError(ERROR_CODES.INVALID_INPUT, '所选素材的内容或权限已变化，请重新选择');
  const edits = new Map((consent.edits ?? []).map(edit => [edit.id, edit]));
  // Preserve the user's preview order and don't mutate local source records.
  const items = consent.ids.map(id => {
    const item = originalsById.get(id)!;
    const edit = edits.get(id);
    return edit ? { ...item, title: edit.title, description: edit.description } : item;
  });
  if (consent.supplement) items.push(workdeskSupplementFact(query.fromDate, query.toDate, consent.supplement));
  if (items.reduce((sum, item) => sum + workdeskFactLine(item).length + 1, 0) > MAX_WORKDESK_FACTS)
    throw new AppError(ERROR_CODES.INVALID_INPUT, '素材过长，请精简后再生成');
  return { items, blocked: [], markdown: '', text: '', workspaceId: preview.workspaceId, policyRevision: preview.policyRevision, contentRevision: preview.contentRevision };
}

export function assertWorkdeskDestination(preview: WorkdeskMaterialsPreview | undefined,
  workReport: boolean, config: { storageMode?: string; gitSync?: { enabled?: boolean } } | undefined) {
  if (!preview?.items.length) return;
  assertWorkdeskWorkReportLocal(preview, config?.gitSync?.enabled);
  if (!workReport && (!config || (config.storageMode ?? 'local') !== 'local'))
    throw new AppError(ERROR_CODES.INVALID_INPUT, '个人素材仅允许在非同步本地模式手动生成');
}
