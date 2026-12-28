import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { AiSessionsCollector } from '@main/collectors/ai-sessions';
import { ANTIGRAVITY_SUMMARIES_DB, applyAntigravitySqliteWal, readAntigravity } from '@main/collectors/ai-sessions/antigravity.source';
import { MagpieSource } from '@main/collectors/ai-sessions/magpie.source';
import { detectLocalAiPaths } from '@main/collectors/ai-sessions/local-logs.source';
import { loadSqlJs } from '@main/storage/database';
import { DEFAULT_AI_SESSIONS_CONFIG } from '@shared/constants/defaults';
import { AI_SESSION_LOCAL_SOURCES } from '@shared/constants/ai-local-sources';
import type { CollectedItem } from '@shared/types/collector';

const ids = [
  '21111111-1111-4111-a111-111111111111',
  '22222222-2222-4222-a222-222222222222',
  '23333333-3333-4333-a333-333333333333',
  '24444444-4444-4444-a444-444444444444'
];
const day = '2026-12-28';
const range = { targetDate: day, startIso: `${day}T00:00:00.000Z`, endIso: `${day}T23:59:59.999Z` };
const signal = new AbortController().signal;
const localOff = Object.fromEntries(Object.keys(AI_SESSION_LOCAL_SOURCES).map(key => [key, false]));

async function dbBytes(rows: (string | number | null)[][]) {
  const sql = await loadSqlJs();
  const db = new sql.Database();
  try {
    db.run(`CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY, last_modified_time DATETIME,
      last_user_input_time DATETIME, step_count INTEGER, title TEXT, preview TEXT,
      raw_summary BLOB
    ); CREATE TABLE ignored_auth_text (secret TEXT);`);
    db.run("INSERT INTO ignored_auth_text VALUES ('not for collection')");
    for (const row of rows) {
      db.run('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?)', [...row, 'not for collection']);
    }
    return Buffer.from(db.export());
  } finally {
    db.close();
  }
}

it('discovers both Antigravity roots separately from Gemini CLI and Orca', () => {
  const detected = detectLocalAiPaths();
  expect(detected.antigravity.defaultPaths.map(p => p.replaceAll('\\', '/'))).toEqual([
    expect.stringMatching(/\/\.gemini\/antigravity$/),
    expect.stringMatching(/\/\.gemini\/antigravity-cli$/)
  ]);
  expect(detected.geminiCli.defaultPaths).not.toEqual(detected.antigravity.defaultPaths);
  expect(detected.orca.defaultPaths).not.toEqual(detected.antigravity.defaultPaths);
});

