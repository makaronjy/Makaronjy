/* ═══════════════════════════════════════════
   مكرونجي — Service Worker (v18)
   v18: • رفع اسم الكاش mk-v18 → حذف الكاش القديم إلزامياً عند التنشيط
        • التخزين المسبق عبر fetch(cache:'reload') → لا يسحب من كاش HTTP المتصفح
        • احتياط ignoreSearch عند انقطاع الشبكة → يعمل عبر إصدارات ?v=
        • إضافة mk-snd.js للأساسيات (مشرف/سائق/تتبع)
        • شبكة‑أولاً صارم لـ HTML/JS/CSS/JSON + تخزين الناجح فقط
   v17: تخزين باسم الصفحة + سلسلة احتياط Promise + لا تخزين فاشل + skipWaiting
   ═══════════════════════════════════════════ */
const CACHE='mk-v18';
const CORE=[
  'index.html','login.html','supervisor.html','driver.html','track.html',
  'app.js','cloud.js','menu.js','settings.js','i18n.js','i18n-staff.js','mk-snd.js',
  'style.css','manifest.json',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://fonts.googleapis.com/css2?family=Cairo:wght@400;700;800;900&family=Aref+Ruqaa:wght@700&display=swap',
  'img/logo.png','img/bg.png','img/welcome.png','img/closed.png','img/icon-192.png'
];
const ADMIN_ASSETS=['admin.html','admin-core.js','admin-tabs.js','admin-i18n.js'];
self.addEventListener('install',e=>{
  e.waitUntil(caches.open(CACHE).then(c=>Promise.all(CORE.map(u=>fetch(u,{cache:'reload'}).then(r=>{if(r&&r.ok)return c.put(u,r.clone());}).catch(()=>{})))));
  self.skipWaiting();
});
self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))));
  self.clients.claim();
});
function navKey(p){if(p==='/'||p===''||/\/index\.html$/i.test(p))return'index.html';return p.replace(/^\/+/,'');}
function isHtmlResponse(r){if(!r||!r.ok)return false;return((r.headers.get('Content-Type')||'').toLowerCase().indexOf('text/html')>=0);}
function putSafe(k,r){if(!r||!r.ok)return;const c=r.clone();caches.open(CACHE).then(x=>x.put(k,c)).catch(()=>{});}
function netFirst(req,key){return fetch(req).then(r=>{if(isHtmlResponse(r))putSafe(key||req,r);return r;}).catch(()=>caches.match(key||req).then(h=>h||caches.match(req,{ignoreSearch:true})));}
self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method!=='GET')return;
  const url=new URL(req.url);
  if(url.origin!==self.location.origin){
    if(url.hostname==='unpkg.com'||url.hostname==='fonts.googleapis.com'||url.hostname==='fonts.gstatic.com'||url.hostname==='tile.openstreetmap.org'){
      e.respondWith(caches.match(req).then(hit=>hit||fetch(req).then(r=>{if(r&&r.ok){const c=r.clone();caches.open(CACHE).then(x=>x.put(req,c));}return r;}).catch(()=>caches.match(req))));
    }
    return;
  }
  if(url.search.includes('live=')||req.cache==='no-store'){e.respondWith(fetch(req));return;}
  if(url.pathname==='/track.html'){e.respondWith(fetch(req).then(r=>{if(isHtmlResponse(r))putSafe('track.html',r);return r;}).catch(()=>caches.match('track.html').then(h=>h||caches.match('index.html'))));return;}
  if(url.pathname==='/login.html'||url.pathname==='/supervisor.html'||url.pathname==='/driver.html'){e.respondWith(netFirst(req,req));return;}
  if(url.pathname==='/admin.html'){e.respondWith(netFirst(req,'admin.html'));return;}
  if(req.mode==='navigate'){const key=navKey(url.pathname);e.respondWith(fetch(req).then(r=>{if(isHtmlResponse(r))putSafe(key,r);return r;}).catch(()=>caches.match(key).then(h=>h||caches.match('index.html'))));return;}
  if(/\.(js|css|json)(\?|$)/i.test(url.pathname)){e.respondWith(fetch(req).then(r=>{if(r&&r.ok){const c=r.clone();caches.open(CACHE).then(x=>x.put(req,c));}return r;}).catch(()=>caches.match(req).then(h=>h||caches.match(req,{ignoreSearch:true}))));return;}
  e.respondWith(caches.match(req).then(hit=>hit||fetch(req).then(r=>{if(r&&r.ok){const c=r.clone();caches.open(CACHE).then(x=>x.put(req,c));}return r;})));
});
self.addEventListener('message',e=>{
  if(!e.data)return;
  if(e.data.type==='CLEAR_IMG_CACHE'){caches.open(CACHE).then(c=>c.keys().then(keys=>keys.forEach(k=>{if(k.url.includes('img/items/')||k.url.includes('img/banners/'))c.delete(k);})));return;}
  if(e.data.type==='SKIP_WAITING'){self.skipWaiting();return;}
});
/* ===== END sw.js (v18) ===== */
