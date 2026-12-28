import { mkdtempSync, rmSync, mkdirSync, writeFileSync, utimesSync, truncateSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { it, expect, vi } from 'vitest';
import { AiSessionsCollector } from '@main/collectors/ai-sessions';
import { detectLocalAiPaths } from '@main/collectors/ai-sessions/local-logs.source';
import { MagpieSource } from '@main/collectors/ai-sessions/magpie.source';
import { dateRange } from '@main/collectors/registry';
import { DEFAULT_AI_SESSIONS_CONFIG } from '@shared/constants/defaults';
import { AI_SESSION_LOCAL_SOURCES } from '@shared/constants/ai-local-sources';
import type { AiSessionsCollectorConfig } from '@shared/types/collector';

const range = dateRange('2025-02-02');
const config = { ...DEFAULT_AI_SESSIONS_CONFIG, enabled: true, enableLocalLogFallback: false };
const signal = new AbortController().signal;

it('reads dated rollups, filters endpoint hints, and only accepts timestamped target-day transcript parts', async () => {
  const session = { agent: 'agy', id: 'one', title: 'task', cwd: '/work', cost: 2, input: 1, output: 2,
    models: [{ model: 'model' }], start: range.startIso, last: range.startIso, transcript: true };
  const run = vi.fn().mockResolvedValueOnce(JSON.stringify({
    from: range.targetDate, to: range.targetDate, days: [{ date: range.targetDate, active: 32, cost: 5 }],
    models: [{name:'model'}], cache_read: 44
  })).mockResolvedValueOnce(JSON.stringify([session,
    { ...session, id: 'two', last: range.endIso, start: '2020-01-01' },
    { ...session, id: 'old', start: '2020-01-01', last: '2021-01-01' }
  ])).mockResolvedValueOnce(JSON.stringify({ session, transcript: { parts: [{ role: 'user', kind:'text', text: 'historical request', timestamp: '2020-01-01T10:00:00Z' }, { role: 'assistant', kind:'text', text: 'undated history' }, { role: 'assistant', kind:'text', text: 'fixed token=private', timestamp: range.endIso }], cut:true }, next:1, notes:['more from message 1'] }));
  const out = await new AiSessionsCollector(new MagpieSource(run)).collect(range,
    { ...config, maxSnippetSessions: 1 }, signal);
  expect(run.mock.calls.map(c => c[1])).toEqual([['sessions','--days','90','--json'],
    ['sessions','--limit','100','--json'],['sessions','show','agy:two','--max-chars','1200','--json']]);
  expect(out.stats).toMatchObject({ count: 2, cost: 5, active: 32, models: 'model', cache_read: 44 });
  expect(out.items[0]).toMatchObject({ summary: '当日助手回复（未独立验证）：fixed token=[REDACTED]', metrics: {agent:'agy',dateEvidence:'event'} });
  expect(out.items[1].metrics).toEqual({ agent:'agy',dateEvidence:'metadata' });
  expect(JSON.stringify(out.items)).not.toMatch(/historical request|undated history/);
});

it('falls back to four local formats, skips stale logs, deduplicates by id and prefers Magpie', async () => {
  const root = mkdtempSync(resolve('tests/session-'));
  try {
    function fixture(agent: string, file: string, rows: unknown[], stale = false) {
      const dir = join(root,agent);
      mkdirSync(dir,{recursive:true});
      const path = join(dir,file);
      writeFileSync(path,rows.map(r => JSON.stringify(typeof r === 'object' && r ? { timestamp: stale ? '2020-01-01T00:00:00Z' : range.startIso, ...r } : r)).join('\n'));
      const time = new Date(stale ? '2020-01-01' : range.startIso);
      utimesSync(path,time,time);
      return dir;
    }
    const customLogPaths = {
      orca: fixture('orca','transcript.jsonl',[{role:'user',content:'orca',cwd:'/work',sessionId:'one'}]),
      codex: fixture('codex','log.jsonl',[{type:'session_meta',payload:{id:'codex',cwd:'/repo'}},
        {type:'response_item',payload:{role:'user',content:[{type:'input_text',text:'task'}]}}]),
      claudeCode: fixture('claude','a.jsonl',[{sessionId:'a',message:{role:'user',content:'claude'}},
        {message:{role:'assistant',content:'done',model:'test'}}]),
      cursor: fixture('cursor','workspace.json',[{folder:'file:///working'}])
    };
    fixture('claude','other.jsonl',[{sessionId:'one',type:'user',message:{content:'duplicate'}}]);
    fixture('claude','stale.jsonl',[{sessionId:'old',type:'user',message:{content:'stale'}}],true);
    const run = vi.fn().mockRejectedValue(new Error('missing'));
    const collect = () => new AiSessionsCollector(new MagpieSource(run)).collect(range,
      {...config,enableLocalLogFallback:true,customLogPaths},signal);
    const out = await collect();
    expect(out.status).toBe('partial');
    expect(out.items.map(i=>i.title)).toEqual(['orca','claude','task']);
    expect(out.items[1].metrics).toMatchObject({model:'test',messages:2});
    expect(out.items[2].projectOrContext).toBe('/repo');
    run.mockResolvedValueOnce('{}').mockResolvedValueOnce(JSON.stringify([{ id:'one',agent:'agy',title:'preferred',last:range.endIso }]));
    const preferred = await collect();
    expect(preferred.items).toHaveLength(3);
    expect(preferred.items[0].title).toBe('orca');
    expect(preferred.items[0].metrics?.dateEvidence).toBe('event');
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it('uses inclusive history days, ignores pagination notes and derives distinct daily models', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2025-02-04T12:00:00'));
    const run = vi.fn().mockResolvedValueOnce(JSON.stringify({from:range.targetDate,to:'2025-02-04',
      days:[{date:range.targetDate}],models:[{name:'wrong'}]}))
      .mockResolvedValueOnce(JSON.stringify([{id:'x',agent:'orca',title:'fallback',last:range.endIso,
        transcript:true,models:[{model:'a, b, , a'}]}]))
      .mockResolvedValueOnce(JSON.stringify({transcript:{parts:[],cut:false},notes:['more from message 1']}));
    const out = await new AiSessionsCollector(new MagpieSource(run)).collect(range,config,signal);
    expect(run.mock.calls[0][1]).toEqual(['sessions','--days','3','--json']);
    expect(out.items[0].summary).toContain('不能作为今日任务完成证据');
    expect(out.stats.models).toBeUndefined();
  } finally { vi.useRealTimers(); }
});

it('scans mainstream local sources, prefers custom roots and silently skips absent or binary desktop data', async () => {
  const root = mkdtempSync(resolve('tests/session-'));
  try {
    const localSources = { ...AI_SESSION_LOCAL_SOURCES, ...Object.fromEntries(Object.keys(AI_SESSION_LOCAL_SOURCES).map((key) => [key, false])) };
    const customLogPaths: Record<string, string> = {};
    const sources = ['workbuddy', 'trae', 'windsurf', 'qwenCode', 'geminiCli', 'opencode', 'doubao', 'qianwen', 'chatgpt', 'claudeDesktop'] as const;
    for (const source of sources) {
      const dir = join(root, source);
      mkdirSync(dir, { recursive: true });
      const workspace = false; // workspace metadata alone is not a date-stamped AI event
      const path = join(dir, workspace ? 'workspace.json' : 'session.jsonl');
      const data = workspace
        ? JSON.stringify({ folder: '/workspace/' + source, title: source + ' workspace' })
        : JSON.stringify({ sessionId: source + '-id', role: 'user', content: source + ' task', timestamp: range.startIso }) + '\n';
      writeFileSync(path, data);
      utimesSync(path, new Date(range.startIso), new Date(range.startIso));
      customLogPaths[source] = dir;
      localSources[source] = true;
    }
    writeFileSync(join(root, 'doubao', 'state.ldb'), Buffer.from([0, 1, 2, 3]));
    writeFileSync(join(root, 'doubao', 'encrypted.json'), Buffer.from([0, 159, 146, 150]));
    writeFileSync(join(root, 'qianwen', 'malformed.jsonl'), '{not-json}\n');
    writeFileSync(join(root, 'qianwen', 'notes.txt'), 'not a supported export');
    const jsonPath = join(root, 'qwenCode', 'session.json');
    writeFileSync(jsonPath, JSON.stringify({ title: 'Qwen JSON session', messages: [{ role: 'user', content: 'Qwen JSON session', timestamp: range.startIso }] }));
    utimesSync(jsonPath, new Date(range.startIso), new Date(range.startIso));
    const out = await new AiSessionsCollector().collect(range, {
      ...config, useMagpie: false, enableLocalLogFallback: true,
      localSources, customLogPaths
    }, signal);
    expect(new Set(out.items.map((item) => item.metrics?.agent))).toEqual(new Set(sources));
    expect(out.warnings).toEqual([]);
    expect(out.items.some((item) => item.title === 'Qwen JSON session')).toBe(true);

    const absent = Object.fromEntries(sources.map((source) => [source, join(root, 'absent', source)]));
    const skipped = await new AiSessionsCollector().collect(range, {
      ...config, useMagpie: false, enableLocalLogFallback: true,
      localSources, customLogPaths: absent
    }, signal);
    expect(skipped.items).toEqual([]);
    expect(skipped.warnings).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('merges default switches for legacy four-source configurations', async () => {
  const root = mkdtempSync(resolve('tests/session-'));
  try {
    mkdirSync(root, { recursive: true });
    const path = join(root, 'session.jsonl');
    writeFileSync(path, JSON.stringify({ role: 'user', content: 'default enabled', timestamp: range.startIso }));
    utimesSync(path, new Date(range.startIso), new Date(range.startIso));
    const legacy = { ...config, useMagpie: false, enableLocalLogFallback: true,
      localSources: { orca: false, claudeCode: false, codex: false, cursor: false } as AiSessionsCollectorConfig['localSources'],
      customLogPaths: { qwenCode: root } };
    const out = await new AiSessionsCollector().collect(range, legacy, signal);
    expect(out.items).toHaveLength(1);
    expect(out.items[0].metrics?.agent).toBe('qwenCode');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('bounds Orca traversal and rows, retains target-day replies across later writes and skips unrelated Cursor JSON', async () => {
  const root = mkdtempSync(resolve('tests/session-'));
  try {
    const tomorrow = dateRange('2025-02-03').startIso;
    const rows = [
      {type:'USER_INPUT',created_at:range.startIso,content:'task'},
      {type:'PLANNER_RESPONSE',created_at:range.endIso,content:'answer'},
      {type:'PLANNER_RESPONSE',created_at:range.endIso,tool_calls:[{}]},
      {type:'PLANNER_RESPONSE',created_at:tomorrow,content:'later'}
    ].map(row => JSON.stringify(row)).join('\r\n');
    for (const id of ['first','second','flat','large','deep/'.repeat(12)]) {
      const dir = id === 'flat' ? join(root,id) : join(root,id,'.system_generated','logs');
      mkdirSync(dir,{recursive:true});
      const path = join(dir,'transcript.jsonl');
      writeFileSync(path,(id === 'first' ? 'x'.repeat(1100000)+'\n' : '')+rows);
      if (id === 'large') truncateSync(path, 65*1024*1024);
      utimesSync(path,new Date(tomorrow),new Date(tomorrow));
    }
    const json = join(root,'other.json');
    writeFileSync(json,'{"folder":"ignored"}');
    utimesSync(json,new Date(range.startIso),new Date(range.startIso));
    const out = await new AiSessionsCollector().collect(range,{...config,useMagpie:false,
      enableLocalLogFallback:true,localSources:{...AI_SESSION_LOCAL_SOURCES,...Object.fromEntries(Object.keys(AI_SESSION_LOCAL_SOURCES).map((key) => [key,false])),orca:true,cursor:true},
      customLogPaths:{orca:root,cursor:root}},signal);
    expect(out.items.map(i=>i.id).sort()).toEqual(['first','flat','second']);
    for (const item of out.items)
      expect(item).toMatchObject({title:'task',summary:'当日请求（未证实交付）：task\n当日助手回复（未独立验证）：answer',timestamp:range.startIso,metrics:{messages:2,toolCalls:1}});
    expect(out.warnings).toHaveLength(2);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it('omits local message bodies from titles, summaries and model context when snippets are disabled', async () => {
  const {buildDailyContext} = await import('@main/pipeline/context-builder');
  const root = mkdtempSync(resolve('tests/session-'));
  try {
    const file = join(root,'conversation.jsonl');
    writeFileSync(file, JSON.stringify({role:'user',content:'private-body',timestamp:range.startIso})+'\n'+JSON.stringify({role:'assistant',content:'private-reply',timestamp:range.startIso}));
    const time = new Date(range.startIso);
    utimesSync(file,time,time);
    const out = await new AiSessionsCollector().collect(range,{
      ...config,useMagpie:false,enableLocalLogFallback:true,fetchTranscriptSnippets:false,
      localSources:{...AI_SESSION_LOCAL_SOURCES,
        ...Object.fromEntries(Object.keys(AI_SESSION_LOCAL_SOURCES).map(key=>[key,false])),claudeCode:true},
      customLogPaths:{claudeCode:root}
    },signal);
    expect(out.items.some(item=>item.title==='claudeCode 会话')).toBe(true);
    expect(JSON.stringify(out.items)).not.toContain('private-');
    const context = buildDailyContext({targetDate:range.targetDate,snapshots:[out],quickNotes:[],roadmap:null});
    expect(context.collectedContext).not.toContain('private-');
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it('detects all local tools in candidate order and retains defaults on misses', () => {
  const support = mkdtempSync(resolve('tests/session-'));
  vi.stubEnv('APPDATA', support);
  try {
    const defaultPaths = ['Qianwen', 'Tongyi', '通义'].map((name) => join(support, name));
    const paths = detectLocalAiPaths();
    expect(Object.keys(paths).sort()).toEqual(Object.keys(AI_SESSION_LOCAL_SOURCES).sort());
    expect(paths.qianwen).toEqual({ detectedPath: null, defaultPaths });
    mkdirSync(defaultPaths[2]);
    mkdirSync(defaultPaths[1]);
    writeFileSync(defaultPaths[0], 'not a directory');
    expect(detectLocalAiPaths().qianwen).toEqual({ detectedPath: defaultPaths[1], defaultPaths });
    rmSync(defaultPaths[0]);
    mkdirSync(defaultPaths[0]);
    expect(detectLocalAiPaths().qianwen).toEqual({ detectedPath: defaultPaths[0], defaultPaths });
  } finally {
    vi.unstubAllEnvs();
    rmSync(support, { recursive: true, force: true });
  }
});

it('uses inclusive message timestamps before mtime for JSON and filters JSONL per row', async () => {
  const root = mkdtempSync(resolve('tests/session-'));
  try {
    const future = new Date(Date.parse(range.endIso) + 86400000);
    const past = new Date(Date.parse(range.startIso) - 86400000);
    const messages = [past, range.startIso, range.endIso, future].map((timestamp, i) =>
      ({ timestamp, role: 'user', content: 'row' + i }));
    for (const [name, data, date] of [
      ['a.json', JSON.stringify({ messages }), future],
      ['b.json', JSON.stringify({ title: 'future' }), future],
      ['c.json', JSON.stringify({ title: 'past' }), past],
      ['d.jsonl', messages.map(m => JSON.stringify(m)).join('\n'), future]
    ] as const) {
      const path = join(root, name);
      writeFileSync(path, data);
      utimesSync(path, date, date);
    }
    const localSources = Object.fromEntries(Object.keys(AI_SESSION_LOCAL_SOURCES).map(k => [k, k === 'qwenCode']));
    const out = await new AiSessionsCollector().collect(range, {
      ...config, useMagpie: false, enableLocalLogFallback: true,
      localSources: { ...AI_SESSION_LOCAL_SOURCES, ...localSources }, customLogPaths: { qwenCode: root }
    }, signal);
    expect(out.items.map(i => i.metrics?.messages)).toEqual([2, 2]);
    expect(JSON.stringify(out.items)).not.toMatch(/row0|row3/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('only attributes explicitly timed today events from resumed files in local natural day, never file mtime or session updatedAt', async () => {
  const root = mkdtempSync(resolve('tests/session-'));
  const day = { targetDate: '2026-12-28', startIso:'2026-12-27T16:00:00.000Z', endIso:'2026-12-28T15:59:59.999Z' };
  try {
    const write = (name: string, rows: unknown[], modified = day.endIso) => {
      const file = join(root, name);
      mkdirSync(join(file,'..'), { recursive:true });
      writeFileSync(file, name.endsWith('.jsonl') ? rows.map(row => JSON.stringify(row)).join('\n') : JSON.stringify(rows[0]));
      utimesSync(file, new Date(modified), new Date(modified));
    };
    write('claude/historical.jsonl', [
      {role:'user',content:'HISTORICAL ONLY',timestamp:'2026-12-27T23:59:59+08:00'},
      {role:'assistant',content:'UNKNOWN TIME'}
    ]);
    write('claude/resumed.jsonl', [
      {role:'user',content:'HISTORICAL START',timestamp:'2026-12-22T09:00:00+08:00'},
      {role:'user',content:'AMBIGUOUS LOCAL TIME',timestamp:'2026-12-28T13:00:00'},
      {role:'user',content:'PSEUDO UPDATED',updatedAt:'2026-12-28T08:00:00+08:00'},
      {role:'assistant',content:'AUTHENTIC TODAY REPLY',timestamp:'2026-12-28T00:00:00+08:00'},
      {role:'assistant',content:'TOMORROW',timestamp:'2026-12-29T00:00:00+08:00'}
    ], '2026-12-29T00:00:00+08:00');
    write('qwen/chat.json', [{title:'HISTORICAL TITLE',updatedAt:day.endIso,messages:[
      {role:'user',content:'HISTORICAL BODY',timestamp:'2026-12-27T23:59:59+08:00'},
      {role:'assistant',content:'UNKNOWN BODY'},
      {role:'user',content:'AUTHENTIC QWEN',timestamp: day.endIso}
    ]}]);
    write('codex/session.jsonl', [
      {type:'session_meta',payload:{id:'codex-id'},timestamp:'2026-12-22T09:00:00+08:00'},
      {type:'response_item',payload:{role:'user',content:[{text:'AUTHENTIC CODEX'}]},timestamp:day.startIso},
      {type:'event_msg',payload:{type:'user_message',message:'AUTHENTIC CODEX'},timestamp:day.startIso}
    ]);
    write('cursor/workspace.json',[{folder:'HISTORICAL WORKSPACE',updatedAt:day.endIso}]);
    const run = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ from:day.targetDate, to:day.targetDate,days:[{date:day.targetDate,input:3}]}))
      .mockResolvedValueOnce(JSON.stringify([{agent:'codex',id:'codex-id',title:'HISTORICAL CODEX TITLE',start:'2026-12-22T09:00:00+08:00',last:day.endIso,transcript:true,input:9999,cost:990}]))
      .mockResolvedValueOnce(JSON.stringify({transcript:{parts:[{role:'user',text:'UNDATED MAGPIE'}]}}));
    const out = await new AiSessionsCollector(new MagpieSource(run)).collect(day, {
      ...config,useMagpie:true,enableLocalLogFallback:true,
      localSources:{...AI_SESSION_LOCAL_SOURCES,...Object.fromEntries(Object.keys(AI_SESSION_LOCAL_SOURCES).map(k=>[k,['claudeCode','qwenCode','codex','cursor'].includes(k)]))},
      customLogPaths:{claudeCode:join(root,'claude'),qwenCode:join(root,'qwen'),codex:join(root,'codex'),cursor:join(root,'cursor')}
    },signal);
    expect(out.items).toHaveLength(3);
    expect(out.items.find(item=>item.id==='codex-id')).toMatchObject({title:'AUTHENTIC CODEX',metrics:{messages:1,dateEvidence:'event'}});
    expect(out.stats.input).toBe(3);
    expect(out.stats.cost).toBeUndefined();
    expect(out.stats.dateEvidenceVersion).toBe(3);
    expect(JSON.stringify(out.items)).toContain('AUTHENTIC TODAY REPLY');
    expect(JSON.stringify(out.items)).toContain('AUTHENTIC QWEN');
    expect(JSON.stringify(out.items)).not.toMatch(/HISTORICAL|UNKNOWN|TOMORROW|AMBIGUOUS|UNDATED|PSEUDO|9999/);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it('separates authentic same-day requests from forwarded history, Claude tool-result-as-user, Codex controls and Orca errors', async () => {
  const root = mkdtempSync(resolve('tests/session-'));
  const day = { targetDate: '2026-12-28', startIso:'2026-12-27T16:00:00.000Z', endIso:'2026-12-28T15:59:59.999Z' };
  try {
    const write = (name: string, rows: unknown[]) => {
      const file = join(root, name);
      mkdirSync(join(file,'..'), { recursive:true });
      writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n'));
      utimesSync(file, new Date(day.endIso), new Date(day.endIso));
    };
    write('claude/claude-session.jsonl', [
      {type:'user',isCompactSummary:true,timestamp:day.startIso,message:{role:'user',content:[{type:'text',text:'OLD HISTORY COMPACTION'}]}},
      {type:'user',timestamp:day.startIso,message:{role:'user',content:[{type:'tool_result',content:[{type:'text',text:'OLD IPC READ RESULT'}]}]}},
      {type:'user',timestamp:day.startIso,sourceToolAssistantUUID:'123',message:{role:'user',content:[{type:'text',text:'OLD TOOL RESULT EVEN IF TEXT'}]}},
      {type:'user',timestamp:day.startIso,message:{role:'user',content:[{type:'text',text:'<system-reminder>OLD AUTO CONTEXT</system-reminder>'}]}},
      {type:'user',timestamp:day.startIso,message:{role:'user',content:[{type:'text',text:'继续昨天 Item111，只读复查'},{type:'text',text:'<task-notification>OLD ASYNC COMPLETION</task-notification>'}]}},
      {type:'assistant',timestamp:day.endIso,message:{role:'assistant',content:[{type:'thinking',thinking:'OLD THINKING'},{type:'tool_use',input:{old:'OLD TOOL INPUT'}},{type:'text',text:'已查看，尚未修改任何代码'}]}}
    ]);
    write('codex/codex-session.jsonl', [
      {type:'response_item',payload:{type:'custom_tool_call_output',output:'OLD CODEX OUTPUT'},timestamp:day.startIso},
      {type:'response_item',payload:{role:'user',content:[{type:'input_text',text:'Message Type: MESSAGE\nTask name: /root/worker\nSender: /root\nPayload: OLD INTERNAL TRANSFER'}]},timestamp:day.startIso},
      {type:'response_item',payload:{role:'user',content:[{type:'input_text',text:'今天看看之前 AlphaData 简历，不需要修改'}]},timestamp:day.endIso},
      {type:'response_item',payload:{role:'assistant',content:[{type:'output_text',text:'仅提出复盘建议'}]},timestamp:day.endIso}
    ]);
    write('orca/session/.system_generated/logs/transcript.jsonl', [
      {type:'USER_INPUT',source:'USER_EXPLICIT',created_at:day.startIso,content:'检查图片生成是否恢复'},
      {type:'GENERIC',source:'MODEL',status:'ERROR',created_at:day.endIso,error:{code:503},content:'OLD OUTPUT ERROR DETAILS'},
      {type:'PLANNER_RESPONSE',source:'MODEL',status:'ERROR',created_at:day.endIso,content:'OLD ERROR RESPONSE'},
      {type:'PLANNER_RESPONSE',source:'MODEL',status:'DONE',created_at:day.endIso,tool_calls:[{}]},
      {type:'PLANNER_RESPONSE',source:'MODEL',status:'DONE',created_at:day.endIso,content:'尚未确认恢复'}
    ]);
    const out = await new AiSessionsCollector().collect(day, {
      ...config,useMagpie:false,enableLocalLogFallback:true,
      localSources:{...AI_SESSION_LOCAL_SOURCES,...Object.fromEntries(Object.keys(AI_SESSION_LOCAL_SOURCES).map(k=>[k,['claudeCode','codex','orca'].includes(k)]))},
      customLogPaths:{claudeCode:join(root,'claude'),codex:join(root,'codex'),orca:join(root,'orca')}
    },signal);
    // Use unique IDs for each source (Codex/Claude may both call a file session.jsonl).
    const combined = JSON.stringify(out.items);
    expect(combined).not.toMatch(/OLD (?:HISTORY|IPC|TOOL|AUTO|ASYNC|THINKING|CODEX|INTERNAL|OUTPUT|ERROR)/);
    const claude = out.items.find(i=>i.metrics?.agent==='claudeCode');
    expect(claude).toMatchObject({title:'继续昨天 Item111，只读复查',metrics:{requests:1,replies:1,toolResults:2,toolCalls:1}});
    expect(claude?.summary).toContain('尚未修改任何代码');
    expect(out.items.find(i=>i.metrics?.agent==='codex')).toMatchObject({title:'今天看看之前 AlphaData 简历，不需要修改',metrics:{requests:1,replies:1,toolResults:1}});
    // Orca's real protocol failure is a count, not a completed task or old text.
    const orca=out.items.find(i=>i.metrics?.agent==='orca');
    expect(orca).toMatchObject({metrics:{requests:1,replies:1,errors:2,toolCalls:1}});
    expect(orca?.summary).toContain('未独立验证');
  } finally { rmSync(root,{recursive:true,force:true}); }
});
