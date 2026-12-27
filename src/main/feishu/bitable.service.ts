import {
  AppError,
  ERROR_CODES as E,
  isSecureLink,
  type FeishuBitableInitResult,
  type FeishuPlanRecord,
  type UpsertFeishuPlanInput,
  type FeishuMilestoneRecord,
  type GrowthMilestone,
  type GrowthMilestoneCategory,
  type ListFeishuPlansFilter,
  type ListFeishuMilestonesFilter
} from '@shared/types';
import { assertSafeFeishuToken as id, FeishuApiClient, SerialQueue, hash } from './client';
export const categories = {
  breakthrough: '技术突破',
  delivery: '项目交付',
  skill: '能力跃迁',
  habit: '方法沉淀',
  leadership: '其他'
} as const;
export function categoryKey(label: string): GrowthMilestoneCategory {
  return (
    (Object.keys(categories) as GrowthMilestoneCategory[]).find((k) => categories[k] === label) ??
    'leadership'
  );
}
const text = (field_name: string) => ({ field_name, type: 1 });
const select = (field_name: string, ...names: string[]) => ({
  field_name,
  type: 3,
  property: { options: names.map((name) => ({ name })) }
});
const plans = [
  text('标题'),
  select('分组', '长期目标', '本月重点', '本周待办', '其他计划'),
  select('状态', '待开始', '进行中', '已完成'),
  select('优先级', '高', '中', '低'),
  text('计划周期'),
  text('备注'),
  text('来源ID')
];
const milestones = [
  text('里程碑标题'),
  text('周期'),
  select('类别', ...Object.values(categories)),
  text('详细描述'),
  text('采纳日期'),
  select('状态', '已采纳', '待确认'),
  text('来源ID')
];
type Row = { record_id: string; fields: Record<string, unknown> };
function value(v: unknown): string {
  return Array.isArray(v) ? v.map((x) => x?.text ?? '').join('') : String(v ?? '');
}
function plan({ record_id, fields: f }: Row): FeishuPlanRecord {
  return {
    recordId: record_id,
    sourceId: value(f.来源ID),
    title: value(f.标题),
    group: value(f.分组),
    status: (value(f.状态) || '待开始') as FeishuPlanRecord['status'],
    priority: (value(f.优先级) || '中') as FeishuPlanRecord['priority'],
    period: value(f.计划周期),
    notes: value(f.备注)
  };
}
export class FeishuBitableService {
  constructor(
    private client: FeishuApiClient,
    private queue = new SerialQueue()
  ) {}
  private get app() {
    return (
      '/open-apis/bitable/v1/apps/' + id(this.client.config.bitableAppToken, '多维表格 App Token')
    );
  }
  private table(tableId: string) {
    return this.app + '/tables/' + id(tableId, '表 ID');
  }
  private async pages<T>(path: string, search = false) {
    const items: T[] = [];
    let cursor = '';
    for (let i = 0; i < 10; i++) {
      const page = await this.client.request<{
        items?: T[];
        page_token?: string;
        has_more?: boolean;
      }>(search ? 'POST' : 'GET', path + '?page_size=100' + cursor, {
        body: search ? {} : undefined
      });
      items.push(...(page.items ?? []));
      if (!page.has_more) return items;
      if (!page.page_token || (i === 9 && !search))
        throw new AppError(E.FEISHU_API_ERROR, '表结构分页不完整');
      cursor = '&page_token=' + encodeURIComponent(page.page_token);
    }
    return items;
  }
  private fields(table: string) {
    return this.pages<{ field_name: string; type: number }>(this.table(table) + '/fields');
  }
  async initBitableTables(): Promise<FeishuBitableInitResult> {
    const c = this.client.config;
    if (c.plansTableId && c.plansTableId === c.milestonesTableId)
      throw new AppError(E.INVALID_INPUT, '计划和里程碑必须选择不同的数据表');
    const { app } = await this.client.request<{ app: { name: string; url?: string } }>(
      'GET',
      this.app
    );
    const tables = await this.pages<{ table_id: string; name: string }>(this.app + '/tables');
    const ensure = async (
      key: string,
      name: string,
      fields: typeof plans
    ): Promise<FeishuBitableInitResult['plansTable']> => {
      const tableName = 'DailyPulse ' + name;
      const found =
        tables.find((t) => t.table_id === key) ??
        tables.find((t) => [name, tableName].includes(t.name));
      if (!found) {
        const created = await this.client.request<{ table_id: string }>(
          'POST',
          this.app + '/tables',
          { body: { table: { name: tableName, fields } } }
        );
        return {
          tableId: id(created.table_id),
          tableName,
          action: 'created',
          addedFields: fields.map((f) => f.field_name)
        };
      }
      const tableId = id(found.table_id);
      const existing = await this.fields(tableId);
      const addedFields: string[] = [];
      for (const f of fields)
        if (!existing.some((x) => x.field_name === f.field_name)) {
          await this.client.request('POST', this.table(tableId) + '/fields', { body: f });
          addedFields.push(f.field_name);
        }
      return { tableId, tableName: found.name, action: 'reused', addedFields };
    };
    return {
      ok: true,
      message: '表结构已就绪',
      appToken: c.bitableAppToken,
      appName: app.name,
      appUrl: isSecureLink(app.url)
        ? app.url
        : this.client.domain + '/base/' + id(c.bitableAppToken),
      plansTable: await ensure(c.plansTableId, '未来计划', plans),
      milestonesTable: await ensure(c.milestonesTableId, '成长里程碑', milestones),
      warnings: []
    };
  }
  private save(table: string, fields: Row['fields'], record?: string) {
    const path = this.table(table) + '/records';
    const sourceId = fields.来源ID;
    return this.queue.run(path + ':' + sourceId, async () => {
      if (!record) {
        const result = await this.client.request<{ items?: Row[] }>(
          'POST',
          path + '/search?page_size=10',
          {
            body: {
              page_size: 10,
              filter: {
                conjunction: 'and',
                conditions: [{ field_name: '来源ID', operator: 'is', value: [sourceId] }]
              }
            }
          }
        );
        if (result.items?.length) record = id(result.items[0].record_id);
      }
      const res = await this.client.request<{ record: Row }>(
        record ? 'PUT' : 'POST',
        path + (record ? '/' + id(record) : ''),
        { body: { fields } }
      );
      return { record_id: id(res.record.record_id), fields: { ...fields, ...res.record.fields } };
    });
  }
  async listPlans(filter?: ListFeishuPlansFilter) {
    return (
      await this.pages<Row>(this.table(this.client.config.plansTableId) + '/records/search', true)
    )
      .map(plan)
      .filter(
        (p) =>
          (!filter?.group || p.group === filter.group) &&
          (!filter?.status || p.status === filter.status)
      );
  }
  async upsertPlan(p: UpsertFeishuPlanInput) {
    return plan(
      await this.save(
        this.client.config.plansTableId,
        {
          标题: p.title,
          分组: p.group || '其他计划',
          状态: p.status,
          ...(p.priority ? { 优先级: p.priority } : {}),
          计划周期: p.period ?? '',
          ...(p.notes !== undefined ? { 备注: p.notes } : {}),
          来源ID: p.sourceId || p.recordId || hash(JSON.stringify([p.group, p.title]))
        },
        p.recordId
      )
    );
  }
  async deletePlan(record: string) {
    await this.client.request(
      'DELETE',
      this.table(this.client.config.plansTableId) + '/records/' + id(record)
    );
    return true;
  }
  async upsertMilestone(m: GrowthMilestone, date: string) {
    const table = this.client.config.milestonesTableId;
    const numeric = (await this.fields(table)).some(
      (f) => f.field_name === '采纳日期' && f.type === 5
    );
    return this.save(table, {
      里程碑标题: m.title,
      周期: m.periodKey,
      类别: categories[m.category],
      详细描述: [m.description, m.evidence].filter(Boolean).join('\n'),
      采纳日期: numeric ? Date.parse(date) : date,
      状态: '已采纳',
      来源ID: m.id
    });
  }
  async listMilestones(filter?: ListFeishuMilestonesFilter) {
    return (
      await this.pages<Row>(
        this.table(this.client.config.milestonesTableId) + '/records/search',
        true
      )
    )
      .map(({ record_id, fields: f }): FeishuMilestoneRecord => ({
        recordId: record_id,
        sourceId: value(f.来源ID),
        title: value(f.里程碑标题),
        periodKey: value(f.周期),
        category: categories[categoryKey(value(f.类别))],
        description: value(f.详细描述),
        adoptedDate:
          typeof f.采纳日期 === 'number'
            ? new Date(f.采纳日期).toISOString().slice(0, 10)
            : value(f.采纳日期),
        status: value(f.状态) === '已采纳' ? '已采纳' : '待确认'
      }))
      .filter(
        (m) =>
          (!filter?.periodKey || m.periodKey === filter.periodKey) &&
          (!filter?.status || m.status === filter.status)
      );
  }
}
export function formatPlansAsRoadmapMarkdown(items: FeishuPlanRecord[]) {
  const groups = new Map<string, string[]>();
  for (const p of items) {
    const key = p.group || '其他计划',
      lines = groups.get(key) ?? [];
    lines.push(
      '- [' +
        (p.status === '已完成' ? 'x' : ' ') +
        '] ' +
        p.title +
        '（' +
        [p.priority, p.period, p.notes].filter(Boolean).join('/') +
        '）'
    );
    groups.set(key, lines);
  }
  return [...groups].map(([key, lines]) => '## ' + key + '\n' + lines.join('\n')).join('\n\n');
}
export function formatMilestonesAsMarkdown(items: FeishuMilestoneRecord[]) {
  return items
    .map((m) => '- ' + [m.periodKey, m.category, m.title, m.description, m.status].join(' · '))
    .join('\n');
}
