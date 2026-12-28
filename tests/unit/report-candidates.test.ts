import { expect, it } from 'vitest';
import { collectReportMaterialSuggestions, readReportSnapshots, reportCandidates } from '../../src/main/workdesk/report-candidates';
import { materialsForGeneration } from '../../src/main/workdesk/materials';
import { workdeskSelectionSnapshot } from '../../src/shared/workdesk-consent';
import type { CollectorResult, CollectedItem } from '../../src/shared/types/collector';
import type { WorkdeskEvent, WorkdeskMaterialItem } from '../../src/shared/types/workdesk';
import type { QuickNote } from '../../src/shared/types/notes';

const date = '2026-12-29';
const query = { fromDate: date, toDate: date, audience: 'work' as const };
const candidates = reportCandidates([], [{kind:'completed', id:'task', title:'上线',date}], [
  {collectorId:'feishu', targetDate:date,status:'success',items:[
    {category:'doc',title:'上线'}, {category:'meeting',title:'评审',summary:'私密内容'},
    {category:'chat',title:'私聊'}, {category:'doc',title:'电话 13812345678'}
  ]} as CollectorResult
], []);
const reader = async () => ({items:[], candidates, workspaceId:'abc',markdown:'',text:''});
const consent = {...query, workspaceId:'abc', ids:[], snapshot:'[]'};
it('deduplicates titles and omits chats, sensitive titles and summaries', () => {
  expect(candidates.map(c=>c.title)).toEqual(['已完成待办 · 上线','会议日程 · 评审']);
  expect(JSON.stringify(candidates)).not.toContain('私密内容');
});
it('requires confirmation and checks current titles', async () => {
  await expect(materialsForGeneration(reader, consent, query)).rejects.toThrow('至少');
  const selected = {...consent,ids:[candidates[1].id]};
  await expect(materialsForGeneration(reader,selected,query)).rejects.toThrow('变化');
  expect((await materialsForGeneration(reader,{...selected,snapshot:workdeskSelectionSnapshot([candidates[1]])},query))?.items).toEqual([candidates[1]]);
});
it('checks manual additions', async () => {
  await expect(materialsForGeneration(reader,{...consent,supplement:'13812345678'},query)).rejects.toThrow('敏感');
  expect((await materialsForGeneration(reader,{...consent,supplement:'完成验收'},query))?.items[0].title).toBe('完成验收');
});


function snapshot(collectorId: CollectorResult['collectorId'], entries: Partial<CollectedItem>[], targetDate = date, status: CollectorResult['status'] = 'success'): CollectorResult {
  return { collectorId, targetDate, status,
    items: entries.map((entry, i) => ({ id: 'item' + i, source: collectorId, category: '', title: '', summary: '', ...entry })),
    stats: {}, warnings: [], collectedAt: '2026-12-29T12:00:00Z' };
}
const event: WorkdeskEvent = {
  id: 'event-1', revision: 1, title: '本地会议', startAt: date + 'T09:00:00',
  endAt: date + 'T10:00:00', timezone: 'Asia/Shanghai', state: 'scheduled', reminderMinutes: null,
  location: '隐私地点', link: 'https://example.com/hidden', sourceRecordId: 'do-not-forward',
  createdAt: '2026-12-29T00:00:00Z', updatedAt: '2026-12-29T00:00:00Z'
};
function note(content: string, extra: Partial<QuickNote> = {}): QuickNote {
  return { id: 'note-1', noteDate: date, category: 'memo', content, tags: [], pinned: false,
    createdAt: '', updatedAt: '', ...extra };
}

