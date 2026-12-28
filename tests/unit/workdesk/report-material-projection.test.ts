import { expect, it, vi } from 'vitest';
import { CollectorRegistry, result } from '@main/collectors/registry';
import type { CollectorRepository } from '@main/storage/repositories/collector.repo';
import { materialsForGeneration, selectWorkdeskMaterials, type WorkdeskMaterialsReader } from '@main/workdesk/materials';
import {
  completedTaskEvidence, materialSourceId, projectReportMaterialEvidence,
  readReportSnapshots, scopedNoteEvidence, scopedSnapshotEvidence, type ReportMaterialEvidence
} from '@main/workdesk/report-candidates';
import { workdeskFactLine, workdeskSelectionSnapshot } from '@shared/workdesk-consent';
import { materialPolicyDefaults } from '@shared/material-policy';
import type { CollectedItem, CollectorResult } from '@shared/types/collector';
import type { WorkdeskEvent, WorkdeskOutcome, WorkdeskTaskMeta } from '@shared/types/workdesk';
import { tasks } from '../../../src/renderer/lib/roadmap';

const date = '2026-12-29';
const iso = new Date(2026, 11, 29, 15, 30).toISOString();
const query = { fromDate: date, toDate: date, audience: 'work' as const };
const workspaceId = 'some-workspace';
const git = (id: string, title = '梳理发布流程'): ReportMaterialEvidence =>
  ({ date, policySource: 'git', identity: '/Users/private/' + id, title, description: '归属尚待核实', forceConfirm: true });
const taskId = '00000000-0000-4000-8000-000000000003';
const taskId2 = '00000000-0000-4000-8000-000000000004';
const meta = (planId: string, overrides: Partial<WorkdeskTaskMeta> = {}): WorkdeskTaskMeta => ({
  planId, state: 'done', completedAt: iso, revision: 1, dueTime: null, sourceRecordId: null,
  followUpAt: null, timezone: null, waitingFor: null, ...overrides
});
const snapshot = (collectorId: CollectorResult['collectorId'], items: CollectedItem[], extra: Partial<CollectorResult> = {}):
CollectorResult => ({ collectorId, targetDate: date, collectedAt: iso, items, materialWorkspaceId: workspaceId,
  status: 'success', stats: {}, warnings: [], ...extra });

it('never merges denied provenance or hard-denied personal data; unknown Git attribution stays manual', () => {
  const policy = materialPolicyDefaults(workspaceId);
  const unknown = git('unknown');
  const sourceId = materialSourceId('git', unknown.identity);
  policy.sources.git.work = 'auto_select';
  policy.sources.meeting.work = 'deny';
  const evidence: ReportMaterialEvidence[] = [unknown,
    { ...unknown, policySource: 'meeting', description: 'DENIED MEETING DETAIL' },
    { ...unknown, policySource: 'private_chat', description: 'PRIVATE CHAT' },
    { ...unknown, policySource: 'app_usage', description: 'PRIVATE APP' },
    { ...unknown, identity: 'secret-item', title: 'token=REDACTED_TEST_SECRET' },
    { ...unknown, identity: 'scrubbed', title: '访问令牌：[REDACTED]' }
  ];
  const work = projectReportMaterialEvidence([], evidence, 'work', policy, query);
  expect(work.candidates).toEqual([expect.objectContaining({ sourceId, permission: 'confirm_each_time',
    relatedSources: [expect.objectContaining({ source: 'git', sourceId })]
  })]);
  expect(work.excludedByPolicy).toBe(3);
  expect(JSON.stringify(work)).not.toMatch(/DENIED MEETING DETAIL|PRIVATE CHAT|PRIVATE APP|Users\/private|REDACTED/);
});

