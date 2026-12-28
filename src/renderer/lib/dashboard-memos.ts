import type { QuickNote, QuickNoteCategory } from '@shared/types';

export type MemoFilter = 'all' | QuickNoteCategory;

export const DASHBOARD_MEMO_FILTERS: readonly MemoFilter[] = ['all', 'memo', 'pitfall', 'idea', 'plan'];

export function dashboardMemoCounts(notes: QuickNote[]): Record<MemoFilter, number> {
  const counts: Record<MemoFilter, number> = { all: notes.length, memo: 0, pitfall: 0, idea: 0, plan: 0 };
  for (const note of notes) counts[note.category]++;
  return counts;
}

export function dashboardMemos(notes: QuickNote[], filter: MemoFilter): QuickNote[] {
  return notes
    .filter(note => filter === 'all' || note.category === filter)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
      b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export interface MemoControllerEntry<T extends { dispose: () => void }> {
  day: string;
  controller: T;
  disposed: boolean;
}

/**
 * Reuse an active controller for the same day; recreate it after React 18 StrictMode
 * simulated cleanup (disposed === true) or when `day` rolls over across midnight.
 */
export function ensureMemoController<T extends { dispose: () => void }>(
  current: MemoControllerEntry<T> | null,
  day: string,
  create: (targetDay: string) => T
): { entry: MemoControllerEntry<T>; recreated: boolean } {
  if (current && !current.disposed && current.day === day) {
    return { entry: current, recreated: false };
  }
  if (current && !current.disposed) current.controller.dispose();
  return {
    entry: { day, controller: create(day), disposed: false },
    recreated: true
  };
}
