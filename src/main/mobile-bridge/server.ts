import {createServer,type IncomingMessage,type ServerResponse,type Server} from 'node:http'
import {networkInterfaces} from 'node:os'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {DEFAULT_APP_SETTINGS} from '@shared/constants/defaults'
import {sanitizeJsonValue,type MobileBridgeConfig,type MobileBridgeStatus,type MobileWsEvent} from '@shared/types'
import type {MobileDevicesRepository} from '../storage'
import {HttpError,MobileAuth} from './auth'
import {MobileSockets} from './ws'
import {MobileRoutes,type MobileServices} from './routes'

const headers={
 'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',
 'Content-Security-Policy':"default-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
 'Cache-Control':'no-store'
}
const rawHeaders=Object.entries(headers).map(([k,v])=>k+': '+v+'\r\n').join('')
const types:Record<string,string>={html:'text/html',webmanifest:'application/manifest+json',js:'text/javascript',css:'text/css',svg:'image/svg+xml',png:'image/png'}
const prefix='/api/mobile/v1'
export function validateConfig(c:MobileBridgeConfig){
 if(!c||typeof c.enabled!=='boolean'||!Number.isInteger(c.port)||c.port<1||c.port>65535||!['lan','tailscale','loopback'].includes(c.bindMode)||Object.keys(c).some(k=>!['enabled','port','bindMode'].includes(k)))throw new Error('移动端伴侣配置无效')
 return c
}
export function binding(mode:MobileBridgeConfig['bindMode'],interfaces=networkInterfaces()){
 const ips=Object.values(interfaces).flat().filter(i=>i&&!i.internal&&i.family==='IPv4').map(i=>i!.address)
 if(mode==='lan')return {host:'0.0.0.0',ips}
 const host=mode==='loopback'?'127.0.0.1':ips.find(ip=>ip.startsWith('100.')&&Number(ip.split('.')[1])>=64&&Number(ip.split('.')[1])<=127)
 if(!host)throw new Error('未找到 Tailscale IPv4 地址，请先连接 Tailscale')
 return {host,ips:[host]}
}
function sameOrigin(req:IncomingMessage){
 const {host,origin}=req.headers
 if(!host||origin!==undefined&&origin!=='http://'+host&&origin!=='https://'+host)throw new HttpError(403,'FORBIDDEN')
}
async function body(req:IncomingMessage){
 let size=0;const chunks:Buffer[]=[]
 for await(const chunk of req.iterator({destroyOnReturn:false})){
 size+=chunk.length
 if(size>524288)throw new HttpError(413,'BODY_TOO_LARGE')
 chunks.push(chunk)
 }
 if(!size)return {}
 try{
 const obj:unknown=JSON.parse(Buffer.concat(chunks).toString())
 if(obj&&typeof obj==='object'&&!Array.isArray(obj))return obj as Record<string,unknown>
 }catch{}
 throw new HttpError(400,'INVALID_JSON')
}
export class MobileBridgeServer {
 readonly auth:MobileAuth
 private sockets=new MobileSockets()
 private routes:MobileRoutes
 private server?:Server
 private state:MobileBridgeStatus={config:DEFAULT_APP_SETTINGS['mobileBridge.config'],running:false,urls:[]}
 private queue:Promise<unknown>=Promise.resolve()
 constructor(devices:MobileDevicesRepository,s:MobileServices,private version:string,private root=join(__dirname,'../mobile')){
 this.auth=new MobileAuth(devices)
 this.routes=new MobileRoutes(s,e=>this.broadcast(e))
 }
 status(){return this.state}
 broadcast(e:MobileWsEvent){this.sockets.broadcast(e)}
 createPairingCode(url=this.state.urls[0]){
 if(!this.state.running||!url)throw new Error('请先启动服务并选择连接地址')
 const origin=new URL(url)
 if(!this.state.urls.includes(url)&&(origin.protocol!=='https:'||url!==origin.origin))throw new Error('请填写 HTTPS 隧道源地址')
 return this.auth.create(origin.origin)
 }
 async revoke(id?:string){
 if(id===undefined)this.auth.clear()
 this.sockets.disconnect(id)
 await this.auth.devices.revoke(id)
 }
 configure(c:MobileBridgeConfig){
 const run=this.queue.then(()=>this.apply(validateConfig(c)))
 this.queue=run.catch(()=>{})
 return run
 }
 async stop(){
 const old=this.server;this.server=undefined
 this.auth.clear();this.sockets.disconnect()
 this.state={config:{...this.state.config,enabled:false},running:false,urls:[]}
 if(old)await new Promise<void>(resolve=>{old.close(()=>resolve());old.closeAllConnections()})
 }
 private async apply(c:MobileBridgeConfig){
 await this.stop()
 this.state={config:c,running:false,urls:[]}
 if(!c.enabled)return this.state
 try{
 const {host,ips}=binding(c.bindMode)
 const server=createServer((req,res)=>{
 for(const [k,v] of Object.entries(headers))res.setHeader(k,v)
 void this.request(req,res).catch(e=>{
 req.resume()
 const err=e instanceof HttpError?e:new HttpError(500,'SERVICE_ERROR')
 if(err.status===413)res.setHeader('Connection','close')
 this.json(res,err.status,sanitizeJsonValue({code:err.code,latest:err.latest}))
 })
 })
 server.on('upgrade',(req,socket,head)=>{
 socket.on('error',()=>socket.destroy())
 try{sameOrigin(req);this.sockets.upgrade(req,socket,head,this.auth,rawHeaders)}
 catch(e){socket.end('HTTP/1.1 '+(e instanceof HttpError?e.status:400)+' Rejected\r\n'+rawHeaders+'Connection: close\r\n\r\n')}
 })
 server.on('clientError',(_,socket)=>{if(socket.writable)socket.end('HTTP/1.1 400 Bad Request\r\n'+rawHeaders+'Connection: close\r\n\r\n')})
 this.server=server
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(c.port,host,resolve)})
 this.state={config:c,running:true,urls:ips.map(ip=>'http://'+ip+':'+c.port)}
 return this.state
 }catch(e){
 this.state.error=e instanceof Error&&e.message.includes('Tailscale')?'未找到 Tailscale IPv4 地址，请先连接 Tailscale':'无法监听，请检查端口占用和权限'
 throw new Error(this.state.error)
 }
 }
 private json(res:ServerResponse,status:number,data:unknown){
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
 res.end(JSON.stringify(data))
 }
 private async request(req:IncomingMessage,res:ServerResponse){
 sameOrigin(req)
 const method=req.method!,ip=req.socket.remoteAddress!
 const raw=req.url??''
 if(!raw.startsWith('/')||raw.startsWith('//')||raw.includes('\\')||raw.includes('..'))throw new HttpError(400,'INVALID_PATH')
 const {pathname,searchParams}=new URL(raw,'http://localhost')
 if(Number(req.headers['content-length'])>524288)throw new HttpError(413,'BODY_TOO_LARGE')
 if(!pathname.startsWith(prefix+'/')){
 const file=pathname==='/'?'index.html':pathname.slice(1)
 if(method!=='GET'||! /^(index\.html|manifest\.webmanifest|sw\.js|icon(?:-\d+)?\.(?:png|svg)|assets\/[\w-]+\.(?:css|js|webmanifest|png))$/.test(file))throw new HttpError(404,'NOT_FOUND')
 const data=await readFile(join(this.root,file)).catch(()=>{throw new HttpError(404,'NOT_FOUND')})
 res.writeHead(200,{'Content-Type':types[file.split('.').pop()!]});res.end(data);return
 }
 const path=pathname.slice(prefix.length)
 if(method==='GET'&&path==='/health')return this.json(res,200,{ok:true,app:'DailyPulse',version:this.version})
 if(method==='POST'&&path==='/pair'){
 const b=await body(req)
 return this.json(res,200,await this.auth.pair(ip,b.pairCode,b.deviceName))
 }
 const id=this.auth.require(ip,req.headers.authorization)
 const b=await body(req)
 // A device may have been revoked during a slow upload.
 if(req.headers['content-length']||req.headers['transfer-encoding'])this.auth.require(ip,req.headers.authorization)
 if(method==='POST'&&path==='/logout'){await this.revoke(id);return this.json(res,200,{ok:true})}
 const result=await this.routes.handle(method,path,searchParams,b)
 this.json(res,path.startsWith('/pipeline/')?202:200,sanitizeJsonValue(result))
 }
}
