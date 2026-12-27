import {it,expect,vi,afterEach} from 'vitest'
import {MobileAuth} from '@main/mobile-bridge/auth'
import type {MobileDevicesRepository} from '@main/storage'
import {binding,validateConfig} from '@main/mobile-bridge'
import {qrMatrix,qrSvg} from '../../../src/renderer/lib/qr-svg'
const make=()=>new MobileAuth({add:vi.fn()} as unknown as MobileDevicesRepository)
afterEach(()=>vi.restoreAllMocks())
it('issues fragment-only QR links with six-digit cross-check and atomically consumes the code',async()=>{
 const auth=make(),p=auth.create('http://localhost:38420')
 expect(p.pairCode).toMatch(/^[a-f0-9]{64}$/)
 expect(p.confirmationCode).toMatch(/^\d{6}$/)
 expect(p.url).toBe('http://localhost:38420/#pair='+p.pairCode)
 const first=auth.pair('a',p.pairCode,'phone')
 await expect(auth.pair('a',p.pairCode,'phone')).rejects.toMatchObject({status:401})
 expect((await first).deviceToken).toMatch(/^[a-f0-9]{64}$/)
})
it('expires at exactly five minutes and invalidates replaced codes',async()=>{
 const now=vi.spyOn(Date,'now').mockReturnValue(10),a=make()
 const old=a.create('http://localhost'),p=a.create('http://localhost')
 await expect(a.pair('a',old.pairCode,'a')).rejects.toMatchObject({status:401})
 now.mockReturnValue(300010)
 await expect(a.pair('a',p.pairCode,'a')).rejects.toMatchObject({status:401})
})
it('limits five failed attempts per IP in a sliding minute',async()=>{
 const now=vi.spyOn(Date,'now').mockReturnValue(10),a=make()
 for(let i=0;i<5;i++)await expect(a.pair('a','bad','a')).rejects.toMatchObject({status:401})
 await expect(a.pair('a','bad','a')).rejects.toMatchObject({status:429})
 await expect(a.pair('b','bad','a')).rejects.toMatchObject({status:401})
 now.mockReturnValue(60010)
 await expect(a.pair('a','bad','a')).rejects.toMatchObject({status:401})
})
it('binds only to explicit addresses and never falls back for missing Tailscale',()=>{
 expect(binding('loopback',{}).host).toBe('127.0.0.1')
 expect(binding('lan',{}).host).toBe('0.0.0.0')
 const net=(address:string)=>({test:[{address,netmask:"",mac:"",cidr:null,internal:false,family:'IPv4'}]} as ReturnType<typeof import('node:os').networkInterfaces>)
 for(const ip of ['100.63.255.255','100.128.0.0'])expect(()=>binding('tailscale',net(ip))).toThrow('Tailscale')
 for(const ip of ['100.64.0.1','100.127.255.255'])expect(binding('tailscale',net(ip)).host).toBe(ip)
 expect(()=>validateConfig({port:0,bindMode:'lan',enabled:true})).toThrow()
})
it('builds a local version 6 QR with quiet zone and no active content',()=>{
 const url='http://127.0.0.1:38420/#pair='+'a'.repeat(64)
 expect(qrMatrix(url).flat().every(v=>v===0||v===1)).toBe(true)
 expect(qrSvg(url)).toContain('0 0 49 49')
 expect(qrSvg(url)).not.toMatch(/href|script|pair=/)
 expect(()=>qrSvg('x'.repeat(135))).toThrow()
})

it('falls back to manual pairing when a pairing URL exceeds QR capacity',async()=>{
 const {pairingQr}=await import('../../../src/renderer/lib/qr-svg')
 expect(pairingQr('x'.repeat(134))).toContain('<svg')
 expect(pairingQr('x'.repeat(135))).toBe('')
})
