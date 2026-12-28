import type {MobileWsEvent} from '../shared/types/mobile'
export interface Session {deviceId:string;deviceName:string;deviceToken:string}
const key='daily-pulse.device'
export const session=():Session|null=>JSON.parse(localStorage.getItem(key)??'null')
export function identify(value:Session|null){
 if(value)localStorage.setItem(key,JSON.stringify(value))
 else localStorage.removeItem(key)
 window.dispatchEvent(new Event('session'))
}
export class ApiError extends Error {
 constructor(readonly status:number,readonly code:string,readonly latest?:unknown){
 super(({INVALID_PAIR:'配对码已失效，请重新生成',RATE_LIMITED:'尝试过多，请一分钟后重试',LOCAL_VAULT_REQUIRED:'请在电脑端启用本地知识库',WORKDESK_PRIVATE_VAULT:'该内容仅限本机，在电脑端查看和修改',NOT_FOUND:'暂无内容',NOTE_CONFLICT:'随手记已更新，请重新打开后编辑',MARKDOWN_CONFLICT:'电脑端内容已变更',REDACTED_READ_ONLY:'已隐藏敏感内容，请在电脑端编辑',INVALID_INPUT:'请检查输入内容',JOB_ALREADY_RUNNING:'正在生成，请稍候'} as Record<string,string>)[code]??'操作未完成，请检查电脑端')
 }
}
export async function api<T>(path:string,method='GET',body?:unknown):Promise<T>{
 const current=session()
 const res=await fetch('/api/mobile/v1'+path,{method,headers:{'Content-Type':'application/json',...(current&&path!=='/pair'?{Authorization:'Bearer '+current.deviceToken}:{})},body:JSON.stringify(body),cache:'no-store',redirect:'error'})
 const data=await res.json()
 if(!res.ok){
 if(res.status===401&&path!=='/pair'&&current?.deviceId===session()?.deviceId)identify(null)
 throw new ApiError(res.status,data.code,data.latest)
 }
 return data
}
export function connect(device:Session,online:(v:boolean)=>void,onEvent:(e:MobileWsEvent)=>void){
 let closed=false,ws:WebSocket,timer:number,delay=1000
 function open(){
 if(closed)return
 ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws/mobile/v1',['dailypulse.v1','dp-token.'+device.deviceToken])
 ws.onopen=()=>{delay=1000;online(true)}
 ws.onmessage=e=>onEvent(JSON.parse(e.data))
 ws.onclose=()=>{
 if(closed)return
 online(false)
 void api('/scheduler/jobs').catch(()=>{})
 timer=window.setTimeout(open,delay);delay=Math.min(delay*2,30000)
 }
 }
 open()
 return ()=>{closed=true;clearTimeout(timer);ws.close()}
}
