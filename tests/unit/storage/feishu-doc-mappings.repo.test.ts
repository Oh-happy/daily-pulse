import { it, expect } from 'vitest';
import { DailyPulseDatabase, FeishuDocMappingsRepository, runMigrations } from '@main/storage';
it('upgrades v1 through v3 and preserves WeChat rows on v2 upgrade and rerun', async () => {
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  try {
    db.execRaw(
      'DROP TABLE feishu_doc_mappings; DROP TABLE wechat_imports; DROP TABLE material_permission_overrides; DROP TABLE material_source_policies; DROP TABLE material_policy_revisions; DROP TABLE ai_work_summary_cache; DELETE FROM schema_migrations WHERE version>1;'
    );
    expect(runMigrations(db)).toBe(true);
    db.run(
      "INSERT INTO wechat_imports (id,import_date,source_type,content_sha256,created_at,updated_at) VALUES ('keep','2026-12-01','paste','x','a','b')"
    );
    db.execRaw('DROP TABLE feishu_doc_mappings; DELETE FROM schema_migrations WHERE version=3;');
    expect(runMigrations(db)).toBe(true);
    expect(runMigrations(db)).toBe(false);
    expect(db.get('SELECT id FROM wechat_imports')).toEqual({ id: 'keep' });
    expect(db.all('SELECT version FROM schema_migrations ORDER BY version')).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 4 },
      { version: 5 },
      { version: 6 },
      { version: 7 },
      { version: 8 },
      { version: 9 }
    ]);
  } finally {
    await db.close();
  }
});
it('updates the same period and lists only the requested month in order', async () => {
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  try {
    const repo = new FeishuDocMappingsRepository(db);
    const input = {
      periodType: 'daily',
      periodKey: '2026-12-04',
      documentId: 'doc',
      documentUrl: 'https://feishu.cn/docx/doc',
      title: '日报',
      containerType: 'folder',
      containerToken: 'folder',
      wikiNodeToken: null,
      lastRevisionId: 1,
      lastAiSha256: null,
      lastUserSha256: null
    } as const;
    const first = await repo.upsert(input);
    expect(await repo.upsert({ ...input, documentId: 'updated', lastRevisionId: 2 })).toMatchObject(
      { id: first.id, documentId: 'updated', lastRevisionId: 2 }
    );
    for (const periodKey of ['2026-11-30', '2026-12-01'])
      await repo.upsert({ ...input, periodKey });
    expect(repo.listDailyByMonth('2026-12').map((x) => x.periodKey)).toEqual([
      '2026-12-01',
      '2026-12-04'
    ]);
    expect(repo.listByType('daily')).toHaveLength(3);
    expect(await repo.deleteByPeriod('daily', input.periodKey)).toBe(true);
    expect(repo.getByPeriod('daily', input.periodKey)).toBeNull();
  } finally {
    await db.close();
  }
});
