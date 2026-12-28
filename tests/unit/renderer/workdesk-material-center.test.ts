import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { WorkdeskMaterialItem, WorkdeskMaterialsPreview } from '@shared/types/workdesk';
import { workdeskSelectionSnapshot } from '@shared/workdesk-consent';

vi.mock('../../../src/renderer/components/ui', () => ({
  Action: (props: { disabled?: boolean; children: React.ReactNode }) =>
    React.createElement('button', { type: 'button', disabled: props.disabled }, props.children),
  api: { collectors: { getSnapshots: vi.fn() } },
  failure: vi.fn(), ipc: vi.fn(), notify: vi.fn(), stamp: vi.fn(), useSpace: () => ({})
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());

const path = '../../../src/renderer/components/WorkdeskMaterials';
const { WorkdeskGenerationMaterials, generationMaterialRows, generationMaterialSelection, materialsBounds, initialMaterialSelection, reconcileMaterialSelection, filterMaterialRows } = await import(path);
const bounds = { fromDate: '2026-12-28', toDate: '2026-12-28' };
const approved: WorkdeskMaterialItem = {
  id: 'approved', kind: 'outcome', source: 'outcome', date: bounds.fromDate,
  title: '完成上线验证', description: '原始描述'
};
const candidate: WorkdeskMaterialItem = {
  id: 'suggest:git', kind: 'outcome', source: 'git', sources: ['git', 'completed'], date: bounds.fromDate,
  title: 'Git 提交 · 完成日志修复'
};
const data: WorkdeskMaterialsPreview = {
  workspaceId: 'workspace-test', items: [approved], candidates: [candidate], markdown: '', text: ''
};

describe('work report material center', () => {
  it('renders all six source groups and selects approved items only', () => {
    const html = renderToStaticMarkup(React.createElement(WorkdeskGenerationMaterials, {
      ...bounds, data, close: vi.fn(), onGenerate: vi.fn()
    }));
    for (const label of ['已记录的工作成果', '已完成的工作待办', '会议与日程', 'Git 代码提交', '飞书工作记录', '随手记']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('发现 2 项 · 已选 1 项');
    expect(html).toContain('生成工作汇报（1 项）');
    expect(html).toContain('- 2026-12-28｜完成上线验证：原始描述');
    expect(html).not.toContain('完成日志修复');
  });

  it('offers recovery actions and refuses to generate from zero selections', () => {
    const html = renderToStaticMarkup(React.createElement(WorkdeskGenerationMaterials, {
      ...bounds, data: { ...data, items: [], candidates: [] }, close: vi.fn(), onGenerate: vi.fn()
    }));
    for (const label of ['补充工作成果', '查看采集记录', '返回更改日期']) expect(html).toContain(label);
    expect(html).toMatch(/<button type="button" disabled="">生成工作汇报（0 项）<\/button>/);
    expect(generationMaterialSelection(data, new Set(), new Map(), bounds, '  ').consent).toBeUndefined();
  });

  it('keeps the original snapshot while previewing only included one-time edits and supplement', () => {
    const result = generationMaterialSelection(data, new Set([approved.id, candidate.id]), new Map([
      [approved.id, { id: approved.id, title: ' 交付验证 ', description: '  ' }],
      [candidate.id, { id: candidate.id, title: '修复日志', description: '复核已完成\n已补回归' }]
    ]), bounds, ' 确认 UAT ');
    expect(result.count).toBe(3);
    expect(result.preview).toBe('- 2026-12-28｜交付验证\n- 2026-12-28｜修复日志：复核已完成\n已补回归\n- 2026-12-28｜确认 UAT');
    expect(result.consent).toEqual({
      workspaceId: 'workspace-test', ...bounds, audience: 'work',
      snapshot: workdeskSelectionSnapshot([approved, candidate]), ids: [approved.id, candidate.id],
      edits: [
        { id: approved.id, title: '交付验证', description: undefined },
        { id: candidate.id, title: '修复日志', description: '复核已完成\n已补回归' }
      ], supplement: '确认 UAT'
    });
    expect(approved.description).toBe('原始描述');
    expect(candidate.title).toContain('Git 提交');
  });

  it('does not authorize an unselected edit or an ID blocked by the source layer', () => {
    const dirty = new Map([[candidate.id, { id: candidate.id, title: '没有勾选的改写' }]]);
    const result = generationMaterialSelection(data, new Set([approved.id]), dirty, bounds, '');
    expect(result.consent?.edits).toBeUndefined();
    expect(result.preview).not.toContain('没有勾选的改写');
    expect(generationMaterialSelection({
      ...data, blocked: [{ id: approved.id, fields: ['说明'] }]
    }, new Set([approved.id]), dirty, bounds, '').consent).toBeUndefined();
  });

  it('preserves the schedule-only caveat even in an edited meeting preview', () => {
    const meeting: WorkdeskMaterialItem = {
      id: 'suggest:meeting', kind: 'outcome', source: 'meeting', title: '迭代评审', date: bounds.fromDate
    };
    const result = generationMaterialSelection({ ...data, candidates: [meeting] },
      new Set([meeting.id]), new Map([[meeting.id, { id: meeting.id, title: '整理迭代评审', description: '记录计划进度' }]]), bounds, '');
    expect(result.preview).toContain('整理迭代评审');
    expect(result.preview).toContain('未确认实际参会');
  });

  it('deduplicates by stable material ID and only treats the approved copy as selected', () => {
    const rows: { item: WorkdeskMaterialItem; approved: boolean; source: string }[] =
      generationMaterialRows({ ...data, candidates: [candidate, approved, candidate] });
    expect(rows.map(({ item, approved, source }) => [item.id, approved, source]))
      .toEqual([['approved', true, 'outcome'], ['suggest:git', false, 'git']]);
  });


  it('defaults only auto-selected rows, never shows denied or blocked rows, and binds consent to policy revision', () => {
    const local: WorkdeskMaterialItem = { ...approved, id: 'needs-consent', permission: 'confirm_each_time' };
    const elevated: WorkdeskMaterialItem = { ...candidate, permission: 'auto_select' };
    const denied: WorkdeskMaterialItem = { ...approved, id: 'deny', title: '不应显示的原始文本', permission: 'deny' };
    const scoped = { ...data, items: [local, denied], candidates: [elevated], excludedByPolicy: 1, policyRevision: 43 };
    const rows = generationMaterialRows(scoped);
    expect(rows.map((row: { item: WorkdeskMaterialItem }) => row.item.id)).toEqual([local.id, elevated.id]);
    expect([...initialMaterialSelection(rows)]).toEqual([elevated.id]);
    const personal = generationMaterialSelection(scoped, new Set([elevated.id, denied.id]), new Map(), bounds, '', 'personal');
    expect(personal.consent).toMatchObject({ audience: 'personal', policyRevision: 43, ids: [elevated.id] });
    expect(personal.preview).not.toContain(denied.title);
    expect(renderToStaticMarkup(React.createElement(WorkdeskGenerationMaterials, {
      ...bounds, data: scoped, audience: 'personal', close: vi.fn(), onGenerate: vi.fn()
    }))).not.toContain(denied.title);
  });

  it('retains only selected rows with unchanged evidence and current authorized status', () => {
    const previous = generationMaterialRows({ ...data, candidates: [candidate] });
    const changed = generationMaterialRows({ ...data, items: [{ ...approved, permission: 'confirm_each_time' }],
      candidates: [candidate, { ...candidate, id: 'newly-discovered', permission: 'auto_select' }] });
    const { ids, removed } = reconcileMaterialSelection(new Set([approved.id, candidate.id]), previous, changed);
    expect([...ids]).toEqual([candidate.id]);
    expect(removed).toBe(1);
    const updated = generationMaterialRows({ ...data, candidates: [{ ...candidate, description: '新证据' }] });
    expect([...reconcileMaterialSelection(new Set([approved.id, candidate.id]), previous, updated).ids]).toEqual([approved.id]);
  });

  it('labels actual AI provider, searchable safe project metadata, and unverified work status', () => {
    const ai: WorkdeskMaterialItem = { ...approved, id: 'ai-item', source: undefined, policySource: 'ai_claude',
      sourceId: 'session:' + 'a'.repeat(64), projectSourceId: 'project:' + 'b'.repeat(64), projectLabel: '项目别名',
      workStatus: 'implemented_unverified', turnCount: 5, title: '已审核摘要', permission: 'auto_select' };
    const aiData = { ...data, items: [ai], candidates: [] };
    const rows = generationMaterialRows(aiData);
    expect(filterMaterialRows(rows, 'all', 'claude 项目别名', '', new Set(), new Set(), new Map())).toHaveLength(1);
    expect(filterMaterialRows(rows, 'excluded', '', '', new Set(), new Set([ai.id]), new Map())).toHaveLength(1);
    const html = renderToStaticMarkup(React.createElement(WorkdeskGenerationMaterials, {
      ...bounds, data: aiData, close: vi.fn(), onGenerate: vi.fn()
    }));
    for (const label of ['AI 对话', 'Claude Code 会话摘要', '项目别名', '会话称已实现 · 待核验', '5 轮']) expect(html).toContain(label);
    expect(html).not.toContain('Antigravity 会话摘要');
  });

  it('keeps generation period exact, including cross-year weeks and a leap month', () => {
    expect(materialsBounds('2026-12-31', 'week')).toEqual({ fromDate: '2026-12-28', toDate: '2027-01-03' });
    expect(materialsBounds('2028-02-01', 'month')).toEqual({ fromDate: '2028-02-01', toDate: '2028-02-29' });
    expect(materialsBounds('2028-02-01', 'year', '4')).toEqual({ fromDate: '2028-10-01', toDate: '2028-12-31' });
    expect(generationMaterialSelection({ ...data, items: [] }, new Set(), new Map(),
      { fromDate: '2026-12-01', toDate: '2026-12-31' }, '补充').preview).toBe('- 本期｜补充');
  });
});
