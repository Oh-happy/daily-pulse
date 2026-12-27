import {useState,useEffect} from 'react'
import type {MobileBridgeStatus,MobilePairingPayload,MobileDeviceRecord,MobileBindMode} from '@shared/types'
import {api,ipc,Action,report,stamp} from './ui'
import {pairingQr} from '../lib/qr-svg'

export function MobileBridgeSettings(){
 const bridge=api.mobileBridge
 const [status,setStatus]=useState<MobileBridgeStatus>()
 const [devices,setDevices]=useState<MobileDeviceRecord[]>([])
 const [pair,setPair]=useState<MobilePairingPayload>()
 const [url,setUrl]=useState('')
 const [qr,setQr]=useState('')
 async function refresh(){
 setDevices((await ipc(bridge.listDevices())).filter(d=>!d.revokedAt))
 }
 function load(next:MobileBridgeStatus){
 setStatus(next);setPair(undefined);setUrl(next.urls[0]??'')
 }
 useEffect(()=>{void ipc(bridge.getStatus()).then(load).catch(report);void refresh().catch(report)},[])
 useEffect(()=>{
 if(!pair)return
 const timer=setInterval(async()=>{
 try{
 const active=(await ipc(bridge.listDevices())).filter(d=>!d.revokedAt)
 if(Date.now()>=pair.expiresAt||active.some(d=>!devices.some(old=>old.id===d.id))){setDevices(active);setPair(undefined)}
 }catch(e){report(e)}
 },2000)
 return ()=>clearInterval(timer)
 },[pair,devices])
 if(!status)return null
 const {config,running}=status
 return <section><h2>移动端伴侣 · {running?'已启动':'已关闭'}</h2>
 <p>推荐 Tailscale 私有网络。回环地址仅供本机或 HTTPS 隧道使用。手机安装及离线缓存建议使用 HTTPS。</p>
 <div className="row">
 <label>绑定模式 <select disabled={running} value={config.bindMode} onChange={e=>setStatus({...status,config:{...config,bindMode:e.target.value as MobileBindMode}})}>
 <option value="loopback">本机回环</option><option value="tailscale">Tailscale 私有内网</option><option value="lan">局域网</option></select></label>
 <label>端口 <input disabled={running} type="number" min="1" max="65535" value={config.port} onChange={e=>setStatus({...status,config:{...config,port:Number(e.target.value)}})}/></label>
 <Action run={async()=>load(await ipc(running||config.enabled?bridge.stop():bridge.start(config)))}>{running||config.enabled?'关闭服务':'开启服务'}</Action></div>
 {config.bindMode==='lan'&&<p role="alert">警告：监听所有网卡（0.0.0.0），HTTP 明文传输。请仅在可信局域网使用，并设置防火墙，切勿转发公网端口。</p>}
 {status.error&&<p role="alert">{status.error}</p>}
 {running&&<><div className="row">
 <label>连接地址 <input list="mobile-urls" value={url} placeholder="HTTPS 隧道源地址" onChange={e=>{setUrl(e.target.value);setPair(undefined)}}/></label>
 <datalist id="mobile-urls">{status.urls.map(u=><option key={u}>{u}</option>)}</datalist>
 <Action run={async()=>{
 setPair(undefined)
 const next=await ipc(bridge.createPairingCode(url.trim().replace(/\/$/,'')))
 setPair(next);setQr(pairingQr(next.url));await refresh()
 }}>生成配对二维码</Action></div>
 {pair&&<div>{qr?<img width={245} height={245} alt="手机扫码配对" src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(qr)}/>:<p>无法生成二维码，请在手机打开连接地址并输入手动配对码。</p>}<p>核对码 <b>{pair.confirmationCode}</b> · 5 分钟内单次有效，请勿分享</p><input readOnly value={pair.pairCode} onFocus={e=>e.target.select()} aria-label="手动配对码"/></div>}</>}
 <div className="row"><h3>已配对手机</h3><Action run={refresh}>刷新</Action><Action run={async()=>{if(confirm('吊销所有手机和待用配对码？')){await ipc(bridge.revokeAllDevices());setPair(undefined);await refresh()}}}>吊销全部</Action></div>
 {devices.map(d=><div className="row" key={d.id}><b>{d.deviceName}</b> {d.lastIp} · 最近 {stamp(d.lastSeenAt)} <Action run={async()=>{await ipc(bridge.revokeDevice(d.id));await refresh()}}>吊销</Action></div>)}
 </section>
}