it('groups six source categories, preserves approved provenance, and deduplicates conservative title variants', () => {
  const approved: WorkdeskMaterialItem[] = [{ id: 'result-a', date, kind: 'outcome', title: '验收发布', description: '保留已确认描述' }];
  const local: WorkdeskMaterialItem[] = [
    { id: 'task-a', date, kind: 'completed', title: '完 成 评 审。' },
    { id: 'task-b', date, kind: 'completed', title: '验收发布' },
    { id: 'task-c', date, kind: 'follow_up', title: '待回访' }
  ];
  const out = collectReportMaterialSuggestions(approved, local, [
    snapshot('feishu', [{ category: 'doc', title: '完成评审' }, { category: 'task', title: '飞书迁移' }]),
    snapshot('git', [{ category: 'commit', title: '完成评审' }, { category: 'commit', title: 'CLI 提交' }])
  ], [note('笔记标题\n不纳入的第二行')], [event], query);
  expect(out.items).toEqual([{ ...approved[0], source: 'outcome', sources: ['outcome', 'completed'] }]);
  expect(approved[0].source).toBeUndefined();
  expect(out.candidates.map(x => x.source)).toEqual(['completed', 'git', 'meeting', 'feishu', 'note']);
  expect(out.candidates[0]).toMatchObject({ title: '已完成待办 · 完 成 评 审。', sources: ['completed', 'git', 'feishu'] });
  expect(out.candidates[2]).toMatchObject({ title: '会议日程 · 本地会议', description: '仅有日程记录，未确认实际参会。' });
  for (const text of ['不纳入的第二行', '隐私地点', 'hidden', 'do-not-forward', '待回访']) {
    expect(JSON.stringify(out)).not.toContain(text);
  }
});

it('uses stable IDs independent of primary source and input ordering, and honors exclusions', () => {
  const docs = snapshot('feishu', [{ category: 'doc', title: '上线通知' }]);
  const git = snapshot('git', [{ category: 'commit', title: '上线通知。' }]);
  const one = reportCandidates([], [], [docs], [])[0];
  const both = reportCandidates([], [], [docs, git], []);
  expect(both).toEqual(reportCandidates([], [], [git, docs], []));
  expect(both[0]).toMatchObject({ id: one.id, source: 'git', sources: ['git', 'feishu'] });
  expect(reportCandidates([], [], [docs, git], [], [], { ...query, excludeIds: [one.id] })).toEqual([]);
});

it('does not conflate different dates, internal whitespace or long title suffixes', () => {
  const longPrefix = '共同前缀'.repeat(45);
  const dayTwo = '2026-12-30';
  const rows = reportCandidates([], [], [
    snapshot('git', [
      { category: 'commit', title: 'ab' }, { category: 'commit', title: 'a b' },
      { category: 'commit', title: longPrefix + '第一版' }, { category: 'commit', title: longPrefix + '第二版' }
    ]),
    snapshot('git', [{ category: 'commit', title: 'ab' }], dayTwo)
  ], [], [], { fromDate: date, toDate: dayTwo });
  expect(rows).toHaveLength(5);
  expect(new Set(rows.map(x => x.id)).size).toBe(5);
});

it('respects captured dates, skips cancelled events, and blocks private/unsafe and unaccepted sources', () => {
  const rows = reportCandidates([], [], [
    snapshot('feishu', [
      { category: 'doc', title: '昨天文章', timestamp: '2026-12-28T09:00:00' },
      { category: 'meeting', title: '无效时间', timestamp: 'not-a-date' },
      { category: 'chat', title: '私人群聊' },
      { category: 'task', title: '令牌 key=123456 密码: password-value' },
      { category: 'task', title: '已采集任务', timestamp: date + 'T15:00:00' }
    ]),
    snapshot('git', [{ category: 'commit', title: '失败采集记录' }], date, 'failed'),
    snapshot('wechat', [{ category: 'doc', title: '来源不匹配' }]),
    snapshot('feishu', [{ category: 'doc', title: '非本期' }], '2026-12-30')
  ], [
    note('已标记私密', { tags: ['private'] }),
    note('个人学习计划', { category: 'plan' }),
    note('有敏感正文\n密码：123456'),
    note('昨天的随手记', { noteDate: '2026-12-28' })
  ], [
    { ...event, title: '会议取消', state: 'cancelled' },
    { ...event, title: '次日会议', startAt: '2026-12-30T09:00:00' },
    event
  ], query);
  expect(rows.map(row => row.title)).toEqual(['会议日程 · 本地会议', '飞书记录 · 已采集任务']);
});

it('ignores malformed individual persisted snapshots and mismatched envelope metadata', () => {
  const clean = snapshot('git', [{ category: 'commit', title: '合法条目' }]);
  expect(readReportSnapshots([
    { target_date: date, collector_id: 'git', payload_json: '{bad' },
    { target_date: date, collector_id: 'feishu', payload_json: JSON.stringify(clean) },
    { target_date: '2026-12-28', collector_id: 'git', payload_json: JSON.stringify(clean) },
    { target_date: date, collector_id: 'git', payload_json: JSON.stringify(clean) }
  ])).toEqual([clean]);
});
