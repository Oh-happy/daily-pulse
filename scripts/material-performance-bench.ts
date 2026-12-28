/** Synthetic-only native SQLite benchmark. No path/model inputs. Run the 100 and 1024 variants in separate Node processes. */
import { DailyPulseDatabase } from '../src/main/storage/database';
import { MaterialPolicyRepository } from '../src/main/storage/repositories/material-policy.repo';
import { AiWorkSummaryCache } from '../src/main/workdesk/ai-report-evidence';
import { materialSourceId, projectReportMaterialEvidence, type ReportMaterialEvidence } from '../src/main/workdesk/report-candidates';
import { createMaterialPermissionResolver, type MaterialPolicySource } from '../src/shared/material-policy';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const N = 10_000;
const MiB = 1024 * 1024;
const workspace = 'bench-fixture';
const now = '2026-12-28T12:00:00.000Z';
const endDate = '2026-12-28';
const digest = createHash('sha256').update('synthetic').digest('hex');
const sourceKeys: MaterialPolicySource[] = ['ai_codex','ai_claude','ai_cursor','ai_gemini'];
const timing = <T>(fn: () => T) => { const before = performance.now(); const result = fn(); return { result, ms: performance.now() - before }; };
const repeat = (fn: () => unknown) => Array.from({length:3}, () => Number(timing(fn).ms.toFixed(2)));
const rss = () => Number((process.memoryUsage().rss / MiB).toFixed(1));
const dateOf = (i: number) => i < 100 ? endDate : i < 1000 ? '2026-12-22' : '2026-12-01';
const rangeStart = (n: number) => dateOf(n - 1);
function getEvidence(i: number): ReportMaterialEvidence {
  return { date:dateOf(i), identity:`fixture-job:${i}`, policySource:sourceKeys[i%sourceKeys.length],
    title:`合成测试任务 ${i}`, description:'本地模拟验证，无真实用户内容', projectIdentity:`fixture-project:${i%20}`,
    projectLabel:`测试项目 ${i%20}`, workStatus:'discussion', turnCount:2, categoryLabel:'工作讨论' };
}
function key(i: number) { return `cache-fixture:${i}`; }
const query = `SELECT id,date,payload_json FROM workdesk_candidates WHERE workspace_id=? AND date BETWEEN ? AND ? AND state='pending' ORDER BY date DESC,id`;

