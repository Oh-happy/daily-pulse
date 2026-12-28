import type { ReportKind } from './types';

export function workReportPath(kind: ReportKind, period: string): string {
  return `${kind === 'daily' ? 'Daily' : kind === 'weekly' ? 'Weekly' : 'Monthly'}/${period}.report.md`;
}
