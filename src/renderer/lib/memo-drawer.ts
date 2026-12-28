import type { QuickNote } from '@shared/types';

export interface MemoTodo {
  index: number;
  marker: string;
  text: string;
  done: boolean;
}

export const MEMO_CATEGORIES = {
  memo: '备忘',
  pitfall: '踩坑',
  idea: '灵感',
  plan: '计划'
} as const;

export function parseNoteTags(value: string): string[] {
  return [...new Set(value.split(/[\s,，#]+/).map(tag => tag.trim()).filter(Boolean))];
}

/** Toggle one real Markdown list item, preserving all other bytes and line endings. */
export function toggleNoteTodo(content: string, todoIndex: number, done: boolean): string {
  if (!Number.isInteger(todoIndex) || todoIndex < 0) return content;
  const lines = content.split(/(?<=\n)/);
  let seen = 0;
  for (let index = 0; index < lines.length; index++) {
    const match = lines[index].match(/^(\s*[-*+] \[)([ xX])(\].*)$/m);
    if (!match) continue;
    if (seen++ !== todoIndex) continue;
    const isDone = match[2] !== ' ';
    if (isDone === done) return content;
    lines[index] = lines[index].replace(/^(\s*[-*+] \[)([ xX])(\])/,
      (_, start: string, _status: string, close: string) => start + (done ? 'x' : ' ') + close);
    return lines.join('');
  }
  return content;
}

export function noteTodos(content: string): MemoTodo[] {
  const todos: MemoTodo[] = [];
  for (const line of content.split(/(?<=\n)/)) {
    const match = line.match(/^(\s*[-*+] \[)([ xX])(\])(\s*)(.*)$/m);
    if (match) todos.push({
      index: todos.length,
      marker: match[1] + match[2] + match[3] + match[4],
      text: match[5].replace(/\r?\n$/, ''),
      done: match[2] !== ' '
    });
  }
  return todos;
}

/** Keep normal paragraphs intact while making Markdown checklist items interactive. */
export function noteSegments(content: string): { text: string; todo?: MemoTodo }[] {
  const todos = noteTodos(content);
  const segments: { text: string; todo?: MemoTodo }[] = [];
  let index = 0;
  for (const line of content.split(/(?<=\n)/)) {
    const todo = todos[index];
    if (todo && line.startsWith(todo.marker)) {
      segments.push({ text: line.slice(todo.marker.length), todo });
      index++;
    } else {
      segments.push({ text: line });
    }
  }
  return segments;
}

export function visibleMemos(notes: QuickNote[], query: string): QuickNote[] {
  const keywords = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return notes
    .filter(note => {
      const searchable = [note.content, ...note.tags, MEMO_CATEGORIES[note.category]].join('\n').toLocaleLowerCase();
      return keywords.every(keyword => searchable.includes(keyword));
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
      b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

/** Shared by textarea keys and save clicks, including IME and duplicate-submit protection. */
export function isMemoSaveKey(key: string, ctrlKey: boolean, metaKey: boolean, altKey = false): boolean {
  return key === 'Enter' && (ctrlKey || metaKey) && !altKey;
}

export function nextFocusAfterTab(current: Element | null, dialog: Element, reverse: boolean): Element | null {
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'
  )).filter(element => element.getAttribute('aria-hidden') !== 'true' && !element.closest?.('[hidden], [aria-hidden="true"], [inert]'));
  if (!focusable.length) return null;
  const index = focusable.indexOf(current as HTMLElement);
  if (index < 0) return focusable[reverse ? focusable.length - 1 : 0];
  return focusable[(index + (reverse ? -1 : 1) + focusable.length) % focusable.length];
}
