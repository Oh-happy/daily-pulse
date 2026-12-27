import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {sanitizeSensitiveText, type MobilePairingPayload} from '@shared/types'
import type {MobileDevicesRepository} from '../storage'

export class HttpError extends Error {
 constructor(readonly status:number, readonly code:string,readonly latest?:unknown){super(code)}
}
const random=()=>randomBytes(32).toString('hex')
const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
export class MobileAuth {
 private pending?:MobilePairingPayload
 private failures=new Map<string,number[]>()
 constructor(readonly devices:MobileDevicesRepository){}
 clear(){this.pending=undefined}
 create(origin:string){
 const pairCode=random()
 return this.pending={pairCode,confirmationCode:String(parseInt(pairCode.slice(-8),16)%1000000).padStart(6,'0'),expiresAt:Date.now()+300000,url:origin+'/#pair='+pairCode}
 }
 async pair(ip:string,code:unknown,name:unknown){
 const now=Date.now()
 for(const [key,list] of this.failures)if(list[list.length-1]<=now-60000)this.failures.delete(key)
 const recent=(this.failures.get(ip)??[]).filter(t=>t>now-60000)
 if(recent.length>=5)throw new HttpError(429,'RATE_LIMITED')
 if(!this.pending||this.pending.expiresAt<=now||code!==this.pending.pairCode||typeof name!=='string'||!name.trim()||name.length>80){
 this.failures.set(ip,[...recent,now]);throw new HttpError(401,'INVALID_PAIR')
 }
 this.clear()
 const deviceToken=random(), deviceId=randomUUID(),deviceName=sanitizeSensitiveText(name.trim())
 await this.devices.add(deviceId,deviceName,hash(deviceToken),ip)
 return {deviceToken,deviceId,deviceName}
 }
 require(ip:string,header?:string){
 const token=/^Bearer ([a-f0-9]{64})$/i.exec(header??'')?.[1]
 const id=token&&this.devices.authenticate(hash(token),ip)
 if(!id)throw new HttpError(401,'UNAUTHORIZED')
 return id
 }
}
