import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DailyPulseDatabase, loadSqlJs, MIGRATIONS, NotesRepository, WorkdeskRepository } from '@main/storage';
import type { WorkdeskTaskMeta } from '@shared/types';

const temporary: string[] = [];
afterEach(() => { for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

const draft = (content: string, requestId = 'cap-01') => ({ requestId, content, noteDate: '2026-12-28' });
const meta = (planId: string, sourceRecordId: string | null = null): WorkdeskTaskMeta => ({
  planId, sourceRecordId, revision: 1, state: 'done', dueTime: null, timezone: null,
  waitingFor: null, followUpAt: null, completedAt: null
});

async function memory() {
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  const start = Date.parse('2026-12-28T12:00:00.000Z');
  let now = start;
  return {
    db, repo: new WorkdeskRepository(db, () => new Date(now)),
    setDay: (offset: number) => { now = start + offset * 86_400_000; }
  };
}

describe('v5 Workdesk local storage', () => {
  it('backs up verified legacy bytes before upgrade, preserves old notes, and migrates only once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-workdesk-legacy-'));
    temporary.push(dir);
    const filePath = path.join(dir, 'legacy.sqlite');
    const SQL = await loadSqlJs(), old = new SQL.Database();
    for (const migration of MIGRATIONS.filter(migration => migration.version < 5)) {
      for (const sql of migration.statements) old.run(sql);
      old.run('INSERT INTO schema_migrations VALUES (?,?,?)', [migration.version, migration.name, '2026-12-27T00:00:00Z']);
    }
    old.run(`INSERT INTO quick_notes(id,note_date,content,created_at,updated_at)
      VALUES ('old','2026-12-28','旧随手记','2026-12-28T00:00:00Z','2026-12-28T00:00:00Z')`);
    const oldBytes = Buffer.from(old.export());
    fs.writeFileSync(filePath, oldBytes);
    old.close();
    const upgrade = await DailyPulseDatabase.open({ filePath });
    try {
      expect(upgrade.all('SELECT version FROM schema_migrations WHERE version=5')).toHaveLength(1);
      await new WorkdeskRepository(upgrade).capture('a', draft('仅本地的新原文'));
      expect(new NotesRepository(upgrade).list().map(row => row.content)).toEqual(['旧随手记']);
    } finally { await upgrade.close(); }
    const directory = path.join(dir, '.migration-backups');
    const backups = fs.readdirSync(directory);
    expect(backups).toHaveLength(1);
    expect(Buffer.compare(fs.readFileSync(path.join(directory, backups[0])), oldBytes)).toBe(0);
    const reopened = await DailyPulseDatabase.open({ filePath });
    try {
      expect(new WorkdeskRepository(reopened).listRecords('a').map(row => row.content)).toEqual(['仅本地的新原文']);
      expect(fs.readdirSync(directory)).toEqual(backups);
    } finally { await reopened.close(); }
  });

  it('atomically deduplicates repeated capture and isolates the same request ID across workspaces', async () => {
    const { db, repo } = await memory();
    try {
      const input = { ...draft(' 讨论 20%_测试\n原文内容\n'), source: '群通知' };
      const [first, retry] = await Promise.all([repo.capture('a', input), repo.capture('a', input)]);
      expect(first).toEqual(retry);
      expect(first.content).toBe(input.content);
      await expect(repo.capture('a', { ...input, content: '同请求不同正文' })).rejects.toThrow('请求不一致');
      const secondWorkspace = await repo.capture('b', input);
      expect(first.id).not.toBe(secondWorkspace.id);
      expect(repo.getRecord('b', first.id)).toBeNull();
      expect(repo.listRecords('a', { state: 'inbox', query: '20%_测试', source: '群通知' }).map(item => item.id)).toEqual([first.id]);
      expect(repo.listRecords('a', { state: 'inbox', query: '20%测试' })).toHaveLength(0);
      expect(new NotesRepository(db).listByDate('2026-12-28')).toHaveLength(0);
    } finally { await db.close(); }
  });

  it('keeps a 30-day recycle bin, restores the prior state and never deletes derived tasks', async () => {
    const { db, repo, setDay } = await memory();
    try {
      const capture = await repo.capture('a', draft('原文'));
      repo.putTaskMeta('a', meta('t-1', capture.id));
      repo.putTaskMeta('a', meta('t-2', capture.id));
      const archived = repo.setRecordState('a', capture.id, capture.revision, 'archived');
      expect(archived.linkedPlanIds.sort()).toEqual(['t-1', 't-2']);
      expect(() => repo.setRecordState('a', capture.id, capture.revision, 'trash')).toThrow('记录已更新');
      const deleted = repo.setRecordState('a', capture.id, archived.revision, 'trash');
      expect(repo.listRecords('a', { state: 'all' })).toEqual([]);
      expect(repo.listRecords('a', { state: 'trash' })).toHaveLength(1);
      setDay(29);
      const restored = repo.restoreRecord('a', capture.id, deleted.revision);
      expect(restored.state).toBe('archived');
      setDay(0);
      repo.setRecordState('a', capture.id, restored.revision, 'trash');
      setDay(30);
      expect(repo.getRecord('a', capture.id)).toBeNull();
      await repo.purgeExpired('a');
      expect(db.get('SELECT id FROM workdesk_records WHERE id=?', [capture.id])).toBeUndefined();
      expect(repo.getTaskMeta('a', 't-1')?.sourceRecordId).toBe(capture.id);
      await expect(repo.capture('a', draft('原文'))).rejects.toThrow('已清理');
    } finally { await db.close(); }
  });

  it('preserves out-of-order task intent and claims a reminder only once per scope and trigger', async () => {
    const { db, repo } = await memory();
    try {
      const op = { requestId: 'tx', kind: 'task.derive', digest: 'payload-digest', stage: 'pending' as const, planId: 't', data: { journal: true } };
      repo.putOperation('a', op);
      expect(repo.listPrivateTaskIds('a')).toEqual(['t']);
      expect(repo.listPrivateTaskIds('b')).toEqual([]);
      expect(() => repo.putOperation('a', { ...op, digest: 'another' })).toThrow('请求不一致');
      repo.putTaskMeta('a', { ...meta('t'), dueReminderPaused: true });
      repo.putOperation('a', { ...op, stage: 'complete', data: undefined, result: { planId: 't' } });
      expect(repo.listPendingOperations('a')).toEqual([]);
      expect(repo.getTaskMeta('a', 't')?.dueReminderPaused).toBe(true);
      expect(repo.getOperation('a', 'tx')?.result).toEqual({ planId: 't' });
      const trigger = '2026-12-29T08:00:00.000Z';
      expect(repo.claimTaskReminder('a','t','due',trigger,1,trigger)).toBe(true);
      expect(repo.claimTaskReminder('a','t','due',trigger,2,trigger)).toBe(false);
      expect(repo.claimTaskReminder('b','t','due',trigger,2,trigger)).toBe(true);
    } finally { await db.close(); }
  });

  it('keeps unknown historic completion dates, persists approved visibility and puts edited highlights back into review', async () => {
    const { db, repo } = await memory();
    try {
      repo.putTaskMeta('a', meta('p'));
      const input = { requestId: 'out1', planId: 'p', title: '一个成果', contribution: '修复链路', result: '从 30 分钟到 10 分钟', highlight: true };
      const first = await repo.saveOutcome('a', input);
      expect(await repo.saveOutcome('a', input)).toEqual(first);
      expect(first).toMatchObject({ occurredAt: null, visibility: 'local', reviewState: 'pending' });
      expect(repo.listOutcomes('a', { fromDate: '2026-12-28', toDate: '2026-12-28' })).toEqual([]);
      expect(repo.listOutcomes('b', { planId: 'p' })).toEqual([]);
      const accepted = await repo.reviewOutcome('a', { id: first.id, revision: 1, decision: 'accepted' });
      expect(accepted).toMatchObject({ reviewState: 'accepted', revision: 2 });
      await expect(repo.saveOutcome('a', { ...input, requestId: 'out-conflict', id: first.id, revision: 1 })).rejects.toThrow('记录已更新');
      const changed = await repo.saveOutcome('a', { ...input, requestId: 'out2', id: first.id, revision: 2, result: '经过核实，缩短至 15 分钟', visibility: 'work' });
      expect(changed).toMatchObject({ reviewState: 'pending', revision: 3, visibility: 'work', occurredAt: null });
      // Remove task metadata to simulate an expired or previously removed task record.
      db.run('DELETE FROM workdesk_task_meta WHERE workspace_id = ? AND plan_id = ?', ['a', 'p']);
      expect(repo.listPrivateTaskIds('a')).toEqual(['p']);
      expect(repo.listPrivateTaskIds('b')).toEqual([]);
    } finally { await db.close(); }
  });
  it('stores standalone results without manufacturing a private task ID and deletes only the result', async () => {
    const { db, repo } = await memory();
    try {
      const capture = await repo.capture('a', draft('不会随成果删除的原文'));
      const input = { requestId: 'standalone', title: '独立成果', contribution: '固化回归覆盖', result: '',
        occurredAt: '2026-12-28T12:00:00.000Z', goalId: 'goal', linkedPlanId: 'phase' };
      const created = await repo.saveOutcome('a', input);
      expect(created).toMatchObject({ title: input.title, occurredAt: input.occurredAt, goalId: 'goal',
        linkedPlanId: 'phase', visibility: 'local', result: '' });
      expect(created.planId).toBeUndefined();
      expect(repo.listPrivateTaskIds('a')).toEqual([]);
      expect(repo.listOutcomes('b')).toEqual([]);
      expect(await repo.saveOutcome('a', input)).toEqual(created);
      await expect(repo.saveOutcome('a', { ...input, requestId: 'without-date', occurredAt: null })).rejects.toThrow('填写完成日期');
      await expect(repo.saveOutcome('a', { ...input, requestId: 'bad-phase', goalId: null })).rejects.toThrow('所属目标');
      const edited = await repo.saveOutcome('a', { ...input, id: created.id, revision: created.revision,
        requestId: 'standalone-edit', goalId: null, linkedPlanId: null, visibility: 'personal' });
      expect(edited.goalId).toBeUndefined();
      expect(edited.linkedPlanId).toBeUndefined();
      expect(edited.visibility).toBe('personal');
      await expect(repo.deleteOutcome('a', created.id, created.revision)).rejects.toThrow('记录已更新');
      await expect(repo.deleteOutcome('b', created.id, edited.revision)).rejects.toThrow('当前工作区');
      await repo.deleteOutcome('a', created.id, edited.revision);
      expect(repo.getOutcome('a', created.id)).toBeNull();
      expect(repo.getRecord('a', capture.id)?.content).toBe('不会随成果删除的原文');
      await expect(repo.saveOutcome('a', input)).rejects.toThrow('当前工作区');
    } finally { await db.close(); }
  });

  it('upgrades an existing v5 Workdesk DB to v6 without losing private records and retains past pending candidates',async()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dp-workdesk-v5-'));temporary.push(dir);
    const pathToDb=path.join(dir,'workdesk-v5.sqlite');
    const SQL=await loadSqlJs(),old=new SQL.Database();
    for(const migration of MIGRATIONS.filter(m=>m.version<6)) {
      migration.statements.forEach(sql=>old.run(sql));
      old.run('INSERT INTO schema_migrations VALUES(?,?,?)',[migration.version,migration.name,'2026-12-28T00:00:00Z']);
    }
    old.run("INSERT INTO workdesk_records(workspace_id,id,note_date,content,category,source,priority,state,created_at,updated_at) VALUES('a','old','2026-12-28','旧工作台私密原文','memo','','normal','inbox','2026-12-28T00:00:00Z','2026-12-28T00:00:00Z')");
    const bytes=Buffer.from(old.export());fs.writeFileSync(pathToDb,bytes);old.close();
    const db=await DailyPulseDatabase.open({filePath:pathToDb});
    try {
      const repo=new WorkdeskRepository(db);
      expect(repo.getRecord('a','old')?.content).toBe('旧工作台私密原文');
      const yesterday={id:'day1',sourceId:'s1',source:'ai_sessions:test',kind:'task' as const,title:'旧候选',date:'2026-12-27'};
      const tomorrow={...yesterday,id:'day2',sourceId:'s2',date:'2026-12-28'};
      await repo.persistCandidates('a',[yesterday,tomorrow]);
      await repo.persistCandidates('a',[yesterday,tomorrow]);
      expect(repo.listCandidates('a')).toHaveLength(2);
      expect(repo.listCandidates('a','2026-12-28')).toHaveLength(1);
      await repo.dismissCandidate('a',{id:yesterday.id,revision:1});
      await repo.persistCandidates('a',[yesterday]);
      expect(repo.listCandidates('a').map(x=>x.id)).toEqual(['day2']);
      expect(repo.listCandidates('b')).toHaveLength(0);
      const backups=fs.readdirSync(path.join(dir,'.migration-backups'));
      expect(backups).toHaveLength(1);
      expect(fs.readFileSync(path.join(dir,'.migration-backups',backups[0])).equals(bytes)).toBe(true);
    } finally {await db.close();}
  });
});
