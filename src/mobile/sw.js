const cacheName='daily-pulse-__VERSION__'
const files=__FILES__
self.addEventListener('install',event=>event.waitUntil(caches.open(cacheName).then(cache=>cache.addAll(files))))
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('daily-pulse-')&&k!==cacheName).map(k=>caches.delete(k))))))
self.addEventListener('fetch',event=>{
 const url=new URL(event.request.url)
 if(event.request.method==='GET'&&url.origin===location.origin&&files.includes(url.pathname)&&!url.search){
 event.respondWith(caches.open(cacheName).then(async cache=>await cache.match(url.pathname)||fetch(event.request)))
 }
})
