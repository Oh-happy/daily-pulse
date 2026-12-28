import { isPersonalLocalReview } from '@shared/work-report';
import {randomUUID} from 'node:crypto'
import {type JobRunRecord,type NotesChangedEvent,type MobileWsEvent,type QuickNoteCategory,type SummaryKind,ERROR_CODES,sanitizeSensitiveText} from '@shared/types'
import type {AppUsageRepository} from '../storage/repositories/app-usage.repo'
import type {NotesRepository,GrowthRepository,SummaryRepository} from '../storage'
import type {SchedulerEngine} from '../scheduler'
import type {DailyPipeline,MonthlyPipeline} from '../pipeline'
import type {CollectorRegistry} from '../collectors/registry'
import type {FeishuWorkspaceService} from '../feishu'
import {computeSha256,isValidDailyPeriodKey,isValidMonthlyPeriodKey,type VaultManager,type VaultGitSyncService} from '../markdown'
import {groups,tasks} from '../../renderer/lib/roadmap'
import {HttpError} from './auth'

export interface MobileServices {
 notesRepo:NotesRepository; growthRepo:GrowthRepository; summaryRepo:SummaryRepository; appUsageRepo:AppUsageRepository
 schedulerEngine:SchedulerEngine; dailyPipeline:DailyPipeline; monthlyPipeline:MonthlyPipeline
 vaultManager:VaultManager; vaultGitSync:VaultGitSyncService; collectorRegistry:CollectorRegistry
 cloud:()=>FeishuWorkspaceService|undefined
 onNotesChanged:(event:NotesChangedEvent)=>void
 assertRoadmapShareable?:()=>string|void
}
type Body=Record<string,unknown>
function check(value:unknown):asserts value {if(!value)throw new HttpError(400,'INVALID_INPUT')}
function period(value:unknown,kind:SummaryKind='daily'){
 check(typeof value==='string'&&(kind==='daily'?isValidDailyPeriodKey(value):isValidMonthlyPeriodKey(value)))
 return value
}
function expected(body:Body){
 check(typeof body.expectedSha256==='string'&&/^[a-f0-9]{64}$/.test(body.expectedSha256))
 return body.expectedSha256
}
export function safeRun({id,jobId,jobName,status,startedAt,finishedAt,errorMessage,summaryText,periodKey}:JobRunRecord){
 return {id,jobId,jobName,status,startedAt,finishedAt,errorMessage,summaryText,periodKey}
}
function noteInput(b:Body){
 const {content,category,tags,noteDate}=b
 check(content===undefined||typeof content==='string'&&content.trim()&&content.length<=64000)
 check(category===undefined||typeof category==='string'&&['memo','pitfall','idea','plan'].includes(category))
 check(tags===undefined||Array.isArray(tags)&&tags.length<=50&&tags.every(t=>typeof t==='string'&&t.length<=100))
 return {content,category:category as QuickNoteCategory|undefined,tags,noteDate:noteDate===undefined?undefined:period(noteDate)}
}
const road='Plans/roadmap.md'
export class MobileRoutes{
 private running=new Set<string>()
 constructor(private s:MobileServices,private emit:(event:MobileWsEvent)=>void){}
 private checkShareableRoadmap(expectedScope?:string|void){
 try{
 const scope=this.s.assertRoadmapShareable?.()
 if(expectedScope!==undefined&&scope!==expectedScope)throw new Error()
 return scope
 }
 catch{throw new HttpError(403,ERROR_CODES.WORKDESK_PRIVATE_VAULT)}
 }
 private async roadmap(){
 const scope=this.checkShareableRoadmap()
 if(this.s.cloud())throw new HttpError(409,'LOCAL_VAULT_REQUIRED')
 const file=await this.s.vaultManager.readRawFile(road)
 this.checkShareableRoadmap(scope)
 const content=file?.content??''
 return {content,sha256:file?.sha256??computeSha256(''),exists:!!file,groups:groups(content),tasks:tasks(content)}
 }
 private async document(kind:SummaryKind,key:string){
 const cloud=this.s.cloud()
 if(cloud){
 const {exists,aiContent,userContent,revisionId}=await cloud.readDoc(kind,key)
 if(!exists)return null
 return {aiContent,userContent,revisionId,sha256:computeSha256(JSON.stringify([revisionId,aiContent,userContent]))}
 }
 const doc=await this.s.vaultManager.readDocument(kind,key)
 if(isPersonalLocalReview(doc?.raw))throw new HttpError(403,ERROR_CODES.WORKDESK_PRIVATE_VAULT)
 return doc&&{aiContent:doc.aiContent,userContent:doc.userContent,sha256:doc.sha256,revisionId:null}
 }
 private async write(load:()=>Promise<unknown>,save:()=>Promise<void>){
 try{await save()}catch(e){
 const code=(e as {code?:string}).code
 if(code===ERROR_CODES.MARKDOWN_CONFLICT||code===ERROR_CODES.FEISHU_DOC_CONFLICT)throw new HttpError(409,'MARKDOWN_CONFLICT',await load())
 throw e
 }
 return load()
 }
 async handle(method:string,path:string,q:URLSearchParams,b:Body){
 const s=this.s
 const date=()=>period(q.get('date'))
 const route=method+' '+path
 if(route==='GET /dashboard'||route==='GET /app-usage/daily'){
 const day=date(),usage=s.appUsageRepo.getDailyStats(day)
 const apps=usage.apps.map(({appName,totalDurationSec,percentage,hourlyDistribution})=>({appName,totalDurationSec,percentage,hourlyDistribution}))
 if(path!=='/dashboard')return {totalActiveSec:usage.totalActiveSec,apps}
 const data=s.collectorRegistry.getSnapshots(day)
 const ai=data.find(r=>r.collectorId==='ai_sessions')
 const jobs=await s.schedulerEngine.listJobs()
 return {apps:apps.slice(0,10),totalActiveSec:usage.totalActiveSec,noteCount:s.notesRepo.listByDate(day).length,
 gitCommits:data.find(r=>r.collectorId==='git')?.items.length??0,aiSessions:ai?.items.length??0,aiCost:Number(ai?.stats.cost??ai?.items.reduce((n,i)=>n+Number(i.metrics?.cost??0),0)??0),
 agenda:data.flatMap(r=>r.items.filter(i=>['meeting','task','event','todo'].includes(i.category)).map(i=>i.title)).slice(0,20),
 dailyGenerated:!!s.summaryRepo.getByKey('daily',day),nextRunAt:jobs.filter(j=>j.enabled&&j.nextRunAt).map(j=>j.nextRunAt).sort()[0]??null}
 }
 if(route==='GET /notes')return s.notesRepo.listByDate(date())
 const note=/^(PATCH|DELETE) \/notes\/([\w-]+)$/.exec(route)
 if(route==='POST /notes'||note){
 let result,action:NotesChangedEvent['action']
 if(!note){
 const input=noteInput(b);check(input.content)
 result=await s.notesRepo.create({...input,content:input.content});action='created'
 }else if(method==='PATCH'){
 const patch=noteInput(b);check(Object.values(patch).some(v=>v!==undefined))
 check(typeof b.updatedAt==='string'&&b.updatedAt.length>0)
 const previous=s.notesRepo.getById(note[2])
 if(!previous)throw new HttpError(404,'NOT_FOUND')
 if(patch.content!==undefined&&(sanitizeSensitiveText(previous.content)!==previous.content||patch.content.includes('[REDACTED]')))
   throw new HttpError(403,'REDACTED_READ_ONLY')
 if(patch.tags?.some(t=>t.includes('[REDACTED]')))throw new HttpError(403,'REDACTED_READ_ONLY')
 result=await s.notesRepo.update(note[2],patch,b.updatedAt)
 if(!result)throw new HttpError(409,'NOTE_CONFLICT')
 action='updated'
 }else{
 result=s.notesRepo.getById(note[2]);if(result)await s.notesRepo.delete(note[2]);action='deleted'
 }
 if(!result)throw new HttpError(404,'NOT_FOUND')
 s.onNotesChanged({action,noteDate:result.noteDate,noteId:result.id,timestamp:new Date().toISOString()})
 return action==='deleted'?{ok:true}:result
 }
 if(route==='GET /docs'){
 const kind=q.get('kind');check(kind==='daily'||kind==='monthly')
 return (s.cloud()?.listDocs(kind)??await s.vaultManager.listDocuments(kind)).map(d=>d.periodKey)
 }
 const doc=/^\/docs\/(daily|monthly)\/([\d-]+)(\/user-zone)?$/.exec(path)
 if(doc){
 const kind=doc[1] as SummaryKind,key=period(doc[2],kind)
 const load=()=>this.document(kind,key)
 if(method==='GET'&&!doc[3]){
 const snapshot=await load();if(!snapshot)throw new HttpError(404,'NOT_FOUND')
 return snapshot
 }
 if(method==='PUT'&&doc[3]){
 const sha=expected(b),text=b.userContent??b.userMarkdown
 check(typeof text==='string'&&!/<!--\s*(?:DAILYPULSE:)?(AI|USER):/i.test(text))
 return this.write(load,async()=>{
 const cloud=s.cloud()
 const current=await load()
 if(!current||current.sha256!==sha)throw new HttpError(409,'MARKDOWN_CONFLICT',current)
 if(sanitizeSensitiveText(current.userContent)!==current.userContent)throw new HttpError(403,'REDACTED_READ_ONLY')
 if(cloud){
 check(current.revisionId!==null)
 await cloud.saveUserZone(kind,key,text,current.revisionId)
 this.emit({type:'markdown:fileChanged',payload:{kind,periodKey:key}})
 }else await s.vaultManager.writeUserZone(kind,key,text,sha)
 })
 }
 }
 if(route==='GET /roadmap')return this.roadmap()
 if(route==='PUT /roadmap'){
 const sha=expected(b),text=b.content;check(typeof text==='string')
 return this.write(()=>this.roadmap(),async()=>{
 const scope=this.checkShareableRoadmap()
 const current=await this.roadmap()
 if(current.sha256!==sha)throw new HttpError(409,'MARKDOWN_CONFLICT',current)
 if(sanitizeSensitiveText(current.content)!==current.content)throw new HttpError(403,'REDACTED_READ_ONLY')
 this.checkShareableRoadmap(scope)
 await s.vaultManager.writeRawFile(road,text,sha,{
 exclusiveCreate:!current.exists,expectedVaultPath:s.vaultManager.getVaultStatus().vaultPath??undefined,
 checkWriteScope:()=>{this.checkShareableRoadmap(scope)}
 })
 })
 }
 if(route==='GET /milestones')return s.growthRepo.list(q.has('month')?{periodKey:period(q.get('month'),'monthly')}:{status:'accepted'}).filter(i=>i.status!=='dismissed')
 const milestone=/^POST \/milestones\/([\w-]+)\/(adopt|dismiss)$/.exec(route)
 if(milestone)return milestone[2]==='adopt'?s.monthlyPipeline.adoptMilestone(milestone[1]):s.monthlyPipeline.dismissMilestone(milestone[1])
 if(route==='GET /scheduler/jobs')return (await s.schedulerEngine.listJobs()).map(({id,name,enabled,nextRunAt,lastStatus})=>({id,name,enabled,nextRunAt,lastStatus}))
 if(route==='GET /scheduler/runs'){
 const limit=Number(q.get('limit')??20);check(Number.isInteger(limit)&&limit>0&&limit<=100)
 return (await s.schedulerEngine.listRuns({limit})).map(safeRun)
 }
 const job=/^POST \/scheduler\/jobs\/([\w.:-]+)\/run$/.exec(route)
 if(job)return safeRun(await s.schedulerEngine.runNow(job[1]))
 if(route==='POST /collect/run'){
 const day=period(b.date??b.targetDate)
 const source=s.collectorRegistry.getCatalog().find(c=>c.id===b.collectorId)
 check(b.collectorId===undefined||source?.enabled)
 const results=source?[await s.collectorRegistry.runOne(source.id,day)]:await s.collectorRegistry.runAll(day)
 return results.map(r=>({collectorId:r.collectorId,status:r.status,count:r.items.length}))
 }
 if(route==='POST /vault-sync/sync-now'){
 if(s.cloud())throw new HttpError(409,'LOCAL_VAULT_REQUIRED')
 const {ok,outcome,message}=await s.vaultGitSync.syncNow({direction:'both',reason:'mobile'})
 return {ok,outcome,message}
 }
 if(route==='POST /pipeline/daily'||route==='POST /pipeline/monthly'){
 const kind=path.endsWith('daily')?'daily':'monthly'
 const key=period(kind==='daily'?b.date??b.targetDate:b.month??b.targetMonth,kind)
 if(this.running.has(key))throw new HttpError(409,'JOB_ALREADY_RUNNING')
 const runId=randomUUID()
 this.running.add(key)
 void Promise.resolve().then(async()=>{
 if(kind==='daily')await s.dailyPipeline.run({targetDate:key})
 else await s.monthlyPipeline.run({targetMonth:key})
 this.emit({type:'pipeline:completed',payload:{kind,periodKey:key,runId}})
 }).catch(()=>this.emit({type:'pipeline:progress',payload:{kind,periodKey:key,runId,stage:'failed',progress:0,message:'生成失败，请查看电脑端'}})).finally(()=>this.running.delete(key))
 return {runId}
 }
 throw new HttpError(404,'NOT_FOUND')
 }
}
