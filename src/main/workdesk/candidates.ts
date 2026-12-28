import { createHash } from 'node:crypto';
import { sanitizeSensitiveText } from '@shared/types';
import { AI_SESSION_DATE_EVIDENCE_VERSION } from '@shared/constants/ai-session-date-evidence';
import type { CollectorResult } from '@shared/types/collector';
import type { WorkdeskCandidateDraft } from '@shared/types/workdesk';
import { detectCaptureCandidates, localDateTimeToIso } from '../../renderer/lib/workdesk-capture';
import { dateRange, type CollectorRegistry } from '../collectors/registry';
import { parseAiEventTime } from '../collectors/ai-sessions/date-evidence';
import { formatLocalDate } from '../storage/repositories/notes.repo';

// Deliberately conservative: candidates are a small local review queue, not
// general-purpose intent detection or a second summary of the user's chats.
const MAX_PER_DAY = 40;
const MAX_TITLE = 120;
const safeId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const safeAgent = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,40}$/;
const unsafeText = /(?:https?:\/\/|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:^|\D)(?:\+?86[- ]?)?1[3-9]\d{9}(?=\D|$)|(?:^|\D)\d{17}[\dXx](?=\D|$)|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:api[-_ ]?key|token|password|secret)\s*[:=]|[<>\x60]|\[REDACTED\]|(?:密钥|密码)\s*[:：])/i;
const historyOrUncertainty = /(?:昨天|昨日|前天|上周|上月|上次|先前|之前(?:的|做|说|提到|讨论|已经|发过|看过)|此前|历史|复盘|回顾|纪要|已经|已(?:完成|提交|交付|确认|发送|取消|结束|开过)|(?:完成|提交|交付|处理|结束)了|处理好了|刚才|原计划|原定|曾经|引用|聊天记录|截图|日志|转发|例子|示例|比如|例如|假设|如果|可能|是否|要不要|能不能|什么时候|请问|不用|无需|不要|取消|不参加|不(?:再)?开会|推迟|改期|延后|[?？]|或者|或是)/;
const forwardedOrCode = /(?:```|~~~|<(?:system-reminder|local-command-stdout|task-notification|subagent|tool_result|delivery_context)|^\s*>|[“”『』「」"']|(?:消息来自|聊天原文|历史聊天|历史任务|以下(?:是|为).{0,12}(?:历史|示例|日志|原文)|Message Type:|Task name:|Sender:|Payload:))/im;
const meeting = /(?:开会|召开.{0,16}会|参加.{0,16}(?:会议|评审会|周会|例会|沟通会)|安排.{0,16}(?:会议|会面|面谈)|(?:举行|进行).{0,16}(?:会议|评审会|沟通会)|(?:会议|会面|面谈)(?:时间|定在|安排在|于)|(?:评审会|周会|例会|晨会|启动会|沟通会|对齐会|讨论会|需求会)|和.{1,14}(?:开会|碰面|面谈)|(?:会议|会面|面谈)(?:。|！|!|$))/;
const action = /(?:提交|交付|回复|确认|反馈|发送|发给|填写|上报|汇报|完成|检查|核对|整理|准备|交接|取件|取票|缴纳|缴费|支付|领取|续订|续费|预约|办理|购买|归档|签署|签字|阅读|学习|复习|练习|沟通|联系|评审|处理|修复|修改)/;

function taskIntent(text: string, hasDate: boolean) {
  if (!action.test(text)) return false;
  if (/^(?:[-*]\s*)?(?:\[ \]\s*|待办(?:事项)?\s*[:：]|提醒我|记得提醒我)/.test(text)) return true;
  if (/^我(?:今天|今日|明天|明日|后天|大后天|下周|本周|需要|得|必须|负责|要(?:在|于|把|提交|交付|回复|确认|反馈|发送|整理|准备))/.test(text)) return hasDate;
  // Explicit deadline, not a request for the AI to immediately perform a chat task.
  if (hasDate && !/^请(?:你|帮|给我|问|教)|^帮我|^你/.test(text) &&
      /(?:之前|(?<!提)前(?:\s|完成|提交|交付|回复|确认|反馈|发送|给|把)|截止|最迟|务必)/.test(text.replace(/明天之前|明日之前|今天之前|今日之前/g, '截止'))) return true;
  return hasDate && /^请(?!你|帮|问|教|给我|分析|介绍|解释|总结|生成|查看|看一下|查一下)[\p{L}]{1,10}/u.test(text) &&
    /(?:确认|回复|反馈|提交|交付)/.test(text);
}

function localInstant(day: string, time: {value:string;label:string}) {
  // Existing Capture parser resolves dates/times, including AM/PM and uncertainty.
  // The event model stores ISO instants; keep an explicitly supplied seconds suffix.
  const secondsText = /:\s*\d{2}:\s*(\d{2})\s*$/.exec(time.label)?.[1];
  const seconds = secondsText ? Number(secondsText) : 0;
  if (seconds > 59) return;
  const minute = localDateTimeToIso(day + 'T' + time.value);
  if (!minute) return;
  const iso = new Date(Date.parse(minute) + seconds * 1_000).toISOString();
  return iso;
}

function timing(text: string, reference: Date) {
  const parsed = detectCaptureCandidates(text, reference);
  if (parsed.urls.length || parsed.dates.length > 1 || parsed.dates.some(d => d.uncertain) ||
      parsed.times.length > 2 || parsed.times.some(t => t.uncertain)) return;
  const day = parsed.dates[0]?.value;
  if (day && day < formatLocalDate(reference)) return;
  if (parsed.times.length === 2) {
    const [first, last] = parsed.times;
    // Only an explicitly connected same-date range, never two unrelated times.
    const start = text.indexOf(first.label);
    const finish = text.indexOf(last.label, start + first.label.length);
    const joiner = text.slice(start + first.label.length, finish).trim();
    if (!day || start < 0 || finish < 0 || !/^(?:到|至|-|~|—|–|→)$/.test(joiner)) return;
    // The shared parser marks two time matches as ambiguous. Remove only the
    // second candidate and re-use the parser to reject any other ambiguity.
    const one = text.slice(0, start + first.label.length) + text.slice(finish + last.label.length);
    if (detectCaptureCandidates(one, reference).ambiguous) return;
    const startAt = localInstant(day, first), endAt = localInstant(day, last);
    if (!startAt || !endAt || endAt <= startAt) return;
    return { day, startAt, endAt, dueTime: first.value, range: true };
  }
  if (parsed.ambiguous) return;
  const time = parsed.times[0];
  if (time && !day) return;
  const instant = time && day ? localInstant(day, time) : undefined;
  if (time && !instant) return;
  return { day, startAt: instant, dueTime: time?.value, range: false };
}

function normalizedSentence(value: string) {
  return value.normalize('NFKC').trim().replace(/[\t ]+/g, ' ');
}

function sentenceDraft(input:string, reference:Date): Omit<WorkdeskCandidateDraft,'id'|'source'|'sourceId'|'date'> | undefined {
  const text = normalizedSentence(input).replace(/^[-*]\s*(?=\[ \]|待办)/,'');
  if (!text || text.length > MAX_TITLE || historyOrUncertainty.test(text) ||
      unsafeText.test(text) || sanitizeSensitiveText(text) !== text) return;
  const time = timing(text, reference);
  if (!time) return;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const meetingAction = meeting.test(text) &&
    !/^(?:请(?:你)?|帮我|我想)?(?:总结|分析|解释|介绍|说明|梳理|整理|查看|查找|查询|核查|核对|列出|回顾)/.test(text) &&
    !/(?:确认|核对|准备|检查|整理).{0,12}(?:会议时间|会议材料|会议方案|会前|会议(?:。|！|!|$))/.test(text);
  if (meetingAction) {
    // A known date with unknown start/end remains an unconfirmed draft; no
    // guessed times or default durations. Existing calendar API requires the
    // user to provide complete values when actually accepting.
    if (!time.day || /(?:会议材料|会议报告|会议准备|会议准备工作|写.{0,4}会议|整理.{0,4}会议)/.test(text)) return;
    return { title: text, kind:'event', dueDate:time.day,
      ...(time.startAt ? {startAt:time.startAt}:{}),
      ...('endAt' in time && time.endAt ? {endAt:time.endAt}:{}), timezone };
  }
  if (time.range || !taskIntent(text,Boolean(time.day))) return;
  return { title:text,kind:'task', ...(time.day ? {dueDate:time.day}:{}), ...(time.dueTime ? {dueTime:time.dueTime}:{}),
    ...(time.day ? {timezone}:{}) };
}

function candidateId(draft: Omit<WorkdeskCandidateDraft,'id'>) {
  // Source ID is the logical session identity. Exclude display-agent aliases
  // (Orca/Agy/Antigravity) so changing the source provider does not resurrect
  // accepted/dismissed candidates from an identical session and request.
  return createHash('sha256').update(JSON.stringify(['daily-pulse/workdesk-candidate/v1',
    draft.date, draft.sourceId.normalize('NFKC').toLowerCase(), draft.kind,
    draft.title.normalize('NFKC').replace(/\s+/g,'').replace(/[，,。.!！:：；;]+$/g,''),
    draft.dueDate ?? '',draft.dueTime ?? '',draft.startAt ?? '',draft.endAt ?? ''
  ])).digest('hex');
}

/** Pure, offline derivation from the verified local calendar day's already-saved snapshot. */
export function extractWorkdeskCandidates(snapshots: readonly CollectorResult[], date: string): WorkdeskCandidateDraft[] {
  const range = dateRange(date);
  const reference = new Date(date+'T12:00:00');
  const seen = new Map<string,WorkdeskCandidateDraft>();
  for (const snapshot of snapshots) {
    if (snapshot.collectorId!=='ai_sessions' || snapshot.targetDate!==date ||
        !['success','partial'].includes(snapshot.status) ||
        snapshot.stats?.dateEvidenceVersion!==AI_SESSION_DATE_EVIDENCE_VERSION) continue;
    for (const item of snapshot.items) {
      // Only role-separated *verified-date requests* v3. Never use title,
      // summary, assistant reply, tool result, metadata-only or old snapshots.
      const m=item.metrics;
      const when=parseAiEventTime(item.timestamp);
      if (item.source!=='ai_sessions' || item.category!=='ai_session' ||
          !safeId.test(item.id) || m?.dateEvidence!=='event' ||
          typeof m.requests!=='number' || !Number.isSafeInteger(m.requests) || m.requests<=0 ||
          typeof m.agent!=='string' || !safeAgent.test(m.agent) ||
          !(when>=Date.parse(range.startIso) && when<=Date.parse(range.endIso)) ||
          typeof m.requestExcerpt!=='string' || !m.requestExcerpt || forwardedOrCode.test(m.requestExcerpt)) continue;
      // The excerpt can concatenate several same-day requests. Without full
      // temporal dialogue boundaries, a later cancellation/completion could
      // supersede a previous proposal. Prefer omission over a stale suggestion.
      if (/(?:已经|已(?:完成|提交|交付|确认|发送|取消|结束|开过)|(?:完成|提交|交付|处理|结束)了|处理好了|取消|不参加|推迟|改期|延后)/.test(m.requestExcerpt)) continue;
      const sentences=m.requestExcerpt.slice(0,4000).split(/(?<=[。!?！？])|[\r\n；;]+/);
      for (const sentence of sentences) {
        const draft=sentenceDraft(sentence,reference);
        if (!draft) continue;
        const source: Omit<WorkdeskCandidateDraft,'id'> = { ...draft,date, sourceId:item.id,source:'ai_sessions:'+m.agent };
        const id=candidateId(source);
        if (!seen.has(id)) seen.set(id,{...source,id});
        if (seen.size>=MAX_PER_DAY) return [...seen.values()];
      }
    }
  }
  return [...seen.values()];
}

/** Inbox refresh reads the current local day's stored snapshots, never recollects logs or invokes AI. */
export function collectWorkdeskCandidates(registry: Pick<CollectorRegistry,'getSnapshots'>, date: string, now = new Date()): WorkdeskCandidateDraft[] {
  if (date!==formatLocalDate(now)) return [];
  return extractWorkdeskCandidates(registry.getSnapshots(date),date);
}
