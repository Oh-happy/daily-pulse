import {createHash} from 'node:crypto'
import type {IncomingMessage} from 'node:http'
import type {Duplex} from 'node:stream'
import {isUtf8} from 'node:buffer'
import {sanitizeJsonValue,type MobileWsEvent} from '@shared/types'
import {HttpError,type MobileAuth} from './auth'

const limit=512*1024
function frame(op:number,body:Buffer=Buffer.alloc(0)){
 const n=body.length
 const header=Buffer.alloc(n<126?2:n<=65535?4:10)
 header[0]=128|op
 header[1]=n<126?n:n<=65535?126:127
 if(header.length===4)header.writeUInt16BE(n,2)
 if(header.length===10)header.writeBigUInt64BE(BigInt(n),2)
 return Buffer.concat([header,body])
}

class Peer {
 alive=true
 private input:Buffer=Buffer.alloc(0)
 private fragments?:Buffer[]
 private size=0
 constructor(readonly socket:Duplex,readonly id:string){}
 send(data:Buffer){
 if(this.socket.writableLength>limit)this.socket.destroy()
 else this.socket.write(data)
 }
 close(body:Buffer=Buffer.from([3,232])){
 this.socket.end(frame(8,body))
 const timer=setTimeout(()=>this.socket.destroy(),1000)
 timer.unref()
 this.socket.once('close',()=>clearTimeout(timer))
 }
 // Only accept UTF-8 text. This channel has no inbound commands.
 read(chunk:Buffer){
 this.input=Buffer.concat([this.input,chunk])
 while(this.input.length>=2&&!this.socket.writableEnded){
 const b=this.input, fin=!!(b[0]&128),op=b[0]&15
 let n=b[1]&127, pos=2
 if((b[0]&112)||!(b[1]&128)||![0,1,8,9,10].includes(op)||(op>=8&&(!fin||n>125)))return this.close(Buffer.from([3,234]))
 if(n===126){
 if(b.length<4)return
 n=b.readUInt16BE(2);pos=4
 if(n<126)return this.close(Buffer.from([3,234]))
 }else if(n===127){
 if(b.length<10)return
 n=Number(b.readBigUInt64BE(2));pos=10
 if(n<65536)return this.close(Buffer.from([3,234]))
 }
 if(n>limit|| (op<8 && n+this.size>limit))return this.close(Buffer.from([3,241]))
 if(b.length<pos+4+n)return
 const body=b.subarray(pos+4,pos+4+n)
 for(let i=0;i<n;i++)body[i]^=b[pos+(i%4)]
 this.input=b.subarray(pos+4+n)
 if(op===8){
 if(n===1)return this.close(Buffer.from([3,234]))
 if(n>=2){
 const code=body.readUInt16BE()
 if(code<1000||[1004,1005,1006].includes(code)||(code>1014&&code<3000)||code>=5000)return this.close(Buffer.from([3,234]))
 if(!isUtf8(body.subarray(2)))return this.close(Buffer.from([3,239]))
 }
 return this.close(body)
 }
 if(op===9)this.send(frame(10,body))
 else if(op===10)this.alive=true
 else {
 if((op===0)!==!!this.fragments)return this.close(Buffer.from([3,234]))
 this.fragments??=[]
 if(this.fragments.length>=4096)return this.close(Buffer.from([3,241]))
 this.fragments.push(body);this.size+=n
 if(fin){
 if(!isUtf8(Buffer.concat(this.fragments)))return this.close(Buffer.from([3,239]))
 this.fragments=undefined;this.size=0
 }
 }
 }
 }
}
export class MobileSockets {
 private peers=new Set<Peer>()
 private timer?:NodeJS.Timeout
 upgrade(req:IncomingMessage,socket:Duplex,head:Buffer,auth:MobileAuth,headers:string){
 if(req.url!=='/ws/mobile/v1')throw new HttpError(400,'INVALID_WS_PATH')
 const h=req.headers,key=h['sec-websocket-key']
 const protocols=h['sec-websocket-protocol']?.split(',').map(p=>p.trim())??[]
 const protocol=protocols.includes('dailypulse.v1')
 const token=protocol&&protocols.find(p=>p.startsWith('dp-token.'))?.slice(9)
 const id=auth.require(req.socket.remoteAddress!,h.authorization||(token?'Bearer '+token:undefined))
 if(h.upgrade?.toLowerCase()!=='websocket'||h['sec-websocket-version']!=='13'||!key||!/^([\w+/]{22})==$/.test(key)|| (protocols.length&&!protocol))throw new HttpError(400,'INVALID_HANDSHAKE')
 const accept=createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
 socket.write('HTTP/1.1 101 Switching Protocols\r\n'+headers+'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n'+(protocol?'Sec-WebSocket-Protocol: dailypulse.v1\r\n':'')+'\r\n')
 const peer=new Peer(socket,id)
 this.peers.add(peer)
 socket.on('close',()=>{this.peers.delete(peer);if(!this.peers.size){clearInterval(this.timer);this.timer=undefined}})
 socket.on('end',()=>socket.destroy())
 socket.on('data',chunk=>peer.read(chunk))
 if(head.length)peer.read(head)
 this.timer??=setInterval(()=>{
 for(const p of this.peers){
 if(!p.alive)p.socket.destroy()
 else {p.alive=false;p.send(frame(9))}
 }
 },30000)
 }
 broadcast(event:MobileWsEvent){
 if(!this.peers.size)return
 const data=frame(1,Buffer.from(JSON.stringify(sanitizeJsonValue(event))))
 for(const p of this.peers)p.send(data)
 }
 disconnect(id?:string){
 for(const p of this.peers)if(id===undefined||id===p.id){this.peers.delete(p);p.close()}
 if(!this.peers.size){clearInterval(this.timer);this.timer=undefined}
 }
}
