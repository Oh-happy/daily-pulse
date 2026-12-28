import { lstat, open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { CollectedItem, CollectDateRange } from '@shared/types/collector';
import { loadSqlJs } from '../../storage/database';
import { parseAiEventTime } from './date-evidence';

export const ANTIGRAVITY_SUMMARIES_DB = 'conversation_summaries.db';
const maxDatabaseBytes = 64 * 1024 * 1024;
const fallbackTitle = 'Antigravity 会话活动（仅索引时间）';
const maxSessions = 10_000;

const dbPathFor = (root: string) =>
  basename(root) === ANTIGRAVITY_SUMMARIES_DB ? root : join(root, ANTIGRAVITY_SUMMARIES_DB);

async function fileState(path: string) {
  try {
    const info = await lstat(path, { bigint: true });
    if (!info.isFile() || info.size > BigInt(maxDatabaseBytes)) throw new Error('Unsupported database file');
    return {
      size: Number(info.size),
      revision: `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function readBounded(path: string, size: number) {
  const file = await open(path, 'r');
  try {
    const bytes = Buffer.alloc(size);
    const result = await file.read(bytes, 0, size, 0);
    if (result.bytesRead !== size) throw new Error('Database file changed');
    return bytes;
  } finally {
    await file.close();
  }
}

/**
 * sql.js opens an in-memory SQLite image and cannot see a host WAL sidecar.
 * Apply only committed, valid WAL frames to the in-memory copy, never to the live index.
 * Layout: https://www.sqlite.org/fileformat2.html#the_write_ahead_log
 */
export function applyAntigravitySqliteWal(db: Buffer, wal?: Buffer): Buffer {
  if (db.length < 100 || db.toString('ascii', 0, 16) !== 'SQLite format 3\x00') {
    throw new Error('Unsupported SQLite database');
  }
  if (!wal || wal.length === 0) return db;
  if (wal.length < 32) throw new Error('Incomplete WAL header');
  const magic = wal.readUInt32BE(0);
  const pageSize = wal.readUInt32BE(8);
  const dbPageSize = db.readUInt16BE(16) === 1 ? 65536 : db.readUInt16BE(16);
  if ((magic !== 0x377f0682 && magic !== 0x377f0683) || wal.readUInt32BE(4) !== 3007000 ||
      pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0 || pageSize !== dbPageSize) {
    throw new Error('Unsupported WAL header');
  }
  let s0 = 0, s1 = 0;
  const readWord = (offset: number) => magic === 0x377f0682
    ? wal.readUInt32LE(offset)
    : wal.readUInt32BE(offset);
  const stepChecksum = (from: number, end: number) => {
    for (let i = from; i < end; i += 8) {
      s0 = (s0 + readWord(i) + s1) >>> 0;
      s1 = (s1 + readWord(i + 4) + s0) >>> 0;
    }
  };
  stepChecksum(0, 24);
  const matchesChecksum = (at: number) =>
    s0 === wal.readUInt32BE(at) && s1 === wal.readUInt32BE(at + 4);
  if (!matchesChecksum(24)) throw new Error('Invalid WAL header checksum');

  const frameSize = 24 + pageSize;
  const salt = wal.subarray(16, 24);
  let committedPages = 0, lastCommit = 0;
  for (let at = 32; at + frameSize <= wal.length; at += frameSize) {
    if (!salt.equals(wal.subarray(at + 8, at + 16)) || !wal.readUInt32BE(at)) break;
    stepChecksum(at, at + 8);
    stepChecksum(at + 24, at + frameSize);
    if (!matchesChecksum(at + 16)) break;
    const pages = wal.readUInt32BE(at + 4);
    if (pages) {
      committedPages = pages;
      lastCommit = at;
    }
  }
  if (!lastCommit) return db;
  const totalBytes = committedPages * pageSize;
  if (totalBytes > maxDatabaseBytes) throw new Error('Database snapshot too large');
  const merged = Buffer.alloc(totalBytes);
  db.copy(merged, 0, 0, Math.min(db.length, totalBytes));
  for (let at = 32; at <= lastCommit; at += frameSize) {
    const page = wal.readUInt32BE(at);
    if (page <= committedPages) {
      wal.copy(merged, (page - 1) * pageSize, at + 24, at + frameSize);
    }
  }
  // The snapshot is a standalone DB, with no WAL file or shared-memory sidecar.
  merged[18] = merged[19] = 1;
  return merged;
}

async function readSnapshot(path: string, signal: AbortSignal) {
  const walPath = path + '-wal';
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted();
    const dbBefore = await fileState(path);
    if (!dbBefore) return;
    const walBefore = await fileState(walPath);
    try {
      const db = await readBounded(path, dbBefore.size);
      const wal = walBefore?.size ? await readBounded(walPath, walBefore.size) : undefined;
      signal.throwIfAborted();
      if (dbBefore.revision !== (await fileState(path))?.revision ||
          walBefore?.revision !== (await fileState(walPath))?.revision) continue;
      return applyAntigravitySqliteWal(db, wal);
    } catch (error) {
      signal.throwIfAborted();
      if (attempt === 2) throw error;
    }
  }
  throw new Error('Database is changing');
}

export async function readAntigravity(
  roots: string[],
  customPath: boolean,
  range: CollectDateRange,
  signal: AbortSignal,
  warnings: string[],
  items: Map<string, CollectedItem>
) {
  const start = Date.parse(range.startIso);
  const end = Date.parse(range.endIso);
  const pending = new Map<string, CollectedItem>();
  let compatible = false;
  let failed = false;
  for (const root of roots) {
    signal.throwIfAborted();
    try {
      const bytes = await readSnapshot(dbPathFor(root), signal);
      if (!bytes) continue;
      const sql = await loadSqlJs();
      signal.throwIfAborted();
      const db = new sql.Database(bytes);
      try {
        db.run('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
        const tables = db.exec("SELECT type FROM sqlite_master WHERE name='conversation_summaries' AND type='table'");
        if (!tables.length) throw new Error('Unsupported Antigravity schema');
        const cols = new Set(db.exec('PRAGMA table_info(conversation_summaries)')[0]?.values.map(row => row[1]));
        if (!cols.has('conversation_id') || !cols.has('last_modified_time')) {
          throw new Error('Unsupported Antigravity schema');
        }
        compatible = true;
        const optional = (name: string) => cols.has(name) ? name : `NULL AS ${name}`;
        // A summary index has no per-message times for preview/title/step_count. Only read
        // dated activity endpoints; the separate transcript reader handles event snippets.
        const stmt = db.prepare(`SELECT conversation_id, last_modified_time,
          ${optional('last_user_input_time')}
          FROM conversation_summaries
          WHERE julianday(last_modified_time) BETWEEN julianday($start) AND julianday($end)
            ${cols.has('last_user_input_time') ? 'OR julianday(last_user_input_time) BETWEEN julianday($start) AND julianday($end)' : ''}
          ORDER BY julianday(last_modified_time) DESC LIMIT ${maxSessions + 1}`);
        try {
          stmt.bind({
            $start: range.startIso,
            $end: range.endIso
          });
          let count = 0;
          while (stmt.step()) {
            signal.throwIfAborted();
            if (++count > maxSessions) {
              warnings.push('Antigravity 会话过多，仅采集最近 10000 条');
              break;
            }
            const row = stmt.getAsObject();
            const id = row.conversation_id;
            if (typeof id !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) continue;
            const when = [parseAiEventTime(row.last_modified_time), parseAiEventTime(row.last_user_input_time)]
              .find(t => t >= start && t <= end);
            if (when === undefined) continue;
            const originalId = id.toLowerCase();
            const older = pending.get(originalId);
            if (older?.timestamp && Date.parse(older.timestamp) >= when) continue;
            pending.set(originalId, {
              id: originalId, source: 'ai_sessions', category: 'ai_session',
              title: fallbackTitle,
              summary: '仅索引报告的当日会话时间；未取得带时间的当日消息，不能作为今日任务完成证据。',
              timestamp: new Date(when).toISOString(),
              metrics: { agent: 'antigravity', dateEvidence: 'metadata' }
            });
          }
        } finally {
          stmt.free();
        }
      } finally {
        db.close();
      }
    } catch {
      signal.throwIfAborted();
      failed = true;
    }
  }
  if (failed) warnings.push('Antigravity 会话索引无法读取或格式不支持，已跳过该索引');
  else if (customPath && !compatible) warnings.push('Antigravity 自定义目录中没有可读取的会话索引');

  // Existing local and Magpie sources take priority; also dedupe Desktop vs CLI copies.
  const seen = new Set([...items.values()].map(item => item.id.toLowerCase()));
  for (const item of [...pending.values()].sort((a, b) => b.timestamp!.localeCompare(a.timestamp!))) {
    if (!seen.has(item.id) && !items.has(item.id)) items.set(item.id, item);
  }
}
