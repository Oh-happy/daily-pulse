import { describe, expect, it, vi } from 'vitest';
import { normalizeQuickNotePasteShortcut, QuickNotePasteQueue, sameQuickNoteShortcut } from '@main/system/quick-note-paste';

describe('opt-in paste-and-capture shortcut', () => {
  it('compares Mac and Windows aliases without replacing the regular capture chord', () => {
    const common = 'CommandOrControl+Alt+Shift+N';
    expect(normalizeQuickNotePasteShortcut(' shift+option+cmdorctrl+n ')).toBe(common);
    expect(sameQuickNoteShortcut(common, 'Command+Shift+Alt+N', 'darwin')).toBe(true);
    expect(sameQuickNoteShortcut(common, 'Ctrl+Shift+Alt+N', 'win32')).toBe(true);
    expect(sameQuickNoteShortcut(common, 'Control+Shift+Alt+N', 'darwin')).toBe(false);
    expect(sameQuickNoteShortcut('CommandOrControl+Shift+N', common, 'darwin')).toBe(false);
  });

  it('allows opting out and rejects unsafely broad or unsupported shortcuts', () => {
    expect(normalizeQuickNotePasteShortcut('')).toBe('');
    for (const value of ['N', 'Shift+N', 'Ctrl+Ctrl+N', 'Ctrl+Alt+&', 'Ctrl++N', 'A'.repeat(110)]) {
      expect(normalizeQuickNotePasteShortcut(value)).toBeNull();
    }
  });

  it('reads exactly once on the explicit action and delivers once to the same workspace', () => {
    const queue = new QuickNotePasteQueue();
    const read = vi.fn(() => '  示例记录\n');
    expect(queue.take('desk-a', 100)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    queue.enqueue('desk-a', read, 200);
    expect(queue.take('desk-a', 300)).toEqual({ kind: 'text', text: '  示例记录\n' });
    expect(queue.take('desk-a', 400)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('expires or drops snapshots rather than moving clipboard text to another workspace', () => {
    const queue = new QuickNotePasteQueue();
    queue.enqueue('desk-a', () => 'private', 100);
    expect(queue.take('desk-b', 110)).toBeNull();
    expect(queue.take('desk-a', 120)).toBeNull();
    queue.enqueue('desk-a', () => 'private', 200);
    expect(queue.take('desk-a', 15200)).toBeNull();
  });

  it('does not silently truncate oversized clipboard text', () => {
    const queue = new QuickNotePasteQueue();
    queue.enqueue('desk-a', () => '字'.repeat(20001), 100);
    expect(queue.take('desk-a', 110)).toEqual({ kind: 'too-large' });
    queue.enqueue('desk-a', () => '', 200);
    expect(queue.take('desk-a', 210)).toEqual({ kind: 'empty' });
    queue.enqueue('desk-a', () => { throw new Error('private clipboard error'); }, 300);
    expect(queue.take('desk-a', 310)).toEqual({ kind: 'unavailable' });
  });
});
