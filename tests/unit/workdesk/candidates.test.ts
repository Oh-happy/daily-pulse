import { describe, expect, it, vi } from 'vitest';
import { AI_SESSION_DATE_EVIDENCE_VERSION } from '@shared/constants/ai-session-date-evidence';
import type { CollectedItem, CollectorResult } from '@shared/types/collector';
import { collectWorkdeskCandidates, extractWorkdeskCandidates } from '@main/workdesk/candidates';

const date='2026-12-28';
const today=new Date(2026,11,28,12,0,0);
const eventTime=today.toISOString();
function item(id:string,requestExcerpt:string,extra:Partial<CollectedItem>={}):CollectedItem {
  return { id,source:'ai_sessions',category:'ai_session',timestamp:eventTime,title:'旧标题不可依赖',summary:'助手总结不可依赖',
    metrics: {agent:'claudeCode',requests:1,dateEvidence:'event',requestExcerpt,replyExcerpt:'助手建议明天14:30开会'}, ...extra };
}
function snapshot(items:CollectedItem[],extra:Partial<CollectorResult>={}):CollectorResult {
  return { collectorId:'ai_sessions',targetDate:date,status:'success',items,stats:{dateEvidenceVersion:AI_SESSION_DATE_EVIDENCE_VERSION},warnings:[],collectedAt:eventTime,...extra };
}

