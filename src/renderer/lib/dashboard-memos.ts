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
