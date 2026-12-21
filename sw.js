// Offline support. Change CACHE's version number whenever you update index.html so phones pick up the new file.
// Pages and app files: the newest copy first (up to 4 seconds), else the saved copy, so updates show right away
// and the form still opens with no signal. Pictures: the saved copy first.
const CACHE='tsr-v25',CORE=['./','index.html','help.html','manifest.webmanifest','icon-192.png','icon-512.png','boreal-signin.js'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==CACHE).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
const fresh=(r,key)=>new Promise(res=>{let done=false;const end=x=>{if(!done){done=true;res(x)}};
  const saved=()=>caches.match(key||r,{ignoreSearch:true});
  const t=setTimeout(()=>saved().then(h=>{if(h)end(h)}),4000);
  fetch(r).then(x=>{if(x.ok){const c=x.clone();caches.open(CACHE).then(k=>k.put(key||r,c))}clearTimeout(t);end(x)})
    .catch(()=>saved().then(h=>{clearTimeout(t);end(h||Response.error())}))});
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);
if(r.method!=='GET'||u.origin!==location.origin)return;
if(r.mode==='navigate'){e.respondWith(fresh(r,'index.html'));return}
if(/\.(js|html|webmanifest)$/.test(u.pathname)){e.respondWith(fresh(r));return}
e.respondWith(caches.match(r).then(h=>{const n=fetch(r).then(x=>{if(x.ok){const c=x.clone();caches.open(CACHE).then(k=>k.put(r,c))}return x}).catch(()=>h);return h||n}))});
