import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { readdir, readFile, lstat, open } from 'node:fs/promises';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { AI_SESSION_LOCAL_SOURCES } from '@shared/constants/ai-local-sources';
import type { AiLocalPaths, AiLocalSourceKey as Source, AiSessionsCollectorConfig, CollectedItem, CollectDateRange } from '@shared/types/collector';
import { extractText } from './magpie.source';

function localRoots() {
  const home = homedir();
  const support = process.env.APPDATA || join(home, 'Library', 'Application Support');
  return (source: Source) => rootsFor(source, home, support);
}

const maxFileBytes = 64 * 1024 * 1024;
const maxLineBytes = 1024 * 1024;
const maxDepth = 10;
const workspaceSources = new Set<Source>(['cursor', 'workbuddy', 'trae', 'windsurf']);
const desktopSources = new Set<Source>(['doubao', 'qianwen', 'chatgpt', 'claudeDesktop']);
const jsonSessionSources = new Set<Source>(['qwenCode', 'geminiCli', 'opencode']);

function rootsFor(source: Source, home: string, support: string): string[] {
  const workspace = (name: string) => join(support, name, 'User', 'workspaceStorage');
  const roots: Record<Source, string[]> = {
    orca: [join(support, 'orca')],
    claudeCode: [join(home, '.claude', 'projects')],
    codex: [join(home, '.codex', 'sessions')],
    cursor: [workspace('Cursor')],
    workbuddy: [workspace('WorkBuddy'), workspace('CodeBuddy'), join(home, '.workbuddy'), join(home, '.codebuddy')],
    trae: [workspace('Trae')],
    windsurf: [workspace('Windsurf')],
    qwenCode: [join(home, '.qwen', 'projects'), join(home, '.qwen', 'sessions')],
    geminiCli: [join(home, '.gemini', 'tmp')],
    opencode: [join(home, '.local', 'share', 'opencode')],
    doubao: [join(support, 'Doubao'), join(support, '豆包')],
    qianwen: [join(support, 'Qianwen'), join(support, 'Tongyi'), join(support, '通义')],
    chatgpt: [join(support, 'com.openai.chat'), join(support, 'ChatGPT')],
    claudeDesktop: [join(support, 'Claude')]
  };
  return roots[source];
}

export function detectLocalAiPaths(): AiLocalPaths {
  const pathsFor = localRoots();
  const result = {} as AiLocalPaths;
  for (const source of Object.keys(AI_SESSION_LOCAL_SOURCES) as Source[]) {
    const defaultPaths = pathsFor(source);
    const detectedPath = defaultPaths.find((path) => {
      try {
        return existsSync(path) && statSync(path).isDirectory();
      } catch {
        return false;
      }
    }) ?? null;
    result[source] = { detectedPath, defaultPaths };
  }
  return result;
}

function isPlainText(buffer: Buffer): boolean {
  if (buffer.includes(0) || buffer.toString('utf8').includes('\uFFFD')) return false;
  return !buffer.some((byte) => byte < 32 && byte !== 9 && byte !== 10 && byte !== 13);
}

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

function messageTime(value: unknown): number | undefined {
  if (!value || typeof value !== 'object') return;
  const row = value as Record<string, unknown>;
  for (const key of ['timestamp', 'created_at', 'createdAt', 'create_time', 'time', 'startTime', 'updatedAt']) {
    const raw = row[key];
    const numeric = typeof raw === 'string' && /^\d{10,13}$/.test(raw) ? Number(raw) : raw;
    const ms = typeof numeric === 'number' ? (numeric < 1e11 ? numeric * 1000 : numeric)
      : typeof raw === 'string' ? Date.parse(raw) : NaN;
    if (Number.isFinite(ms)) return ms;
  }
}

