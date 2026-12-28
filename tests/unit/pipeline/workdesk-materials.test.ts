import { describe, expect, it, vi } from 'vitest';
import {
  formatWorkdeskFacts, previewWorkdeskMaterials, readRoadmapForModel, materialsForGeneration, selectWorkdeskMaterials
} from '@main/workdesk/materials';
import { workdeskFactLine, workdeskSelectionSnapshot, workdeskSupplementFact } from '@shared/workdesk-consent';
import type { WorkdeskMaterialsPreview, WorkdeskOutcome, WorkdeskTaskMeta } from '@shared/types/workdesk';
import { tasks } from '../../../src/renderer/lib/roadmap';

const planId = '00000000-0000-4000-8000-000000000001';
const planId2 = '00000000-0000-4000-8000-000000000002';
const planId3 = '00000000-0000-4000-8000-000000000003';
const occurredAt = new Date(2026, 11, 29, 14, 30).toISOString();
const dateRange = { fromDate: '2026-12-28', toDate: '2027-01-03', audience: 'work' as const };
function outcome(id: string, patch: Partial<WorkdeskOutcome> = {}): WorkdeskOutcome {
  return {
    id, planId, title: '发布保障', contribution: '核对上线名单', result: '每批40人',
    occurredAt, visibility: 'work', highlight: true, reviewState: 'pending', revision: 1,
    createdAt: '2027-01-05T00:00:00.000Z', updatedAt: '2027-01-05T00:00:00.000Z',
    ...patch
  };
}
function meta(id: string, patch: Partial<WorkdeskTaskMeta> = {}): WorkdeskTaskMeta {
  return {
    planId: id, state: 'done', dueTime: null, timezone: null, waitingFor: null,
    completedAt: occurredAt, followUpAt: null, sourceRecordId: null, revision: 1, ...patch
  };
}

