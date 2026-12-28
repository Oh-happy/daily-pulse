import type { ReportKind } from '@shared/types';
import { stripLocalWorkdeskReportMarker, workReportPath } from '@shared/work-report';

export interface WorkReport {
  path: string;
  content?: string;
  error?: string;
}

export function workReportLabel(report: WorkReport) {
  return report.content?.trim() ? '重新生成工作汇报' : '生成工作汇报版';
}

// Keep the report separate from the editable main document and its conflict hash.
export function readWorkReport(
  kind: ReportKind,
  period: string,
  read: (path: string) => Promise<{ content: string } | null>,
  publish: (report: WorkReport) => void,
  failure: (error: unknown) => string
) {
  const path = workReportPath(kind, period);
  let active = true;
  read(path).then(
    file => { if (active) publish({ path, content: stripLocalWorkdeskReportMarker(file?.content ?? '') }); },
    error => { if (active) publish({ path, error: failure(error) }); }
  );
  return () => { active = false; };
}

export function reportView(kind: ReportKind, personal: string, report?: WorkReport) {
  if (report) {
    return {
      content: report.content ?? '',
      emptyTitle: '还没有生成工作汇报版',
      emptyAction: '立即生成工作汇报版'
    };
  }
  const monthly = kind === 'monthly';
  const placeholder = monthly ? '_暂未生成月度 AI 总结_' : '_暂未生成 AI 总结_';
  return {
    content: personal.trim() === placeholder ? '' : personal,
    emptyTitle: kind === 'weekly' ? '本周还没有生成总结' : monthly ? '本月还没有生成月度大总结' : '今天还没有生成复盘简报',
    emptyAction: kind === 'weekly' ? '生成本周总结' : monthly ? '立即生成月度总结' : '立即生成今日复盘'
  };
}
