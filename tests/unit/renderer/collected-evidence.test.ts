import { describe, expect, it, vi } from 'vitest';
import type { CollectorResult } from '@shared/types';
vi.mock('../../../src/renderer/components/ui', () => ({
  api: {}, failure: String, ipc: vi.fn(), notify: vi.fn(), stamp: String, useSpace: () => ({version:0})
}));
const path = '../../../src/renderer/components/CollectedEvidence';
const { evidenceRows, evidenceStatus } = await import(path);
const day = '2026-12-28';
const ai: CollectorResult = {
  collectorId:'ai_sessions', targetDate:day, status:'partial', collectedAt:'2026-12-28T13:00:00Z',
  warnings:['部分日志无法读取'], stats:{dateEvidenceVersion:3},
  items:[
    { id:'c1', source:'ai_sessions',category:'ai_session',title:'Claude 模拟任务', summary:'当天片段文本', timestamp:'2026-12-28T10:00:00+08:00',metrics:{agent:'claude',dateEvidence:'event'} },
    { id:'c2',source:'ai_sessions',category:'ai_session',title:'会话活动（仅时间）',summary:'缺少事件时间',timestamp:'2026-12-28T12:00:00Z',metrics:{agent:'codex',dateEvidence:'metadata'} }
  ]
};
const git: CollectorResult = {
  collectorId:'git',targetDate:day,status:'success',collectedAt:'2026-12-28T13:00:00Z',
  warnings:[],stats:{count:1}, items:[{id:'g1',source:'git',category:'commit',title:'修复测试',summary:'提交摘要',timestamp:'2026-12-28T07:00:00Z'}]
};
describe('saved collection evidence',()=>{
  it('filters source, agent, text and id without a collection request',()=>{
    expect(evidenceRows([ai,git],'all','').map((r:any)=>r.item.id)).toEqual(['c2','g1','c1']);
    expect(evidenceRows([ai,git],'agent:claude','当天片段')).toHaveLength(1);
    expect(evidenceRows([{...git, items:[{...git.items[0],metrics:{agent:'claude'}}]}],'agent:claude','')).toHaveLength(0);
    expect(evidenceRows([ai,git],'ai_sessions','C2')).toHaveLength(1);
    expect(evidenceRows([ai,git],'git','Claude')).toHaveLength(0);
  });
  it('distinguishes verified daily content, activity-only sessions and old snapshots',()=>{
    expect(evidenceStatus(ai,ai.items[0])).toBe('当日事件');
    expect(evidenceStatus(ai,ai.items[1])).toContain('仅活动时间');
    expect(evidenceStatus({...ai,stats:{dateEvidenceVersion:2}},ai.items[0])).toBe('旧快照 · 尚未过滤工具历史上下文');
    expect(evidenceStatus({...ai,stats:{dateEvidenceVersion:1}},ai.items[0])).toContain('日期未核实');
    expect(evidenceStatus({...ai,stats:{}},ai.items[0])).toContain('日期未核实');
    expect(evidenceStatus(ai,{...ai.items[0], metrics:{agent:'claude'}})).toContain('未提供逐条日期证据');
    expect(evidenceStatus(git,git.items[0])).toBeNull();
  });
});
