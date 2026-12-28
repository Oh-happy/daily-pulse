/**
 * Native assistants can serialize tool returns, context compaction and agent
 * notifications with role=user. The wrapper role alone is not evidence of a
 * user-authored request. Keep only plain text explicitly carried as dialogue.
 */
type Role = 'user' | 'assistant';

const protocolTags = 'system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|task-notification|agent-notification|subagent-notification|subagent_notification|environment_context|delivery_context|tool_result|tool-result|function_result';
const protocolBlocks = new RegExp('<(' + protocolTags + ')(?:\\s[^>]*?)?>[\\s\\S]*?<\\/\\1\\s*>', 'gi');
const unclosedProtocol = new RegExp('<(?:' + protocolTags + ')(?:\\s[^>]*?)?>[\\s\\S]*$', 'i');

export function stripProtocolText(value: string): string {
  if (/^\s*This session is being continued from a previous conversation that ran out of context\b/i.test(value)) return '';
  if (/^\s*(?:Message Type:\s*(?:MESSAGE|FINAL_ANSWER|NEW_TASK)|Task name:\s*\/root[^\n]*)\s*\r?\n[\s\S]{0,500}?\b(?:Sender:|Payload:)/i.test(value)) return '';
  return value.replace(protocolBlocks, '').replace(unclosedProtocol, '').trim();
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function isControlRecord(value: unknown): boolean {
  const row = record(value);
  return row.isMeta === true || row.isCompactSummary === true || row.isSynthetic === true ||
    row.isSidechain === true || row.type === 'summary' || row.type === 'compacted' ||
    row.type === 'context_summary' || row.type === 'api-request-blob';
}

export function hasToolResult(value: unknown): boolean {
  const row = record(value);
  if (row.toolUseResult != null || row.sourceToolAssistantUUID != null ||
      ['tool_result', 'tool-result', 'function_call_output', 'custom_tool_call_output', 'tool_response'].includes(String(row.type))) return true;
  const blocks = row.content ?? row.parts;
  return Array.isArray(blocks) && blocks.some(block => {
    const item = record(block);
    return ['tool_result', 'tool-result', 'function_call_output', 'custom_tool_call_output', 'tool_response'].includes(String(item.type));
  });
}

export function hasToolCall(value: unknown): boolean {
  const row = record(value);
  if (Array.isArray(row.tool_calls) && row.tool_calls.length || ['tool_use', 'function_call', 'custom_tool_call'].includes(String(row.type))) return true;
  const blocks = row.content ?? row.parts;
  return Array.isArray(blocks) && blocks.some(block =>
    ['tool_use','server_tool_use','function_call','custom_tool_call'].includes(String(record(block).type)));
}

export function isErrorRecord(value: unknown): boolean {
  const row = record(value);
  return row.is_error === true || row.isError === true || Boolean(row.error) ||
    ['ERROR', 'FAILED', 'FAILURE', 'ERROR_MESSAGE'].includes(String(row.status ?? row.type).toUpperCase()) ||
    (Array.isArray(row.content) && row.content.some(block => record(block).is_error === true));
}

export function dialogueText(value: unknown, role: Role): string {
  if (typeof value === 'string') return stripProtocolText(value);
  const row = record(value);
  if (isControlRecord(row) || hasToolResult(row)) return '';
  const allowed = role === 'user' ? ['text', 'input_text'] : ['text', 'output_text'];
  const candidate = row.content ?? row.parts ?? row.text ?? row.body ?? row.prompt ?? row.message;
  if (typeof candidate === 'string') return stripProtocolText(candidate);
  if (!Array.isArray(candidate)) return '';
  return candidate.flatMap(block => {
    if (typeof block === 'string') return [stripProtocolText(block)];
    const part = record(block);
    if (part.type !== undefined && !allowed.includes(String(part.type))) return [];
    return typeof part.text === 'string' ? [stripProtocolText(part.text)] : [];
  }).filter(Boolean).join('\n');
}

export function normalizedDialogueRole(value: unknown): Role | undefined {
  if (['user','user_message','user_request','USER_INPUT'].includes(String(value))) return 'user';
  if (['assistant','PLANNER_RESPONSE'].includes(String(value))) return 'assistant';
}

export function evidenceExcerpts(requests: string[], responses: string[], maxChars: number) {
  return {
    requestExcerpt: requests.filter(Boolean).slice(0, 8).join('；').slice(0, maxChars),
    replyExcerpt: responses.filter(Boolean).slice(-2).join('；').slice(0, maxChars)
  };
}

export function evidenceSummary(requests: string[], responses: string[], maxChars: number) {
  if (maxChars <= 0) return '';
  const { requestExcerpt: user, replyExcerpt: assistant } = evidenceExcerpts(requests, responses, maxChars);
  // Budget the two evidence classes independently; a verbose request must not
  // swallow the role label or turn a quoted historical reply into a result.
  if (user && assistant) {
    const partBudget = Math.max(1, Math.floor((maxChars - 40) / 2));
    return ('当日请求（未证实交付）：' + user.slice(0, partBudget) +
      '\n当日助手回复（未独立验证）：' + assistant.slice(0, partBudget)).slice(0, maxChars);
  }
  return (user ? '当日请求（未证实交付）：' + user
    : assistant ? '当日助手回复（未独立验证）：' + assistant : '').slice(0, maxChars);
}
