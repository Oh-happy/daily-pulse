import { randomUUID } from 'node:crypto';
import { sanitizeJsonValue, sanitizeSensitiveText } from '@shared/types';
import type { CollectorResult } from '@shared/types/collector';
import type { DailyPulseDatabase } from '../database';

export function clean<T>(value: T): T {
  // Also cover bare key= assignments and structured *Key fields.
  return JSON.parse(JSON.stringify(sanitizeJsonValue(value), (key, item) => {
    if (/^(?:(?:api|secret|access|private|auth|signing|client|webhook)[-_]?)?key$/i.test(key)) return '[REDACTED]';
    return typeof item === 'string'
      ? sanitizeSensitiveText(item)
          .replace(/(\b(?:token|secret|(?:(?:api|secret|access|private|auth|signing|client|webhook)[-_]?)?key|authorization|password)["']?\s*[:=]\s*)(["'])[^\r\n]*?\2/gi, '$1$2[REDACTED]$2')
          .replace(/(\b(?:(?:api|secret|access|private|auth|signing|client|webhook)[-_]?)?key["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, '$1[REDACTED]')
      : item;
  }));
}

export class CollectorRepository {
  constructor(private db: DailyPulseDatabase) {}

  async save(input: CollectorResult) {
    const result = clean(input);
    const { collectorId, targetDate, status, items, collectedAt, errorMessage } = result;
    this.db.run(
      `INSERT INTO collector_snapshots
       (id,collector_id,target_date,status,item_count,payload_json,error_message,collected_at)
       VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(collector_id,target_date) DO UPDATE SET
       status=excluded.status,item_count=excluded.item_count,payload_json=excluded.payload_json,
       error_message=excluded.error_message,collected_at=excluded.collected_at`,
      [randomUUID(), collectorId, targetDate, status, items.length, JSON.stringify(result),
        errorMessage ?? null, collectedAt]
    );
    await this.db.persist();
    return result;
  }

  getSnapshots(date: string): CollectorResult[] {
    return this.db.all<{payload_json: string}>(
      'SELECT payload_json FROM collector_snapshots WHERE target_date=? ORDER BY collector_id', [date]
    ).map(row => clean(JSON.parse(row.payload_json)));
  }
}