it('retains independently authorized rows and conservative cross-source matches without copying other content', () => {
  const policy = materialPolicyDefaults(workspaceId);
  const done = { date, title: ' 梳理 发布流程。 ', identity: taskId, planId: taskId, policySource: 'completed' as const };
  const other = { ...git('independent'), title: '梳理试点方案' };
  const records = [git('matched'), done, other];
  const once = projectReportMaterialEvidence([], records, 'work', policy, query);
  expect(once.candidates).toHaveLength(2);
  expect(once.candidates.find(row => row.policySource === 'completed')).toMatchObject({
    description: undefined, relatedSources: [
      expect.objectContaining({ source: 'completed' }), expect.objectContaining({ source: 'git' })
    ]
  });
  expect(projectReportMaterialEvidence([], records.slice().reverse(), 'work', policy, query)).toEqual(once);
  expect(projectReportMaterialEvidence([], [...records, git('also-matched')], 'work', policy, query).candidates).toHaveLength(4);
  policy.sources.completed.work = 'auto_select';
  expect(projectReportMaterialEvidence([], records, 'work', policy, query).candidates).toHaveLength(3);
});

it('keeps source IDs stable across days, includes project permissions, and discloses no raw paths or session IDs', () => {
  const policy = materialPolicyDefaults(workspaceId);
  const entry: ReportMaterialEvidence = { date, identity: 'provider/transcript/raw-session-id', projectIdentity: '/Users/raw-project',
    projectLabel: '测试项目', policySource: 'ai_codex', title: '梳理采集逻辑', workStatus: 'requested', turnCount: 2 };
  const later = '2026-12-30';
  const out = projectReportMaterialEvidence([], [entry, { ...entry, date: later }], 'work', policy, { ...query, toDate: later });
  const [a, b] = out.candidates;
  expect(a.sourceId).toBe(b.sourceId);
  expect(a.id).not.toBe(b.id);
  expect(a).toMatchObject({ projectSourceId: expect.stringMatching(/^project:[a-f0-9]{64}$/u), workStatus: 'requested', turnCount: 2 });
  expect(JSON.stringify(out)).not.toMatch(/raw-session-id|\/Users\/raw-project/);
  expect(workdeskFactLine({ ...a, description: '编辑后的表述' })).toContain('未核实执行或交付');
  policy.overrides.push({ audience: 'work', source: 'ai_codex', sourceId: a.sourceId!, permission: 'auto_select' },
    { audience: 'work', source: 'ai_codex', sourceId: a.projectSourceId!, permission: 'deny' });
  expect(projectReportMaterialEvidence([], [entry], 'work', policy, query).candidates).toEqual([]);
});

it('does not broaden outcome visibility by changing a source default', () => {
  const base: WorkdeskOutcome = { id: 'local-one', title: '私人记录', result: '私有成果', contribution: '贡献',
    visibility: 'local', highlight: true, reviewState: 'accepted', occurredAt: iso, revision: 1, createdAt: iso, updatedAt: iso };
  const selected = selectWorkdeskMaterials(query, [base, { ...base, id: 'work-one', visibility: 'work', title: '已授权' }]);
  expect(selected.items.map(i => i.id)).toEqual(['work-one']);
  const policy = materialPolicyDefaults(workspaceId);
  policy.sources.outcome.work = 'deny';
  expect(projectReportMaterialEvidence(selected.items, [], 'work', policy, query).items).toEqual([]);
});

