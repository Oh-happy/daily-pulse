import {mobileNotePatch} from '../shared/mobile-note'
import {useEffect,useState,createContext,useContext,type CSSProperties} from 'react'
import {House,BookOpen,ListChecks,Monitor,Plus,Activity} from 'lucide-react'
import {api,connect,identify,session,type Session} from './api'
import type {QuickNote,GrowthMilestone,PipelineProgressEvent,ScheduledJob,JobRunRecord} from '../shared/types'
import {Editor} from './Editor'

function today(){
 const d=new Date()
 return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10)
}
const stamp=(v:string|null)=>v?new Date(v).toLocaleString():'—'
const Refresh=createContext(0)
function useData<T>(path:string):{data?:T;error?:string}{
 const tick=useContext(Refresh)
 const [result,set]=useState<{path:string,data?:T,error?:string}>()
 useEffect(()=>{
 let active=true
 if(path)api<T>(path).then(data=>{if(active)set({path,data})}).catch(e=>{if(active)set({path,error:e.message})})
 return ()=>{active=false}
 },[path,tick])
 return result?.path===path?result:{}
}
function Pair({code}:{code:string}){
 const [pairCode,set]=useState(code),[deviceName,name]=useState('我的手机')
 const [error,fail]=useState(''),[busy,wait]=useState(false)
 return <main><Activity size={44}/><h1>连接 DailyPulse</h1><section>
 <p>在电脑「系统设置 → 移动端伴侣」生成二维码，或输入 5 分钟内有效的完整配对码。</p>
 <label>设备名<input value={deviceName} maxLength={80} onChange={e=>name(e.target.value)}/></label>
 <label>配对码<input autoCapitalize="none" autoComplete="off" value={pairCode} onChange={e=>set(e.target.value.trim())}/></label>
 {/^[a-f0-9]{64}$/.test(pairCode)&&<p>请核对电脑显示的数字 <b>{String(parseInt(pairCode.slice(-8),16)%1000000).padStart(6,'0')}</b></p>}
 <p role="alert">{error}</p>
 <button disabled={busy||!pairCode||!deviceName.trim()} onClick={async()=>{
 wait(true)
 try{identify(await api<Session>('/pair','POST',{pairCode,deviceName}))}catch(e){fail((e as Error).message)}finally{wait(false)}
 }}>配对并连接</button></section>
 {!isSecureContext&&<p>当前为 HTTP，请只在可信网络使用。安装离线应用请使用 HTTPS。</p>}</main>
}
type Usage={totalActiveSec:number;apps:{appName:string;percentage:number;totalDurationSec:number;hourlyDistribution:number[]}[]}
type Metrics=Usage&{noteCount:number;gitCommits:number;aiCost:number;aiSessions:number;dailyGenerated:boolean;nextRunAt:string|null;agenda:string[]}
type Run=(work:()=>Promise<unknown>,message?:string)=>void
function Home({date,run}:{date:string,run:Run}){
 const {data:m,error}=useData<Metrics>('/dashboard?date='+date)
 const {data:notes}=useData<QuickNote[]>('/notes?date='+date)
 const [edit,set]=useState<Partial<QuickNote>>()
 const [original,setOriginal]=useState<QuickNote>()
 return <><small>{date}</small><h1>今日脉搏</h1>
 {error&&<p>{error}</p>}
 {m&&<><section className="hero">
 <div className="metrics">{[['专注分钟',Math.round(m.totalActiveSec/60)],['Git 提交',m.gitCommits],['AI 会话',m.aiSessions],['随手记',m.noteCount]].map(([label,n])=><div key={label}><strong>{n}</strong>{label}</div>)}</div>
 <p>AI 费用 ${m.aiCost?.toFixed(2)} · 下次执行 {stamp(m.nextRunAt)}</p>
 <button onClick={()=>run(()=>api('/pipeline/daily','POST',{date}),'电脑已接收请求')}>{m.dailyGenerated?'重新生成今日日报':'让电脑生成今日日报'}</button></section>
 {m.agenda.length>0&&<section><h2>日程与待办</h2>{m.agenda.map((a,i)=><p key={i}>{a}</p>)}</section>}
 <section><h2>专注排行</h2>{m.apps.length===0&&<p>暂无活动记录</p>}{m.apps.map((a,i)=><div className="row" key={i}><span>{a.appName}</span><progress value={a.percentage} max={100}/>{Math.round(a.totalDurationSec/60)} 分</div>)}</section></>}
 <section><h2>随手记</h2>{notes?.map(n=><div className="item" key={n.id}><p>{n.content}</p><small>{n.tags.join(' · ')}</small> <button className="light" onClick={()=>{setOriginal(n);set(n)}}>编辑</button> <button className="light" onClick={()=>{if(confirm('删除这条随手记？'))run(()=>api('/notes/'+n.id,'DELETE'))}}>删除</button></div>)}</section>
 <button className="fab" onClick={()=>set({category:'memo',content:'',noteDate:date})}><Plus size={18}/> 速记</button>
 {edit&&<div className="overlay"><section><h2>{edit.id?'编辑':'速记'}</h2>
 <textarea autoFocus rows={5} placeholder="记下一个想法…" value={edit.content} onChange={e=>set({...edit,content:e.target.value})}/>
 <select value={edit.category} onChange={e=>set({...edit,category:e.target.value as QuickNote['category']})}><option value="memo">备忘</option><option value="idea">想法</option><option value="pitfall">踩坑</option><option value="plan">计划</option></select>
 <input placeholder="标签，以逗号分隔" value={edit.tags?.join(',')??''} onChange={e=>set({...edit,tags:e.target.value.split(/[,，]/)})}/>
 <div className="row"><button className="light" onClick={()=>set(undefined)}>取消</button>
 <button disabled={!edit.content?.trim()} onClick={()=>run(async()=>{if(edit.id&&original){
 const patch=mobileNotePatch(original,edit)
 if(Object.keys(patch).length>1)await api('/notes/'+edit.id,'PATCH',patch)
 }else await api('/notes','POST',edit)
 set(undefined)})}>保存</button></div></section></div>}</>
}
function Reviews({date,run}:{date:string,run:Run}){
 const [kind,set]=useState('daily'),[day,choose]=useState(date)
 const daily=kind==='daily',period=daily?day:day.slice(0,7)
 const {data}=useData<string[]>('/docs?kind='+kind)
 const tick=useContext(Refresh)
 function select(v:string){if(v)choose(daily?v:v+'-01')}
 return <><h1>复盘</h1><div className="row"><select value={kind} onChange={e=>set(e.target.value)}><option value="daily">每日总结</option><option value="monthly">月度成长</option></select>
 <input type={daily?'date':'month'} value={period} onChange={e=>select(e.target.value)}/></div>
 <div className="row"><select value="" onChange={e=>select(e.target.value)}><option value="">历史文档</option>{data?.map(d=><option key={d}>{d}</option>)}</select>
 <button onClick={()=>run(()=>api('/pipeline/'+kind,'POST',daily?{date:period}:{month:period}),'已请求生成')}>生成{daily?'日报':'月报'}</button></div>
 <Editor key={kind+period} path={'/docs/'+kind+'/'+period} tick={tick}/></>
}
function Growth({date,run}:{date:string,run:Run}){
 const [month,set]=useState(date.slice(0,7))
 const {data}=useData<GrowthMilestone[]>('/milestones?month='+month)
 const {data:history}=useData<GrowthMilestone[]>('/milestones')
 return <><h1>计划与成长</h1><Editor path="/roadmap" tick={useContext(Refresh)}/>
 <section><h2>成长候选</h2><input type="month" value={month} onChange={e=>set(e.target.value)}/>
 {data?.filter(i=>i.status==='pending').map(i=><div key={i.id} className="item"><b>{i.title}</b><p>{i.description}</p>
 <button onClick={()=>run(()=>api('/milestones/'+i.id+'/adopt','POST'))}>采纳</button> <button className="light" onClick={()=>run(()=>api('/milestones/'+i.id+'/dismiss','POST'))}>忽略</button></div>)}</section>
 <section><h2>成长时间线</h2>{history?.map(i=><div className="item" key={i.id}><small>{i.periodKey}</small><h3>{i.title}</h3>{i.description}</div>)}</section></>
}
function Control({date,run,device}:{date:string,run:Run,device:Session}){
 const jobs=useData<ScheduledJob[]>('/scheduler/jobs'),runs=useData<JobRunRecord[]>('/scheduler/runs?limit=20')
 const usage=useData<Usage>('/app-usage/daily?date='+date)
 const [source,set]=useState('')
 return <><h1>遥控电脑</h1><section><h2>快捷操作</h2>
 <select value={source} onChange={e=>set(e.target.value)}><option value="">全部已启用来源</option>{['git','ai_sessions','app_tracker','quick_notes','wechat','wecom','feishu','notion','ics','todo'].map(id=><option key={id}>{id}</option>)}</select>
 <div className="row"><button onClick={()=>run(async()=>{const results=await api<{status:string,count:number}[]>('/collect/run','POST',{date,collectorId:source||undefined});return '采集 '+results.reduce((n,i)=>n+i.count,0)+' 条，失败 '+results.filter(i=>i.status==='failed').length+' 项'})}>立即采集</button>
 <button onClick={()=>run(async()=>(await api<{message:string}>('/vault-sync/sync-now','POST')).message)}>同步 Git 知识库</button></div>
 <details><summary>今日活跃时段</summary>{Array.from({length:24},(_,h)=>{const n=usage.data?.apps.reduce((n,a)=>n+a.hourlyDistribution[h],0)??0;return <div className="row" key={h}>{h} 时<progress max={3600} value={n}/>{Math.round(n/60)} 分</div>})}</details></section>
 <section><h2>定时任务</h2>{jobs.error}{jobs.data?.map(j=><div className="item" key={j.id}><b>{j.name}</b> · {j.enabled?'开启':'关闭'}<p>下次 {stamp(j.nextRunAt)}</p><button onClick={()=>run(async()=>{const r=await api<JobRunRecord>('/scheduler/jobs/'+j.id+'/run','POST');return r.errorMessage||r.status})}>立即运行</button></div>)}</section>
 <section><h2>最近运行</h2>{runs.data?.map(r=><details key={r.id}><summary>{r.jobName??r.jobId} · {r.status}</summary>{stamp(r.startedAt)}<p>{r.errorMessage||r.summaryText}</p></details>)}</section>
 <section><h2>{device.deviceName}</h2><button onClick={()=>run(async()=>{await api('/logout','POST');identify(null)})}>退出并吊销本机</button></section></>
}
const tabs=['今日','复盘','计划与成长','遥控电脑'],icons=[House,BookOpen,ListChecks,Monitor]
export function App({pairCode}:{pairCode:string}){
 const [device,set]=useState(()=>pairCode?null:session())
 useEffect(()=>{const update=()=>set(session());const syncDevice=(e:StorageEvent)=>{if(e.key==='daily-pulse.device')update()};window.addEventListener('session',update);window.addEventListener('storage',syncDevice);return()=>{window.removeEventListener('session',update);window.removeEventListener('storage',syncDevice)}},[])
 return device?<Connected key={device.deviceId} device={device}/>:<Pair code={pairCode}/>
}
function Connected({device}:{device:Session}){
 const [online,status]=useState(false),[tab,select]=useState(0),[tick,refresh]=useState(0),[msg,tell]=useState(''),[progress,show]=useState<PipelineProgressEvent>()
 const reload=()=>refresh(n=>n+1)
 useEffect(()=>connect(device,v=>{status(v);if(v)reload()},e=>{
 if(e.type==='pipeline:progress'){
 const p=e.payload as PipelineProgressEvent;show(p)
 if(p.stage!=='completed')return
 }
 reload()
 }),[device])
 useEffect(()=>{window.addEventListener('pageshow',reload);document.addEventListener('visibilitychange',reload);return()=>{window.removeEventListener('pageshow',reload);document.removeEventListener('visibilitychange',reload)}},[])
 useEffect(()=>{const t=setTimeout(()=>tell(''),5000);return()=>clearTimeout(t)},[msg])
 const run:Run=async(work,message)=>{tell('处理中…');try{const result=await work();tell(typeof result==='string'?result:message??'操作完成');reload()}catch(e){tell((e as Error).message)}}
 const Page=[Home,Reviews,Growth,Control][tab]
 return <Refresh.Provider value={tick}><main><header><b><Activity/> DailyPulse</b><small>{online?'● 已连接':'○ 离线重连中'} · {location.hostname}</small></header>
 {progress&&<section onClick={()=>show(undefined)}>{progress.periodKey} · {progress.message}<progress max={100} value={progress.progress}/></section>}
 {msg&&<aside role="status" onClick={()=>tell('')}>{msg}</aside>}
 <Page date={today()} run={run} device={device}/>
 <nav style={{'--tab':tab} as CSSProperties}>{tabs.map((t,i)=>{const Icon=icons[i];return <button key={t} aria-current={tab===i} onClick={()=>{select(i);window.scrollTo(0,0)}}><Icon size={21}/>{t}</button>})}</nav></main></Refresh.Provider>
}
