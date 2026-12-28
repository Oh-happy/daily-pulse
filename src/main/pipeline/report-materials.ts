import { MATERIAL_POLICY_DEFINITIONS, type MaterialAudience } from '@shared/material-policy';
import { AppError, ERROR_CODES, type AiGenerateResponse } from '@shared/types';
import type { WorkdeskMaterialItem, WorkdeskMaterialsInput, WorkdeskMaterialsPreview } from '@shared/types/workdesk';
import { MAX_WORKDESK_FACTS, workdeskFactLine, type WorkdeskGenerationConsent } from '@shared/workdesk-consent';
import { renderTemplate } from '../ai';
import { containsSensitiveMaterial, materialsForGeneration, type WorkdeskMaterialsReader } from '../workdesk/materials';

/** The main process binds a receipt to the current workspace and policy before every AI attempt. */
export type ReportMaterialPolicyGuard = (workspaceId: string, revision: number, contentRevision?: string) => void;
export interface ReportMaterialDependencies {
  workdeskMaterials?: WorkdeskMaterialsReader;
  assertMaterialPolicy?: ReportMaterialPolicyGuard;
}

type MaterialPeriod = Pick<WorkdeskMaterialsInput, 'audience' | 'fromDate' | 'toDate'>;
const NO_PERSONAL_FACTS = '本期没有符合当前选择或默认授权的可发送素材。';
export const PERSONAL_COVERAGE_NOTE =
  '只使用本期已授权的结构化素材。旧日报、上期报告和原始笔记可能混有已撤销或待确认的来源，未作为上下文纳入；缺少记录不表示没有开展工作。';

function scopeGuard(policy: ReportMaterialPolicyGuard | undefined, preview: WorkdeskMaterialsPreview | undefined) {
  return () => {
    if (!policy) return;
    const receipt = preview as (WorkdeskMaterialsPreview & { policyRevision?: number }) | undefined;
    if (!receipt?.workspaceId || !Number.isSafeInteger(receipt.policyRevision) || receipt.policyRevision! < 0 || !receipt.contentRevision) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '不能验证素材的当前工作区和授权，请重新打开素材中心。');
    }
    policy(receipt.workspaceId, receipt.policyRevision!, receipt.contentRevision);
  };
}

function approvedAtBoundary(item: WorkdeskMaterialItem, period: MaterialPeriod): boolean {
  if (!item.policySource || ['private_chat', 'attachment', 'credential'].includes(item.policySource) || !MATERIAL_POLICY_DEFINITIONS[item.policySource] ||
      MATERIAL_POLICY_DEFINITIONS[item.policySource].locked[period.audience as MaterialAudience] === true) {
    return false;
  }
  if (item.permission !== 'auto_select' && item.permission !== 'confirm_each_time') return false;
  if (!item.date || item.date < period.fromDate || item.date > period.toDate) return false;
  return !containsSensitiveMaterial(workdeskFactLine(item));
}

export async function resolveReportMaterials(
  deps: ReportMaterialDependencies,
  consent: WorkdeskGenerationConsent | undefined,
  period: MaterialPeriod
) {
  if (period.audience === 'work' || consent !== undefined) {
    if (consent && deps.assertMaterialPolicy && (!Number.isSafeInteger(consent.policyRevision) || !consent.contentRevision))
      throw new AppError(ERROR_CODES.INVALID_INPUT, '请重新打开素材中心确认最新授权。');
    const preview = await materialsForGeneration(deps.workdeskMaterials, consent, period);
    if (deps.assertMaterialPolicy && preview?.items.some(item => {
      if (item.id === 'manual' && !item.policySource && consent?.supplement) return false;
      return !approvedAtBoundary(item, period);
    })) throw new AppError(ERROR_CODES.INVALID_INPUT, '所选素材不符合当前授权或日期范围，请重新选择。');
    const assertAllowed = scopeGuard(deps.assertMaterialPolicy, preview);
    assertAllowed();
    return { governed: true, preview, assertAllowed };
  }

  // Legacy callers that do not register a workspace policy retain the existing API.
  // The main app always registers it, including the scheduler and mobile bridge.
  if (!deps.assertMaterialPolicy) return { governed: false, preview: undefined, assertAllowed: () => {} };
  if (!deps.workdeskMaterials)
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, '素材授权服务未就绪。');

  const local = await deps.workdeskMaterials({ ...period, suggestions: true });
  const chosen: WorkdeskMaterialItem[] = [];
  const seen = new Set<string>();
  let remaining = MAX_WORKDESK_FACTS;
  let omitted = false;
  for (const row of [...local.items, ...(local.candidates ?? [])]) {
    if (row.permission !== 'auto_select' || seen.has(row.id) || !approvedAtBoundary(row, period)) continue;
    const cost = workdeskFactLine(row).length + 1;
    if (chosen.length >= 500 || remaining < cost) {
      omitted = true;
      continue;
    }
    seen.add(row.id);
    remaining -= cost;
    chosen.push(row);
  }
  const preview = { ...local, items: chosen, candidates: [], blocked: [],
    ...(omitted && { warnings: [...(local.warnings ?? []), '可用素材超出本次长度预算，部分未发送。'] }) };
  const assertAllowed = scopeGuard(deps.assertMaterialPolicy, preview);
  assertAllowed();
  return { governed: true, preview, assertAllowed };
}

export function personalMaterialFacts(preview: WorkdeskMaterialsPreview | undefined): string {
  const days = new Set((preview?.items ?? []).map(item => item.date).filter(date => date && /^\d{4}-\d{2}-\d{2}$/.test(date)));
  return [PERSONAL_COVERAGE_NOTE, preview?.items.length
    ? '本次纳入 ' + preview.items.length + ' 条素材，有日期凭据覆盖 ' + days.size + ' 天。\n' +
      preview.items.map(workdeskFactLine).join('\n')
    : NO_PERSONAL_FACTS, ...(preview?.warnings ?? [])].join('\n\n');
}

export function actualReportUsage(usage: AiGenerateResponse['usage']): NonNullable<AiGenerateResponse['usage']> | null {
  if (!usage) return null;
  const fields = ['inputTokens', 'outputTokens', 'totalTokens'] as const;
  const valid = fields.filter(key => Number.isSafeInteger(usage[key]) && usage[key]! >= 0);
  if (!valid.length) return null;
  // Never invent or estimate provider-reported usage, including the total.
  return Object.fromEntries(valid.map(key => [key, usage[key]]));
}

/** Inject the confirmed block once regardless of how an editable template
 * places or repeats the facts placeholder. Legacy template semantics stay intact. */
export function renderReportTemplate(
  template: string,
  key: string,
  facts: string | undefined,
  variables: Record<string, string>
): string {
  if (!facts) return renderTemplate(template, variables);
  let present = false;
  const deduplicated = template.replace(new RegExp('\\{\\{' + key + '\\}\\}', 'gi'), match => {
    if (present) return '';
    present = true;
    return match;
  });
  const rendered = renderTemplate(deduplicated, { ...variables, [key]: facts });
  return present ? rendered : [rendered, '【本期已确认素材】', facts].join('\n\n');
}
