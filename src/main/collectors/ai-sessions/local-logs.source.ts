import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { readdir, readFile, lstat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import type { AiSessionsCollectorConfig, CollectedItem, CollectDateRange } from '@shared/types/collector';
import { extractText } from './magpie.source';

type Source = keyof AiSessionsCollectorConfig['localSources'];

const maxFileBytes = 64 * 1024 * 1024;
const maxLineBytes = 1024 * 1024;

// Split on LF before decoding so even an unterminated oversized row stays bounded.
async function* readLines(path: string, signal: AbortSignal) {
  let pending = Buffer.alloc(0);
  let skip = false;
  for await (const chunk of createReadStream(path, { signal, end: maxFileBytes - 1 })) {
    let start = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const part = chunk.subarray(start, lf < 0 ? chunk.length : lf);
      if (pending.length + part.length > maxLineBytes) skip = true;
      if (!skip) pending = Buffer.concat([pending, part]);
      if (lf < 0) break;
      yield skip ? null : pending.toString();
      pending = Buffer.alloc(0);
      skip = false;
      start = lf + 1;
    }
  }
  if (skip || pending.length) yield skip ? null : pending.toString();
}

async function parse(path: string, source: Source, modified: Date, range: CollectDateRange, signal: AbortSignal,
  warnings: string[], maxChars: number): Promise<CollectedItem | undefined> {
  const parent = dirname(path);
  const sessionDir = basename(parent) === 'logs' && basename(dirname(parent)) === '.system_generated'
    ? dirname(dirname(parent)) : parent;
  let id = source === 'orca' ? basename(sessionDir) : basename(path, '.jsonl');
  const start = Date.parse(range.startIso), end = Date.parse(range.endIso);
  let title = '', model = '', cwd = '', summary = '', messages = 0, cost = 0;
  let timestamp = modified.toISOString();
  if (source === 'cursor') {
    const meta = JSON.parse(await readFile(path, { encoding: 'utf8', signal }));
    cwd = meta.folder ?? meta.workspace ?? meta.cwd ?? '';
    title = meta.title ?? meta.name ?? cwd;
    id = meta.sessionId ?? meta.id ?? basename(dirname(path));
    model = meta.model ?? '';
    if (typeof title !== 'string' || !title) return;
  } else {
    let malformed = false;
    for await (const line of readLines(path, signal)) {
      signal.throwIfAborted();
      if (line === null) { malformed = true; continue; }
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        const payload = row.payload ?? row;
        const msg = payload.message ?? payload;
        const kind = msg.role ?? payload.role ?? payload.type ?? row.type;
        id = row.sessionId ?? row.session_id ?? payload.session_id ??
          (row.type === 'session_meta' ? payload.id : undefined) ?? id;
        cwd ||= row.cwd ?? payload.cwd ?? row.directory ?? '';
        const role = kind === 'USER_INPUT' ? 'user' : kind === 'PLANNER_RESPONSE' ? 'assistant' : kind;
        const time = Date.parse(row.created_at ?? row.timestamp ?? payload.timestamp);
        const when = Number.isFinite(time) ? time : modified.getTime();
        if (when < start || when > end) continue;
        model ||= msg.model ?? payload.model ?? row.model ?? '';
        if (typeof row.cost === 'number') cost += row.cost;
        if (role === 'user' || role === 'user_message' || role === 'assistant' || role === 'user_request') {
          messages++;
          const body = extractText(msg.body) || extractText(msg) || extractText(payload.prompt) || extractText(row.text);
          if (role === 'assistant') {
            if (maxChars && body.trim()) summary = body.slice(0, maxChars);
          }
          else if (!title && body) {
            title = body.slice(0, 200);
            timestamp = new Date(when).toISOString();
          }
        }
      } catch { malformed = true; }
    }
    if (malformed) warnings.push(source + ' 日志含无效行');
  }
  if (!title || typeof id !== 'string') return;
  return { id, source: 'ai_sessions', category: 'ai_session', title, summary: summary || title,
    timestamp, projectOrContext: String(cwd), metrics: { agent: source, messages, model: String(model), cost } };
}

export async function readLocal(config: AiSessionsCollectorConfig, range: CollectDateRange,
  signal: AbortSignal, warnings: string[], items: Map<string, CollectedItem>) {
  const home = homedir();
  const support = process.env.APPDATA || join(home, 'Library', 'Application Support');
  const roots = { orca: join(support, 'orca'), claudeCode: join(home, '.claude', 'projects'),
    codex: join(home, '.codex', 'sessions'), cursor: join(support, 'Cursor', 'User', 'workspaceStorage') };
  async function visit(path: string, source: Source, depth = 0) {
    signal.throwIfAborted();
    try {
      const info = await lstat(path);
      if (info.isDirectory()) {
        if (depth > 10) return;
        for (const entry of await readdir(path, { withFileTypes: true })) {
          if (entry.isDirectory() || (source === 'orca' ? entry.name === 'transcript.jsonl' :
            source === 'cursor' ? entry.name === 'workspace.json' : entry.name.endsWith('.jsonl')))
            await visit(join(path, entry.name), source, depth + 1);
        }
      } else if (info.isFile() && info.mtimeMs >= Date.parse(range.startIso) &&
          (source !== 'cursor' || (basename(path) === 'workspace.json' && info.mtimeMs <= Date.parse(range.endIso)))) {
        if (info.size > (source === 'cursor' ? maxLineBytes : maxFileBytes)) {
          warnings.push(source + ' 日志文件过大，已跳过');
          return;
        }
        const item = await parse(path, source, info.mtime, range, signal, warnings, config.fetchTranscriptSnippets ? config.maxSnippetChars : 0);
        if (item && !items.has(item.id)) items.set(item.id, item);
      }
    } catch (e) {
      signal.throwIfAborted();
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') warnings.push(source + ' 日志读取失败');
    }
  }
  for (const source of Object.keys(roots) as Source[]) {
    if (config.localSources[source]) await visit(config.customLogPaths?.[source] || roots[source], source);
  }
}
