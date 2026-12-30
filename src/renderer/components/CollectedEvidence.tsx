import { useEffect, useState } from 'react';
import { Database, Search } from 'lucide-react';
import type { CollectedItem, CollectorId, CollectorResult } from '@shared/types';
import { AI_SESSION_DATE_EVIDENCE_VERSION } from '@shared/constants/ai-session-date-evidence';
import { DetailDialog } from './DetailDialog';
import { api, failure, ipc, notify, stamp, useSpace } from './ui';
import '../styles/collected-evidence.css';

const labels: Record<CollectorId, string> = {
  git: 'Git 提交', ai_sessions: 'AI 会话', app_tracker: 'App 使用', quick_notes: '随手记',
  wechat: '消息记录', wecom: '企业微信', feishu: '飞书', notion: 'Notion', ics: '日历', todo: '待办'
};
export { labels as captureLabels };
const statuses = { success: '成功', partial: '部分成功', failed: '失败', skipped: '未采集' };
const BATCH = 30;
export const evidenceStatus = (snapshot: CollectorResult, item: CollectedItem) =>
  snapshot.collectorId !== 'ai_sessions' ? null :
    snapshot.stats?.dateEvidenceVersion === 2 ? '旧快照 · 尚未过滤工具历史上下文' :
      snapshot.stats?.dateEvidenceVersion !== AI_SESSION_DATE_EVIDENCE_VERSION ? '旧快照 · 日期未核实' :
        item.metrics?.dateEvidence === 'event' ? '当日事件' :
          item.metrics?.dateEvidence === 'metadata' ? '仅活动时间 · 无会话正文' : '当前快照 · 未提供逐条日期证据';

export function evidenceRows(snapshots: CollectorResult[], filter: string, query: string) {
  const q = query.trim().toLocaleLowerCase();
  return snapshots.flatMap(snapshot => snapshot.items.map(item => ({ snapshot, item }))).filter(({snapshot, item}) => {
    const agent = String(item.metrics?.agent ?? '');
    const searchable = [item.title, item.summary, item.id, item.projectOrContext, agent].filter(Boolean).join('\n').toLocaleLowerCase();
    return (filter === 'all' || filter === snapshot.collectorId || (snapshot.collectorId === 'ai_sessions' && filter === 'agent:' + agent)) && (!q || searchable.includes(q));
  }).sort((a,b) => (Date.parse(b.item.timestamp ?? '') || 0) - (Date.parse(a.item.timestamp ?? '') || 0));
}

