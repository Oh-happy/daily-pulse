import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { readdir, readFile, lstat, open } from 'node:fs/promises';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { AI_SESSION_LOCAL_SOURCES } from '@shared/constants/ai-local-sources';
import type { AiLocalPaths, AiLocalSourceKey as Source, AiSessionsCollectorConfig, CollectedItem, CollectDateRange } from '@shared/types/collector';
import { ANTIGRAVITY_SUMMARIES_DB, readAntigravity } from './antigravity.source';
import { addDatedSession, parseAiEventTime } from './date-evidence';
import { dialogueText, evidenceExcerpts, evidenceSummary, isControlRecord, hasToolCall, hasToolResult, isErrorRecord, normalizedDialogueRole } from './conversation-evidence';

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
    antigravity: [join(home, '.gemini', 'antigravity'), join(home, '.gemini', 'antigravity-cli')],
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
        return source === 'antigravity'
          ? statSync(join(path, ANTIGRAVITY_SUMMARIES_DB)).isFile()
          : existsSync(path) && statSync(path).isDirectory();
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
  for (const key of ['timestamp', 'created_at', 'createdAt', 'create_time', 'time', 'sentAt']) {
    const ms = parseAiEventTime(row[key]);
    if (Number.isFinite(ms)) return ms;
  }
}

async function parse(path: string, source: Source, range: CollectDateRange, signal: AbortSignal,
  warnings: string[], maxChars: number): Promise<CollectedItem | undefined> {
  const parent = dirname(path);
  const sessionDir = basename(parent) === 'logs' && basename(dirname(parent)) === '.system_generated'
    ? dirname(dirname(parent)) : parent;
  let id = source === 'orca' || source === 'antigravity' ? basename(sessionDir) : basename(path, extname(path));
  const start = Date.parse(range.startIso), end = Date.parse(range.endIso);
  const anonymousTitle = source + ' 会话';
  let model = '', cwd = '', messages = 0, cost = 0;
  let requests = 0, replies = 0, toolResults = 0, toolCalls = 0, errors = 0;
  let timestamp = '';
  const recentUsers: string[] = [], recentReplies: string[] = [];
  const recentBodySignatures = new Map<string, number>();
  const desktop = desktopSources.has(source);
  const inRange = (ms: number | undefined): ms is number => ms !== undefined && ms >= start && ms <= end;
  function countAt(when: number) {
    const iso = new Date(when).toISOString();
    if (!timestamp || iso < timestamp) timestamp = iso;
  }
  function consider(row: Record<string, unknown>, payload: Record<string, unknown>, msg: unknown, kind: unknown, when: number) {
    if (isControlRecord(row) || isControlRecord(payload) || isControlRecord(msg)) return;
    const toolResult = hasToolResult(row) || hasToolResult(payload) || hasToolResult(msg);
    const toolCall = hasToolCall(row) || hasToolCall(payload) || hasToolCall(msg);
    const error = isErrorRecord(row) || isErrorRecord(payload) || isErrorRecord(msg);
    // Tool payloads/protocol errors are observed activity counts, not requests
    // or textual proof that a particular historical task was delivered.
    if (toolResult) { toolResults++; countAt(when); }
    if (toolCall) { toolCalls++; countAt(when); }
    if (error) { errors++; countAt(when); }
    if (toolResult || error) return;
    const role = normalizedDialogueRole(kind);
    if (!role) return;
    const body = dialogueText(msg, role) || dialogueText(payload, role);
    if (!body) return;
    // Codex often emits a duplicate role=user for response_item and event_msg.
    if (source === 'codex') {
      const signature = role + ':' + body.slice(0, 4000);
      const former = recentBodySignatures.get(signature);
      if (former !== undefined && Math.abs(when - former) <= 5000) return;
      if (recentBodySignatures.size >= 256) recentBodySignatures.clear();
      recentBodySignatures.set(signature, when);
    }
    messages++;
    countAt(when);
    const eventModel = msg && typeof msg === 'object' ? (msg as Record<string, unknown>).model : '';
    model ||= typeof eventModel === 'string' ? eventModel : typeof payload.model === 'string' ? payload.model : typeof row.model === 'string' ? row.model : '';
    if (typeof row.cost === 'number') cost += row.cost;
    if (role === 'user') {
      requests++;
      const text = maxChars ? body.slice(0, Math.min(maxChars, 400)) : '';
      if (text && !recentUsers.includes(text) && recentUsers.length < 8) recentUsers.push(text);
    } else {
      replies++;
      if (maxChars) {
        recentReplies.push(body.slice(0, maxChars));
        if (recentReplies.length > 2) recentReplies.shift();
      }
    }
  }
  if (extname(path).toLowerCase() === '.json' && (workspaceSources.has(source) || desktop || jsonSessionSources.has(source))) {
    if (basename(path) === 'workspace.json') return;
    const meta: unknown = JSON.parse(await readFile(path, { encoding: 'utf8', signal }));
    if (!meta || typeof meta !== 'object') return;
    const row: Record<string, unknown> = Array.isArray(meta) ? { messages: meta } : meta as Record<string, unknown>;
    const list = row.messages ?? (normalizedDialogueRole(row.role ?? row.type) ? undefined : row.content);
    cwd = typeof row.folder === 'string' ? row.folder : typeof row.workspace === 'string' ? row.workspace :
      typeof row.cwd === 'string' ? row.cwd : '';
    id = typeof row.sessionId === 'string' ? row.sessionId : typeof row.id === 'string' ? row.id : id;
    const candidates = Array.isArray(list) ? list : [row];
    for (const value of candidates) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const event = value as Record<string, unknown>;
      const when = messageTime(event);
      if (!inRange(when)) continue;
      consider(event,event,event,event.role ?? event.type,when);
    }
  } else {
    let malformed = false;
    for await (const line of readLines(path, signal)) {
      signal.throwIfAborted();
      if (line === null) { malformed = true; continue; }
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (!row || typeof row !== 'object' || Array.isArray(row)) { malformed = true; continue; }
        const payload = row.payload && typeof row.payload === 'object' ? row.payload : row;
        const msg = payload.message ?? payload;
        const kind = msg?.role ?? payload.role ?? payload.type ?? row.type;
        id = row.sessionId ?? row.session_id ?? payload.session_id ??
          (row.type === 'session_meta' ? payload.id : undefined) ?? id;
        cwd ||= row.cwd ?? payload.cwd ?? row.directory ?? '';
        const when = messageTime(msg) ?? messageTime(payload) ?? messageTime(row);
        if (!inRange(when)) continue;
        consider(row,payload,msg,kind,when);
      } catch { malformed = true; }
    }
    if (malformed && !desktop) warnings.push(source + ' 日志含无效行');
    if (desktop && malformed) return;
  }
  if (!timestamp || (!messages && !toolResults && !toolCalls && !errors) || typeof id !== 'string') return;
  const title = recentUsers[0]?.slice(0, 200) || (requests ? anonymousTitle : replies
    ? source + ' 当日助手回复' : source + ' 当日工具活动（仅协议记录）');
  const summary = evidenceSummary(recentUsers, recentReplies, maxChars) ||
    (messages ? title : '仅观察到工具调用或错误记录，不能证明任务交付。');
  return { id, source: 'ai_sessions', category: 'ai_session', title, summary,
    timestamp, projectOrContext: String(cwd), metrics: { agent: source, messages, model, cost,
      requests, replies, toolResults, toolCalls, errors, ...evidenceExcerpts(recentUsers, recentReplies, maxChars), dateEvidence: 'event' } };
}

