import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMaterialPermissionResolver, MATERIAL_POLICY_SOURCES, materialPolicyDefaults,
  resolveMaterialPermission, type MaterialPolicyChange, type MaterialPolicySnapshot
} from '@shared/material-policy';
import { DailyPulseDatabase, loadSqlJs, MIGRATIONS } from '@main/storage';
import { MaterialPolicyRepository } from '@main/storage/repositories/material-policy.repo';

const tempPaths: string[] = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-material-policy-'));
  tempPaths.push(dir);
  return dir;
};
afterEach(() => { for (const dir of tempPaths.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const ROOT = 'desk-a';
const SECOND = 'desk-b';
const now = () => new Date('2026-12-29T00:00:00Z');
const git = { source: 'git', audience: 'work', sourceId: 'git:example-commit' } as const;
const save = (repo: MaterialPolicyRepository, expectedRevision: number, change: MaterialPolicyChange, workspaceId = ROOT) =>
  repo.update(workspaceId, { workspaceId, expectedRevision, ...change });

describe('material policy resolution', () => {
  it('uses the expected core and provider defaults, without granting private or unauthorized originals', () => {
    const policy = materialPolicyDefaults(ROOT);
    expect(Object.keys(policy.sources)).toEqual([...MATERIAL_POLICY_SOURCES]);
    expect(Object.keys(policy.sources)).toHaveLength(27);
    expect(policy.sources.git).toEqual({ personal: 'auto_select', work: 'confirm_each_time' });
    expect(policy.sources.outcome).toEqual({ personal: 'auto_select', work: 'auto_select' });
    expect(policy.sources.ai_codex).toEqual({ personal: 'confirm_each_time', work: 'confirm_each_time' });
    expect(policy.sources.ai_other).toEqual({ personal: 'confirm_each_time', work: 'confirm_each_time' });
    expect(policy.sources.reflection).toEqual({ personal: 'confirm_each_time', work: 'deny' });
    expect(resolveMaterialPermission(policy, { ...git, originalAllowed: false })).toBe('deny');
    expect(resolveMaterialPermission(policy, { ...git, sensitive: true })).toBe('deny');
    expect(resolveMaterialPermission(undefined, git)).toBe('deny');
    expect(resolveMaterialPermission(policy, { ...git, sourceId: 'git:bad\n' })).toBe('deny');
    expect(resolveMaterialPermission(policy, { ...git, source: '__proto__' as 'git' })).toBe('deny');
  });

  it('resolves independent AI provider, project and session settings without weakening project deny', () => {
    const projectSourceId = 'project:' + 'a'.repeat(64);
    const sourceId = 'session:' + 'b'.repeat(64);
    const ai = { source: 'ai_codex', audience: 'work', sourceId, projectSourceId } as const;
    const policy = materialPolicyDefaults(ROOT);
    policy.overrides = [{ source: ai.source, audience: ai.audience, sourceId: projectSourceId, permission: 'auto_select' }];
    expect(resolveMaterialPermission(policy, ai)).toBe('auto_select');
    expect(resolveMaterialPermission(policy, { ...ai, source: 'ai_claude' })).toBe('confirm_each_time');
    expect(resolveMaterialPermission(policy, { ...ai, audience: 'personal' })).toBe('confirm_each_time');
    policy.overrides.push({ source: ai.source, audience: ai.audience, sourceId, permission: 'confirm_each_time' });
    expect(resolveMaterialPermission(policy, ai)).toBe('confirm_each_time');
    policy.overrides[0].permission = 'deny';
    policy.overrides[1].permission = 'auto_select';
    expect(createMaterialPermissionResolver(policy)(ai)).toBe('deny');
    expect(resolveMaterialPermission(policy, { ...ai, projectSourceId: 'unhashed-private-project' })).toBe('deny');
    expect(resolveMaterialPermission(policy, { ...ai, sourceId: 'unhashed-private-conversation' })).toBe('deny');
    policy.overrides[0].permission = 'auto_select';
    policy.overrides[1].permission = 'deny';
    expect(resolveMaterialPermission(policy, ai)).toBe('deny');
    expect(resolveMaterialPermission(policy, { source: ai.source, audience: ai.audience, sourceId: projectSourceId })).toBe('auto_select');
    policy.overrides[1].permission = 'auto_select';
    policy.sources.ai_codex.work = 'deny';
    expect(resolveMaterialPermission(policy, ai)).toBe('deny');
  });

  it('resolves per-item overrides efficiently without overriding source/visibility or hard locks', () => {
    const policy: MaterialPolicySnapshot = {
      ...materialPolicyDefaults(ROOT),
      overrides: [ { ...git, permission: 'auto_select' },
        { source: 'private_chat', audience: 'personal', sourceId: 'chat', permission: 'auto_select' },
        { source: 'credential', audience: 'work', sourceId: 'credential', permission: 'auto_select' } ]
    };
    const before = createMaterialPermissionResolver(policy);
    expect(before(git)).toBe('auto_select');
    expect(before({ ...git, sourceId: 'not-overridden' })).toBe('confirm_each_time');
    expect(before({ ...git, originalAllowed: false })).toBe('deny');
    expect(before({ source: 'private_chat', audience: 'personal', sourceId: 'chat' })).toBe('deny');
    policy.sources.credential.work = 'auto_select';
    expect(before({ source: 'credential', audience: 'work', sourceId: 'credential' })).toBe('deny');
    policy.sources.git.work = 'deny';
    expect(before(git)).toBe('deny');
  });
});

describe.each(['wasm','native'] as const)('material policy storage (%s)', (engine) => {
  it('persists all three choices independently for both audiences without changing the conservative defaults', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:', engine });
    const repo = new MaterialPolicyRepository(db);
    const configurable = MATERIAL_POLICY_SOURCES.filter(source => source !== 'credential');
    try {
      expect(repo.get(ROOT).sources.reflection.work).toBe('deny');
      for (const [index, permission] of (['auto_select', 'confirm_each_time', 'deny'] as const).entries()) {
        const personal = await repo.update(ROOT, { workspaceId: ROOT, expectedRevision: index * 2,
          changes: configurable.map(source => ({ source, audience: 'personal', permission })) });
        expect(personal.sources.reflection.work).toBe(index === 0 ? 'deny' : index === 1 ? 'auto_select' : 'confirm_each_time');
        const work = await repo.update(ROOT, { workspaceId: ROOT, expectedRevision: index * 2 + 1,
          changes: configurable.map(source => ({ source, audience: 'work', permission })) });
        for (const source of configurable) {
          expect(work.sources[source]).toEqual({ personal: permission, work: permission });
        }
        expect(work.sources.credential).toEqual({ personal: 'deny', work: 'deny' });
      }
    } finally { await db.close(); }
  });

  it('supports atomic source+item changes, workspace isolation and compare-and-swap', async () => {
    const filePath = path.join(tmp(), 'data.sqlite');
    const db = await DailyPulseDatabase.open({ filePath, engine });
    const repo = new MaterialPolicyRepository(db, now);
    try {
      expect(repo.get(ROOT)).toEqual(materialPolicyDefaults(ROOT));
      const at1 = await repo.update(ROOT, { workspaceId: ROOT, expectedRevision: 0,
        changes: [
          { source: 'git', audience: 'work', permission: 'deny' },
          { ...git, permission: 'auto_select' },
          { source: 'meeting', audience: 'personal', permission: 'confirm_each_time' }
        ] });
      expect(at1.revision).toBe(1);
      expect(at1.overrides).toEqual([{ ...git, permission: 'auto_select' }]);
      expect(resolveMaterialPermission(at1, git)).toBe('deny');
      expect(repo.get(SECOND)).toEqual(materialPolicyDefaults(SECOND));
      await expect(repo.update(SECOND, {
        workspaceId: ROOT, expectedRevision: 1, ...git, permission: 'deny'
      })).rejects.toThrow('工作区已切换');
      const results = await Promise.allSettled([
        save(repo, 1, { source: 'git', audience: 'work', permission: null }),
        save(repo, 1, { ...git, permission: 'deny' })
      ]);
      expect(results.map(result => result.status)).toEqual(['fulfilled','rejected']);
      expect(resolveMaterialPermission(repo.get(ROOT), git)).toBe('auto_select');
      expect(repo.get(ROOT).sources.meeting.personal).toBe('confirm_each_time');
      await expect(save(repo, 2, { ...git, permission: null })).resolves.toMatchObject({ revision: 3, overrides: [] });
      expect(resolveMaterialPermission(repo.get(ROOT), git)).toBe('confirm_each_time');
      const cleaned = await repo.reset(ROOT, { workspaceId: ROOT, expectedRevision: 3 });
      expect(cleaned).toEqual({ ...materialPolicyDefaults(ROOT), revision: 4 });
      await expect(save(repo, 0, { ...git, permission: 'auto_select' })).rejects.toThrow('已更新');
    } finally { await db.close(); }
    const reopened = await DailyPulseDatabase.open({ filePath, engine });
    try { expect(new MaterialPolicyRepository(reopened).get(ROOT)).toEqual({ ...materialPolicyDefaults(ROOT), revision: 4 }); }
    finally { await reopened.close(); }
  });

  it('stores isolated provider/project/session overrides and rejects raw identifiers', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:', engine });
    const repo = new MaterialPolicyRepository(db);
    const projectSourceId = 'project:' + 'c'.repeat(64);
    const sourceId = 'session:' + 'd'.repeat(64);
    const ai = { source: 'ai_claude', audience: 'personal', sourceId, projectSourceId } as const;
    try {
      await expect(save(repo, 0, { source: ai.source, audience: ai.audience, sourceId: 'unhashed-session', permission: 'auto_select' }))
        .rejects.toThrow('无效');
      await save(repo, 0, { source: ai.source, audience: ai.audience, sourceId: projectSourceId, permission: 'deny' });
      const saved = await save(repo, 1, { source: ai.source, audience: ai.audience, sourceId, permission: 'auto_select' });
      expect(resolveMaterialPermission(saved, ai)).toBe('deny');
      expect(resolveMaterialPermission(saved, { ...ai, source: 'ai_codex' })).toBe('confirm_each_time');
      expect(resolveMaterialPermission(repo.get(SECOND), ai)).toBe('confirm_each_time');
      const restored = await save(repo, 2, { source: ai.source, audience: ai.audience, sourceId: projectSourceId, permission: null });
      expect(resolveMaterialPermission(restored, ai)).toBe('auto_select');
    } finally { await db.close(); }
  });

  it('rejects malformed, invalid or locked mutations before changing anything', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:', engine });
    const repo = new MaterialPolicyRepository(db);
    const valid = { workspaceId: ROOT, expectedRevision: 0, ...git, permission: 'auto_select' };
    try {
      const invalid = [
        { ...valid, source: '__proto__' }, { ...valid, audience: 'both' },
        { ...valid, permission: 'permit' }, { ...valid, sourceId: '私人原文内容' }, { ...valid, sourceId: 'id\n' },
        { ...valid, expectedRevision: -1 }, { ...valid, expectedRevision: Number.NaN },
        { ...valid, workspaceId: SECOND }, { ...valid, note: '额外字段' },
        { ...valid, source: 'credential', audience: 'personal' },
        { workspaceId: ROOT, expectedRevision: 0, changes: [
          { ...git, permission: 'deny' }, { ...git, permission: 'auto_select' }
        ] },
        { workspaceId: ROOT, expectedRevision: 0, changes: [
          { ...git, permission: 'deny' }, { source: 'credential', audience: 'work', permission: 'auto_select' }
        ] },
        { workspaceId: ROOT, expectedRevision: 0, changes: Array(1) }
      ];
      for (const input of invalid) await expect(repo.update(ROOT, input)).rejects.toThrow();
      expect(repo.get(ROOT)).toEqual(materialPolicyDefaults(ROOT));
      expect(db.all('SELECT * FROM material_policy_revisions')).toEqual([]);
    } finally { await db.close(); }
  });

  it('rolls back all pending migrations on incompatible v8 collision', async () => {
    const dir = tmp(), filePath = path.join(dir, 'legacy.sqlite');
    const SQL = await loadSqlJs();
    const old = new SQL.Database();
    for (const migration of MIGRATIONS.filter(m => m.version <= 6)) {
      for (const statement of migration.statements) old.run(statement);
      old.run('INSERT INTO schema_migrations VALUES(?,?,?)', [migration.version, migration.name, 'old']);
    }
    old.run('CREATE TABLE material_source_policies (unexpected TEXT)');
    old.run("INSERT INTO material_source_policies VALUES ('preserve this data')");
    const bytes = Buffer.from(old.export());
    old.close();
    fs.writeFileSync(filePath, bytes);
    await expect(DailyPulseDatabase.open({ filePath, engine })).rejects.toThrow(/already exists/i);
    const current = new SQL.Database(fs.readFileSync(filePath));
    try {
      expect(current.exec('SELECT max(version) FROM schema_migrations')[0].values).toEqual([[6]]);
      expect(current.exec('SELECT unexpected FROM material_source_policies')[0].values).toEqual([['preserve this data']]);
      expect(current.exec('PRAGMA table_info(wechat_imports)')[0].values.map(row => row[1])).not.toContain('platform');
      expect(current.exec("SELECT name FROM sqlite_master WHERE name='material_policy_revisions'")).toEqual([]);
      expect(current.exec('PRAGMA quick_check')[0].values).toEqual([['ok']]);
      expect(fs.readdirSync(path.join(dir, '.migration-backups'))).toHaveLength(1);
    } finally { current.close(); }
  });

  it('keeps exact v7 source data in a verified migration backup and never rewrites it during reopen', async () => {
    const dir = tmp(), filePath = path.join(dir, 'legacy.sqlite');
    const SQL = await loadSqlJs();
    const old = new SQL.Database();
    for (const migration of MIGRATIONS.filter(m => m.version <= 7)) {
      for (const statement of migration.statements) old.run(statement);
      old.run('INSERT INTO schema_migrations VALUES(?,?,?)', [migration.version, migration.name, 'old']);
    }
    old.run("INSERT INTO app_settings VALUES('old','true','t')");
    old.run(`INSERT INTO wechat_imports(id,import_date,source_type,content_sha256,created_at,updated_at,platform)
      VALUES ('old-import','2026-12-29','paste','fake','old','old','slack')`);
    const oldBytes = Buffer.from(old.export());
    old.close();
    fs.writeFileSync(filePath, oldBytes);
    const upgraded = await DailyPulseDatabase.open({ filePath, engine });
    try {
      expect(upgraded.get('SELECT max(version) v FROM schema_migrations')).toEqual({ v: 9 });
      expect(upgraded.all<{name:string}>('PRAGMA table_info(ai_work_summary_cache)').map(row => row.name))
        .toEqual(['workspace_id','summary_key','source_digest','payload_json','updated_at']);
      expect(upgraded.get('SELECT platform FROM wechat_imports WHERE id=?', ['old-import'])).toEqual({ platform: 'slack' });
      expect(new MaterialPolicyRepository(upgraded).get(ROOT)).toEqual(materialPolicyDefaults(ROOT));
      const folder = path.join(dir, '.migration-backups');
      const names = fs.readdirSync(folder);
      expect(names).toHaveLength(1);
      expect(names[0]).toContain('before-schema-v9');
      const beforeBytes = fs.readFileSync(path.join(folder, names[0]));
      if (engine === 'wasm') expect(beforeBytes).toEqual(oldBytes);
      const before = new SQL.Database(beforeBytes);
      try {
        expect(before.exec('PRAGMA quick_check')[0].values).toEqual([['ok']]);
        expect(before.exec('SELECT max(version) FROM schema_migrations')[0].values).toEqual([[7]]);
        expect(before.exec('SELECT platform FROM wechat_imports')[0].values).toEqual([['slack']]);
        expect(before.exec("SELECT name FROM sqlite_master WHERE name='material_source_policies'")).toEqual([]);
      } finally { before.close(); }
    } finally { await upgraded.close(); }
    const second = await DailyPulseDatabase.open({ filePath, engine });
    try {
      expect(fs.readdirSync(path.join(dir, '.migration-backups'))).toHaveLength(1);
    } finally { await second.close(); }
  });
});