async function bench() {
  const size = process.argv[2] === '1024' ? 1024 : process.argv[2] === '100' ? 100 : 0;
  if (!size) throw new Error('The only supported fixture sizes are 100 and 1024 MiB.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'dp-material-synthetic-'));
  const dbPath = path.join(dir,'fixture.sqlite');
  let db: DailyPulseDatabase | undefined;
  try {
    db = await DailyPulseDatabase.open({filePath: dbPath, engine:'native'});
    const seed = timing(() => db!.transaction(() => {
      // Isolated history padding tests unrelated file-size growth without allocating a huge JS string.
      db!.execRaw('CREATE TABLE bench_history_padding(id INTEGER PRIMARY KEY,data BLOB NOT NULL)');
      for (let i=0; i<size; i++) db!.run('INSERT INTO bench_history_padding(data) VALUES (zeroblob(?))',[MiB]);
      db!.run('INSERT INTO material_policy_revisions(workspace_id,revision) VALUES (?,1)',[workspace]);
      const cache = new AiWorkSummaryCache(db!, workspace);
      for (let i=0; i<N; i++) {
        const e=getEvidence(i);
        const sessionId=materialSourceId(e.policySource,e.identity);
        // 20% denied; 40% confirm; 40% preselected. The projection must exclude all denied items.
        const grant=i%5===0?'deny':i%5<3?'confirm_each_time':'auto_select';
        db!.run('INSERT INTO material_permission_overrides(workspace_id,source_id,source,audience,permission,updated_at) VALUES (?,?,?,?,?,?)',
          [workspace,sessionId,e.policySource,'work',grant,now]);
        db!.run('INSERT INTO workdesk_candidates(workspace_id,id,date,payload_json,revision,state,created_at) VALUES (?,?,?,?,?,?,?)',
          [workspace, String(i).padStart(8,'0'),e.date,JSON.stringify(e),1,'pending',now]);
        cache.put(key(i),digest,{...e,workStatus:'discussion',turnCount:2,categoryLabel:'工作讨论'});
      }
      // Other workspace rows prove the indexed read cannot return their data.
      db!.run('INSERT INTO workdesk_candidates(workspace_id,id,date,payload_json,revision,state,created_at) VALUES (?,?,?,?,?,?,?)',
        ['other-workspace','00000000',endDate,'{}',1,'pending',now]);
    })).ms;
    await db.close(); db=undefined;
    const fileBytes = fs.statSync(dbPath).size;
    // Measure the reopened process store in native mode, not sql.js.
    const before=performance.now(); db=await DailyPulseDatabase.open({filePath:dbPath,engine:'native'});
    const openMs=performance.now()-before;
    const openRSS=rss();
    const repo=new MaterialPolicyRepository(db);
    const policyReadMs=repeat(()=>{assert.equal(repo.get(workspace).overrides.length,N);});
    const policy=repo.get(workspace);
    const cache=new AiWorkSummaryCache(db,workspace);
    const plan=db.all<{detail:string}>('EXPLAIN QUERY PLAN '+query,[workspace,'2026-12-01',endDate]).map(r=>r.detail);
    assert.ok(plan.some(line => line.includes('idx_workdesk_candidates_date')),plan.join('\n'));
    const measurements=[];
    for (const n of [100,1000,10000]) {
      const fromDate=rangeStart(n);
      const getRows=()=>db!.all<{id:string;date:string;payload_json:string}>(query,[workspace,fromDate,endDate]);
      const rangeQueryMs=repeat(()=>{assert.equal(getRows().length,n);});
      const evidence=getRows().map(row=>JSON.parse(row.payload_json) as ReportMaterialEvidence);
      const lookups=evidence.map(e=>({source:e.policySource,audience:'work' as const,
        sourceId:materialSourceId(e.policySource,e.identity),projectSourceId:materialSourceId(e.policySource,e.projectIdentity!,'project')}));
      const resolve=createMaterialPermissionResolver(policy);
      const policyResolveMs=repeat(()=>{
        let denied=0;for(const input of lookups) if(resolve(input)==='deny') denied++;
        assert.equal(denied,n/5);
      });
      const buildResolverMs=repeat(()=>{
        const resolver=createMaterialPermissionResolver(policy);assert.equal(resolver(lookups[0]),'deny');
      });
      const projectionMs=repeat(()=>{
        const out=projectReportMaterialEvidence([],evidence,'work',policy,{fromDate,toDate:endDate});
        assert.equal(out.excludedByPolicy,n/5);assert.equal(out.candidates.length,n*4/5);
        assert.equal(out.candidates.filter(c=>c.permission==='auto_select').length,n*2/5);
      });
      const cacheReadMs=repeat(()=>{
        let hits=0;for(let i=0;i<n;i++){const result=cache.get(key(i),digest);if(result)hits++;}
        assert.equal(hits,n);
      });
      assert.equal(cache.get(key(0),'stale-digest'),undefined);
      const writeMs=timing(()=>db!.transaction(()=>{
        for(let i=0;i<n;i++)db!.run('INSERT INTO app_settings(key,value_json,updated_at) VALUES (?,?,?)',[`bench:${i}`,'{}',now]);
      })).ms;
      assert.equal(db.get<{n:number}>("SELECT COUNT(*) n FROM app_settings WHERE key LIKE 'bench:%'")?.n,n);
      const rollbackMs=timing(()=>{
        assert.throws(()=>db!.transaction(()=>{
          for(let i=0;i<n;i++)db!.run('UPDATE app_settings SET value_json=? WHERE key=?',['{"test":true}',`bench:${i}`]);
          throw new Error('intentional rollback');
        }),/intentional rollback/);
        assert.equal(db!.get<{n:number}>("SELECT COUNT(*) n FROM app_settings WHERE key LIKE 'bench:%' AND value_json='{}'")?.n,n);
      }).ms;
      db.run("DELETE FROM app_settings WHERE key LIKE 'bench:%'");
      measurements.push({n,rangeQueryMs,lookupPolicyMs:policyResolveMs,buildResolverMs,projectionMs,cacheReadMs,writeMs,rollbackMs,rssMiB:rss()});
    }
    const integrity=timing(()=>db!.all<{integrity_check:string}>('PRAGMA integrity_check'));
    assert.deepEqual(integrity.result.map(row=>row.integrity_check),['ok']);
    await db.close(); db=undefined;
    const restored=await DailyPulseDatabase.open({filePath:dbPath,engine:'native'});db=restored;
    assert.equal(db.get<{n:number}>('SELECT COUNT(*) n FROM workdesk_candidates WHERE workspace_id=?',[workspace])?.n,N);
    assert.equal(db.get<{n:number}>('SELECT COUNT(*) n FROM material_permission_overrides WHERE workspace_id=?',[workspace])?.n,N);
    assert.equal(db.get<{n:number}>('SELECT COUNT(*) n FROM ai_work_summary_cache WHERE workspace_id=?',[workspace])?.n,N);
    assert.equal(db.get<{n:number}>('SELECT COUNT(*) n FROM app_settings')?.n,0);
    console.log(JSON.stringify({node:process.version,arch:process.arch,platform:process.platform,paddedMiB:size,fileBytes,
      seedMs:seed,openMs,openRSSMiB:openRSS,policyReadMs,queryPlan:plan,measurements,integrityMs:integrity.ms,
      integrity:'ok',reopenCounts:'10000 candidates, policies, cache entries; rollback verified',peakRssMiB:process.resourceUsage().maxRSS/1024}));
  } finally {
    if(db) await db.close();fs.rmSync(dir,{recursive:true,force:true});
  }
}
bench().catch(error=>{console.error(error);process.exitCode=1;});
