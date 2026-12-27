import type { LocalDateString } from './common';

export type QuickNoteCategory = 'memo' | 'pitfall' | 'idea' | 'plan';

export interface QuickNote {
  id: string;
  noteDate: LocalDateString;
  content: string;
  category: QuickNoteCategory;
  tags: string[];
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateQuickNoteInput {
  noteDate?: LocalDateString;
  content: string;
  category?: QuickNoteCategory;
  tags?: string[];
  pinned?: boolean;
}

export interface UpdateQuickNoteInput {
  noteDate?: LocalDateString;
  content?: string;
  category?: QuickNoteCategory;
  tags?: string[];
  pinned?: boolean;
}

export interface ListQuickNotesFilter {
  date?: LocalDateString;
  fromDate?: LocalDateString;
  toDate?: LocalDateString;
  category?: QuickNoteCategory;
}

export type NotesChangedAction = 'created' | 'updated' | 'deleted';

export interface NotesChangedEvent {
  action: NotesChangedAction;
  noteId: string;
  noteDate?: LocalDateString;
  timestamp: string;
}