describe('local verified workdesk auto-capture candidates',()=>{
  it('extracts only short explicit task/meeting candidates; anchors relative dates on the local calendar day',()=>{
    const out=extractWorkdeskCandidates([snapshot([
      item('s1','明天14:30开会；请张三后天17:00前确认合同；待办：提交月度清单')
    ])],date);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({sourceId:'s1',source:'ai_sessions:claudeCode',date,
      kind:'event',title:'明天14:30开会',dueDate:'2026-12-29',startAt:new Date(2026,11,29,14,30).toISOString()});
    expect(out[0].endAt).toBeUndefined();
    expect(out[1]).toMatchObject({kind:'task',dueDate:'2026-12-30',dueTime:'17:00'});
    expect(out[2].kind).toBe('task');
    expect(out[2].dueDate).toBeUndefined();
    expect(out.every(c=>/^[a-f0-9]{64}$/.test(c.id))).toBe(true);
    expect(JSON.stringify(out)).not.toMatch(/旧标题|助手总结|助手建议|requestExcerpt|replyExcerpt/);
  });
  it('recognizes simple calendar appointment and explicitly marked undated task, not preparation as a meeting',()=>{
    const out=extractWorkdeskCandidates([snapshot([
      item('meeting','明天14:30项目会议'),
      item('todo','待办：学习LoRA微调'),
      item('prep','我明天前确认项目会议时间')
    ])],date);
    expect(out.map(c=>c.kind)).toEqual(['event','task','task']);
    expect(out[0].startAt).toBe(new Date(2026,11,29,14,30).toISOString());
    expect(out[1].dueDate).toBeUndefined();
  });
  it('retains explicit start/end seconds; leaves unknown time and duration for confirmation',()=>{
    const out=extractWorkdeskCandidates([snapshot([
      item('s2','2026年12月30日14:30:15至15:45:20项目评审会'),
      item('s3','后天开会'),
      item('s4','明天14:30至13:00开会'),
      item('s5','明天14:30:90开会')
    ])],date);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({kind:'event',dueDate:'2026-12-30',startAt:new Date(2026,11,30,14,30,15).toISOString(),endAt:new Date(2026,11,30,15,45,20).toISOString()});
    expect(out[1]).toMatchObject({kind:'event',dueDate:'2026-12-30'});
    expect(out[1].startAt).toBeUndefined();
    expect(out[1].endAt).toBeUndefined();
  });
  it('does not resurrect accepted/ignored candidate identities on repeated reads, whitespace and source alias changes',()=>{
    const original=item('session-id','明天14:30开会');
    const renamed=item('session-id','明天  14:30开会。',{metrics:{agent:'agy',requests:1,dateEvidence:'event',requestExcerpt:'明天  14:30开会。'}});
    const a=extractWorkdeskCandidates([snapshot([original])],date);
    const b=extractWorkdeskCandidates([snapshot([renamed,original])],date);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(b[0].id).toBe(a[0].id);
    expect(extractWorkdeskCandidates([snapshot([original])],date)).toEqual(a);
  });
  it('rejects old snapshots, endpoint activity, non-request messages and untrusted items',()=>{
    const unknown=item('s0','明天14:30开会');
    const rejects=[
      item('s1','明天14:30开会',{metrics:{agent:'claudeCode',requests:1,dateEvidence:'metadata',requestExcerpt:'明天14:30开会'}}),
      item('s2','明天14:30开会',{metrics:{agent:'claudeCode',requests:0,dateEvidence:'event',requestExcerpt:'明天14:30开会'}}),
      item('s3','明天14:30开会',{timestamp:'2026-12-25T08:00:00Z'}),
      item('s4','明天14:30开会',{timestamp:'2026-12-28T12:00:00'}),
      item('s5','明天14:30开会',{source:'git'}),
      item('s6','明天14:30开会',{category:'ai_usage'}),
      item('s7','',{title:'明天14:30开会',summary:'明天14:30开会',metrics:{agent:'claudeCode',requests:1,dateEvidence:'event',replyExcerpt:'明天14:30开会'}}),
      item('s8','明天14:30开会',{metrics:{agent:'claudeCode',requests:NaN,dateEvidence:'event',requestExcerpt:'明天14:30开会'}})
    ];
    expect(extractWorkdeskCandidates([snapshot(rejects),
      snapshot([unknown],{stats:{dateEvidenceVersion:2}}),
      snapshot([unknown],{targetDate:'2026-12-27'}),
      snapshot([unknown],{status:'failed'})
    ],date)).toEqual([]);
  });
  it('rejects historical, quoted, completed, cancelled, speculative, undated and ambiguous text conservatively',()=>{
    const fixtures=[
      '昨天14:30开会','已经完成明天17:00前提交报告','假设明天14:30开会',
      '明天14:30开会吗？','不要安排明天14:30开会','如果明天14:30开会','总结一下明天14:30开会的内容',
      '例如明天14:30开会','会议纪要：明天14:30开会','明天14:30或者15:30开会',
      '2026年2月30日14:30开会','明天14:30或是后天16:30开会','明天开过会了',
      '请你帮我提交报告','今天把旧任务复盘','之前做过明天的会议计划','请问明天14:30开会',
      '引用历史聊天；明天14:30开会','“明天14:30开会”','```\n明天14:30开会\n```',
      'Message Type: MESSAGE\nPayload: 明天14:30开会','明天14:30开会 https://example.com',
      '明天14:30开会 token=abc123','明天14:30开会 密码：foo',
      '12月31日14:30开会','明天9点开会','等一下14:30开会','明天14:30:90开会',
      '我可能明天前提交报告','明天14:30开会；取消这个会议','明天14:30开会；已经确认不参加'
    ];
    expect(extractWorkdeskCandidates([snapshot(fixtures.map((text,i)=>item('bad'+i,text)))],date)).toEqual([]);
  });
  it('reads only saved current local date snapshots, never starts collection',()=>{
    const registry={getSnapshots:vi.fn().mockReturnValue([snapshot([item('s9','明天14:30开会')])]),
      runAll:vi.fn(),runOne:vi.fn()};
    expect(collectWorkdeskCandidates(registry,date,today)).toHaveLength(1);
    expect(collectWorkdeskCandidates(registry,'2026-12-27',today)).toEqual([]);
    expect(registry.getSnapshots).toHaveBeenCalledTimes(1);
    expect(registry.runAll).not.toHaveBeenCalled();
    expect(registry.runOne).not.toHaveBeenCalled();
  });
});
