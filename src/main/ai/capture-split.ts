import { runtimeSystemPrompt } from './runtime-prompts';
import { sanitizeSensitiveText } from '@shared/types';
import type { AiRouter } from './router';
import { splitManualCapture, type ManualCaptureRow } from '../../renderer/lib/workdesk-manual-split';

function clean(text: string) {
  return sanitizeSensitiveText(text.replace(/https?\\?:\/\/[^\s，。]+/gi, '[链接]')
    .replace(/(?:会议密码|入会密码|会议号)\s*[:：]?[^\n，。]+/g, '[入会信息]'));
}

export function needsSemanticSplit(text: string, rows: ManualCaptureRow[]) {
  if (!text.trim() || text.length > 20000) return false;
  if (!rows.length || rows.some(r => r.hint)) return true;
  // A formal invitation plus explicit instructions may already be fully parsed.
  const actions = rows.filter(r => r.kind !== 'event');
  if (rows.length < 8 && actions.length >= 2 && rows.length === actions.length + 1 &&
      rows.some(r => r.localId.startsWith('invite-') && r.start && r.end && r.link) &&
      actions.every(r => r.title.length < 60 && !/[，,、]|然后|同时|并且/.test(r.title))) {
    let remaining = text;
    for (const row of actions) {
      const phrase = row.title.replace(/^请/, '');
      const normalized = remaining.replace(/(组|部门|团队)(?:需要|需|务必)/g, '$1');
      if (!normalized.includes(phrase)) return true;
      remaining = normalized.replace(phrase, '');
    }
    if (!/请|需要|务必|负责|提交|整理|确认|安排|发送|跟进|完成|提醒|检查|通知|准备|再发|另行|协调|同时|然后|并且/.test(clean(remaining))) return false;
  }
  const lines = text.trim().split(/[；;。\n]+/).filter(s => s.trim());
  if (rows.length > 1 && lines.length === rows.length && rows.every(r => r.title.length < 60 && !/[，,、]|然后|同时|并且|负责/.test(r.title))) return false;
  if (rows.length === 1 && rows[0].localId.startsWith('invite-')) {
    return text.split(/\r?\n/).some(s => s.trim() &&
      !/^\s*(?:会议(?:主题|时间|名称|标题|号|密码|链接)|入会链接|点击链接入会|加入会议|腾讯会议号|https?:|\[链接\]|\\)/i.test(s));
  }
  return text.length > 100 || /[，,、。；;\n].+\S|并且|同时|然后|并(?:发|提|完|确|安|跟)|负责|各项目组|分工|分别|之后|再(?:发|提|完|确|安|跟)/.test(text.trim()) ||
    (rows[0].kind !== 'event' && /(?:开会|会议|评审会)/.test(text));
}

function parseJsonPayload(raw: string): { items?: unknown } {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error('invalid json');
  }
}

export async function smartCapture(router: (Pick<AiRouter,'generate'> & Partial<Pick<AiRouter, 'getPrompts'>>) | undefined, content: string, at: string, timeout = 20000, forceAi = false) {
  if (typeof content !== 'string' || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) throw Error('无效草稿');
  const reference = new Date(at);
  const local = splitManualCapture(content,reference);
  const result = (mode: 'local'|'fallback'|'ai', rows = local) => ({mode, rows});
  if (content.length > 20000 || !router) return result('fallback');
  if (!forceAi && !needsSemanticSplit(content,local)) return result('local');
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const text = clean(content);
    const response = await Promise.race([
      router.generate({ captureSplit: true, systemPrompt: runtimeSystemPrompt(router, 'captureSplit'), userPrompt: JSON.stringify({text,
        candidates:local.map(r=>({id:r.localId,kind:r.kind,title:clean(r.title)}))}),
        maxTokens: 1400, temperature: 0, signal:controller.signal }),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('timeout'));},timeout);})
    ]);
    if (response.content.length > 16000) return result('fallback');
    const {items} = parseJsonPayload(response.content);
    if (!Array.isArray(items) || !items.length || items.length > 8) return result('fallback');
    const rows: ManualCaptureRow[] = [];
    const used = new Set<string>();
    for (const item of items) {
      const {id,kind,title,quote} = item;
      if (!['event','task'].includes(kind) || typeof title !== 'string' || !title.trim() || title.length > 240 ||
          /[\r\n]|https?:|\[REDACTED\]/i.test(title) || typeof quote !== 'string' || quote.trim().length < 2 ||
          !text.includes(quote) || typeof id !== 'string') return result('fallback');
      const prior = id ? local.find(r=>r.localId===id) : local.find(r=>r.title===title || r.title===quote);
      if (id && !prior) return result('fallback');
      const fixed = prior?.localId.startsWith('invite-');
      if (fixed && prior && used.has(prior.localId)) continue;
      if (prior && (prior.kind === 'event') !== (kind === 'event') && (fixed || prior.dueDate || prior.start)) return result('fallback');
      if (!prior && kind === 'event' && local.some(r=>r.localId.startsWith('invite-') && r.title.includes(title))) continue;
      const first = prior && !used.has(prior.localId);
      const extracted = splitManualCapture((kind === 'event' ? '开会 ' : '请完成 ') + quote,reference);
      const parsed = extracted.length === 1 ? extracted[0] : undefined;
      const base = first && (prior.kind === 'event') === (kind === 'event') ? prior : undefined;
      const source = base && (!base.hint || !parsed || parsed.hint) ? base : parsed;
      const row: ManualCaptureRow = {
        localId:first && prior ? prior.localId : 'semantic-' + rows.length, selected:true,
        title:fixed && prior ? prior.title : title.trim(), timezone:source?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        kind:kind === 'event' ? 'event' : source?.dueTime ? 'timed' : 'task',
        dueDate:source?.dueDate ?? '',dueTime:source?.dueTime ?? '',
        start:kind === 'event' ? source?.start ?? '' : '',end:kind === 'event' ? source?.end ?? '' : '',
        ...(kind === 'event' && base?.link ? {link:base.link} : {}),
        ...(kind === 'event' && !source?.end ? {hint:'请确认会议时间'} : {})
      };
      if (prior) used.add(prior.localId);
      if (!rows.some(r=>r.title===row.title && r.kind===row.kind && r.start===row.start && r.dueDate===row.dueDate && r.dueTime===row.dueTime)) rows.push(row);
    }
    // Never discard a local schedule just because the model omitted it.
    for (const r of local) if (!used.has(r.localId) && (r.kind==='event' || r.dueDate || r.dueTime)) rows.unshift(r);
    return rows.length && rows.length <= 8 ? result('ai',rows) : result('fallback');
  } catch { return result('fallback'); }
  finally { clearTimeout(timer); }
}
