import type { QuickNotePastePayload } from '@shared/types';

const lifetimeMs = 15_000;
const maxChars = 20_000;

/** Only OS shortcut or tray callbacks enqueue. Content is never stored on disk or broadcast. */
export class QuickNotePasteQueue {
  private pending?: { scope: string; at: number; payload: QuickNotePastePayload };
  private timer?: ReturnType<typeof setTimeout>;

  enqueue(scope: string, readText: () => string, now = Date.now()): void {
    this.clear();
    let payload: QuickNotePastePayload;
    try {
      const text = readText();
      payload = text.length > maxChars ? { kind: 'too-large' } :
        text.trim() ? { kind: 'text', text } : { kind: 'empty' };
    } catch { payload = { kind: 'unavailable' }; }
    this.pending = { scope, at: now, payload };
    this.timer = setTimeout(() => this.clear(), lifetimeMs);
    this.timer.unref();
  }

  take(scope: string, now = Date.now()): QuickNotePastePayload | null {
    const entry = this.pending;
    this.clear();
    return entry && entry.scope === scope && now >= entry.at && now - entry.at < lifetimeMs
      ? entry.payload : null;
  }

  clear(): void {
    this.pending = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

/** Pasting is a data-reading action; do not let an unmodified letter bind globally. */
export function normalizeQuickNotePasteShortcut(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return '';
  const parts = trimmed.split('+').map(part => part.trim());
  if (trimmed.length > 96 || parts.some(part => !part) || parts.length < 2 || parts.length > 5) return null;
  const key = parts.pop()!;
  const modifiers: Record<string, string> = {
    commandorcontrol: 'CommandOrControl', cmdorctrl: 'CommandOrControl',
    command: 'Command', cmd: 'Command', control: 'Control', ctrl: 'Control',
    alt: 'Alt', option: 'Alt', shift: 'Shift', super: 'Super'
  };
  const tokens = parts.map(part => modifiers[part.toLowerCase()]);
  if (tokens.some(token => !token) || new Set(tokens).size !== tokens.length || !tokens.some(token => token !== 'Shift')) return null;
  if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|Tab|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backtick|Comma|Period|Slash)$/i.test(key)) return null;
  const canonical = ['CommandOrControl', 'Command', 'Control', 'Super', 'Alt', 'Shift'].filter(token => tokens.includes(token));
  return [...canonical, /^(?:[a-z]|\d|f\d+)$/i.test(key) ? key.toUpperCase() : key].join('+');
}

/** CommandOrControl and platform-specific equivalents are the same physical chord. */
export function sameQuickNoteShortcut(a: string, b: string, platform: NodeJS.Platform): boolean {
  const physical = (value: string) => normalizeQuickNotePasteShortcut(value)?.toLowerCase()
    .replace('commandorcontrol', platform === 'darwin' ? 'command' : 'control')
    .split('+').sort().join('+');
  const left = physical(a);
  return !!left && left === physical(b);
}
