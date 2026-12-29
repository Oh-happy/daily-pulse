import { useEffect, useState } from 'react';
import { WorkdeskOutcomeManagerButton } from './OutcomeManager';
import type { WorkdeskOutcome } from '@shared/types/workdesk';
import { Action, api, ipc, notify, stamp, useRead, useSpace } from './ui';

export function dedupeOutcomeHighlights(items: WorkdeskOutcome[]) {
  const unique = new Map<string, WorkdeskOutcome>();
  for (const item of items) if (!unique.has(item.id) || unique.get(item.id)!.revision < item.revision)
    unique.set(item.id, item);
  return [...unique.values()];
}

export function WorkdeskHighlights({ month, review }: { month?: string; review?: boolean }) {
  const { version, vault } = useSpace();
  const [limit, setLimit] = useState(100);
  const [tick, setTick] = useState(0);
  useEffect(() => api.workdesk?.onChanged(event => {
    if (event.kind === 'outcomes') setTick(n => n + 1);
  }), []);
  const list = useRead(() => api.workdesk
    ? api.workdesk.listOutcomes({ reviewState: review ? 'pending' : 'accepted', limit: limit + 1 })
    : Promise.resolve({ ok: true as const, data: [] }), [review, limit, tick, version, vault.vaultPath]);
  if (!api.workdesk) return null;
  const items = dedupeOutcomeHighlights(list ?? []).filter(item =>
    item.highlight && (!month || !item.occurredAt || localMonth(item.occurredAt) === month));
  return <section className="growth-highlights-card">
    <div className="row"><h2 className="grow">{review ? '待审核工作亮点' : '已采纳工作成果'}</h2><WorkdeskOutcomeManagerButton /></div>
    <small>{review ? '可以在工作成果管理补录，也可以在完成待办后选择「记录成果」。勾选「标记为工作亮点候选」。采纳后可在时间线查看。' : '工作亮点只保存在当前工作区，单独展示，不计入里程碑。'}</small>
    {list && !items.length && <p>{review ? '暂无待审核工作亮点。' : '暂无已采纳工作成果。'}</p>}
    {items.slice(0, limit).map(item => <article key={item.id} className="entry timeline">
      <div className="row"><small>{item.occurredAt ? (/^\d{4}-\d{2}-\d{2}$/.test(item.occurredAt) ? item.occurredAt : stamp(item.occurredAt)) : '完成日期未知'}</small>
        <em>{review ? '待审核' : '已采纳'}</em><b>{item.title}</b></div>
      {item.contribution && <p>{item.contribution}</p>}
      {item.result && <p>{item.result}</p>}
      {review && <div className="row">
        <Action className="primary" run={async () => {
          await ipc(api.workdesk.reviewOutcome({ id: item.id, revision: item.revision, decision: 'accepted' }));
          setTick(n => n + 1); notify('亮点已采纳到成长档案');
        }}>采纳到成长时间线</Action>
        <Action run={async () => {
          await ipc(api.workdesk.reviewOutcome({ id: item.id, revision: item.revision, decision: 'dismissed' }));
          setTick(n => n + 1); notify('已忽略候选，成果仍保留');
        }}>忽略</Action>
      </div>}
    </article>)}
    {(list?.length ?? 0) > limit && limit < 400 && <button type="button" onClick={() => setLimit(n => n + 100)}>查看更多</button>}
  </section>;
}

function localMonth(value: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.slice(0, 7);
  const date = new Date(value);
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
}
