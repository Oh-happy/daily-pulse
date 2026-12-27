import crypto from 'node:crypto';
import type {
  CreateQuickNoteInput,
  ListQuickNotesFilter,
  LocalDateString,
  QuickNote,
  QuickNoteCategory,
  UpdateQuickNoteInput
} from '@shared/types';
import type { DailyPulseDatabase } from '../database';

interface QuickNoteRow {
  id: string;
  note_date: string;
  content: string;
  category: string;
  tags_json: string;
  pinned: number;
  created_at: string;
  updated_at: string;
}

const VALID_CATEGORIES = new Set<QuickNoteCategory>(['memo', 'pitfall', 'idea', 'plan']);

export function formatLocalDate(date: Date = new Date()): LocalDateString {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseTags(tagsJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(tagsJson);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
    return [];
  } catch {
    return [];
  }
}

function normalizeCategory(category?: string): QuickNoteCategory {
  if (category && VALID_CATEGORIES.has(category as QuickNoteCategory)) {
    return category as QuickNoteCategory;
  }
  return 'memo';
}

function toQuickNote(row: QuickNoteRow): QuickNote {
  return {
    id: row.id,
    noteDate: row.note_date,
    content: row.content,
    category: normalizeCategory(row.category),
    tags: parseTags(row.tags_json),
    pinned: row.pinned === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export class NotesRepository {
  private readonly db: DailyPulseDatabase;

  constructor(db: DailyPulseDatabase) {
    this.db = db;
  }

  listByDate(date: LocalDateString): QuickNote[] {
    const rows = this.db.all<QuickNoteRow>(
      `SELECT id, note_date, content, category, tags_json, pinned, created_at, updated_at
       FROM quick_notes
       WHERE note_date = ?
       ORDER BY pinned DESC, created_at DESC`,
      [date]
    );
    return rows.map(toQuickNote);
  }

  listByRange(fromDate: LocalDateString, toDate: LocalDateString): QuickNote[] {
    const rows = this.db.all<QuickNoteRow>(
      `SELECT id, note_date, content, category, tags_json, pinned, created_at, updated_at
       FROM quick_notes
       WHERE note_date >= ? AND note_date <= ?
       ORDER BY note_date DESC, pinned DESC, created_at DESC`,
      [fromDate, toDate]
    );
    return rows.map(toQuickNote);
  }

  list(filter?: ListQuickNotesFilter): QuickNote[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filter?.date) {
      clauses.push('note_date = ?');
      params.push(filter.date);
    }
    if (filter?.fromDate) {
      clauses.push('note_date >= ?');
      params.push(filter.fromDate);
    }
    if (filter?.toDate) {
      clauses.push('note_date <= ?');
      params.push(filter.toDate);
    }
    if (filter?.category) {
      clauses.push('category = ?');
      params.push(filter.category);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.all<QuickNoteRow>(
      `SELECT id, note_date, content, category, tags_json, pinned, created_at, updated_at
       FROM quick_notes
       ${whereSql}
       ORDER BY note_date DESC, pinned DESC, created_at DESC`,
      params
    );
    return rows.map(toQuickNote);
  }

  getById(id: string): QuickNote | null {
    const row = this.db.get<QuickNoteRow>(
      `SELECT id, note_date, content, category, tags_json, pinned, created_at, updated_at
       FROM quick_notes
       WHERE id = ?`,
      [id]
    );
    return row ? toQuickNote(row) : null;
  }

  async create(input: CreateQuickNoteInput): Promise<QuickNote> {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const noteDate = input.noteDate ?? formatLocalDate();
    const category = normalizeCategory(input.category);
    const tags = Array.isArray(input.tags)
      ? input.tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0)
      : [];
    const pinned = input.pinned ? 1 : 0;

    this.db.run(
      `INSERT INTO quick_notes (id, note_date, content, category, tags_json, pinned, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, noteDate, input.content, category, JSON.stringify(tags), pinned, now, now]
    );
    await this.db.persist();

    return {
      id,
      noteDate,
      content: input.content,
      category,
      tags,
      pinned: pinned === 1,
      createdAt: now,
      updatedAt: now
    };
  }

  async update(id: string, patch: UpdateQuickNoteInput, expectedUpdatedAt?: string): Promise<QuickNote | null> {
    const existing = this.getById(id);
    if (!existing) {
      return null;
    }

    const updatedAt = new Date(Math.max(Date.now(), Date.parse(existing.updatedAt) + 1)).toISOString();
    const next: QuickNote = {
      id: existing.id,
      noteDate: patch.noteDate ?? existing.noteDate,
      content: patch.content ?? existing.content,
      category: patch.category !== undefined ? normalizeCategory(patch.category) : existing.category,
      tags:
        patch.tags !== undefined
          ? patch.tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0)
          : existing.tags,
      pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
      createdAt: existing.createdAt,
      updatedAt
    };

    this.db.run(
      `UPDATE quick_notes
       SET note_date = ?, content = ?, category = ?, tags_json = ?, pinned = ?, updated_at = ?
       WHERE id = ? AND updated_at = ?`,
      [
        next.noteDate,
        next.content,
        next.category,
        JSON.stringify(next.tags),
        next.pinned ? 1 : 0,
        next.updatedAt,
        id,
        expectedUpdatedAt ?? existing.updatedAt
      ]
    );
    if (!this.db.get<{ changed: number }>('SELECT changes() AS changed')?.changed) return null;
    await this.db.persist();

    return next;
  }

  async delete(id: string): Promise<boolean> {
    const existing = this.getById(id);
    if (!existing) {
      return false;
    }
    this.db.run('DELETE FROM quick_notes WHERE id = ?', [id]);
    await this.db.persist();
    return true;
  }
}
