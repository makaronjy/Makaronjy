/* ═══════════════════════════════════════════
   مكرونجي — Service Worker (v19)
   v19: • Web Push: استقبال push وعرض إشعار النظام حتى مغلقاً/مقفل
        • notificationclick: فتح/تركيز الصفحة الصحيحة
        • pushsubscriptionchange: تجديد الاشتراك تلقائياً
        • PUSH_CTX: حفظ دور/فرع/طلب الاشتراك لتجديد صحيح
        • رفع الكاش mk-v19 (حذف القديم إلزامياً)
   v18: تخزين مسبق reload + احتياط ignoreSearch + شبكة‑أولاً صارم
   v17: تخزين باسم الصفحة + سلسلة احتياط Promise + لا تخزين فاشل + skipWaiting
   ═══════════════════════════════════════════ */
const CACHE='mk-v19';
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
let PUSH_CTX={role:'customer',branch_id:null,order_number:null};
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
/* ===== v19: Web Push ===== */
self.addEventListener('push',e=>{
  let d={};try{d=e.data.json();}catch(err){d={title:'مكرونجي',body:'تحديث جديد'};}
  e.waitUntil(self.registration.showNotification(d.title||'مكرونجي',{body:d.body||'',icon:'/img/icon-192.png',badge:'/img/icon-192.png',tag:d.tag||'mk',renotify:true,data:{url:d.url||'/'}}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const u=(e.notification.data&&e.notification.data.url)||'/';
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(ws=>{for(let i=0;i<ws.length;i++){if(ws[i].url.indexOf(u)>=0&&'focus' in ws[i])return ws[i].focus();}return clients.openWindow(u);}));
});
self.addEventListener('pushsubscriptionchange',e=>{
  e.waitUntil(fetch('/api/push/vapid-public',{cache:'no-store'}).then(r=>r.json()).then(j=>self.registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:j.publicKey})).then(s=>fetch('/api/push/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({role:PUSH_CTX.role,branch_id:PUSH_CTX.branch_id,order_number:PUSH_CTX.order_number,subscription:s.toJSON()})})).catch(()=>{}));
});
self.addEventListener('message',e=>{
  if(!e.data)return;
  if(e.data.type==='CLEAR_IMG_CACHE'){caches.open(CACHE).then(c=>c.keys().then(keys=>keys.forEach(k=>{if(k.url.includes('img/items/')||k.url.includes('img/banners/'))c.delete(k);})));return;}
  if(e.data.type==='SKIP_WAITING'){self.skipWaiting();return;}
  if(e.data.type==='PUSH_CTX'){PUSH_CTX={role:e.data.role||'customer',branch_id:e.data.branch_id||null,order_number:e.data.order_number||null};return;}
});
/* ===== END sw.js (v19) ===== */
