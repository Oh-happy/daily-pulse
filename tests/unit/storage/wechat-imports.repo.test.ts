import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DailyPulseDatabase,
  loadSqlJs,
  MIGRATIONS,
  WeChatImportsRepository
} from '@main/storage';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-wechat-repo-'));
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

describe('Schema v2 migration & WeChatImportsRepository', () => {
  it('upgrades an existing v1 disk database smoothly to v2 without losing v1 rows and stays idempotent', async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, 'legacy-v1.sqlite');

    // Create a pure Schema v1 database on disk containing existing user data.
    const SQL = await loadSqlJs();
    const rawDb = new SQL.Database();
    const v1 = MIGRATIONS.find((m) => m.version === 1)!;
    for (const stmt of v1.statements) {
      rawDb.run(stmt);
    }
    rawDb.run('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)', [
      1,
      v1.name,
      '2026-01-01T00:00:00.000Z'
    ]);
    rawDb.run(
      'INSERT INTO quick_notes (id, note_date, content, category, tags_json, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [
        'legacy-note-1',
        '2026-12-26',
        '老版本随手记完整保留',
        'memo',
        '["v1"]',
        0,
        '2026-12-26T08:00:00.000Z',
        '2026-12-26T08:00:00.000Z'
      ]
    );
    fs.writeFileSync(dbPath, Buffer.from(rawDb.export()));
    rawDb.close();

    // Open with DailyPulseDatabase -> should auto-migrate to v2.
    const db = await DailyPulseDatabase.open({ filePath: dbPath });
    try {
      const migrations = db.all<{ version: number; name: string }>(
        'SELECT version, name FROM schema_migrations ORDER BY version ASC'
      );
      expect(migrations).toEqual([
        { version: 1, name: 'v1_initial_schema' },
        { version: 2, name: 'v2_wechat_imports' },
        { version: 3, name: 'v3_feishu_doc_mappings' },
        { version: 4, name: 'v4_mobile_devices' }
      ]);

      const note = db.get<{ content: string }>('SELECT content FROM quick_notes WHERE id = ?', [
        'legacy-note-1'
      ]);
      expect(note?.content).toBe('老版本随手记完整保留');

      const repo = new WeChatImportsRepository(db);
      const created = await repo.create({
        importDate: '2026-12-27',
        sourceType: 'paste',
        chatName: '研发群',
        messageCount: 1,
        participants: ['张三'],
        messages: [
          {
            chatName: '研发群',
            sender: '张三',
            localDate: '2026-12-27',
            localTime: '09:30:00',
            content: '今天上午完成方案评审',
            msgType: 'text'
          }
        ],
        summaryPreview: '张三: 今天上午完成方案评审',
        contentSha256: 'sha-test-1'
      });
      expect(created.id).toBeTruthy();
      expect(repo.findByDateAndHash('2026-12-27', 'sha-test-1')?.chatName).toBe('研发群');
    } finally {
      await db.close();
    }

    // Reopen again to confirm v2 migration is idempotent and data persisted.
    const reopened = await DailyPulseDatabase.open({ filePath: dbPath });
    try {
      const migrations = reopened.all<{ version: number }>('SELECT version FROM schema_migrations');
      expect(migrations).toHaveLength(4);
      const repo = new WeChatImportsRepository(reopened);
      const list = repo.listByDate('2026-12-27');
      expect(list).toHaveLength(1);
      expect(list[0].messages[0].content).toBe('今天上午完成方案评审');
    } finally {
      await reopened.close();
    }
  });

  it('supports create, findByDateAndHash, list filters, getById, and delete cleanly without touching quick_notes', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const repo = new WeChatImportsRepository(db);
      const r1 = await repo.create({
        importDate: '2026-12-25',
        sourceType: 'paste',
        chatName: '项目A',
        messageCount: 1,
        participants: ['甲'],
        messages: [{ chatName: '项目A', sender: '甲', localDate: '2026-12-25', content: 'm1', msgType: 'text' }],
        summaryPreview: '甲: m1',
        contentSha256: 'hash-a'
      });
      const r2 = await repo.create({
        importDate: '2026-12-27',
        sourceType: 'file_drop',
        sourceName: 'export.json',
        chatName: '项目B',
        messageCount: 2,
        participants: ['乙', '丙'],
        messages: [
          { chatName: '项目B', sender: '乙', localDate: '2026-12-27', content: 'm2', msgType: 'text' },
          { chatName: '项目B', sender: '丙', localDate: '2026-12-27', content: 'm3', msgType: 'text' }
        ],
        summaryPreview: '乙: m2 / 丙: m3',
        contentSha256: 'hash-b'
      });

      expect(repo.getById(r1.id)?.chatName).toBe('项目A');
      expect(repo.findByDateAndHash('2026-12-25', 'hash-a')?.id).toBe(r1.id);
      expect(repo.findByDateAndHash('2026-12-26', 'hash-a')).toBeNull();
      expect(repo.list({ fromDate: '2026-12-26', toDate: '2026-12-28' }).map((r) => r.id)).toEqual([r2.id]);
      expect(repo.list({ limit: 1 })).toHaveLength(1);

      expect(db.all('SELECT id FROM quick_notes')).toEqual([]);
      expect(await repo.delete(r1.id)).toBe(true);
      expect(await repo.delete(r1.id)).toBe(false);
      expect(repo.getById(r1.id)).toBeNull();
    } finally {
      await db.close();
    }
  });
});
