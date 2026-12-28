import { describe, expect, it, vi } from 'vitest';
import type { CreateQuickNoteInput, ListQuickNotesFilter, NotesChangedEvent, QuickNote, UpdateQuickNoteInput } from '@shared/types';

interface MemoNotesApi {
  list: (filter?: ListQuickNotesFilter) => Promise<QuickNote[]>;
  create: (input: CreateQuickNoteInput) => Promise<QuickNote>;
  update: (id: string, patch: UpdateQuickNoteInput) => Promise<QuickNote>;
  delete: (id: string) => Promise<boolean>;
  onChanged: (listener: (event: NotesChangedEvent) => void) => () => void;
}

const drawerPath = '../../../src/renderer/lib/memo-drawer';
const controllerPath = '../../../src/renderer/lib/memo-controller';
const {
  isMemoSaveKey,
  nextFocusAfterTab,
  noteSegments,
  noteTodos,
  parseNoteTags,
  toggleNoteTodo,
  visibleMemos
} = await import(drawerPath);
const { createMemoController } = await import(controllerPath);

const fixture = (id: string, content: string, pinned = false, createdAt = '2026-12-28T08:00:00.000Z'): QuickNote => ({
  id, content, pinned, createdAt, updatedAt: createdAt, noteDate: '2026-12-28', category: 'idea', tags: ['研发']
});

describe('memo checklist editing', () => {
  it('toggles exactly the selected item without damaging CRLF, markdown, code or duplicate text', () => {
    const source = '# 标题\r\n- [ ] 同名\r\n正文 `- [ ] 示例`\r\n  * [X] 同名\r\n- [ ] **最后**\r\n';
    expect(toggleNoteTodo(source, 1, false)).toBe(source.replace('* [X] 同名', '* [ ] 同名'));
    expect(toggleNoteTodo(source, 0, true)).toBe(source.replace('- [ ] 同名', '- [x] 同名'));
    expect(toggleNoteTodo(source, 2, true)).toBe(source.replace('- [ ] **最后**', '- [x] **最后**'));
    expect(toggleNoteTodo(source, 0, false)).toBe(source);
    for (const invalid of [-1, 3, 0.5, NaN]) expect(toggleNoteTodo(source, invalid, true)).toBe(source);
  });

  it('extracts multiple checkboxes and keeps surrounding paragraphs and markers', () => {
    const source = '想法\n- [ ] 第一项\n普通段落\n- [x] 第二项';
    expect(noteTodos(source)).toEqual([
      { index: 0, marker: '- [ ] ', text: '第一项', done: false },
      { index: 1, marker: '- [x] ', text: '第二项', done: true }
    ]);
    const parts = noteSegments(source);
    expect(parts.map((part: { text: string; todo?: { marker: string } }) => (part.todo?.marker ?? '') + part.text).join('')).toBe(source);
    expect(parts.filter((part: { todo?: unknown }) => part.todo).map((part: { todo: { index: number } }) => part.todo.index)).toEqual([0, 1]);
  });
});

describe('memo input and filtering', () => {
  it('supports cross-platform save shortcuts but not plain, shifted or Alt+Enter', () => {
    expect(isMemoSaveKey('Enter', false, true)).toBe(true);
    expect(isMemoSaveKey('Enter', true, false)).toBe(true);
    expect(isMemoSaveKey('Enter', false, false)).toBe(false);
    expect(isMemoSaveKey('Enter', true, false, true)).toBe(false);
    expect(isMemoSaveKey('Escape', true, false)).toBe(false);
  });

  it('parses and deduplicates tags, filters every keyword, pins first and sorts newest first', () => {
    expect(parseNoteTags('研发，架构 #研发  复盘')).toEqual(['研发', '架构', '复盘']);
    const notes = [
      fixture('b', '普通想法', false, '2026-12-28T11:00:00.000Z'),
      fixture('a', 'SQLite 踩坑', true, '2026-12-28T08:00:00.000Z'),
      fixture('c', 'SQLite 架构复盘', false, '2026-12-28T10:00:00.000Z')
    ];
    expect(visibleMemos(notes, '').map((note: QuickNote) => note.id)).toEqual(['a', 'b', 'c']);
    expect(visibleMemos(notes, 'sqlite 架构').map((note: QuickNote) => note.id)).toEqual(['c']);
    expect(visibleMemos(notes, '研发 灵感').map((note: QuickNote) => note.id)).toEqual(['a', 'b', 'c']);
    expect(visibleMemos(notes, '不存在')).toEqual([]);
  });

  it('traps Tab in either direction when focus leaves the dialog', () => {
    const first = { focus: vi.fn() } as unknown as HTMLElement;
    const last = { focus: vi.fn() } as unknown as HTMLElement;
    first.getAttribute = () => null;
    last.getAttribute = () => null;
    const dialog = { querySelectorAll: () => [first, last] } as unknown as Element;
    expect(nextFocusAfterTab(null, dialog, false)).toBe(first);
    expect(nextFocusAfterTab(null, dialog, true)).toBe(last);
    expect(nextFocusAfterTab(last, dialog, false)).toBe(first);
    expect(nextFocusAfterTab(first, dialog, true)).toBe(last);
  });
});

