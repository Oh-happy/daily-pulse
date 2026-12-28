// Bundle with esbuild for the project's Electron runtime. Never accepts a database path.
import { DailyPulseDatabase } from '../src/main/storage/database';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

async function bench() {
  const engine = process.argv[2] === 'wasm' ? 'wasm' : 'native';
  const size = process.argv[3] === '1024' ? 1024 : 100;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-bench-'));
  const filePath = path.join(dir, 'fixture.sqlite');
  const snap = path.join(dir, 'restore.sqlite');
  try {
    const seed = await DailyPulseDatabase.open({ filePath, engine: 'native' });
    seed.execRaw('CREATE TABLE payload(id INTEGER PRIMARY KEY, data BLOB)');
    seed.transaction(() => {
      for (let i = 0; i < size; i++) seed.run('INSERT INTO payload(data) VALUES (zeroblob(?))', [1048576]);
    });
    await seed.close();
    const start = performance.now();
    const db = await DailyPulseDatabase.open({ filePath, engine });
    const opened = performance.now();
    const count = 10;
    for (let i = 0; i < count; i++) {
      db.run('INSERT INTO app_settings VALUES (?,?,?)', [String(i), '{}', 'today']);
      await db.persist();
    }
    const written = performance.now();
    if (db.native) db.snapshot(snap);
    else fs.copyFileSync(filePath, snap);
    const backed = performance.now();
    await db.close();
    const restored = await DailyPulseDatabase.open({ filePath: snap, engine });
    assert.equal(restored.get<{n:number}>('select count(*) n from app_settings')?.n, count);
    assert.equal(restored.get<{n:number}>('select sum(length(data)) n from payload')?.n, size*1048576);
    await restored.close();
    console.log(JSON.stringify({engine,size,count,openMs:opened-start,writeMs:(written-opened)/count,
      snapshotMs:backed-written,peakMiB:process.resourceUsage().maxRSS/1024}));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
bench().catch(error => { console.error(error); process.exitCode = 1; });
