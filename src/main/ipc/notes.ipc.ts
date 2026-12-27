import { BrowserWindow } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  AppError,
  ERROR_CODES,
  type CreateQuickNoteInput,
  type ListQuickNotesFilter,
  type NotesChangedEvent,
  type QuickNote,
  type UpdateQuickNoteInput
} from '@shared/types';
import { isValidDailyPeriodKey } from '../markdown';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

function emitNotesChanged(deps: IpcDependencies, event: NotesChangedEvent): void {
  if (deps.onNotesChanged) {
    deps.onNotesChanged(event);
    return;
  }
  const targets = new Set<BrowserWindow>();
  if (typeof BrowserWindow?.getAllWindows === 'function') {
    for (const win of BrowserWindow.getAllWindows()) {
      targets.add(win);
    }
  }
  const mainWin = deps.getMainWindow();
  if (mainWin) {
    targets.add(mainWin);
  }
  for (const win of targets) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.NOTES_CHANGED, event);
    }
  }
}

export function registerNotesIpcHandlers(deps: IpcDependencies): void {
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.NOTES_LIST),
    (_event, filter?: ListQuickNotesFilter): QuickNote[] => {
      return deps.notesRepo.list(filter);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.NOTES_CREATE),
    async (_event, input: CreateQuickNoteInput): Promise<QuickNote> => {
      if (!input || typeof input.content !== 'string' || input.content.trim().length === 0) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'Note content must not be empty.');
      }
      if (input.noteDate !== undefined && !isValidDailyPeriodKey(input.noteDate)) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          `Invalid noteDate (expected valid YYYY-MM-DD calendar date): ${String(input.noteDate)}`
        );
      }
      const created = await deps.notesRepo.create(input);
      emitNotesChanged(deps, {
        action: 'created',
        noteId: created.id,
        noteDate: created.noteDate,
        timestamp: new Date().toISOString()
      });
      return created;
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.NOTES_UPDATE),
    async (_event, id: string, patch: UpdateQuickNoteInput): Promise<QuickNote> => {
      if (typeof id !== 'string' || id.trim().length === 0) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'Note id must be a non-empty string.');
      }
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'Note update patch must be an object.');
      }
      if (
        patch.content !== undefined &&
        (typeof patch.content !== 'string' || patch.content.trim().length === 0)
      ) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'Note content must not be empty.');
      }
      if (patch.noteDate !== undefined && !isValidDailyPeriodKey(patch.noteDate)) {
        throw new AppError(
          ERROR_CODES.INVALID_INPUT,
          `Invalid noteDate (expected valid YYYY-MM-DD calendar date): ${String(patch.noteDate)}`
        );
      }
      const updated = await deps.notesRepo.update(id, patch);
      if (!updated) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Quick note not found: ${id}`);
      }
      emitNotesChanged(deps, {
        action: 'updated',
        noteId: updated.id,
        noteDate: updated.noteDate,
        timestamp: new Date().toISOString()
      });
      return updated;
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.NOTES_DELETE),
    async (_event, id: string): Promise<boolean> => {
      const existing = typeof id === 'string' ? deps.notesRepo.getById(id) : null;
      const deleted = await deps.notesRepo.delete(id);
      if (deleted) {
        emitNotesChanged(deps, {
          action: 'deleted',
          noteId: id,
          noteDate: existing?.noteDate,
          timestamp: new Date().toISOString()
        });
      }
      return deleted;
    }
  );
}
