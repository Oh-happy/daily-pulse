import { globalShortcut } from 'electron';
import { formatSafeError, type ShortcutRegistrationResult } from '@shared/types';

export class GlobalShortcutManager {
  private currentShortcut: string | null = null;
  private currentCallback: (() => void) | null = null;
  private lastResult: ShortcutRegistrationResult | null = null;

  registerQuickNoteShortcut(
    shortcut: string,
    onTrigger: () => void
  ): ShortcutRegistrationResult {
    const normalized = typeof shortcut === 'string' ? shortcut.trim() : '';

    if (!normalized) {
      const result: ShortcutRegistrationResult = {
        shortcut: '',
        registered: false,
        error: '快捷键不能为空。'
      };
      if (!this.currentShortcut) {
        this.lastResult = result;
      }
      return result;
    }

    const previousShortcut = this.currentShortcut;
    const previousCallback = this.currentCallback;

    this.unregisterCurrent();

    const wrappedCallback = () => {
      try {
        onTrigger();
      } catch (error) {
        console.error(
          '[GlobalShortcutManager] Shortcut callback failed:',
          formatSafeError(error)
        );
      }
    };

    try {
      const registered = globalShortcut.register(normalized, wrappedCallback);

      if (!registered) {
        const restored = this.restorePrevious(previousShortcut, previousCallback);
        const result: ShortcutRegistrationResult = {
          shortcut: normalized,
          registered: false,
          error: restored
            ? `快捷键 "${normalized}" 注册失败，可能与其他软件冲突，已恢复原快捷键 "${previousShortcut}"。`
            : `快捷键 "${normalized}" 注册失败，可能与其他软件冲突。`
        };
        if (!restored) {
          this.lastResult = result;
        }
        return result;
      }

      this.currentShortcut = normalized;
      this.currentCallback = onTrigger;
      const result: ShortcutRegistrationResult = {
        shortcut: normalized,
        registered: true
      };
      this.lastResult = result;
      return result;
    } catch (error) {
      const restored = this.restorePrevious(previousShortcut, previousCallback);
      const safeMessage = formatSafeError(error);
      const result: ShortcutRegistrationResult = {
        shortcut: normalized,
        registered: false,
        error: restored
          ? `${safeMessage}，已恢复原快捷键 "${previousShortcut}"。`
          : safeMessage
      };
      if (!restored) {
        this.lastResult = result;
      }
      return result;
    }
  }

  getCurrentShortcut(): string | null {
    return this.currentShortcut;
  }

  getStatus(): ShortcutRegistrationResult {
    if (this.currentShortcut) {
      return {
        shortcut: this.currentShortcut,
        registered: true
      };
    }
    if (this.lastResult) {
      return { ...this.lastResult };
    }
    return {
      shortcut: '',
      registered: false
    };
  }

  unregisterCurrent(): void {
    if (!this.currentShortcut) {
      this.currentCallback = null;
      return;
    }
    const previous = this.currentShortcut;
    this.currentShortcut = null;
    this.currentCallback = null;
    try {
      globalShortcut.unregister(previous);
    } catch {
      // Ignore shutdown or invalid-accelerator errors during cleanup.
    }
  }

  clearRegistration(): ShortcutRegistrationResult {
    this.unregisterCurrent();
    this.lastResult = null;
    return this.getStatus();
  }

  unregisterAll(): void {
    this.currentShortcut = null;
    this.currentCallback = null;
    this.lastResult = null;
    try {
      globalShortcut.unregisterAll();
    } catch {
      // Ignore errors when app is shutting down.
    }
  }

  private restorePrevious(
    previousShortcut: string | null,
    previousCallback: (() => void) | null
  ): boolean {
    if (!previousShortcut || !previousCallback) {
      return false;
    }
    try {
      const restored = globalShortcut.register(previousShortcut, () => {
        try {
          previousCallback();
        } catch (error) {
          console.error(
            '[GlobalShortcutManager] Shortcut callback failed:',
            formatSafeError(error)
          );
        }
      });
      if (restored) {
        this.currentShortcut = previousShortcut;
        this.currentCallback = previousCallback;
        this.lastResult = {
          shortcut: previousShortcut,
          registered: true
        };
        return true;
      }
    } catch {
      // Ignore rollback failure and let caller report the original failure.
    }
    return false;
  }
}
