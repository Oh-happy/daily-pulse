import type {MobileDeviceRecord} from '@shared/types'
import type {DailyPulseDatabase} from '../database'
const fields='id, device_name deviceName, created_at createdAt, last_seen_at lastSeenAt, last_ip lastIp, revoked_at revokedAt'
export class MobileDevicesRepository {
 constructor(private db:DailyPulseDatabase){}
 list(){return this.db.all<MobileDeviceRecord>('SELECT '+fields+' FROM mobile_devices ORDER BY created_at DESC')}
 async add(id:string,name:string,hash:string,ip:string){
 const now=new Date().toISOString()
 this.db.run('INSERT INTO mobile_devices(id,device_name,token_hash,created_at,last_seen_at,last_ip) VALUES(?,?,?,?,?,?)',[id,name,hash,now,now,ip])
 await this.db.persist()
 }
 authenticate(hash:string,ip:string){
 const device=this.db.get<MobileDeviceRecord>('SELECT '+fields+' FROM mobile_devices WHERE token_hash=? AND revoked_at IS NULL',[hash])
 if(device && (device.lastIp!==ip || Date.now()-Date.parse(device.lastSeenAt)>30000)){
 this.db.run('UPDATE mobile_devices SET last_seen_at=?, last_ip=? WHERE id=?',[new Date().toISOString(),ip,device.id])
 }
 return device?.id
 }
 async revoke(id?:string){
 this.db.run('UPDATE mobile_devices SET revoked_at=? WHERE revoked_at IS NULL'+(id===undefined?'':' AND id=?'),[new Date().toISOString(),...(id===undefined?[]:[id])])
 await this.db.persist()
 }
}
