import {IPC_CHANNELS as C} from '@shared/ipc/channels'
import type {MobileBridgeConfig} from '@shared/types'
import {DEFAULT_APP_SETTINGS} from '@shared/constants/defaults'
import {validateConfig} from '../mobile-bridge'
import {trackRegisteredChannel as track,wrapIpc,type IpcDependencies} from './index'

const key='mobileBridge.config'
export async function updateMobileConfig(deps:IpcDependencies,config:MobileBridgeConfig){
 validateConfig(config)
 const bridge=deps.mobileBridge
 if(!bridge)throw new Error('移动端伴侣未初始化')
 const prev=deps.settingsRepo.getSection(key,DEFAULT_APP_SETTINGS[key])
 try{
 await bridge.configure(config)
 return await deps.settingsRepo.setSection(key,config)
 }catch(e){
 await bridge.configure(prev).catch(()=>{})
 throw e
 }
}
export function registerMobileBridgeIpcHandlers(deps:IpcDependencies){
 const bridge=deps.mobileBridge!
 wrapIpc(track(C.MOBILE_BRIDGE_GET_STATUS),()=>bridge.status())
 wrapIpc(track(C.MOBILE_BRIDGE_START),async(_,config:MobileBridgeConfig)=>{
 await updateMobileConfig(deps,{...config,enabled:true});return bridge.status()
 })
 wrapIpc(track(C.MOBILE_BRIDGE_STOP),async()=>{
 await updateMobileConfig(deps,{...bridge.status().config,enabled:false});return bridge.status()
 })
 wrapIpc(track(C.MOBILE_BRIDGE_CREATE_PAIRING_CODE),(_,url?:string)=>bridge.createPairingCode(url))
 wrapIpc(track(C.MOBILE_BRIDGE_LIST_DEVICES),()=>bridge.auth.devices.list())
 wrapIpc(track(C.MOBILE_BRIDGE_REVOKE_DEVICE),(_,id:string)=>{
 if(typeof id!=='string'||!id.trim())throw new Error('无效设备')
 return bridge.revoke(id)
 })
 wrapIpc(track(C.MOBILE_BRIDGE_REVOKE_ALL_DEVICES),()=>bridge.revoke())
}