it('collects only dated index activity; excludes historical lifetime title, preview and steps and dedupes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dailypulse-agy-'));
  try {
    const cli = join(root, 'cli');
    await mkdir(cli);
    await writeFile(join(root, ANTIGRAVITY_SUMMARIES_DB), await dbBytes([
      [ids[0], `${day} 01:00:00.111222+00:00`, null, 12, 'Indexed desktop', 'token=private summary without transcript'],
      [ids[1], `${day} 02:00:00.000+00:00`, null, 9, 'Magpie already counted', 'duplicate'],
      [ids[2], '2026-12-27 02:00:00.000+00:00', null, 1, 'Not same day', 'stale'],
      ['not-a-session-id', `${day}T02:00:00.000Z`, null, 1, 'not a UUID', 'ignored']
    ]));
    await writeFile(join(cli, ANTIGRAVITY_SUMMARIES_DB), await dbBytes([
      [ids[0], `${day}T00:00:00.000Z`, null, 3, 'Stale index copy', 'old'],
      [ids[3], '2026-12-29T04:00:00.000Z', `${day}T02:00:00.000Z`, 17, 'Another session', 'Most recent']
    ]));
    const items = new Map<string, CollectedItem>([['upstream-key', {
      id: ids[1], title: 'Kept Magpie record', summary: '', category: 'ai_session', source: 'ai_sessions'
    }]]);
    const warnings: string[] = [];
    await readAntigravity([root, cli], false, range, signal, warnings, items);
    expect(warnings).toEqual([]);
    expect(items.size).toBe(3);
    expect(items.get(ids[0])).toMatchObject({
      title: 'Antigravity 会话活动（仅索引时间）',
      timestamp: `${day}T01:00:00.111Z`, metrics: { agent: 'antigravity', dateEvidence: 'metadata' }
    });
    expect(items.get(ids[3])).toMatchObject({ title: 'Antigravity 会话活动（仅索引时间）', timestamp: `${day}T02:00:00.000Z` });
    expect(JSON.stringify([...items])).not.toMatch(/private|not for collection|Stale|duplicate|Not same day|Indexed desktop|Another session|Most recent|steps/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('collects without reading snippets, migrates old source switches, and allows disabling/overriding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dailypulse-agy-'));
  try {
    await writeFile(join(root, ANTIGRAVITY_SUMMARIES_DB), await dbBytes([
      [ids[0], `${day}T02:00:00.000Z`, null, 9, 'Private title', 'Private preview']
    ]));
    const { antigravity: _missing, ...legacySources } = { ...AI_SESSION_LOCAL_SOURCES, ...localOff };
    const config = {
      ...DEFAULT_AI_SESSIONS_CONFIG, useMagpie: false, enableLocalLogFallback: true,
      fetchTranscriptSnippets: false,
      localSources: legacySources as typeof AI_SESSION_LOCAL_SOURCES,
      customLogPaths: { antigravity: root }
    };
    const run = vi.fn();
    const collector = new AiSessionsCollector(new MagpieSource(run));
    const output = await collector.collect(range, config, signal);
    expect(run).not.toHaveBeenCalled();
    expect(output.items).toMatchObject([{ id: ids[0], title: 'Antigravity 会话活动（仅索引时间）' }]);
    const disabled = await collector.collect(range, { ...config, localSources: { ...config.localSources, antigravity: false } }, signal);
    expect(disabled.items).toEqual([]);
    const missing = await collector.collect(range, { ...config, customLogPaths: { antigravity: join(root, 'not-there') } }, signal);
    expect(missing.warnings).toContain('Antigravity 自定义目录中没有可读取的会话索引');
    await writeFile(join(root, ANTIGRAVITY_SUMMARIES_DB), Buffer.from([1, 2, 3]));
    const unsupported = await collector.collect(range, config, signal);
    expect(unsupported.items).toEqual([]);
    expect(unsupported.warnings).toContain('Antigravity 会话索引无法读取或格式不支持，已跳过该索引');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('reads committed WAL rows without reading uncommitted frames or editing either file', async () => {
  const first = await dbBytes([[ids[0], `${day}T02:00:00.000Z`, null, 9, 'Baseline', 'old']]);
  const second = await dbBytes([[ids[0], `${day}T02:00:00.000Z`, null, 10, 'Committed', 'new']]);
  const pageSize = first.readUInt16BE(16);
  const total = second.length / pageSize;
  const frame = 24 + pageSize;
  const wal = Buffer.alloc(32 + (total + 1) * frame);
  wal.writeUInt32BE(0x377f0682, 0);
  wal.writeUInt32BE(3007000, 4);
  wal.writeUInt32BE(pageSize, 8);
  wal.writeUInt32BE(7, 16);
  wal.writeUInt32BE(19, 20);
  let firstChecksum = 0, secondChecksum = 0;
  const hash = (start: number, end: number) => {
    for (let i = start; i < end; i += 8) {
      firstChecksum = (firstChecksum + wal.readUInt32LE(i) + secondChecksum) >>> 0;
      secondChecksum = (secondChecksum + wal.readUInt32LE(i + 4) + firstChecksum) >>> 0;
    }
  };
  const saveHash = (at: number) => {
    wal.writeUInt32BE(firstChecksum, at);
    wal.writeUInt32BE(secondChecksum, at + 4);
  };
  hash(0, 24);
  saveHash(24);
  for (let j = 0; j <= total; j++) {
    const at = 32 + j * frame;
    const page = j === total ? 2 : j + 1;
    wal.writeUInt32BE(page, at);
    wal.writeUInt32BE(j === total - 1 ? total : 0, at + 4);
    wal.copy(wal, at + 8, 16, 24);
    const image = j === total ? first : second;
    image.copy(wal, at + 24, (page - 1) * pageSize, page * pageSize);
    hash(at, at + 8);
    hash(at + 24, at + frame);
    saveHash(at + 16);
  }
  const older = Buffer.from(first);
  const journal = Buffer.from(wal);
  const snapshot = applyAntigravitySqliteWal(first, wal);
  expect(first).toEqual(older);
  expect(wal).toEqual(journal);
  const sql = await loadSqlJs();
  const reopened = new sql.Database(snapshot);
  try {
    expect(reopened.exec('SELECT title,step_count FROM conversation_summaries')[0].values)
      .toEqual([['Committed', 10]]);
  } finally { reopened.close(); }
  wal[24] ^= 1;
  expect(() => applyAntigravitySqliteWal(first, wal)).toThrow('checksum');
});

it('uses dated per-conversation Antigravity transcript instead of Magpie or indexed lifetime summary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dailypulse-agy-'));
  try {
    await writeFile(join(root, ANTIGRAVITY_SUMMARIES_DB), await dbBytes([
      [ids[0], `${day}T02:00:00.000Z`, null, 99, 'HISTORICAL TITLE', 'HISTORICAL PREVIEW']
    ]));
    const dir = join(root,'brain',ids[0],'.system_generated','logs');
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'transcript.jsonl'),[
      {type:'USER_INPUT',created_at:'2026-12-27T23:59:59.999Z',content:'HISTORICAL REQUEST'},
      {type:'USER_INPUT',content:'UNDATED OLD REQUEST'},
      {type:'USER_INPUT',created_at:range.startIso,content:'CURRENT REQUEST'},
      {type:'PLANNER_RESPONSE',created_at:range.endIso,content:'CURRENT REPLY'},
      {type:'USER_INPUT',created_at:'2026-12-29T00:00:00.000Z',content:'FUTURE REQUEST'}
    ].map(value=>JSON.stringify(value)).join('\n'));
    const run=vi.fn().mockResolvedValueOnce(JSON.stringify({})).mockResolvedValueOnce(JSON.stringify([
      {agent:'agy',id:ids[0],start:'2026-12-27T10:00:00Z',last:range.endIso,title:'HISTORICAL MAGPIE',transcript:false}
    ]));
    const output = await new AiSessionsCollector(new MagpieSource(run)).collect(range, {
      ...DEFAULT_AI_SESSIONS_CONFIG,useMagpie:true,enableLocalLogFallback:true,
      localSources:{...AI_SESSION_LOCAL_SOURCES,...localOff,antigravity:true},customLogPaths:{antigravity:root}
    },signal);
    expect(output.items).toHaveLength(1);
    expect(output.items[0]).toMatchObject({id:ids[0],title:'CURRENT REQUEST',summary:'当日请求（未证实交付）：CURRENT REQUEST\n当日助手回复（未独立验证）：CURRENT REPLY',metrics:{agent:'antigravity',messages:2,dateEvidence:'event'}});
    expect(JSON.stringify(output.items)).not.toMatch(/HISTORICAL|UNDATED|FUTURE|steps/);
  } finally { await rm(root,{recursive:true,force:true}); }
});
