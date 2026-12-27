export type MobileBindMode = 'loopback' | 'tailscale' | 'lan';
export interface MobileBridgeConfig { enabled:boolean; port:number; bindMode:MobileBindMode }
export interface MobileDeviceRecord { id:string; deviceName:string; createdAt:string; lastSeenAt:string; lastIp:string|null; revokedAt:string|null }
export interface MobileBridgeStatus { config:MobileBridgeConfig; running:boolean; urls:string[]; error?:string }
export interface MobilePairingPayload { pairCode:string; confirmationCode:string; expiresAt:number; url:string }
export interface MobileWsEvent {
 type:'pipeline:progress'|'pipeline:completed'|'scheduler:runUpdated'|'notes:changed'|'markdown:fileChanged'|'vaultSync:statusChanged';
 payload:unknown
}
