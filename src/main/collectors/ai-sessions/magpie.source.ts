import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AiSessionsCollectorConfig, CollectedItem, CollectDateRange } from '@shared/types/collector';
import { runFile } from '../registry';
import { formatLocalDate } from '../../storage/repositories/notes.repo';
import { clean } from '../../storage/repositories/collector.repo';
import { parseAiEventTime } from './date-evidence';
import { dialogueText, evidenceExcerpts, evidenceSummary, hasToolCall, hasToolResult, isControlRecord, isErrorRecord, normalizedDialogueRole } from './conversation-evidence';

export function extractText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(extractText).filter(Boolean).join('\n');
  if (!value || typeof value !== 'object') return '';
  const row = value as Record<string, unknown>;
  return extractText(row.parts ?? row.text ?? row.content ?? row.message ?? row.messages ?? row.output ?? row.summary);
}

type Session = {
  id: string; agent: string; cwd: string; title: string; start: string; last: string;
  models?: {model: string}[]; input: number; output: number; cost: number; transcript: boolean;
};

export class MagpieSource {
  constructor(private run = runFile) {}

  async read(config: AiSessionsCollectorConfig, range: CollectDateRange, signal: AbortSignal,
    warnings: string[], stats: Record<string, string | number>) {
    // Reserve time for local fallback within the registry's 30-second deadline.
    const budget = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
    // Date-only strings avoid DST offsets. The CLI includes today in the window.
    const age = (Date.parse(formatLocalDate()) - Date.parse(range.targetDate)) / 86400000;
    const days = age > 0 ? String(Math.min(90, age + 1)) : 'today';
    const models = (values: string[]) => [...new Set(values.flatMap(v => v.split(','))
      .map(v => v.trim()).filter(Boolean))].join(', ');
    let binary = config.magpieBinaryPath || 'magpie';
    const call = async (...args: string[]) => JSON.parse(await this.run(binary,
      ['sessions', ...args, '--json'], 8000, budget));
    try {
      let summary;
      try { summary = await call('--days', days); }
      catch (error) {
        if (config.magpieBinaryPath || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        binary = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'magpie.exe' : 'magpie');
        summary = await call('--days', days);
      }
      if (!summary || Array.isArray(summary) || typeof summary !== 'object') throw new Error();
      const day = summary.days?.find((d: {date: string}) => d.date === range.targetDate) ??
        (summary.from === range.targetDate && summary.to === range.targetDate ? summary : null);
      if (day) {
        for (const key of ['input','output','cost','active','cache_read','cache_write']) {
          const value = day[key] ?? (summary.from === summary.to ? summary[key] : undefined);
          if (typeof value === 'number') stats[key] = value;
        }
        if (Array.isArray(day.models)) stats.models = models(day.models.map((m: {name: string}) => m.name));
        else if (summary.from === range.targetDate && summary.to === range.targetDate && Array.isArray(summary.models))
          stats.models = models(summary.models.map((m: {name: string}) => m.name));
      }
    } catch {
      signal.throwIfAborted();
      warnings.push('无法读取 Magpie 汇总');
    }

    const within = (time: unknown) => parseAiEventTime(time) >= Date.parse(range.startIso) &&
      parseAiEventTime(time) <= Date.parse(range.endIso);
    const sessions: Session[] = await call('--limit', '100');
    if (!Array.isArray(sessions)) throw new Error('Invalid Magpie session list');
    const filtered = sessions.filter(s => s && typeof s.id === 'string' && (within(s.start) || within(s.last)))
      .sort((a,b) => Date.parse(b.last) - Date.parse(a.last) || b.cost - a.cost);
    const items: CollectedItem[] = [];
    let remaining = config.fetchTranscriptSnippets ? config.maxSnippetSessions : 0;
    for (const s of filtered) {
      signal.throwIfAborted();
      if (items.some(item => item.id === s.id)) continue;
      // Magpie's "show" commonly returns role/kind/text without per-part
      // timestamps, even for resumed sessions. No timestamp means no reliable
      // date evidence for that content, title or lifetime token/cost counters.
      // Keep a labelled activity hint; an exact local transcript can replace it.
      const agent = typeof s.agent === 'string' ? s.agent : 'AI';
      const fallbackTitle = agent + ' 会话活动（仅时间）';
      let item: CollectedItem = {
        id: s.id, source: 'ai_sessions', category: 'ai_session', title: fallbackTitle,
        summary: '仅工具报告的当日会话时间；未取得带时间的当日消息，不能作为今日任务完成证据。',
        timestamp: new Date(parseAiEventTime(within(s.last) ? s.last : s.start)).toISOString(),
        metrics: { agent, dateEvidence: 'metadata' }
      };
      if (s.transcript === true && remaining > 0 && /^[\w.-]+$/.test(agent) && !agent.startsWith('-')) {
        remaining--;
        try {
          const detail = await call('show', agent + ':' + s.id, '--max-chars', String(config.maxSnippetChars));
          const parts = detail?.transcript?.parts;
          let toolCalls = 0, toolResults = 0, errors = 0;
          const dated = Array.isArray(parts) ? parts.flatMap((part: Record<string, unknown>) => {
            if (!part || isControlRecord(part)) return [];
            const time = part.timestamp ?? part.created_at ?? part.createdAt;
            if (!within(time)) return [];
            const tool = hasToolResult(part) || ['tool','tool_result','tool-result','tool_response'].includes(String(part.kind));
            const error = isErrorRecord(part);
            if (tool) toolResults++;
            if (hasToolCall(part)) toolCalls++;
            if (error) errors++;
            if (tool || error) return [];
            const role = normalizedDialogueRole(part.role);
            if (!role || (part.kind !== undefined && part.kind !== 'text')) return [];
            const text = clean(dialogueText(part, role));
            return text ? [{ role, time: new Date(parseAiEventTime(time)).toISOString(), text }] : [];
          }) : [];
          if (dated.length) {
            const requests = dated.filter(part => part.role === 'user').map(part => part.text);
            const replies = dated.filter(part => part.role === 'assistant').map(part => part.text);
            const title = requests[0]?.slice(0, 200) || agent + ' 当日助手回复';
            item = { ...item, title,
              timestamp: dated[0].time,
              summary: evidenceSummary(requests, replies, config.maxSnippetChars),
              metrics: { agent, messages: dated.length, requests: requests.length, replies: replies.length,
                toolCalls, toolResults, errors, ...evidenceExcerpts(requests, replies, config.maxSnippetChars), dateEvidence: 'event' }
            };
          }
        } catch {
          signal.throwIfAborted();
          warnings.push('Magpie 会话片段读取失败');
          if (budget.aborted) remaining = 0;
        }
      }
      items.push(item);
    }
    // Only the tool's explicitly dated rollup is suitable for daily token/cost totals.
    return items;
  }
}
