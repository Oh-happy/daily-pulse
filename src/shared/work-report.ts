import type { ReportKind } from './types';

export function workReportPath(kind: ReportKind, period: string): string {
  return `${kind === 'daily' ? 'Daily' : kind === 'weekly' ? 'Weekly' : kind === 'yearly' ? 'Annual' : kind === 'quarterly' ? 'Quarterly' : 'Monthly'}/${period}.report.md`;
}

/** A storage guard, not an export label. It follows the file across rename/copy. */
export const WORKDESK_LOCAL_REPORT_MARKER = '<!-- DailyPulse:workdesk-local-report -->';

/** Personal reviews are still regular dual-zone documents on this desktop.
 * Keep the outbound marker in their first two lines, including YAML comments
 * for Obsidian/frontmatter compatibility. */
export const PERSONAL_LOCAL_REVIEW_MARKER = '<!-- DailyPulse:local-personal-review -->';
export const PERSONAL_LOCAL_REVIEW_YAML_MARKER = '# DailyPulse:local-personal-review';
export const LOCAL_ONLY_REPORT_PREFIX_BYTES = 128;

export function isPersonalLocalReview(raw: string | null | undefined): boolean {
  const prefix = raw?.replace(/^\uFEFF/, '') ?? '';
  return prefix.startsWith(PERSONAL_LOCAL_REVIEW_MARKER) ||
    prefix.startsWith('---\n' + PERSONAL_LOCAL_REVIEW_YAML_MARKER) ||
    prefix.startsWith('---\r\n' + PERSONAL_LOCAL_REVIEW_YAML_MARKER);
}

export function hasLocalOnlyReportPrefix(raw: string): boolean {
  return raw.replace(/^\uFEFF/, '').startsWith(WORKDESK_LOCAL_REPORT_MARKER) || isPersonalLocalReview(raw);
}

export function markPersonalLocalReview(markdown: string): string {
  if (isPersonalLocalReview(markdown)) return markdown;
  const bom = markdown.startsWith('\uFEFF') ? '\uFEFF' : '';
  const raw = markdown.slice(bom.length);
  const opening = /^---(\r?\n)/.exec(raw);
  return opening
    ? bom + opening[0] + PERSONAL_LOCAL_REVIEW_YAML_MARKER + opening[1] + raw.slice(opening[0].length)
    : bom + PERSONAL_LOCAL_REVIEW_MARKER + (raw.includes('\r\n') ? '\r\n' : '\n') + raw;
}

export function markLocalWorkdeskReport(markdown: string): string {
  return markdown.startsWith(WORKDESK_LOCAL_REPORT_MARKER)
    ? markdown
    : WORKDESK_LOCAL_REPORT_MARKER + '\n' + markdown;
}

export function stripLocalWorkdeskReportMarker(markdown: string): string {
  return markdown.startsWith(WORKDESK_LOCAL_REPORT_MARKER)
    ? markdown.slice(WORKDESK_LOCAL_REPORT_MARKER.length).replace(/^\r?\n/, '')
    : markdown;
}
