import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
export default defineConfig({
 root:resolve('src/mobile'),publicDir:"public",
 plugins:[react(),{name:'mobile-shell',closeBundle(){
 const out=resolve('out/mobile')
 const files=['/','/index.html','/manifest.webmanifest','/icon-192.png','/icon-512.png',...fs.readdirSync(out+'/assets').map(f=>'/assets/'+f)]
 const version=createHash('sha256')
 for(const f of files.slice(1)){
 if(f==='/manifest.webmanifest')fs.copyFileSync(resolve('src/mobile'+f),out+f)
 version.update(fs.readFileSync(out+f))
 }
 fs.writeFileSync(out+'/sw.js',fs.readFileSync('src/mobile/sw.js','utf8').replace('__VERSION__',version.digest('hex')).replace('__FILES__',JSON.stringify(files)))
 }}],build:{outDir:resolve('out/mobile'),emptyOutDir:true}
})
