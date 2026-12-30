export type PlanEntry = { kind: 'question' | 'todo' | 'decision'; title: string; raw: string };
export function parsePlanBatch(text: string) {
  const items: PlanEntry[] = [];
  const counts = { question: 0, todo: 0, decision: 0 };
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw) continue;
    const kind = /^[?？]/.test(raw) ? 'question' : /^[!！]/.test(raw) ? 'decision' : 'todo';
    const title = raw.replace(/^(?:[?？!！]|[-*]\s*(?:\[ \])?)/, '').trim();
    if (
      !title ||
      title.length > 300 ||
      /[\x00-\x1f\x7f]|<!--|-->/.test(title) ||
      (kind === 'todo' && /(?:^|\s)(?:📅 |@)\d{4}-\d{2}-\d{2}$/.test(title))
    )
      return { items, counts, error: '第 ' + (items.length + 1) + ' 条内容为空、超过 300 字或含控制标记' };
    items.push({ kind, title, raw });
    counts[kind]++;
  }
  return { items, counts, error: '' };
}
