import { it, expect, vi } from 'vitest';
import { DEFAULT_FEISHU_WORKSPACE_CONFIG as defaults } from '@shared/constants/defaults';
import { FeishuApiClient, FeishuBitableService, categories, categoryKey } from '@main/feishu';
import type { GrowthMilestone } from '@shared/types';
function fixture(existing = false, dateType = 1) {
  const client = new FeishuApiClient(
    { ...defaults, bitableAppToken: 'app', plansTableId: 'p', milestonesTableId: 'm' },
    { getSecret: async () => null }
  );
  const rows = new Map<string, Record<string, unknown>>();
  const request = vi.fn(async (method: string, path: string, { body }: { body?: any } = {}) => {
    if (path.endsWith('/app')) return { app: { name: 'app' } };
    if (path.includes('/tables?'))
      return {
        items: existing
          ? [
              { table_id: 'p', name: 'custom' },
              { table_id: 'm', name: '成长里程碑' }
            ]
          : []
      };
    if (path.endsWith('/tables')) return { table_id: body.table.name.includes('计划') ? 'p' : 'm' };
    if (path.includes('/fields?'))
      return {
        items: [
          { field_name: '采纳日期', type: dateType },
          { field_name: '自定义', type: 1 },
          { field_name: '标题', type: 1 }
        ]
      };
    if (path.endsWith('/fields')) return {};
    if (path.includes('/search')) {
      const items = Array.from(rows, ([record_id, fields]) => ({ record_id, fields }));
      return {
        items: body.filter
          ? items.filter((r) => r.fields.来源ID === body.filter.conditions[0].value[0])
          : items
      };
    }
    const key = method === 'POST' ? 'rec' + rows.size : path.split('/').at(-1)!;
    rows.set(key, body.fields);
    return { record: { record_id: key, fields: body.fields } };
  });
  client.request = request as unknown as typeof client.request;
  return { service: new FeishuBitableService(client), request, rows };
}
it('initializes both tables with all fields', async () => {
  const { service, request } = fixture();
  const r = await service.initBitableTables();
  expect(r.plansTable.tableId).toBe('p');
  expect(r.milestonesTable.tableId).toBe('m');
  expect(
    request.mock.calls.filter(([m]) => m === 'POST').map((c) => c[2]?.body.table.fields.length)
  ).toEqual([7, 7]);
});
it('reuses configured tables and only adds missing fields', async () => {
  const { service, request } = fixture(true);
  const r = await service.initBitableTables();
  expect(r.plansTable.action).toBe('reused');
  expect(r.plansTable.addedFields).toContain('来源ID');
  expect(r.plansTable.addedFields).not.toContain('标题');
  expect(request.mock.calls.every(([m]) => m === 'GET' || m === 'POST')).toBe(true);
});
it('serializes exact source ID matches and reads rich text', async () => {
  const { service, request, rows } = fixture();
  const p = { sourceId: 'stable', title: 'test', group: '本周待办', status: '待开始' } as const;
  await Promise.all([service.upsertPlan(p), service.upsertPlan({ ...p, title: 'new' })]);
  expect(request.mock.calls[0][2]?.body.filter).toEqual({
    conjunction: 'and',
    conditions: [{ field_name: '来源ID', operator: 'is', value: ['stable'] }]
  });
  expect(request.mock.calls.at(-1)?.[0]).toBe('PUT');
  expect(rows.size).toBe(1);
  rows.get('rec0')!.标题 = [{ text: 'rich' }, { text: ' text' }];
  expect((await service.listPlans())[0].title).toBe('rich text');
});
it.each([1, 5])('upserts milestones with date field type %i', async (type) => {
  const { service, request, rows } = fixture(true, type);
  const m = {
    id: 'id',
    periodKey: '2026-12',
    category: 'skill',
    title: '成长',
    description: 'detail',
    evidence: 'proof'
  } as GrowthMilestone;
  const date = '2026-12-02';
  await service.upsertMilestone(m, date);
  await service.upsertMilestone(m, date);
  expect(request.mock.calls.at(-1)?.[0]).toBe('PUT');
  expect(rows.size).toBe(1);
  expect(rows.get('rec0')?.采纳日期).toBe(type === 5 ? Date.parse(date) : date);
  expect((await service.listMilestones())[0]).toMatchObject({
    adoptedDate: date,
    category: '能力跃迁',
    status: '已采纳'
  });
  for (const [key, label] of Object.entries(categories)) expect(categoryKey(label)).toBe(key);
  expect(categoryKey('影响协同')).toBe('leadership');
});
