import type {
  CreateQuickNoteInput,
  ListQuickNotesFilter,
  NotesChangedEvent,
  QuickNote,
  UpdateQuickNoteInput
} from '@shared/types';
import { toggleNoteTodo } from './memo-drawer';

export interface MemoNotesApi {
  list: (filter?: ListQuickNotesFilter) => Promise<QuickNote[]>;
  create: (input: CreateQuickNoteInput) => Promise<QuickNote>;
  update: (id: string, patch: UpdateQuickNoteInput) => Promise<QuickNote>;
  delete: (id: string) => Promise<boolean>;
  onChanged: (listener: (event: NotesChangedEvent) => void) => () => void;
}

/** Serializes edits so a later checkbox/pin action never overwrites an earlier stale snapshot. */
export function createMemoController(notesApi: MemoNotesApi, day: string, changed: () => void) {
  let notes: QuickNote[] = [];
  let loaded = false;
  let error: unknown;
  let disposed = false;
  let request = 0;
  let syncRequest = 0;
  let writes = Promise.resolve();
  const emit = () => { if (!disposed) changed(); };

  async function reload(): Promise<boolean> {
    if (disposed) return false;
    const current = ++request;
    try {
      const incoming = await notesApi.list({ date: day });
      if (disposed || current !== request) return false;
      notes = incoming;
      loaded = true;
      error = undefined;
      emit();
      return true;
    } catch (cause) {
      if (disposed || current !== request) return false;
      error = cause;
      loaded = true;
      emit();
      return false;
    }
  }

  function write(operation: () => Promise<boolean>): Promise<boolean> {
    if (disposed) return Promise.resolve(false);
    // Invalidate older event reads before a local write; queued operations use the latest snapshot.
    ++syncRequest;
    const result = writes.then(operation, operation).catch((cause: unknown) => {
      if (!disposed) {
        error = cause;
        emit();
      }
      return false;
    });
    writes = result.then(() => undefined, () => undefined);
    return result;
  }

  function update(id: string, patch: (note: QuickNote) => UpdateQuickNoteInput | null) {
    return write(async () => {
      const note = notes.find(item => item.id === id);
      if (!note) throw new Error('这条随手记已在其他窗口删除，请刷新后重试');
      const next = patch(note);
      if (!next) return true;
      await notesApi.update(id, next);
      return reload();
    });
  }

  const unsubscribe = notesApi.onChanged(event => {
    if (disposed || (event.noteDate && event.noteDate !== day)) return;
    const current = ++syncRequest;
    void writes.then(() => {
      if (!disposed && current === syncRequest) return reload();
      return false;
    });
  });
  void reload();

  return {
    get notes() { return notes; },
    get loaded() { return loaded; },
    get error() { return error; },
    reload,
    create(input: CreateQuickNoteInput) {
      const content = input.content.trim();
      if (!content) return Promise.resolve(false);
      return write(async () => {
        await notesApi.create({ ...input, content, noteDate: day, tags: input.tags ?? [] });
        return reload();
      });
    },
    edit(id: string, patch: UpdateQuickNoteInput) {
      return update(id, () => patch);
    },
    pin(id: string) {
      return update(id, note => ({ pinned: !note.pinned }));
    },
    toggleTodo(id: string, todoIndex: number, done: boolean) {
      return update(id, note => {
        const content = toggleNoteTodo(note.content, todoIndex, done);
        return content === note.content ? null : { content };
      });
    },
    remove(id: string) {
      return write(async () => {
        if (!await notesApi.delete(id)) throw new Error('这条随手记已在其他窗口删除');
        return reload();
      });
    },
    dispose() {
      disposed = true;
      request++;
      unsubscribe();
    }
  };
}

export type MemoController = ReturnType<typeof createMemoController>;
