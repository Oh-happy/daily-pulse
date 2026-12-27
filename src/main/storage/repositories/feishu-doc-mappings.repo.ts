import { randomUUID } from 'node:crypto';
import type { FeishuDocMapping as Mapping } from '@shared/types';
import type { DailyPulseDatabase } from '../database';
type Kind = Mapping['periodType'];
export type UpsertFeishuDocMappingInput = Omit<
  Mapping,
  'id' | 'createdAt' | 'updatedAt' | 'lastSyncedAt'
> & { lastSyncedAt?: string };
const select = `SELECT id AS id,
period_type AS periodType,
period_key AS periodKey,
document_id AS documentId,
document_url AS documentUrl,
title AS title,
container_type AS containerType,
container_token AS containerToken,
wiki_node_token AS wikiNodeToken,
last_revision_id AS lastRevisionId,
last_ai_sha256 AS lastAiSha256,
last_user_sha256 AS lastUserSha256,
last_synced_at AS lastSyncedAt,
created_at AS createdAt,
updated_at AS updatedAt FROM feishu_doc_mappings`;
// Schema v3 has a single container_token field. Store wiki space + parent
// together. A legacy bare space ID cannot establish which parent was used.
function decode(row: Mapping): Mapping {
  if (row.containerType !== 'wiki' || !row.containerToken.startsWith('[')) return row;
  try {
    const tuple = JSON.parse(row.containerToken);
    if (Array.isArray(tuple) && tuple.length === 2 && tuple.every(v => typeof v === 'string')) {
      return {...row, containerToken: tuple[0], wikiParentNodeToken: tuple[1]};
    }
  } catch { /* Unverified legacy mapping. */ }
  return row;
}
export class FeishuDocMappingsRepository {
  constructor(private db: DailyPulseDatabase) {}
  getByPeriod(kind: Kind, key: string) {
    const row = this.db.get<Mapping>(select + ' WHERE period_type=? AND period_key=?', [kind, key]);
    return row ? decode(row) : null;
  }
  listByType(kind: Kind, limit = 500) {
    return this.db.all<Mapping>(select + ' WHERE period_type=? ORDER BY period_key DESC LIMIT ?', [
      kind,
      limit
    ]).map(decode);
  }
  listDailyByMonth(month: string) {
    return this.db.all<Mapping>(
      select + " WHERE period_type='daily' AND period_key LIKE ? ORDER BY period_key ASC",
      [month + '-%']
    ).map(decode);
  }
  async deleteByPeriod(kind: Kind, key: string) {
    if (!this.getByPeriod(kind, key)) return false;
    this.db.run('DELETE FROM feishu_doc_mappings WHERE period_type=? AND period_key=?', [
      kind,
      key
    ]);
    await this.db.persist();
    return true;
  }
  async upsert(input: UpsertFeishuDocMappingInput) {
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO feishu_doc_mappings (id,period_type,period_key,document_id,document_url,title,container_type,container_token,wiki_node_token,last_revision_id,last_ai_sha256,last_user_sha256,last_synced_at,created_at,updated_at)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(period_type,period_key) DO UPDATE SET
 document_id=excluded.document_id,
document_url=excluded.document_url,
title=excluded.title,
container_type=excluded.container_type,
container_token=excluded.container_token,
wiki_node_token=excluded.wiki_node_token,
last_revision_id=excluded.last_revision_id,
last_ai_sha256=excluded.last_ai_sha256,
last_user_sha256=excluded.last_user_sha256,
last_synced_at=excluded.last_synced_at,
updated_at=excluded.updated_at`,
      [
        randomUUID(),
        input.periodType,
        input.periodKey,
        input.documentId,
        input.documentUrl,
        input.title,
        input.containerType,
        input.containerType === 'wiki' && input.wikiParentNodeToken != null
          ? JSON.stringify([input.containerToken, input.wikiParentNodeToken])
          : input.containerToken,
        input.wikiNodeToken,
        input.lastRevisionId,
        input.lastAiSha256,
        input.lastUserSha256,
        input.lastSyncedAt ?? now,
        now,
        now
      ]
    );
    await this.db.persist();
    return this.getByPeriod(input.periodType, input.periodKey)!;
  }
}
