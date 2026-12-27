// QR Model 2, version 6-L, byte mode. Two RS blocks of 68 data + 18 check bytes.
function multiply(x:number,y:number){
 let product=0
 while(y){
 if(y&1)product^=x
 x=(x<<1)^((x&128)?0x11d:0)
 y>>=1
 }
 return product
}
function parity(bytes:number[]){
 let poly=[1],root=1
 for(let i=0;i<18;i++){
 const next=[...poly,0]
 poly.forEach((v,j)=>next[j+1]^=multiply(v,root))
 poly=next;root=multiply(root,2)
 }
 const data=[...bytes,...Array(18).fill(0)]
 for(let i=0;i<bytes.length;i++){
 const factor=data[i]
 poly.forEach((v,j)=>data[i+j]^=multiply(v,factor))
 }
 return data.slice(bytes.length)
}
function codewords(text:string){
 const bytes=new TextEncoder().encode(text)
 if(bytes.length>134)throw new Error('配对地址过长，请使用较短域名')
 const data=[64|(bytes.length>>4)]
 let hi=bytes.length&15
 for(const b of bytes){data.push((hi<<4)|(b>>4));hi=b&15}
 data.push(hi<<4)
 for(let i=0;data.length<136;i++)data.push(i%2?17:236)
 const a=data.slice(0,68),b=data.slice(68)
 const checks=parity(b)
 return [...a.flatMap((v,i)=>[v,b[i]]),...parity(a).flatMap((v,i)=>[v,checks[i]])]
}
export function qrMatrix(text:string){
 const words=codewords(text)
 const m=Array.from({length:41},()=>Array<number>(41).fill(-1))
 for(let i=0;i<41;i++)m[6][i]=m[i][6]=1-i%2
 for(const [cx,cy] of [[3,3],[37,3],[3,37],[34,34]]){
 const align=cx===34,r=align?2:4
 for(let y=-r;y<=r;y++)for(let x=-r;x<=r;x++){
 const d=Math.max(Math.abs(x),Math.abs(y))
 if(m[cy+y]?.[cx+x]!==undefined)m[cy+y][cx+x]=Number(align?d!==1:d!==4&&d!==2)
 }
 }
 // L, mask 0, including BCH and format mask.
 for(let i=0;i<15;i++){
 const bit=(0x77c4>>i)&1
 if(i<8){m[i<6?i:i+1][8]=bit;m[8][40-i]=bit}
 else{m[8][i===8?7:14-i]=bit;m[26+i][8]=bit}
 }
 m[33][8]=1
 let bit=0,up=true
 for(let right=40;right>0;right-=2){
 if(right===6)right--
 for(let i=0;i<41;i++){
 const y=up?40-i:i
 for(const x of [right,right-1]){
 if(m[y][x]!==-1)continue
 m[y][x]=((words[bit>>3]>>(7-bit%8))&1)^Number((x+y)%2===0)
 bit++
 }
 }
 up=!up
 }
 return m
}
export function qrSvg(text:string){
 const path=qrMatrix(text).map((row,y)=>row.map((v,x)=>v?'M'+(x+4)+' '+(y+4)+'h1v1h-1z':'').join('')).join('')
 return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 49 49" shape-rendering="crispEdges"><rect width="49" height="49" fill="white"/><path d="'+path+'"/></svg>'
}

export function pairingQr(url: string) {
  try { return qrSvg(url); }
  catch { return ''; }
}
