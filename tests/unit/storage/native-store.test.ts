import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, it, expect } from 'vitest';
import { DailyPulseDatabase, DataLocationManager, resolveStartupDataLocation } from '@main/storage';

const roots: string[] = [];
function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-native-'));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, {recursive:true, force:true});
});
const open = (filePath: string) => DailyPulseDatabase.open({filePath, engine:'native'});

it('round trips legacy data, nested rollback, constraints and binary values', async () => {
  const filePath = path.join(temp(), 'db');
  const old = await DailyPulseDatabase.open({ filePath });
  old.run("INSERT INTO app_settings VALUES ('old','true','t')");
  await old.close();
  const db = await open(filePath);
  try {
    expect(db.get('PRAGMA foreign_keys')).toEqual({foreign_keys:1});
    expect(db.get('SELECT ? a, ? b',[undefined,true])).toEqual({a:null,b:1});
    expect(db.get('SELECT ? a',[Buffer.from('abc')])).toEqual({a:Buffer.from('abc')});
    db.transaction(() => {
      db.run("INSERT INTO app_settings VALUES ('new','true','t')");
      expect(() => db.transaction(() => {
        db.run('DELETE FROM app_settings');
        throw Error('nested');
      })).toThrow('nested');
    });
    expect(() => db.transaction(() => {
      db.run('DELETE FROM app_settings');
      throw Error('outer');
    })).toThrow('outer');
  } finally { await db.close(); }
  const rollback = await DailyPulseDatabase.open({filePath});
  expect(rollback.all('SELECT key FROM app_settings ORDER BY key')).toEqual([{key:'new'},{key:'old'}]);
  await rollback.close();
});

it('rejects concurrent writers and resumes after rollback', async () => {
  const file = path.join(temp(),'db');
  const a = await open(file);
  const b = await open(file);
  try {
    a.execRaw('BEGIN IMMEDIATE');
    expect(() => b.run('DELETE FROM app_settings')).toThrow(/locked|busy/i);
    a.execRaw('ROLLBACK');
    b.run('DELETE FROM app_settings');
  } finally { await a.close(); await b.close(); }
});

it('recovers committed WAL after abrupt exit and migrates a verified snapshot', async () => {
  const startup = resolveStartupDataLocation({defaultUserDataDir:temp()});
  const file = startup.databasePath;
  await (await open(file)).close();
  const child = spawnSync(process.execPath,['-e',`
    const db=new(require('libsql'))(process.argv[1]);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO app_settings VALUES ('saved','true','t'); BEGIN; DELETE FROM app_settings;");
    process.exit(0);
  `,file]);
  expect(child.status,child.stderr.toString()).toBe(0);
  expect(fs.statSync(file+'-wal').size).toBeGreaterThan(0);
  const db = await open(file);
  try {
    expect(db.get('PRAGMA journal_mode')).toEqual({journal_mode:'delete'});
    db.execRaw('PRAGMA journal_mode=WAL');
    db.run("INSERT INTO app_settings VALUES ('second','true','t')");
    const manager = new DataLocationManager({startup,database:db,getVaultPath:()=>null});
    const result = await manager.changeLocation({targetDir:temp(),mode:'migrate'});
    for (const filePath of [result.nextDatabasePath,result.backupPath!]) {
      const copy = await DailyPulseDatabase.open({filePath});
      expect(copy.all('SELECT key FROM app_settings ORDER BY key')).toEqual([{key:'saved'},{key:'second'}]);
      await copy.close();
    }
  } finally { await db.close(); }
});

it('backs up a pre-migration database before upgrading and refuses an existing snapshot path', async () => {
  const dir = temp();
  const filePath = path.join(dir, 'db');
  const { loadSqlJs, MIGRATIONS } = await import('@main/storage');
  const SQL = await loadSqlJs();
  const legacy = new SQL.Database();
  for (const migration of MIGRATIONS.filter(m => m.version <= 5)) {
    for (const sql of migration.statements) legacy.run(sql);
    legacy.run('INSERT INTO schema_migrations VALUES (?,?,?)', [migration.version, migration.name, 'legacy']);
  }
  fs.writeFileSync(filePath, Buffer.from(legacy.export()));
  legacy.close();
  const db = await open(filePath);
  try {
    const folder = path.join(dir,'.migration-backups');
    const backups = fs.readdirSync(folder);
    expect(backups).toHaveLength(1);
    const backup = path.join(folder,backups[0]);
    expect(() => db.snapshot(backup)).toThrow();
    const before = new SQL.Database(fs.readFileSync(backup));
    try {
      expect(before.exec('select max(version) from schema_migrations')[0].values).toEqual([[5]]);
      expect(db.get('select max(version) as v from schema_migrations')).toEqual({v:9});
    } finally { before.close(); }
  } finally { await db.close(); }
});
