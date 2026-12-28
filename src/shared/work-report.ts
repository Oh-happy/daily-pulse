import type { SummaryKind } from './types';

export function workReportPath(kind: SummaryKind, period: string): string {
  return `${kind === 'daily' ? 'Daily' : 'Monthly'}/${period}.report.md`;
}
