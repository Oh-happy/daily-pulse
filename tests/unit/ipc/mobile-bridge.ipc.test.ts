import {it,expect,vi,afterEach} from 'vitest'
import {registerIpcHandlers,unregisterIpcHandlers,type IpcDependencies} from '@main/ipc'
import {DEFAULT_APP_SETTINGS} from '@shared/constants/defaults'
import type {IpcResult} from '@shared/types'
const handlers=vi.hoisted(()=>new Map<string,(e:unknown,...a:unknown[])=>Promise<IpcResult<unknown>>>())
vi.mock('electron',()=>({app:{},BrowserWindow:class{},ipcMain:{removeHandler:(k:string)=>handlers.delete(k),handle:(k:string,f:never)=>handlers.set(k,f)}}))
afterEach(unregisterIpcHandlers)
it('tracks desktop-only channels, validates config and distinguishes revoke-one from revoke-all',async()=>{
 const config=DEFAULT_APP_SETTINGS['mobileBridge.config']
 const bridge={status:()=>({config}),configure:vi.fn(),createPairingCode:vi.fn(),auth:{devices:{list:()=>[]}},revoke:vi.fn()}
 const setSection=vi.fn()
 registerIpcHandlers({mobileBridge:bridge,settingsRepo:{getSection:()=>config,setSection}} as unknown as IpcDependencies)
 const call=(name:string,...a:unknown[])=>handlers.get('mobileBridge:'+name)!({},...a)
 expect([...handlers.keys()].filter(k=>k.startsWith('mobileBridge:'))).toHaveLength(7)
 expect(await call('start',{...config,port:65536})).toMatchObject({ok:false})
 expect(await handlers.get('settings:updateSection')!({},'mobileBridge.config',{...config,bindMode:'any'})).toMatchObject({ok:false})
 expect(setSection).not.toHaveBeenCalled()
 await call('start',config)
 expect(setSection).toHaveBeenCalledWith('mobileBridge.config',{...config,enabled:true})
 await call('stop')
 expect(setSection).toHaveBeenLastCalledWith('mobileBridge.config',config)
 expect(await call('revokeDevice')).toMatchObject({ok:false})
 expect(bridge.revoke).not.toHaveBeenCalled()
 await call('revokeDevice','phone')
 await call('revokeAllDevices')
 expect(bridge.revoke.mock.calls).toEqual([['phone'],[]])
 unregisterIpcHandlers()
 expect(handlers.size).toBe(0)
})