async function parse(path: string, source: Source, modified: Date, range: CollectDateRange, signal: AbortSignal,
  warnings: string[], maxChars: number): Promise<CollectedItem | undefined> {
  const parent = dirname(path);
  const sessionDir = basename(parent) === 'logs' && basename(dirname(parent)) === '.system_generated'
    ? dirname(dirname(parent)) : parent;
  let id = source === 'orca' ? basename(sessionDir) : basename(path, extname(path));
  const start = Date.parse(range.startIso), end = Date.parse(range.endIso);
  const anonymousTitle = source + ' 会话';
  let title = '', model = '', cwd = '', summary = '', messages = 0, cost = 0;
  let timestamp = modified.toISOString();
  const desktop = desktopSources.has(source);
  if (extname(path).toLowerCase() === '.json' && (workspaceSources.has(source) || desktop || jsonSessionSources.has(source))) {
    const meta: unknown = JSON.parse(await readFile(path, { encoding: 'utf8', signal }));
    if (!meta || typeof meta !== 'object') return;
    const row: Record<string, unknown> = Array.isArray(meta) ? { messages: meta } : meta as Record<string, unknown>;
    if (basename(path) !== 'workspace.json') {
      const fallback = messageTime(row) ?? modified.getTime();
      const inRange = (ms: number) => ms >= start && ms <= end;
      const list = row.messages ?? row.content;
      if (Array.isArray(list) && list.length) {
        const selected = list.filter(message => {
          const ms = messageTime(message) ?? fallback;
          if (!inRange(ms)) return false;
          timestamp = new Date(ms).toISOString();
          return true;
        });
        if (!selected.length) return;
        row.messages = selected;
      } else {
        if (!inRange(fallback)) return;
        timestamp = new Date(fallback).toISOString();
      }
    }
    cwd = typeof row.folder === 'string' ? row.folder : typeof row.workspace === 'string' ? row.workspace :
      typeof row.cwd === 'string' ? row.cwd : '';
    const rowTitle = row.title ?? row.name ?? cwd;
    title = typeof rowTitle === 'string' ? rowTitle : '';
    id = typeof row.sessionId === 'string' ? row.sessionId : typeof row.id === 'string' ? row.id : id;
    model = typeof row.model === 'string' ? row.model : '';
    const body = extractText(row.messages ?? row.content ?? row.text ?? row.summary);
    if (!title && body) title = maxChars ? body.slice(0, 200) : anonymousTitle;
    if (body) {
      messages = Array.isArray(row.messages) ? row.messages.length : 1;
      summary = body.slice(0, maxChars);
    }
    if (!title || (!desktop && !jsonSessionSources.has(source) && !cwd && !body)) return;
  } else {
    let malformed = false;
    const lines = readLines(path, signal);
    for await (const line of lines) {
      signal.throwIfAborted();
      if (line === null) { malformed = true; continue; }
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (!row || typeof row !== 'object' || Array.isArray(row)) { malformed = true; continue; }
        const payload = row.payload ?? row;
        const msg = payload.message ?? payload;
        const kind = msg.role ?? payload.role ?? payload.type ?? row.type;
        id = row.sessionId ?? row.session_id ?? payload.session_id ??
          (row.type === 'session_meta' ? payload.id : undefined) ?? id;
        cwd ||= row.cwd ?? payload.cwd ?? row.directory ?? '';
        const role = kind === 'USER_INPUT' ? 'user' : kind === 'PLANNER_RESPONSE' ? 'assistant' : kind;
        const when = messageTime(msg) ?? messageTime(payload) ?? messageTime(row) ?? modified.getTime();
        if (when < start || when > end) continue;
        model ||= msg.model ?? payload.model ?? row.model ?? '';
        if (typeof row.cost === 'number') cost += row.cost;
        if (role === 'user' || role === 'user_message' || role === 'assistant' || role === 'user_request') {
          messages++;
          const body = extractText(msg.body) || extractText(msg) || extractText(payload.prompt) || extractText(row.text);
          if (role === 'assistant') {
            if (maxChars && body.trim()) summary = body.slice(0, maxChars);
          } else if (!title && body) {
            title = maxChars ? body.slice(0, 200) : anonymousTitle;
            timestamp = new Date(when).toISOString();
          }
        } else if (desktop && !title) {
          const body = extractText(row);
          if (body) title = maxChars ? body.slice(0, 200) : anonymousTitle;
        }
      } catch { malformed = true; }
    }
    if (malformed && !desktop) warnings.push(source + ' 日志含无效行');
    if (desktop && (!title || malformed)) return;
  }
  if (!title || typeof id !== 'string') return;
  return { id, source: 'ai_sessions', category: 'ai_session', title, summary: summary || title,
    timestamp, projectOrContext: String(cwd), metrics: { agent: source, messages, model: String(model), cost } };
}

function isCandidateFile(path: string, source: Source): boolean {
  const name = basename(path).toLowerCase();
  if (source === 'orca') return name === 'transcript.jsonl';
  if (desktopSources.has(source)) return ['.json', '.jsonl', '.log'].includes(extname(name));
  return (name.endsWith('.jsonl') && (source !== 'cursor' || name === 'workspace.json')) ||
    (name === 'workspace.json' && workspaceSources.has(source)) ||
    (name.endsWith('.json') && jsonSessionSources.has(source));
}

export async function readLocal(config: AiSessionsCollectorConfig, range: CollectDateRange,
  signal: AbortSignal, warnings: string[], items: Map<string, CollectedItem>) {
  const pathsFor = localRoots();
  const enabled = { ...AI_SESSION_LOCAL_SOURCES, ...config.localSources };
  async function visit(path: string, source: Source, depth = 0) {
    signal.throwIfAborted();
    try {
      const info = await lstat(path);
      if (info.isDirectory()) {
        if (depth >= maxDepth) return;
        for (const entry of await readdir(path, { withFileTypes: true })) {
          if (entry.isDirectory() || isCandidateFile(entry.name, source))
            await visit(join(path, entry.name), source, depth + 1);
        }
      } else if (info.isFile() && isCandidateFile(path, source) &&
          (extname(path).toLowerCase() === '.json' || info.mtimeMs >= Date.parse(range.startIso)) &&
          (basename(path) !== 'workspace.json' ||
            (info.mtimeMs >= Date.parse(range.startIso) && info.mtimeMs <= Date.parse(range.endIso)))) {
        if (desktopSources.has(source)) {
          const handle = await open(path, 'r');
          try {
            const head = Buffer.alloc(Math.min(info.size, 4096));
            await handle.read(head, 0, head.length, 0);
            if (!isPlainText(head)) return;
          } finally {
            await handle.close();
          }
        }
        if (info.size > (basename(path) === 'workspace.json' ? maxLineBytes : maxFileBytes)) {
          if (!desktopSources.has(source)) warnings.push(source + ' 日志文件过大，已跳过');
          return;
        }
        const item = await parse(path, source, info.mtime, range, signal, warnings, config.fetchTranscriptSnippets ? config.maxSnippetChars : 0);
        if (item) {
          const key = workspaceSources.has(source) && basename(path) === 'workspace.json'
            ? `local:${source}:${item.id}` : item.id;
          if (!items.has(item.id) && !items.has(key)) items.set(key, item);
        }
      }
    } catch (e) {
      signal.throwIfAborted();
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && !desktopSources.has(source)) warnings.push(source + ' 日志读取失败');
    }
  }
  for (const source of Object.keys(AI_SESSION_LOCAL_SOURCES) as Source[]) {
    if (!enabled[source]) continue;
    const custom = config.customLogPaths?.[source]?.trim();
    for (const root of custom ? [custom] : pathsFor(source)) await visit(root, source);
  }
}
