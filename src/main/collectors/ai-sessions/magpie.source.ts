import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AiSessionsCollectorConfig, CollectedItem, CollectDateRange } from '@shared/types/collector';
import { runFile } from '../registry';
import { formatLocalDate } from '../../storage/repositories/notes.repo';
import { clean } from '../../storage/repositories/collector.repo';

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
        if (summary.from === range.targetDate && summary.to === range.targetDate && Array.isArray(summary.models))
          stats.models = models(summary.models.map((m: {name: string}) => m.name));
      }
    } catch {
      signal.throwIfAborted();
      warnings.push('无法读取 Magpie 汇总');
    }

    const within = (time: string) => Date.parse(time) >= Date.parse(range.startIso) &&
      Date.parse(time) <= Date.parse(range.endIso);
    const sessions: Session[] = await call('--limit', '100');
    const filtered = sessions.filter(s => s && typeof s.id === 'string' && (within(s.start) || within(s.last)))
      .sort((a,b) => Date.parse(b.last) - Date.parse(a.last) || b.cost - a.cost);
    const items: CollectedItem[] = [];
    let remaining = config.fetchTranscriptSnippets ? config.maxSnippetSessions : 0;
    for (const s of filtered) {
      signal.throwIfAborted();
      if (items.some(item => item.id === s.id)) continue;
      let summary = '';
      if (s.transcript === true && remaining > 0 && typeof s.agent === 'string' && /^[\w.-]+$/.test(s.agent) && !s.agent.startsWith('-')) {
        remaining--;
        try {
          const detail = await call('show', s.agent + ':' + s.id, '--max-chars', String(config.maxSnippetChars));
          summary = clean(extractText(detail.transcript).trim()).slice(0, config.maxSnippetChars);
        } catch {
          signal.throwIfAborted();
          warnings.push('Magpie 会话片段读取失败');
          if (budget.aborted) remaining = 0;
        }
      }
      items.push({ id: s.id, source: 'ai_sessions', category: 'ai_session', title: s.title || s.agent,
        timestamp: within(s.last) ? s.last : s.start, projectOrContext: s.cwd, summary: summary || s.title || '',
        metrics: { agent: s.agent, model: Array.isArray(s.models) ? s.models.map(m => m.model).join(', ') : '',
          cost: s.cost ?? 0, input: s.input ?? 0, output: s.output ?? 0 } });
    }
    for (const key of ['cost','input','output'] as const)
      stats[key] ??= items.reduce((sum, item) => sum + Number(item.metrics?.[key] ?? 0), 0);
    stats.models ||= models(items.map(i => String(i.metrics?.model ?? '')));
    return items;
  }
}
