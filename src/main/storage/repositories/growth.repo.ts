import crypto from 'node:crypto';
import type {
  CreateGrowthMilestoneInput,
  GrowthMilestone,
  GrowthMilestoneCategory,
  GrowthMilestoneStatus,
  ListMilestonesFilter,
  LocalMonthString
} from '@shared/types';
import type { DailyPulseDatabase } from '../database';

interface GrowthMilestoneRow {
  id: string;
  period_key: string;
  title: string;
  category: string;
  description: string;
  evidence: string;
  status: string;
  adopted_at: string | null;
  created_at: string;
}

function toGrowthMilestone(row: GrowthMilestoneRow): GrowthMilestone {
  return {
    id: row.id,
    periodKey: row.period_key,
    title: row.title,
    category: row.category as GrowthMilestoneCategory,
    description: row.description,
    evidence: row.evidence,
    status: row.status as GrowthMilestoneStatus,
    adoptedAt: row.adopted_at,
    createdAt: row.created_at
  };
}

export class GrowthRepository {
  private readonly db: DailyPulseDatabase;

  constructor(db: DailyPulseDatabase) {
    this.db = db;
  }

  listByPeriod(periodKey: LocalMonthString): GrowthMilestone[] {
    const rows = this.db.all<GrowthMilestoneRow>(
      `SELECT id, period_key, title, category, description, evidence, status, adopted_at, created_at
       FROM growth_milestones
       WHERE period_key = ?
       ORDER BY created_at DESC`,
      [periodKey]
    );
    return rows.map(toGrowthMilestone);
  }

  listAll(): GrowthMilestone[] {
    const rows = this.db.all<GrowthMilestoneRow>(
      `SELECT id, period_key, title, category, description, evidence, status, adopted_at, created_at
       FROM growth_milestones
       ORDER BY period_key DESC, created_at DESC`
    );
    return rows.map(toGrowthMilestone);
  }

  getById(id: string): GrowthMilestone | null {
    const row = this.db.get<GrowthMilestoneRow>(
      `SELECT id, period_key, title, category, description, evidence, status, adopted_at, created_at
       FROM growth_milestones
       WHERE id = ?`,
      [id]
    );
    return row ? toGrowthMilestone(row) : null;
  }

  list(filter?: ListMilestonesFilter): GrowthMilestone[] {
    const conditions: string[] = [];
    const params: string[] = [];
    if (filter?.periodKey) {
      conditions.push('period_key = ?');
      params.push(filter.periodKey);
    }
    if (filter?.status) {
      conditions.push('status = ?');
      params.push(filter.status);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db.all<GrowthMilestoneRow>(
      `SELECT id, period_key, title, category, description, evidence, status, adopted_at, created_at
       FROM growth_milestones
       ${whereClause}
       ORDER BY period_key DESC, created_at DESC`,
      params
    );
    return rows.map(toGrowthMilestone);
  }

  async replacePendingForPeriod(
    periodKey: LocalMonthString,
    items: Array<Omit<CreateGrowthMilestoneInput, 'periodKey' | 'status'>>
  ): Promise<GrowthMilestone[]> {
    const inserted: GrowthMilestone[] = [];
    const nowIso = new Date().toISOString();

    this.db.transaction(() => {
      // Never delete or modify accepted/dismissed milestones.
      this.db.run(
        "DELETE FROM growth_milestones WHERE period_key = ? AND status = 'pending'",
        [periodKey]
      );

      const keptRows = this.db.all<{ title: string }>(
        "SELECT title FROM growth_milestones WHERE period_key = ? AND status IN ('accepted', 'dismissed')",
        [periodKey]
      );
      const seenTitles = new Set<string>(
        keptRows.map((row) => row.title.trim().toLowerCase())
      );

      for (const item of items) {
        const title = item.title.trim();
        if (!title) {
          continue;
        }
        const normalizedTitle = title.toLowerCase();
        if (seenTitles.has(normalizedTitle)) {
          continue;
        }
        seenTitles.add(normalizedTitle);

        const id = crypto.randomUUID();
        const evidence = (item.evidence ?? '').trim();
        const description = item.description.trim();

        this.db.run(
          `INSERT INTO growth_milestones (
            id, period_key, title, category, description, evidence, status, adopted_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?)`,
          [id, periodKey, title, item.category, description, evidence, nowIso]
        );

        inserted.push({
          id,
          periodKey,
          title,
          category: item.category,
          description,
          evidence,
          status: 'pending',
          adoptedAt: null,
          createdAt: nowIso
        });
      }
    });

    await this.db.persist();
    return inserted;
  }

  async create(input: CreateGrowthMilestoneInput): Promise<GrowthMilestone> {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const status: GrowthMilestoneStatus = input.status ?? 'pending';
    const evidence = input.evidence ?? '';
    const adoptedAt = status === 'accepted' ? createdAt : null;

    this.db.run(
      `INSERT INTO growth_milestones (id, period_key, title, category, description, evidence, status, adopted_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.periodKey,
        input.title,
        input.category,
        input.description,
        evidence,
        status,
        adoptedAt,
        createdAt
      ]
    );
    await this.db.persist();

    return {
      id,
      periodKey: input.periodKey,
      title: input.title,
      category: input.category,
      description: input.description,
      evidence,
      status,
      adoptedAt,
      createdAt
    };
  }

  async updateStatus(id: string, status: GrowthMilestoneStatus): Promise<GrowthMilestone | null> {
    const existing = this.db.get<GrowthMilestoneRow>(
      `SELECT id, period_key, title, category, description, evidence, status, adopted_at, created_at
       FROM growth_milestones
       WHERE id = ?`,
      [id]
    );
    if (!existing) {
      return null;
    }

    const adoptedAt = status === 'accepted' ? (existing.adopted_at ?? new Date().toISOString()) : null;
    this.db.run('UPDATE growth_milestones SET status = ?, adopted_at = ? WHERE id = ?', [
      status,
      adoptedAt,
      id
    ]);
    await this.db.persist();

    return toGrowthMilestone({ ...existing, status, adopted_at: adoptedAt });
  }

  async delete(id: string): Promise<boolean> {
    const existing = this.db.get<{ id: string }>('SELECT id FROM growth_milestones WHERE id = ?', [
      id
    ]);
    if (!existing) {
      return false;
    }
    this.db.run('DELETE FROM growth_milestones WHERE id = ?', [id]);
    await this.db.persist();
    return true;
  }
}