it('distinguishes completed timed work and includes goal progress only for eligible completions', () => {
  const roadmap = tasks(`## 任务\n- [x] 已完成的限时待办 <!-- plan-id:${taskId} -->\n- [x] 私密来源 <!-- plan-id:${taskId2} -->`);
  const goal = { id: 'goal-id', title: '提升工程能力', status: 'active' as const, horizon: 'monthly' as const, steps: [],
    plans: [{ id: 'plan-id', title: '加强练习', taskIds: [taskId, taskId2] }] };
  const policy = materialPolicyDefaults(workspaceId);
  const rows = completedTaskEvidence(roadmap,
    [meta(taskId, { dueTime: '15:00:00' }), meta(taskId2, { sourceRecordId: 'not-shareable' })],
    [goal], new Set(['not-shareable']), policy, 'work', date, date);
  expect(rows.map(row => row.policySource)).toEqual(['timed_completed', 'goal_progress']);
  expect(rows[1].description).toContain('1 项');
  expect(rows[1].forceConfirm).toBe(true);
  policy.overrides.push({ source: 'timed_completed', audience: 'work', permission: 'deny', sourceId: materialSourceId('timed_completed', taskId) });
  const denied = completedTaskEvidence(roadmap,
    [meta(taskId, { dueTime: '15:00:00' }), meta(taskId2, { completedAt: null })], [goal], new Set(), policy, 'work', date, date);
  expect(projectReportMaterialEvidence([], denied, 'work', policy, query).candidates).toHaveLength(0);
});

it('uses calendar titles and planned time, but does not expose the location, links or imply attendance', () => {
  const event: WorkdeskEvent = { id: 'event', state: 'scheduled', revision: 1, title: '版本说明会', startAt: iso,
    endAt: iso, location: 'PRIVATE LOCATION', link: 'https://example.com/raw-link', createdAt: iso, updatedAt: iso,
    timezone: 'Asia/Shanghai', reminderMinutes: null };
  const evidence = scopedSnapshotEvidence([], [event, { ...event, id: 'canceled', state: 'cancelled' }]);
  const items = projectReportMaterialEvidence([], evidence, 'work', materialPolicyDefaults(workspaceId), query).candidates;
  expect(items).toHaveLength(1);
  expect(workdeskFactLine(items[0])).toContain('未确认实际参会');
  expect(workdeskFactLine({ ...items[0], description: '改写过' })).toContain('未确认实际参会');
  expect(JSON.stringify(items)).not.toMatch(/PRIVATE LOCATION|raw-link|canceled/);
});

it('needs verified snapshot workspace & timestamp, and excludes WeCom raw text fallback', () => {
  const item = { id: 'item', source: 'wecom' as const, category: 'task', title: '跟进版本',
    summary: 'RAW_TEXT', timestamp: iso, metrics: { explicitWorkTitle: 1 } };
  const envelopes = [
    snapshot('wecom', [item, { ...item, id: 'raw', title: 'RAW TEXT', metrics: {} },
      { ...item, id: 'no-date', timestamp: undefined }, { ...item, id: 'other-day', timestamp: '2026-12-27' }]),
    snapshot('wecom', [item], { materialWorkspaceId: undefined }),
    snapshot('wecom', [item], { materialWorkspaceId: 'another' })
  ];
  const scoped = readReportSnapshots(envelopes.map(value => ({ target_date: date, collector_id: 'wecom',
    payload_json: JSON.stringify(value) })), workspaceId);
  expect(scoped).toHaveLength(1);
  const evidence = scopedSnapshotEvidence(scoped, []);
  expect(evidence).toEqual([expect.objectContaining({ policySource: 'wecom', title: '跟进版本' })]);
  expect(JSON.stringify(evidence)).not.toMatch(/RAW.TEXT/);
});

it('only projects explicitly tagged notes and no private or raw second lines', () => {
  const note = { id: 'note-id', note_date: date, source: '手动记录', content: '记录本期成果\nRAW PRIVATE ORIGINAL', tags_json: '["工作素材"]' };
  const rows = scopedNoteEvidence([note, { ...note, id: 'wechat', source: '微信聊天' },
    { ...note, id: 'no-license', tags_json: '[]' }, { ...note, id: 'private', tags_json: '["工作素材","private"]' },
    { ...note, id: 'personal', tags_json: '["个人复盘"]' }, { ...note, id: 'sensitive', content: '明天继续\n密钥: secret' },
    { ...note, id: 'summary', tags_json: '["工作素材","AI摘要"]' }], 'work');
  expect(rows).toHaveLength(2);
  expect(rows.map(row => [row.title, row.policySource])).toEqual([
    ['记录本期成果', 'note'], ['记录本期成果', 'ai_summary']
  ]);
  expect(JSON.stringify(rows)).not.toMatch(/RAW PRIVATE ORIGINAL|secret/);
});

