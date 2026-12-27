import type { CollectorPlugin, CollectDateRange } from '@shared/types/collector';
import type { NotesRepository } from '../storage/repositories/notes.repo';
import { result } from './registry';

export class NotesCollector implements CollectorPlugin<{enabled: boolean}> {
  readonly id = 'quick_notes';
  readonly displayName = '随手记';
  readonly category = 'local';
  readonly description = '按本地日期读取随手记';
  constructor(private notes: NotesRepository) {}
  isEnabled(config: {enabled: boolean}) { return config.enabled; }
  async testConnection() {
    this.notes.listByDate('2000-01-01');
    return { ok: true, message: '随手记可用' };
  }
  async collect(range: CollectDateRange) {
    const notes = this.notes.listByDate(range.targetDate);
    return result(this.id, range, notes.map(n => ({
      id: n.id, source: this.id, category: n.category, tags: n.tags,
      title: n.content.slice(0,80), summary: n.content, timestamp: n.createdAt,
      metrics: { pinned: Number(n.pinned), createdAt: n.createdAt }
    })), { count: notes.length });
  }
}
