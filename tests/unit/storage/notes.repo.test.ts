import { describe, expect, it } from 'vitest';
import { DailyPulseDatabase, NotesRepository } from '@main/storage';

describe('NotesRepository', () => {
  it('supports create, read, update, delete, date/range filters, and tags serialization', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const repo = new NotesRepository(db);

      const n1 = await repo.create({
        noteDate: '2026-12-26',
        content: '排查 WASM 加载路径',
        category: 'pitfall',
        tags: ['electron', 'sql.js', '  '],
        pinned: false
      });
      const n2 = await repo.create({
        noteDate: '2026-12-27',
        content: '完成双区 Markdown 引擎',
        category: 'plan',
        tags: ['markdown', 'obsidian'],
        pinned: true
      });
      const n3 = await repo.create({
        noteDate: '2026-12-27',
        content: '随手记一条灵感',
        category: 'idea',
        tags: ['growth']
      });
      await repo.create({
        noteDate: '2026-12-28',
        content: '明日计划',
        category: 'memo'
      });

      expect(n1.tags).toEqual(['electron', 'sql.js']);
      expect(n2.pinned).toBe(true);
      expect(n3.pinned).toBe(false);

      const day27 = repo.listByDate('2026-12-27');
      expect(day27.map((n) => n.id)).toEqual([n2.id, n3.id]);

      const range = repo.listByRange('2026-12-26', '2026-12-27');
      expect(range).toHaveLength(3);
      expect(range[0].id).toBe(n2.id);

      const pitfalls = repo.list({ category: 'pitfall' });
      expect(pitfalls).toHaveLength(1);
      expect(pitfalls[0].id).toBe(n1.id);

      const updated = await repo.update(n3.id, {
        content: '更新后的灵感内容',
        tags: ['growth', 'updated'],
        pinned: true
      });
      expect(updated).not.toBeNull();
      expect(updated!.content).toBe('更新后的灵感内容');
      expect(updated!.tags).toEqual(['growth', 'updated']);
      expect(updated!.pinned).toBe(true);

      expect(await repo.update('non-existent', { content: 'x' })).toBeNull();
      expect(await repo.delete(n1.id)).toBe(true);
      expect(await repo.delete(n1.id)).toBe(false);
      expect(repo.getById(n1.id)).toBeNull();
    } finally {
      await db.close();
    }
  });
});