function isCandidateFile(path: string, source: Source): boolean {
  const name = basename(path).toLowerCase();
  if (source === 'orca' || source === 'antigravity') return name === 'transcript.jsonl';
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
        const item = await parse(path, source, range, signal, warnings, config.fetchTranscriptSnippets ? config.maxSnippetChars : 0);
        if (item) {
          const key = workspaceSources.has(source) && basename(path) === 'workspace.json'
            ? `local:${source}:${item.id}` : item.id;
          addDatedSession(items, item, key);
        }
      }
    } catch (e) {
      signal.throwIfAborted();
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && !desktopSources.has(source)) warnings.push(source + ' 日志读取失败');
    }
  }
  for (const source of Object.keys(AI_SESSION_LOCAL_SOURCES) as Source[]) {
    if (!enabled[source] || source === 'antigravity') continue;
    const custom = config.customLogPaths?.[source]?.trim();
    for (const root of custom ? [custom] : pathsFor(source)) await visit(root, source);
  }
  if (enabled.antigravity) {
    const custom = config.customLogPaths?.antigravity?.trim();
    const roots = custom ? [custom] : pathsFor('antigravity');
    // Official App/CLI transcript format: only known per-conversation logs, no
    // general scan of private configuration, caches or generated project files.
    for (const root of roots) {
      const home = basename(root) === ANTIGRAVITY_SUMMARIES_DB ? dirname(root) : root;
      const brain = basename(home) === 'brain' ? home : join(home, 'brain');
      try {
        for (const entry of await readdir(brain, { withFileTypes: true })) {
          if (!entry.isDirectory() || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(entry.name)) continue;
          await visit(join(brain, entry.name, '.system_generated', 'logs', 'transcript.jsonl'), 'antigravity');
        }
      } catch (error) {
        signal.throwIfAborted();
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warnings.push('Antigravity 会话日志读取失败');
      }
    }
    await readAntigravity(roots, Boolean(custom), range, signal, warnings, items);
  }
}
