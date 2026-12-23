// Offline support. Change CACHE's version number whenever you update index.html so phones pick up the new file.
// Pages and app files: the newest copy first (up to 4 seconds), else the saved copy, so updates show right away
// and the form still opens with no signal. Pictures: the saved copy first.
const CACHE='tsr-v32',CORE=['./','index.html','help.html','lists.html','items.html','tech.css','tech.js','manifest.webmanifest','icon-192.png','icon-512.png','boreal-signin.js','badge.js'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==CACHE&&!/-photos$/.test(x)).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
const fresh=(r,key)=>new Promise(res=>{let done=false;const end=x=>{if(!done){done=true;res(x)}};
  const saved=()=>caches.match(key||r,{ignoreSearch:true});
  const t=setTimeout(()=>saved().then(h=>{if(h)end(h)}),4000);
  fetch(r).then(x=>{if(x.ok){const c=x.clone();caches.open(CACHE).then(k=>k.put(key||r,c))}clearTimeout(t);end(x)})
    .catch(()=>saved().then(h=>{clearTimeout(t);end(h||Response.error())}))});
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);
// Item photos from the Boreal API: saved on the phone the first time they show, so the form has them with no signal.
if(r.method==='GET'&&u.origin==='https://api.borealpd.com'&&u.pathname.startsWith('/trailer/photo/')){
  // Fetched in CORS mode (the API allows it) so the phone keeps a normal copy, not a padded opaque one.
  e.respondWith(caches.open(CACHE+'-photos').then(c=>c.match(u.href).then(h=>h||fetch(u.href,{mode:'cors',credentials:'omit'}).then(x=>{if(x.ok)c.put(u.href,x.clone());return x}).catch(()=>fetch(r)))));return}
if(r.method!=='GET'||u.origin!==location.origin)return;
// The form's address (/ or /index.html) is saved as index.html; the tech pages under their own names.
if(r.mode==='navigate'){const p=u.pathname.replace(/^\//,'');e.respondWith(fresh(r,/^(index\.html)?$/.test(p)?'index.html':p));return}
if(/\.(js|css|html|webmanifest)$/.test(u.pathname)){e.respondWith(fresh(r));return}
e.respondWith(caches.match(r).then(h=>{const n=fetch(r).then(x=>{if(x.ok){const c=x.clone();caches.open(CACHE).then(k=>k.put(r,c))}return x}).catch(()=>h);return h||n}))});
// Phone notifications from the Boreal API (turned on from "Your lists" on the form): e.g. "Your supply list was seen".
self.addEventListener('push',e=>{let m={};try{m=e.data?e.data.json():{}}catch(x){m={body:e.data&&e.data.text()}}
  e.waitUntil(self.registration.showNotification(m.title||'Trailer Lists',{body:m.body||'',tag:m.tag||undefined,icon:'icon-192.png',badge:'icon-192.png',data:{url:m.url||''}}))});
// A trailer notification opens this copy of the form (live or test); others open their own address.
self.addEventListener('notificationclick',e=>{e.notification.close();
  const t=e.notification.tag||'',u=/^trailer-/.test(t)||!e.notification.data.url?self.registration.scope:e.notification.data.url;
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(ws=>{const w=ws.find(x=>x.url.startsWith(self.registration.scope));
    if(w&&u===self.registration.scope)return w.focus();return clients.openWindow(u)}))});
