import crypto from 'node:crypto';
import {
  sanitizeJsonValue,
  type AiProviderKind,
  type ListSummariesFilter,
  type SummaryKind,
  type SummaryRecord
} from '@shared/types';
import type { DailyPulseDatabase } from '../database';

interface SummaryRecordRow {
  id: string;
  kind: string;
  period_key: string;
  file_path: string;
  provider_used: string;
  model_used: string;
  token_usage_json: string | null;
  source_stats_json: string;
  generated_at: string;
}

export interface UpsertSummaryRecordInput {
  kind: SummaryKind;
  periodKey: string;
  filePath: string;
  providerUsed: AiProviderKind;
  modelUsed: string;
  tokenUsage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  } | null;
  sourceStats?: Record<string, unknown>;
  generatedAt?: string;
}

function parseJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function toSummaryRecord(row: SummaryRecordRow): SummaryRecord {
  let tokenUsage: SummaryRecord['tokenUsage'] = null;
  if (row.token_usage_json) {
    try {
      const parsed: unknown = JSON.parse(row.token_usage_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        tokenUsage = parsed as SummaryRecord['tokenUsage'];
      }
    } catch {
      tokenUsage = null;
    }
  }

  const sourceStats = parseJsonObject(row.source_stats_json);
  const routing = sourceStats.aiRouting as Partial<SummaryRecord> | undefined;
  return {
    fallbackUsed: routing?.fallbackUsed,
    fallbackReason: routing?.fallbackReason,
    primaryProvider: routing?.primaryProvider,
    primaryModel: routing?.primaryModel,
    primaryProfileId: routing?.primaryProfileId,
    primaryProfileName: routing?.primaryProfileName,
    profileIdUsed: routing?.profileIdUsed,
    profileNameUsed: routing?.profileNameUsed,
    id: row.id,
    kind: row.kind as SummaryKind,
    periodKey: row.period_key,
    filePath: row.file_path,
    providerUsed: row.provider_used as AiProviderKind,
    modelUsed: row.model_used,
    tokenUsage,
    sourceStats,
    generatedAt: row.generated_at
  };
}

export class SummaryRepository {
  private readonly db: DailyPulseDatabase;

  constructor(db: DailyPulseDatabase) {
    this.db = db;
  }

  async upsert(input: UpsertSummaryRecordInput): Promise<SummaryRecord> {
    const id = crypto.randomUUID();
    const generatedAt = input.generatedAt ?? new Date().toISOString();
    const safeStats = sanitizeJsonValue(input.sourceStats ?? {});
    const sourceStatsObj =
      safeStats && typeof safeStats === 'object' && !Array.isArray(safeStats)
        ? (safeStats as Record<string, unknown>)
        : {};
    const tokenUsageJson = input.tokenUsage ? JSON.stringify(input.tokenUsage) : null;
    const sourceStatsJson = JSON.stringify(sourceStatsObj);

    this.db.run(
      `INSERT INTO summary_records (
        id, kind, period_key, file_path, provider_used, model_used,
        token_usage_json, source_stats_json, generated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind, period_key) DO UPDATE SET
        file_path = excluded.file_path,
        provider_used = excluded.provider_used,
        model_used = excluded.model_used,
        token_usage_json = excluded.token_usage_json,
        source_stats_json = excluded.source_stats_json,
        generated_at = excluded.generated_at`,
      [
        id,
        input.kind,
        input.periodKey,
        input.filePath,
        input.providerUsed,
        input.modelUsed,
        tokenUsageJson,
        sourceStatsJson,
        generatedAt
      ]
    );
    await this.db.persist();

    return this.getByKey(input.kind, input.periodKey)!;
  }

  getByKey(kind: SummaryKind, periodKey: string): SummaryRecord | null {
    const row = this.db.get<SummaryRecordRow>(
      `SELECT id, kind, period_key, file_path, provider_used, model_used,
              token_usage_json, source_stats_json, generated_at
       FROM summary_records
       WHERE kind = ? AND period_key = ?`,
      [kind, periodKey]
    );
    return row ? toSummaryRecord(row) : null;
  }

  list(filter?: ListSummariesFilter): SummaryRecord[] {
    const rawLimit = filter?.limit ?? 100;
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(500, Math.floor(rawLimit)))
      : 100;

    if (filter?.kind) {
      const rows = this.db.all<SummaryRecordRow>(
        `SELECT id, kind, period_key, file_path, provider_used, model_used,
                token_usage_json, source_stats_json, generated_at
         FROM summary_records
         WHERE kind = ?
         ORDER BY period_key DESC, generated_at DESC
         LIMIT ?`,
        [filter.kind, limit]
      );
      return rows.map(toSummaryRecord);
    }

    const rows = this.db.all<SummaryRecordRow>(
      `SELECT id, kind, period_key, file_path, provider_used, model_used,
              token_usage_json, source_stats_json, generated_at
       FROM summary_records
       ORDER BY period_key DESC, generated_at DESC
       LIMIT ?`,
      [limit]
    );
    return rows.map(toSummaryRecord);
  }

  async delete(kind: SummaryKind, periodKey: string): Promise<boolean> {
    const existing = this.db.get<{ id: string }>(
      'SELECT id FROM summary_records WHERE kind = ? AND period_key = ?',
      [kind, periodKey]
    );
    if (!existing) {
      return false;
    }
    this.db.run('DELETE FROM summary_records WHERE kind = ? AND period_key = ?', [kind, periodKey]);
    await this.db.persist();
    return true;
  }
}
