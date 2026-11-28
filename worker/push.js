/* ===== push-client.js — اشتراك Web Push + إرشاد تثبيت آيفون ===== */
(function(){
var API='https://makaronjy-api.makaronjy.workers.dev';
function u8(b64){b64=b64.replace(/-/g,'+').replace(/_/g,'/');while(b64.length%4)b64+='=';var b=atob(b64);var u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u;}
function ctx(){var p=location.pathname,q=new URLSearchParams(location.search);
if(p.indexOf('supervisor')>=0){var u={};try{u=JSON.parse(localStorage.getItem('mk_staff_user')||'{}');}catch(e){}return{role:'supervisor',branch_id:u.branchId||null};}
if(p.indexOf('driver')>=0){var m={};try{m=JSON.parse(localStorage.getItem('mk_driver_me')||'{}');}catch(e){}return{role:'driver',branch_id:m.branchId||null};}
if(p.indexOf('track')>=0)return{role:'customer',order_number:q.get('order')};
if(p.indexOf('admin')>=0)return{role:'admin'};
return null;}
function post(s,c){var j=s.toJSON();return fetch(API+'/api/push/subscribe',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({role:c.role,branch_id:c.branch_id||null,order_number:c.order_number||null,subscription:{endpoint:j.endpoint,keys:j.keys}})}).catch(function(){});}
async function sub(){if(!('serviceWorker' in navigator)||!('PushManager' in window))return;var c=ctx();if(!c)return;try{var reg=await navigator.serviceWorker.ready;var perm=Notification.permission;if(perm==='default')perm=await Notification.requestPermission();if(perm!=='granted')return;var ex=await reg.pushManager.getSubscription();if(ex){await post(ex,c);return;}var r=await fetch(API+'/api/push/vapid-public',{cache:'no-store'});var j=await r.json();var s=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:u8(j.publicKey)});await post(s,c);}catch(e){}}
document.addEventListener('pointerdown',function once(){document.removeEventListener('pointerdown',once);sub();},{once:true});
var isIOS=/iphone|ipad|ipod/i.test(navigator.userAgent);var stand=(navigator.standalone===true)||matchMedia('(display-mode: standalone)').matches;
if(isIOS&&!stand){var d=document.createElement('div');d.style.cssText='position:fixed;bottom:0;left:0;right:0;background:#5a1830;color:#fff;padding:.7rem .9rem;font-size:.75rem;font-weight:800;z-index:99999;text-align:center;line-height:1.7';d.innerHTML='📲 لتصلك الإشعارات والشاشة مقفلة على آيفون: اضغط مشاركة ⬆️ ثم «إضافة إلى الشاشة الرئيسية» ثم افتح التطبيق من الأيقونة.';document.body.appendChild(d);setTimeout(function(){d.remove();},12000);}
})();
/* ===== END push-client.js ===== */