it('invalidates scoped receipts by audience, dated selection and policy revision including a post-preview item revoke', async () => {
  const policy = materialPolicyDefaults(workspaceId);
  const source = git('previewed');
  const reader: WorkdeskMaterialsReader = async q => {
    if (q.audience === 'local') throw new Error('test expects outbound material');
    return { ...projectReportMaterialEvidence([], [source], q.audience, policy, q),
      workspaceId, policyRevision: policy.revision, text: '', markdown: '' };
  };
  const preview = await reader(query);
  const row = preview.candidates![0];
  const consent = { workspaceId, ...query, policyRevision: policy.revision, ids: [row.id], snapshot: workdeskSelectionSnapshot([row]) };
  expect(await materialsForGeneration(reader, consent, query)).toMatchObject({ workspaceId, policyRevision: 0 });
  await expect(materialsForGeneration(reader, { ...consent, audience: 'personal' }, query)).rejects.toThrow('用途');
  await expect(materialsForGeneration(reader, { ...consent, policyRevision: undefined }, query)).rejects.toThrow('授权');
  policy.overrides.push({ audience: 'work', source: 'git', sourceId: row.sourceId!, permission: 'deny' });
  policy.revision++;
  await expect(materialsForGeneration(reader, consent, query)).rejects.toThrow('授权');
  await expect(materialsForGeneration(reader, { ...consent, policyRevision: policy.revision }, query)).rejects.toThrow('权限');
});

it('does not write or return old collector items after the material workspace changes during collection', async () => {
  let active = workspaceId;
  let unblock!: () => void;
  const wait = new Promise<void>(resolve => { unblock = resolve; });
  const save = vi.fn(async (data: CollectorResult) => data);
  const registry = new CollectorRegistry({ save } as unknown as CollectorRepository, () => ({}), 1000, () => active);
  registry.register({ id: 'git', displayName: 'Git', category: 'local', description: '', isEnabled: () => true,
    testConnection: async () => ({ ok: true, message: '' }),
    collect: async range => { await wait; return result('git', range, [{ id: 'old', source: 'git', category: 'commit', title: 'old', summary: '' }]); } });
  const run = registry.runOne('git', date);
  active = 'new-workspace';
  unblock();
  expect(await run).toMatchObject({ status: 'failed', items: [] });
  expect(save).not.toHaveBeenCalled();
  expect(await registry.runOne('git', date)).toMatchObject({ status: 'success', materialWorkspaceId: 'new-workspace' });
  expect(save).toHaveBeenCalledOnce();
});

it('allows user-selected safe app usage and reading in work while refusing unsupported raw sources', () => {
  const policy = materialPolicyDefaults(workspaceId);
  for (const source of ['app_usage', 'reading', 'private_chat', 'attachment'] as const) policy.sources[source].work = 'auto_select';
  const sample: ReportMaterialEvidence[] = [
    { date, policySource: 'app_usage', identity: 'a', title: '活跃使用约 20 分钟' },
    { date, policySource: 'reading', identity: 'b', title: '测试阅读' },
    { date, policySource: 'private_chat', identity: 'c', title: 'RAW CHAT' },
    { date, policySource: 'attachment', identity: 'd', title: 'RAW ATTACHMENT' }
  ];
  expect(projectReportMaterialEvidence([], sample, 'work', policy, query).candidates.map(row => row.policySource).sort())
    .toEqual(['app_usage', 'reading']);
  expect(scopedNoteEvidence([{ id: 'reflection', note_date: date, content: '总结测试', source: '手动记录',
    tags_json: '["工作素材","复盘反思"]' }], 'work')).toEqual([expect.objectContaining({ policySource: 'reflection' })]);
});
