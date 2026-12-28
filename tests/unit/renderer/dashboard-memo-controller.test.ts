import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListQuickNotesFilter, NotesChangedEvent, QuickNote } from '@shared/types';

const controllerPath = '../../../src/renderer/lib/memo-controller';
const { createMemoController } = await import(controllerPath);
const memosPath = '../../../src/renderer/lib/dashboard-memos';
const { ensureMemoController } = await import(memosPath);

function note(): QuickNote {
  return {
    id:'one', noteDate:'2026-12-28', category:'memo', content:'原文\r\n- [ ] 待办',
    tags:['旧标签'], pinned:false, createdAt:'2026-12-28T08:00:00.000Z', updatedAt:'2026-12-28T08:00:00.000Z'
  };
}

describe('dashboard memo controller integration', () => {
  let listener: ((event: NotesChangedEvent) => void) | undefined;
  let current: QuickNote;
  let list: ReturnType<typeof vi.fn>;
  let update: ReturnType<typeof vi.fn>;
  let remove: ReturnType<typeof vi.fn>;
  let api: {
    list: (filter?: ListQuickNotesFilter) => Promise<QuickNote[]>;
    create: () => Promise<QuickNote>;
    update: (id: string, patch: Partial<QuickNote>) => Promise<QuickNote>;
    delete: (id: string) => Promise<boolean>;
    onChanged: (fn: (event: NotesChangedEvent) => void) => () => void;
  };

  beforeEach(() => {
    listener = undefined;
    current = note();
    list = vi.fn(async () => [current]);
    update = vi.fn(async (_id: string, patch: Partial<QuickNote>) => { current = { ...current, ...patch }; return current; });
    remove = vi.fn(async () => true);
    api = {
      list,
      create: vi.fn(),
      update,
      delete: remove,
      onChanged: fn => { listener = fn; return () => { listener = undefined; }; }
    };
  });

  it('serially saves full edits, reloads categories and syncs remote notes:changed updates', async () => {
    const controller = createMemoController(api, '2026-12-28', vi.fn());
    await vi.waitFor(() => expect(controller.loaded).toBe(true));
    expect(await controller.edit('one', {
      content:'新正文\n- [x] 保留待办', category:'idea', tags:['新','复盘'], pinned:true
    })).toBe(true);
    expect(update).toHaveBeenCalledWith('one', {
      content:'新正文\n- [x] 保留待办', category:'idea', tags:['新','复盘'], pinned:true
    });
    expect(controller.notes[0]).toMatchObject({ category:'idea', pinned:true, tags:['新','复盘'] });
    current = { ...current, category:'plan', content:'其他窗口更新' };
    listener?.({ action:'updated', noteId:'one', noteDate:'2026-12-28', timestamp:'2026-12-28T12:00:00.000Z' });
    await vi.waitFor(() => expect(controller.notes[0].content).toBe('其他窗口更新'));
    expect(controller.notes[0].category).toBe('plan');
    controller.dispose();
  });

  it('keeps failure feedback, supports guarded deletion, and rejects stale reads', async () => {
    update.mockRejectedValueOnce(new Error('模拟保存失败'));
    const controller = createMemoController(api, '2026-12-28', vi.fn());
    await vi.waitFor(() => expect(controller.loaded).toBe(true));
    expect(await controller.edit('one', { content:'失败草稿' })).toBe(false);
    expect(String(controller.error)).toContain('模拟保存失败');
    expect(controller.notes[0].content).toBe(note().content);
    expect(await controller.remove('one')).toBe(true);
    expect(remove).toHaveBeenCalledWith('one');
    controller.dispose();
    expect(listener).toBeUndefined();
    expect(await controller.reload()).toBe(false);
  });

  it('ignores events for another date so other categories and days are not reloaded', async () => {
    const controller = createMemoController(api, '2026-12-28', vi.fn());
    await vi.waitFor(() => expect(controller.loaded).toBe(true));
    list.mockClear();
    listener?.({ action:'updated', noteId:'other', noteDate:'2026-12-29', timestamp:'2026-12-29T12:00:00.000Z' });
    await Promise.resolve();
    expect(list).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('recreates a live controller after StrictMode simulated cleanup so reads, edits, deletes and subscriptions work', async () => {
    const changed = vi.fn();
    const initial = ensureMemoController(null, '2026-12-28', (day: string) => createMemoController(api, day, changed));
    expect(initial.recreated).toBe(true);
    await vi.waitFor(() => expect(initial.entry.controller.loaded).toBe(true));

    // Simulate React 18 StrictMode unmount cleanup.
    initial.entry.disposed = true;
    initial.entry.controller.dispose();
    expect(listener).toBeUndefined();

    // Simulate StrictMode remount on the same day.
    const remount = ensureMemoController(initial.entry, '2026-12-28', (day: string) => createMemoController(api, day, changed));
    expect(remount.recreated).toBe(true);
    expect(remount.entry.controller).not.toBe(initial.entry.controller);
    await vi.waitFor(() => expect(remount.entry.controller.loaded).toBe(true));
    expect(listener).toBeTypeOf('function');

    expect(await remount.entry.controller.edit('one', { content:'remount 保存成功' })).toBe(true);
    expect(remount.entry.controller.notes[0].content).toBe('remount 保存成功');

    current = { ...current, content:'remount 远程同步' };
    listener?.({ action:'updated', noteId:'one', noteDate:'2026-12-28', timestamp:'2026-12-28T13:00:00.000Z' });
    await vi.waitFor(() => expect(remount.entry.controller.notes[0].content).toBe('remount 远程同步'));

    expect(await remount.entry.controller.remove('one')).toBe(true);
    expect(await initial.entry.controller.reload()).toBe(false);
    remount.entry.controller.dispose();
  });

  it('reuses an active controller on the same day and rolls over cleanly across midnight', async () => {
    const changed = vi.fn();
    const first = ensureMemoController(null, '2026-12-28', (day: string) => createMemoController(api, day, changed));
    await vi.waitFor(() => expect(first.entry.controller.loaded).toBe(true));
    const reused = ensureMemoController(first.entry, '2026-12-28', (day: string) => createMemoController(api, day, changed));
    expect(reused.recreated).toBe(false);
    expect(reused.entry.controller).toBe(first.entry.controller);

    list.mockClear();
    const nextDay = ensureMemoController(reused.entry, '2026-12-29', (day: string) => createMemoController(api, day, changed));
    expect(nextDay.recreated).toBe(true);
    expect(nextDay.entry.controller).not.toBe(first.entry.controller);
    await vi.waitFor(() => expect(nextDay.entry.controller.loaded).toBe(true));
    expect(list).toHaveBeenCalledWith({ date: '2026-12-29' });
    expect(await first.entry.controller.reload()).toBe(false);

    list.mockClear();
    listener?.({ action:'updated', noteId:'old', noteDate:'2026-12-28', timestamp:'2026-12-28T23:59:59.000Z' });
    await Promise.resolve();
    expect(list).not.toHaveBeenCalled();
    nextDay.entry.controller.dispose();
  });
});
