import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DailyPulseDatabase, GrowthRepository } from '@main/storage';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-pulse-growth-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('GrowthRepository', () => {
  it('supports create, listByPeriod, listAll, updateStatus, delete, and disk persistence', async () => {
    const dbPath = path.join(createTempDir(), 'growth.sqlite');
    const db = await DailyPulseDatabase.open({ filePath: dbPath });

    let m1Id: string;
    let m2Id: string;
    try {
      const repo = new GrowthRepository(db);

      const m1 = await repo.create({
        periodKey: '2026-12',
        title: '完成双区引擎安全加固',
        category: 'breakthrough',
        description: '实现跨区转义和按文件异步写锁',
        evidence: 'PR #12'
      });
      m1Id = m1.id;
      expect(m1.status).toBe('pending');
      expect(m1.adoptedAt).toBeNull();
      expect(m1.evidence).toBe('PR #12');

      const m2 = await repo.create({
        periodKey: '2026-11',
        title: '搭建 SQLite WASM 持久化底座',
        category: 'delivery',
        description: '零原生模块依赖',
        status: 'accepted'
      });
      m2Id = m2.id;
      expect(m2.status).toBe('accepted');
      expect(m2.adoptedAt).toBeTruthy();

      expect(repo.listByPeriod('2026-12').map((item) => item.id)).toEqual([m1.id]);
      expect(repo.listAll().map((item) => item.id)).toEqual([m1.id, m2.id]);

      const accepted = await repo.updateStatus(m1.id, 'accepted');
      expect(accepted?.status).toBe('accepted');
      expect(accepted?.adoptedAt).toBeTruthy();

      const dismissed = await repo.updateStatus(m1.id, 'dismissed');
      expect(dismissed?.status).toBe('dismissed');
      expect(dismissed?.adoptedAt).toBeNull();

      expect(await repo.updateStatus('missing-id', 'accepted')).toBeNull();

      expect(await repo.delete(m2.id)).toBe(true);
      expect(await repo.delete(m2.id)).toBe(false);
    } finally {
      await db.close();
    }

    const reopened = await DailyPulseDatabase.open({ filePath: dbPath });
    try {
      const repo = new GrowthRepository(reopened);
      const remaining = repo.listAll();
      expect(remaining).toHaveLength(1);
      expect(remaining[0].id).toBe(m1Id);
      expect(remaining[0].status).toBe('dismissed');
      expect(remaining[0].id).not.toBe(m2Id);
    } finally {
      await reopened.close();
    }
  });
});
