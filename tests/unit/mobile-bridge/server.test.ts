import {createServer,connect,type AddressInfo} from 'node:net'
import {once} from 'node:events'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach,afterEach,expect,it,vi} from 'vitest'
import {DailyPulseDatabase,MobileDevicesRepository,NotesRepository,GrowthRepository,SummaryRepository} from '@main/storage'
import {AppUsageRepository} from '@main/storage/repositories/app-usage.repo'
import {VaultManager} from '@main/markdown'
import {MobileBridgeServer} from '@main/mobile-bridge'
import type {MobileServices} from '@main/mobile-bridge/routes'
import {DEFAULT_APP_SETTINGS} from '@shared/constants/defaults'
import type {NotesChangedEvent} from '@shared/types'
let db:DailyPulseDatabase,bridge:MobileBridgeServer,vault:VaultManager,dir:string,base:string,port:number,token:string,deviceId:string,services:MobileServices
const day='2026-12-27'
const send=(path:string,method='GET',data?:unknown,auth=token,headers:Record<string,string>={})=>fetch(base+'/api/mobile/v1'+path,{method,body:JSON.stringify(data),headers:{...(auth?{Authorization:'Bearer '+auth}:{}),...headers}})
async function pair(){
 const pairCode=bridge.createPairingCode().pairCode
 const response=await send('/pair','POST',{pairCode,deviceName:'phone'},'')
 return response.json() as Promise<{deviceId:string;deviceToken:string}>
}
beforeEach(async()=>{
 const probe=createServer().listen(0,'127.0.0.1')
 await once(probe,'listening')
 port=(probe.address() as AddressInfo).port
 probe.close();await once(probe,'close')
 db=await DailyPulseDatabase.open({filePath:':memory:'})
 dir=mkdtempSync(join(tmpdir(),'pulse-mobile-'))
 writeFileSync(join(dir,'index.html'),'shell')
 vault=new VaultManager(()=>dir)
 services={
 vaultManager:vault,notesRepo:new NotesRepository(db),growthRepo:new GrowthRepository(db),summaryRepo:new SummaryRepository(db),appUsageRepo:new AppUsageRepository(db),
 cloud:()=>undefined,
 collectorRegistry:{getSnapshots:()=>[],getCatalog:()=>[],runAll:async()=>[]},
 schedulerEngine:{listJobs:async()=>[{id:'t',name:'job',enabled:true,payload:{secret:'private'}}],listRuns:async()=>[{jobId:'t',detail:{bad:'private'},errorMessage:'Bearer private'}]},
 onNotesChanged:vi.fn((event:NotesChangedEvent)=>bridge.broadcast({type:'notes:changed',payload:event})),
 vaultGitSync:{syncNow:async()=>({ok:true,status:{remoteUrl:'private'}})}
 } as unknown as MobileServices
 bridge=new MobileBridgeServer(new MobileDevicesRepository(db),services,'test',dir)
 expect((await bridge.configure(DEFAULT_APP_SETTINGS['mobileBridge.config'])).running).toBe(false)
 base=(await bridge.configure({enabled:true,bindMode:'loopback',port})).urls[0]
 const device=await pair()
 token=device.deviceToken;deviceId=device.deviceId
})
afterEach(async()=>{await bridge.stop();await db.close();rmSync(dir,{recursive:true,force:true})})
it('serves only the shell and safe health metadata, enforces Origin, headers and byte limits and releases the listener',async()=>{
 expect(await (await fetch(base)).text()).toBe('shell')
 expect((await fetch(base+'/package.json')).status).toBe(404)
 const health=await send('/health','GET',undefined,'')
 expect(await health.json()).toEqual({app:'DailyPulse',ok:true,version:'test'})
 expect(health.headers.get('X-Content-Type-Options')).toBe('nosniff')
 expect(health.headers.get('X-Frame-Options')).toBe('DENY')
 expect(health.headers.get('Content-Security-Policy')).toContain("default-src 'self'")
 expect(health.headers.get('Access-Control-Allow-Origin')).toBeNull()
 expect((await send('/notes','POST',{},token,{Origin:'https://invalid.example'})).status).toBe(403)
 expect((await send('/notes','POST',{content:'测'.repeat(180000)})).status).toBe(413)
 await bridge.stop()
 const next=createServer().listen(port,'127.0.0.1')
 await once(next,'listening');next.close()
})
it('returns 401 for missing, invalid, logged out and revoked credentials, 429 on sixth failure',async()=>{
 for(const t of ['','invalid','a'.repeat(64)])expect((await send('/notes','GET',undefined,t)).status).toBe(401)
 const other=await pair()
 await bridge.revoke(deviceId)
 expect((await send('/scheduler/jobs')).status).toBe(401)
 expect((await send('/logout','POST',{},other.deviceToken)).status).toBe(200)
 expect((await send('/scheduler/jobs','GET',undefined,other.deviceToken)).status).toBe(401)
 for(let i=0;i<6;i++)expect((await send('/pair','POST',{pairCode:'wrong',deviceName:'mobile'},'')).status).toBe(i<5?401:429)
})
it('physically excludes privileged and arbitrary routes for authenticated phones',async()=>{
 for(const path of ['settings/setSecret','settings/getAll','settings/updateSection','settings/deleteSecret','system/openPath','system/openExternal','system/relaunchApp','vault-sync/init','shell','collectors/config','ai/config','scheduler/jobs/t']){
 for(const method of ['GET','POST','PUT'])expect((await send('/'+path,method)).status).toBe(404)
 }
 expect((await send('/docs/daily/2026-02-31')).status).toBe(400)
 expect((await send('/scheduler/runs?limit=1000')).status).toBe(400)
})
it('redacts activity titles, raw run details, job payloads and Git config',async()=>{
 await services.appUsageRepo.recordSample(day,5,'id','Editor','private',60)
 for(const path of ['/dashboard?date='+day,'/app-usage/daily?date='+day,'/scheduler/jobs','/scheduler/runs','/vault-sync/sync-now']){
 const result=await send(path,path.startsWith('/vault')?'POST':'GET')
 expect(result.status).toBe(200)
 expect(await result.text()).not.toMatch(/private|topWindowTitles|remoteUrl/)
 }
 expect((await (await send('/dashboard?date='+day)).json()).totalActiveSec).toBe(60)
})
it.each(['daily','monthly'] as const)('requires SHA for %s even with force and returns latest snapshot on stale edits',async kind=>{
 const key=kind==='daily'?day:'2026-12'
 const first=await vault.writeAiZone(kind,key,'AI')
 const path='/docs/'+kind+'/'+key+'/user-zone'
 expect((await send(path,'PUT',{force:true,userContent:'phone'})).status).toBe(400)
 const current=await vault.writeUserZone(kind,key,'desktop',first.sha256)
 const conflict=await send(path,'PUT',{expectedSha256:first.sha256,force:true,userContent:'phone'})
 expect(conflict.status).toBe(409)
 expect(await conflict.json()).toMatchObject({code:'MARKDOWN_CONFLICT',latest:{sha256:current.sha256,userContent:expect.stringContaining('desktop')}})
 expect((await vault.readDocument(kind,key))?.sha256).toBe(current.sha256)
 expect(await (await send(path,'PUT',{expectedSha256:current.sha256,userContent:'phone'})).json()).toMatchObject({userContent:expect.stringContaining('phone'),aiContent:expect.stringContaining('AI')})
 expect(await (await send('/docs?kind='+kind)).json()).toContain(key)
})
it('exclusively creates roadmap and prevents stale overwrite',async()=>{
 const path='/roadmap',content='## 本周\n- [ ] 任务'
 expect((await send(path,'PUT',{content})).status).toBe(400)
 const {sha256}=await (await send(path)).json()
 const first=await (await send(path,'PUT',{content,expectedSha256:sha256})).json()
 expect(first.tasks).toHaveLength(1)
 const res=await send(path,'PUT',{expectedSha256:sha256,content:'stale'})
 expect(res.status).toBe(409)
 expect(await res.json()).toMatchObject({code:'MARKDOWN_CONFLICT',latest:{sha256:first.sha256,content}})
 expect((await vault.readRawFile('Plans/roadmap.md'))?.content).toBe(content)
})
async function upgrade(path:string,t:string){
 const socket=connect(port,'127.0.0.1')
 await once(socket,'connect')
 socket.write('GET '+path+' HTTP/1.1\r\nHost: 127.0.0.1:'+port+'\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nAuthorization: Bearer '+t+'\r\n\r\n')
 const [data]=await once(socket,'data')
 return {socket,response:data.toString()}
}
it('rejects WS query tokens and invalid bearer, handles masked ping, text and close',async()=>{
 for(const [path,t,n] of [['/ws/mobile/v1?token='+token,token,'400'],['/ws/mobile/v1','bad','401']]){
 const {socket,response}=await upgrade(path,t);socket.destroy();expect(response).toContain('HTTP/1.1 '+n)
 }
 const {socket,response}=await upgrade('/ws/mobile/v1',token)
 expect(response).toContain('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
 socket.write(Buffer.from([129,129,1,2,3,4,64,137,129,1,2,3,4,64]))
 expect([...(await once(socket,'data'))[0]]).toEqual([138,1,65])
 socket.write(Buffer.from([136,128,1,2,3,4]))
 expect([...(await once(socket,'data'))[0]]).toEqual([136,0])
 socket.destroy()
})
it('broadcasts note CRUD to desktop and phone and emits real-time generation events until completion',async()=>{
 const ws=new WebSocket(base.replace('http:','ws:')+'/ws/mobile/v1',['dailypulse.v1','dp-token.'+token])
 const events:string[]=[]
 ws.addEventListener('message',e=>events.push(JSON.parse(e.data).type))
 await once(ws,'open')
 expect(ws.protocol).toBe('dailypulse.v1')
 const note=await (await send('/notes','POST',{content:'hello',noteDate:day})).json()
 expect((await send('/notes/'+note.id,'PATCH',{content:'hi',updatedAt:note.updatedAt})).status).toBe(200)
 expect(await (await send('/notes?date='+day)).json()).toMatchObject([{content:'hi'}])
 await send('/notes/'+note.id,'DELETE')
 expect(services.onNotesChanged).toHaveBeenCalledTimes(3)
 let finish!:()=>void
 services.dailyPipeline={run:()=>new Promise<void>(resolve=>{
 bridge.broadcast({type:'pipeline:progress',payload:{stage:'collecting',progress:10}})
 finish=()=>{bridge.broadcast({type:'pipeline:progress',payload:{stage:'completed',progress:100}});resolve()}
 })} as unknown as MobileServices['dailyPipeline']
 const run=()=>send('/pipeline/daily','POST',{date:day})
 expect((await run()).status).toBe(202)
 expect((await run()).status).toBe(409)
 finish()
 await vi.waitFor(()=>expect(events).toEqual(['notes:changed','notes:changed','notes:changed','pipeline:progress','pipeline:progress','pipeline:completed']))
 const closed=once(ws,'close')
 await bridge.revoke()
 await closed
 expect((await send('/notes?date='+day)).status).toBe(401)
})

it('only patches changed note fields and rejects redacted or stale writes',async()=>{
 const {mobileNotePatch}=await import('@shared/mobile-note')
 const original=await services.notesRepo.create({content:'token=private-value',noteDate:day,category:'idea'})
 const path='/notes/'+original.id
 const visible={...original,content:'token=[REDACTED]'}
 const patch=mobileNotePatch(visible,{...visible,category:'memo',tags:['tag']})
 expect(patch).toEqual({updatedAt:original.updatedAt,category:'memo',tags:['tag']})
 expect((await send(path,'PATCH',{...patch,content:visible.content})).status).toBe(403)
 expect((await send(path,'PATCH',patch)).status).toBe(200)
 expect(services.notesRepo.getById(original.id)?.content).toBe(original.content)
 const current=services.notesRepo.getById(original.id)!
 await services.notesRepo.update(original.id,{content:'desktop'})
 expect((await send(path,'PATCH',{content:'old',updatedAt:current.updatedAt})).status).toBe(409)
 expect((await send(path,'PATCH',{content:'old'})).status).toBe(400)
 expect(services.notesRepo.getById(original.id)?.content).toBe('desktop')
})