describe('Workdesk offline material projection', () => {
  it('uses completion date instead of creation and deduplicates by source ID, not title', () => {
    const real = outcome('real', { metric: { before: 30, after: 10, unit: '分钟', basis: '每批40人' }, evidence: '验收记录' });
    const result = selectWorkdeskMaterials(dateRange, [real, real, outcome('independent'),
      outcome('unknown', { occurredAt: null }), outcome('wrong', { occurredAt: '2027-01-05' })]);
    expect(result.items.map(item => item.id)).toEqual(['independent', 'real']);
    expect(result.markdown).toContain('量化：30 → 10分钟（每批40人）');
    expect(result.text).toContain('证据：验收记录');
    expect(selectWorkdeskMaterials({ ...dateRange, excludeIds: ['real'] }, [real]).items).toEqual([]);
  });

  it('cannot expose raw, private, personal-only, contact or attachment data in work materials', () => {
    const privateBase = 'PRIVATE-SEED-4826';
    const list = [
      outcome('work', { background: privateBase + 'RAW-WECHAT', difficulty: privateBase + 'REFLECTION',
        approach: privateBase + 'CHAT', artifact: privateBase + 'ATTACHMENT' }),
      outcome('private', { visibility: 'local', contribution: privateBase + 'LOCAL' }),
      outcome('personal', { visibility: 'personal', result: privateBase + 'PERSONAL' })
    ];
    const roadmap = tasks(`## 本周\n- [ ] ${privateBase}TITLE <!-- plan-id:${planId2} -->`);
    const result = selectWorkdeskMaterials(dateRange, list, [
      meta(planId2, { state: 'waiting', followUpAt: occurredAt, waitingFor: privateBase + 'CONTACT' })
    ], roadmap);
    expect(result.items.map(item => item.id)).toEqual(['work']);
    expect(JSON.stringify(result)).not.toContain(privateBase);
    expect(formatWorkdeskFacts(result)).not.toContain(privateBase);
    expect(selectWorkdeskMaterials({ ...dateRange, audience: 'personal' }, list).items.map(x => x.id))
      .toEqual(['personal', 'work']);
  });

  it('blocks risky exports without returning raw values, and permits explicit exclusions', () => {
    const bad = outcome('secret', { contribution: 'password=0123-secret-do-not-export',
      evidence: 'https://intranet.internal/document', result: 'owner: a@example.com' });
    const corrected = outcome('safe', { evidence: 'https://example.com/work-log' });
    const result = selectWorkdeskMaterials(dateRange, [bad, corrected]);
    expect(result.items.map(x => x.id)).toEqual(['safe']);
    expect(result.blocked).toEqual([{ id: 'secret', planId, fields: ['贡献', '效果', '证据'] }]);
    expect(JSON.stringify(result)).not.toMatch(/do-not-export|intranet.internal|a@example/);
    expect(() => formatWorkdeskFacts(result)).toThrow('隐私检查');
    const excluded = selectWorkdeskMaterials({ ...dateRange, excludeIds: ['secret'] }, [bad, corrected]);
    expect(excluded.blocked).toEqual([]);
    expect(formatWorkdeskFacts(excluded)).toContain('发布保障');
  });

  it('shows pending follow-up and recorded completion locally without double counting a task', () => {
    const roadmap = tasks(`## 本周\n- [x] 已完成甲 <!-- plan-id:${planId} -->\n- [x] 已完成乙 <!-- plan-id:${planId2} -->\n- [ ] 等待确认 <!-- plan-id:${planId3} -->`);
    const result = selectWorkdeskMaterials({ ...dateRange, audience: 'local' }, [outcome('recorded')], [
      meta(planId), meta(planId2), meta(planId3, { state: 'waiting', followUpAt: occurredAt, waitingFor: '保密负责人' })
    ], roadmap);
    expect(result.items.map(i => i.kind).sort()).toEqual(['completed', 'follow_up', 'outcome']);
    expect(result.text).toContain('等待确认');
    expect(result.text).not.toMatch(/保密负责人|已完成甲/);
  });

  it('reads only the current workspace and pages annually without touching the roadmap for work', async () => {
    const listOutcomes = vi.fn((_scope, args: { offset?: number }) =>
      args.offset === 0 ? Array.from({ length: 500 }, (_, i) => outcome('id-' + i)) : [outcome('last')]);
    const vault = { readRawFile: vi.fn() };
    const result = await previewWorkdeskMaterials({ listOutcomes, listTaskMeta: vi.fn() }, vault,
      'workspace-A', { ...dateRange, fromDate: '2026-01-01', toDate: '2026-12-31' });
    expect(result.items).toHaveLength(501);
    expect(listOutcomes.mock.calls.map(c => [c[0], c[1].offset])).toEqual([['workspace-A', 0], ['workspace-A', 500]]);
    expect(vault.readRawFile).not.toHaveBeenCalled();
    expect(formatWorkdeskFacts(result, 50)).toMatch(/省略/);
  });


  it('filters IDs case-insensitively; never forwards group names, comments or continuation lines', async () => {
    const privateId = 'abcdefab-cdef-4abc-8abc-abcdefabcdef';
    const roadmap = `# PRIVATE_GROUP\n## PRIVATE_HEADING\n- [ ] PRIVATE_TITLE <!-- plan-id:${privateId.toUpperCase()} -->\n   PRIVATE_DETAIL\n- [ ] 正常任务 📅 2026-12-29 <!-- plan-id:${planId2} -->\n- [ ] UNKNOWN_UNMARKED`;
    const snapshot = () => ({ workspaceId: 'A', planIds: new Set([privateId]), expectedPlanIds: new Set([privateId]) });
    expect(await readRoadmapForModel(async () => roadmap, snapshot)).toBe('- [ ] 正常任务 📅 2026-12-29');
    expect(await readRoadmapForModel(async () => roadmap.replace(privateId.toUpperCase(), planId3), snapshot)).toBeNull();
    expect(await readRoadmapForModel(async () => roadmap+'\n- [ ] DUP_PRIVATE <!-- plan-id:'+privateId+' -->', snapshot)).toBeNull();
    expect(await readRoadmapForModel(async () => roadmap, async () => { throw new Error('io'); })).toBeNull();
  });

  it('fails closed on workspace A→B between privacy snapshot and actual roadmap read', async () => {
    let scope = 'A';
    let snapshot = () => ({ workspaceId: scope, planIds: new Set(scope === 'A' ? [planId] : []) });
    expect(await readRoadmapForModel(async () => { scope = 'B'; return `- [ ] PRIVATE_A <!-- plan-id:${planId} -->`; }, snapshot)).toBeNull();
    scope = 'A';
    let isPending = true;
    snapshot = () => ({ workspaceId: scope, planIds: new Set(isPending ? [planId] : []) });
    expect(await readRoadmapForModel(async () => { isPending = false; return `- [ ] PENDING_SECRET <!-- plan-id:${planId} -->`; }, snapshot)).toBeNull();
  });

  it('only emits an explicitly confirmed current selection; defaults to no external facts and rejects stale/removed grants', async () => {
    const reader = vi.fn(async () => ({ ...selectWorkdeskMaterials(dateRange, [outcome('chosen'), outcome('excluded')]), workspaceId: 'A' }));
    await expect(materialsForGeneration(reader, undefined, dateRange)).rejects.toThrow('确认');
    expect(await materialsForGeneration(reader, undefined, { ...dateRange, audience: 'personal' })).toBeUndefined();
    expect(reader).not.toHaveBeenCalled();
    const selected = selectWorkdeskMaterials({ ...dateRange, excludeIds: ['excluded'] }, [outcome('chosen'), outcome('excluded')]);
    const consent = { ...dateRange, workspaceId: 'A', ids: ['chosen'], snapshot: workdeskSelectionSnapshot(selected.items) };
    expect((await materialsForGeneration(reader, consent, dateRange))?.items.map(x => x.id)).toEqual(['chosen']);
    reader.mockImplementationOnce(async () => ({ ...selectWorkdeskMaterials(dateRange, [outcome('chosen', { visibility: 'local' })]),workspaceId:'A' }));
    await expect(materialsForGeneration(reader, consent, dateRange)).rejects.toThrow('变化');
    reader.mockImplementationOnce(async () => ({ ...selectWorkdeskMaterials(dateRange, [outcome('chosen', { title: 'edited' })]),workspaceId:'A' }));
    await expect(materialsForGeneration(reader, consent, dateRange)).rejects.toThrow('变化');
    reader.mockImplementationOnce(async () => ({ ...selectWorkdeskMaterials(dateRange, [outcome('chosen')]), workspaceId:'B' }));
    await expect(materialsForGeneration(reader, consent, dateRange)).rejects.toThrow('工作区');
  });

  it('validates the original snapshot, renders only the edited facts and preserves preview order', async () => {
    const first = { ...selectWorkdeskMaterials(dateRange, [outcome('first')]).items[0], source: 'outcome' as const };
    const second = { id: 'suggest:mock', kind: 'completed' as const, title: '原始待办', date: '2026-12-28',
      description: '原始候选描述', source: 'completed' as const, sources: ['completed', 'git'] as const };
    const secondItem = { ...second, sources: [...second.sources] };
    const preview: WorkdeskMaterialsPreview = { workspaceId: 'A', items: [first], candidates: [secondItem], markdown: '', text: '' };
    const reader = vi.fn(async () => preview);
    const consent = {
      ...dateRange, workspaceId: 'A', ids: [second.id, first.id],
      snapshot: workdeskSelectionSnapshot([first, secondItem]),
      edits: [{ id: second.id, title: ' 修改后 ', description: ' 新描述 ' }, { id: first.id, title: '只留标题' }],
      supplement: ' 手动补充 '
    };
    const result = await materialsForGeneration(reader, consent, dateRange);
    expect(reader).toHaveBeenCalledWith({ ...dateRange, suggestions: true });
    expect(formatWorkdeskFacts(result)).toBe([
      workdeskFactLine({ date: second.date, title: '修改后', description: '新描述' }),
      workdeskFactLine({ date: first.date, title: '只留标题' }),
      workdeskFactLine(workdeskSupplementFact(dateRange.fromDate, dateRange.toDate, ' 手动补充 '))
    ].join('\n'));
    expect(preview.candidates?.[0]).toMatchObject({ title: '原始待办', description: '原始候选描述' });

    reader.mockResolvedValueOnce({ ...preview, candidates: [{ ...secondItem, sources: ['meeting'] }] });
    await expect(materialsForGeneration(reader, consent, dateRange)).rejects.toThrow('变化');
    reader.mockResolvedValueOnce({ ...preview, items: [], candidates: [first, secondItem, secondItem] });
    await expect(materialsForGeneration(reader, consent, dateRange)).rejects.toThrow('变化');
    reader.mockResolvedValueOnce({ ...preview, items: [], candidates: [secondItem, secondItem] });
    await expect(materialsForGeneration(reader, consent, dateRange)).rejects.toThrow('变化');
  });

  it('retains schedule provenance after a candidate is edited and excludes it for independently approved outcomes', () => {
    const task = { date: '2026-12-29', title: '日程名称已编辑', description: '已补充议题' };
    expect(workdeskFactLine({ ...task, source: 'meeting' })).toContain('未确认实际参会');
    expect(workdeskFactLine({ ...task, source: 'completed', sources: ['completed', 'meeting'] }))
      .toContain('不能据此认定实际参会');
    expect(workdeskFactLine({ ...task, source: 'outcome', sources: ['outcome', 'meeting'] })).not.toContain('参会');
  });

  it('rejects invisible, blocked, duplicate or risky edits and enforces the final payload budget', async () => {
    const items = selectWorkdeskMaterials(dateRange,
      Array.from({ length: 7 }, (_, n) => outcome('edit-' + n))).items;
    const preview = { workspaceId: 'A', items, markdown: '', text: '' };
    const reader = vi.fn(async () => preview);
    const consent = { ...dateRange, workspaceId: 'A', ids: items.map(item => item.id),
      snapshot: workdeskSelectionSnapshot(items) };
    const edit = { id: items[0].id, title: '修改' };
    for (const edits of [
      [{ ...edit, id: 'unselected' }], [edit, edit], [{ ...edit, title: '  ' }],
      [{ ...edit, title: '换\n行' }], [{ ...edit, title: 'x'.repeat(151) }],
      [{ ...edit, description: 'x'.repeat(1001) }],
      [{ ...edit, description: '邮箱：user@example.org' }],
      [{ ...edit, title: '密码：', description: 'synthetic-fixture' }]
    ]) {
      await expect(materialsForGeneration(reader, { ...consent, edits }, dateRange)).rejects.toThrow();
    }
    expect(reader).not.toHaveBeenCalled();
    const blockedReader = async () => ({ ...preview, blocked: [{ id: edit.id, fields: ['标题'] }] });
    await expect(materialsForGeneration(blockedReader, { ...consent, edits: [edit] }, dateRange)).rejects.toThrow('权限');
    await expect(materialsForGeneration(reader, { ...consent,
      edits: items.map(({ id }) => ({ id, title: '长素材', description: '长'.repeat(1000) }))
    }, dateRange)).rejects.toThrow('过长');
  });
});