function notesApi(initial: QuickNote[]) {
  let rows = [...initial];
  const listeners = new Set<() => void>();
  const api: MemoNotesApi = {
    list: vi.fn(async () => [...rows]),
    create: vi.fn(async input => {
      const note = fixture('created', input.content);
      rows.push(note);
      return note;
    }),
    update: vi.fn(async (id, patch) => {
      const current = rows.find(note => note.id === id)!;
      Object.assign(current, patch);
      return current;
    }),
    delete: vi.fn(async id => {
      const before = rows.length;
      rows = rows.filter(note => note.id !== id);
      return before !== rows.length;
    }),
    onChanged: vi.fn(listener => { listeners.add(() => listener({ action: 'updated', noteId: 'a', timestamp: '' })); return () => listeners.clear(); })
  };
  return { api, rows: () => rows, listeners };
}

describe('memo API and cross-window synchronization', () => {
  it('loads today, saves with parsed input, pins, toggles and deletes through the existing API', async () => {
    const { api, rows } = notesApi([fixture('a', '- [ ] one\n- [ ] two')]);
    const controller = createMemoController(api, '2026-12-28', vi.fn());
    await controller.reload();
    expect(api.list).toHaveBeenCalledWith({ date: '2026-12-28' });
    expect(await controller.create({ content: '  新想法  ', category: 'memo', tags: ['测试'] })).toBe(true);
    expect(api.create).toHaveBeenCalledWith({ content: '新想法', category: 'memo', tags: ['测试'], noteDate: '2026-12-28' });
    expect(await controller.create({ content: '  ' })).toBe(false);
    expect(api.create).toHaveBeenCalledTimes(1);
    await controller.pin('a');
    expect(rows().find(note => note.id === 'a')?.pinned).toBe(true);
    await controller.toggleTodo('a', 1, true);
    expect(rows().find(note => note.id === 'a')?.content).toBe('- [ ] one\n- [x] two');
    await controller.remove('a');
    expect(api.delete).toHaveBeenCalledWith('a');
    expect(rows().map((note: QuickNote) => note.id)).toEqual(['created']);
    controller.dispose();
    expect(api.onChanged).toHaveBeenCalledTimes(1);
  });

  it('reloads after a notes:changed event and removes its listener on disposal', async () => {
    const { api, listeners } = notesApi([fixture('a', 'before')]);
    const controller = createMemoController(api, '2026-12-28', vi.fn());
    await vi.waitFor(() => expect(controller.notes).toHaveLength(1));
    expect(listeners.size).toBe(1);
    await api.update('a', { content: 'other window' });
    for (const listener of listeners) listener();
    await vi.waitFor(() => expect(controller.notes[0].content).toBe('other window'));
    controller.dispose();
    expect(listeners.size).toBe(0);
    const calls = vi.mocked(api.list).mock.calls.length;
    await controller.reload();
    expect(api.list).toHaveBeenCalledTimes(calls);
  });

  it('serializes writes, preserves failures for UI feedback and never clears user content itself', async () => {
    const { api } = notesApi([fixture('a', '- [ ] first\n- [ ] second')]);
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(api.update).mockImplementationOnce(async () => { await first; throw new Error('模拟写入失败'); });
    const controller = createMemoController(api, '2026-12-28', vi.fn());
    await vi.waitFor(() => expect(controller.loaded).toBe(true));
    const pin = controller.pin('a');
    const todo = controller.toggleTodo('a', 0, true);
    await vi.waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    release();
    expect(await pin).toBe(false);
    expect(controller.error).toBeInstanceOf(Error);
    expect(await todo).toBe(true);
    expect(vi.mocked(api.update).mock.calls[1][1]).toEqual({ content: '- [x] first\n- [ ] second' });
    expect(await controller.toggleTodo('missing', 0, true)).toBe(false);
    controller.dispose();
  });
});
