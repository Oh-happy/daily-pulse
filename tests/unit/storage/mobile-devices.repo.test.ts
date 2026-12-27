import {it,expect} from 'vitest'
import {createHash} from 'node:crypto'
import {DailyPulseDatabase,MobileDevicesRepository} from '@main/storage'
import {MobileAuth} from '@main/mobile-bridge/auth'
it('stores only a SHA-256 digest, updates IP and revokes one or all devices',async()=>{
 const db=await DailyPulseDatabase.open({filePath:':memory:'})
 try{
 const repo=new MobileDevicesRepository(db),auth=new MobileAuth(repo)
 const pair=()=>auth.pair('a',auth.create('http://localhost').pairCode,'phone')
 const a=await pair(),b=await pair()
 expect(JSON.stringify(db.all('SELECT * FROM mobile_devices'))).not.toContain(a.deviceToken)
 expect(db.get('SELECT token_hash FROM mobile_devices WHERE id=?',[a.deviceId])).toEqual({token_hash:createHash('sha256').update(a.deviceToken).digest('hex')})
 expect(auth.require('b','Bearer '+a.deviceToken)).toBe(a.deviceId)
 expect(repo.list().find(d=>d.id===a.deviceId)).toMatchObject({lastIp:'b'})
 expect(JSON.stringify(repo.list())).not.toContain('token')
 await repo.revoke(a.deviceId)
 expect(()=>auth.require('a','Bearer '+a.deviceToken)).toThrow()
 expect(auth.require('a','Bearer '+b.deviceToken)).toBe(b.deviceId)
 await repo.revoke()
 expect(()=>auth.require('a','Bearer '+b.deviceToken)).toThrow()
 }finally{await db.close()}
})