export function CollectedEvidenceButton({ day, collector, workspaceId, label = '查看采集记录', disabled }: {
  day: string; collector?: CollectorId; workspaceId?: string; label?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" disabled={disabled} onClick={() => setOpen(true)}><Database size={16} />{label}</button>
    {open && <CollectedEvidenceDialog key={day + collector} day={day} collector={collector} workspaceId={workspaceId} close={() => setOpen(false)} />}
  </>;
}

export function CollectedEvidenceDialog({ day, collector, workspaceId, close }: { day: string; workspaceId?: string; collector?: CollectorId; close: () => void }) {
  const { version } = useSpace();
  const [snapshots, setSnapshots] = useState<CollectorResult[]>([]);
  const [loadState, setLoadState] = useState<'loading'|'ok'|'error'>('loading');
  const [error, setError] = useState('');
  const [revision, reload] = useState(0);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [selectedKey, select] = useState('');
  const [limit, setLimit] = useState(BATCH);
  useEffect(() => {
    let current = true;
    setLoadState('loading');
    setError('');
    ipc(api.collectors.getSnapshots(day)).then(rows => {
      if (current) {
        const daily = rows.filter(s => s.targetDate === day && (workspaceId === undefined || s.materialWorkspaceId === workspaceId) && (!collector || s.collectorId === collector));
        setSnapshots(daily);
        setFilter(value => {
          if (value === 'all' || daily.some(s => s.collectorId === value ||
            (s.collectorId === 'ai_sessions' && s.items.some(i => 'agent:' + String(i.metrics?.agent ?? '') === value)))) return value;
          return 'all';
        });
        setLoadState('ok');
      }
    }).catch(e => {
      if (current) { setLoadState('error'); setError(failure(e)); }
    });
    return () => { current = false; };
  }, [day, collector, workspaceId, version, revision]);

  const agents = Array.from(new Set(snapshots.filter(s => s.collectorId === 'ai_sessions').flatMap(s =>
    s.items.map(i => String(i.metrics?.agent ?? '')).filter(Boolean)))).sort();
  const rows = evidenceRows(snapshots, filter, query);
  const keyOf = (s: CollectorResult, i: CollectedItem) => s.collectorId + ':' + i.id;
  const focused = rows.find(({snapshot, item}) => keyOf(snapshot,item) === selectedKey);
  const selected = focused ?? rows[0];
  const total = snapshots.reduce((n,s) => n+s.items.length,0);
  const latest = snapshots.map(s=>s.collectedAt).sort().at(-1);
  return <DetailDialog title={day + ' · ' + (collector ? labels[collector] + '采集记录' : '采集记录')} close={close}>
    <div className="collected-evidence">
      <p className="notice">这里只读显示当前已保存在本机的快照，不会重新采集或调用 AI。重新采集同一来源会更新快照，因此它不一定是旧日报生成时的原始输入。会话详情只展示已保存片段，不代表完整会话。</p>
      <div className="row evidence-toolbar">
        <div><strong>{loadState === 'ok' ? total + ' 条已保存记录' : '采集快照'}</strong>{latest && <small> · 最近保存 {stamp(latest)}</small>}</div>
        <button type="button" disabled={loadState === 'loading'} onClick={() => reload(v=>v+1)}>刷新已保存记录</button>
      </div>
      {loadState === 'loading' && <p role="status">读取本机快照…</p>}
      {loadState === 'error' && <p role="alert" className="notice warn">{error}</p>}
      {loadState === 'ok' && !snapshots.length && <p>这一天暂无已保存采集记录。请先运行采集或生成对应日期的日报。</p>}
      {loadState === 'ok' && snapshots.length > 0 && <>
        <div className="evidence-source-list">
          {snapshots.map(s => <div key={s.collectorId} className="evidence-source">
            <button type="button" aria-pressed={filter === s.collectorId} onClick={() => {setFilter(s.collectorId);setLimit(BATCH);select('');}}>
              <b>{labels[s.collectorId] || s.collectorId}</b> · {s.items.length} 条 · {statuses[s.status]}
            </button>
            {Boolean(s.warnings?.length || s.errorMessage) && <details><summary>采集提示</summary>{s.errorMessage && <p>{s.errorMessage}</p>}{s.warnings?.map((w,i) => <p key={i}>{w}</p>)}</details>}
          </div>)}
        </div>
        <div className="evidence-filters">
          <label>来源
            <select value={filter} onChange={e=>{setFilter(e.target.value);setLimit(BATCH);select('');}}>
              <option value="all">全部来源</option>
              {snapshots.map(s=><option key={s.collectorId} value={s.collectorId}>{labels[s.collectorId]}</option>)}
              {agents.map(agent=><option key={agent} value={'agent:'+agent}>AI · {agent}</option>)}
            </select>
          </label>
          <label>搜索 <div className="row"><Search size={15}/><input value={query} placeholder="标题、片段、会话 ID" onChange={e=>{setQuery(e.target.value);setLimit(BATCH);select('');}} /></div></label>
        </div>
        <div className="evidence-items">
          <div className="evidence-list" aria-label="采集条目">
            <small>符合条件 {rows.length} 条</small>
            {!rows.length && <p>没有匹配记录</p>}
            {rows.slice(0,limit).map(({snapshot,item})=>{
              const key=keyOf(snapshot,item);
              return <button key={key} type="button" className="evidence-row" aria-pressed={selected && keyOf(selected.snapshot,selected.item)===key} onClick={()=>select(key)}>
                <small>{stamp(item.timestamp)} · {String(item.metrics?.agent ?? labels[snapshot.collectorId])}</small>
                <b>{item.title || '未命名'}</b>
                {evidenceStatus(snapshot,item) && <small>{evidenceStatus(snapshot,item)}</small>}
              </button>;
            })}
            {rows.length>limit && <button type="button" onClick={()=>setLimit(n=>n+BATCH)}>查看更多</button>}
          </div>
          {selected && <section className="evidence-detail">
            <h3>{selected.item.title || '未命名'}</h3>
            <p><small>{labels[selected.snapshot.collectorId]} · {stamp(selected.item.timestamp)} · {evidenceStatus(selected.snapshot,selected.item) || '本机采集'}</small></p>
            {selected.item.projectOrContext && <p className="evidence-ref">项目：{selected.item.projectOrContext}</p>}
            <h4>{selected.snapshot.collectorId === 'ai_sessions' ? '已保存的会话片段' : '已保存的内容'}</h4>
            <pre>{selected.item.summary || '没有保存正文或摘要。'}</pre>
            <h4>{selected.snapshot.collectorId === 'ai_sessions' ? '会话 ID' : '记录 ID'}</h4>
            <div className="evidence-ref">{selected.item.id}</div>
            <button type="button" onClick={async ()=>{try{await navigator.clipboard.writeText(selected.item.id);notify('已复制 ID');}catch(e){notify(failure(e));}}}>复制 ID</button>
            {selected.item.rawRef && <p className="evidence-ref">来源引用：{selected.item.rawRef}</p>}
            {Boolean(Object.keys(selected.item.metrics ?? {}).length) && <details><summary>采集指标</summary><dl>{Object.entries(selected.item.metrics ?? {}).map(([name,value])=><div key={name}><dt>{name}</dt><dd>{String(value)}</dd></div>)}</dl></details>}
          </section>}
        </div>
      </>}
    </div>
  </DetailDialog>;
}
