import { expect, it, vi } from 'vitest';
import { initialReflection } from '@shared/initial-reflection';
import { buildDailyTemplate, buildMonthlyTemplate, parseDualZoneMarkdown } from '@main/markdown';

const reportModule = '../../../src/renderer/lib/work-report';
const editorModule = '../../../src/renderer/lib/editor-state';
const { readWorkReport, reportView, workReportLabel } = await import(reportModule);
const { reconcileExternalSnapshot } = await import(editorModule);

it.each(['daily', 'monthly'] as const)('switches %s content without substituting the other version', kind => {
  const empty = { path: 'x.report.md', content: '' };
  const work = { ...empty, content: 'work' };
  expect(reportView(kind, 'private', empty)).toEqual({
    content: '', emptyTitle: '还没有生成工作汇报版', emptyAction: '立即生成工作汇报版'
  });
  expect(workReportLabel(empty)).toBe('生成工作汇报版');
  expect(workReportLabel(work)).toBe('重新生成工作汇报');
  expect(reportView(kind, '', work).content).toBe('work');
  expect(reportView(kind, 'private', work).content).toBe('work');
  expect(reportView(kind, 'private').content).toBe('private');
  expect(reportView(kind, 'private', { path: empty.path }).content).toBe('');
});

it.each(['daily', 'monthly'] as const)('retains an unsaved %s draft when generation creates the main document', kind => {
  const raw = kind === 'daily' ? buildDailyTemplate('2026-12-28', 'AI') : buildMonthlyTemplate('2026-12', 'AI');
  const doc = parseDualZoneMarkdown(raw);
  const prev = { base: { body: initialReflection[kind], ai: '' }, text: 'unsaved', conflict: false };
  const { draft } = reconcileExternalSnapshot(prev, { sha: doc.sha256, body: doc.userContent, ai: doc.aiContent });
  expect(draft).toMatchObject({ text: 'unsaved', conflict: false, base: { ai: 'AI', sha: doc.sha256 } });
});

it('discards late report responses after period or generation changes', async () => {
  const publish = vi.fn();
  let resolve!: (value: { content: string }) => void;
  const stop = readWorkReport('daily', '2026-12-27',
    () => new Promise<{ content: string }>(done => { resolve = done; }), publish, String);
  stop();
  readWorkReport('monthly', '2026-12', async () => null, publish, String);
  resolve({ content: 'stale' });
  await Promise.resolve();
  expect(publish).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledWith({ path: 'Monthly/2026-12.report.md', content: '' });
});
