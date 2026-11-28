/* ===== mk-snd.js v3 — أصوات WebAudio + بطاقة تحكم + ربط تلقائي + Web Push subscribe ===== */
(function(){
'use strict';
var API='https://makaronjy-api.makaronjy.workers.dev';
var DEF={supervisor:{preset:'A',volume:0.9,repeat:true},driver:{preset:'B',volume:0.9,repeat:true},customer:{preset:'C',volume:0.8,repeat:false}};
var CFG=JSON.parse(JSON.stringify(DEF));
var ctx=null,unlocked=false,timers={};
function ac(){if(!ctx){try{ctx=new (window.AudioContext||window.webkitAudioContext)();}catch(e){ctx=null;}}if(ctx&&ctx.state==='suspended'){try{ctx.resume();}catch(e){}}return ctx;}
function unlock(){if(unlocked)return;unlocked=true;var c=ac();if(!c)return;try{var o=c.createOscillator(),g=c.createGain();g.gain.value=0.0001;o.connect(g);g.connect(c.destination);o.start();o.stop(c.currentTime+0.05);}catch(e){}}
['pointerdown','touchstart','keydown'].forEach(function(ev){document.addEventListener(ev,unlock,{once:true,passive:true});});
function note(c,t,f,dur,type,vol){var o=c.createOscillator(),g=c.createGain();o.type=type||'sine';o.frequency.setValueAtTime(f,t);g.gain.setValueAtTime(0.0001,t);g.gain.exponentialRampToValueAtTime(Math.max(0.0002,vol),t+0.02);g.gain.exponentialRampToValueAtTime(0.0001,t+dur);o.connect(g);g.connect(c.destination);o.start(t);o.stop(t+dur+0.05);}
function playPreset(id,volume){var c=ac();if(!c){beepFallback(volume);return;}var t=c.currentTime+0.02,v=(volume==null?0.8:volume);
if(id==='A'){note(c,t,880,0.5,'sine',v*0.5);note(c,t+0.09,1174.66,0.5,'sine',v*0.45);note(c,t+0.18,1567.98,0.7,'sine',v*0.4);note(c,t+0.18,3135.96,0.4,'sine',v*0.12);}
else if(id==='B'){note(c,t,523.25,0.28,'triangle',v*0.55);note(c,t+0.14,659.25,0.32,'triangle',v*0.5);note(c,t+0.14,1318.5,0.2,'sine',v*0.15);}
else{note(c,t,1046.5,0.12,'square',v*0.26);note(c,t+0.13,1046.5,0.12,'square',v*0.26);note(c,t+0.26,1567.98,0.3,'square',v*0.28);}}
function beepFallback(v){try{var c=ac();if(!c)return;var t=c.currentTime,o=c.createOscillator(),g=c.createGain();o.frequency.value=880;g.gain.setValueAtTime(0.25*(v||0.8),t);g.gain.exponentialRampToValueAtTime(0.001,t+0.6);o.connect(g);g.connect(c.destination);o.start(t);o.stop(t+0.65);}catch(e){}}
function isMuted(role){return role==='supervisor'&&typeof soundOn!=='undefined'&&!soundOn;}
function stopRepeat(role){if(timers[role]){clearInterval(timers[role]);timers[role]=null;}}
function play(role){if(isMuted(role)){stopRepeat(role);return;}var cfg=CFG[role]||DEF.customer;unlock();playPreset(cfg.preset,cfg.volume);stopRepeat(role);if(cfg.repeat){var n=0;timers[role]=setInterval(function(){if(isMuted(role)){stopRepeat(role);return;}n++;if(n>=5){stopRepeat(role);return;}playPreset(cfg.preset,cfg.volume);},6000);}}
function ack(role){stopRepeat(role);}
function merge(b,a){for(var k in a){if(a[k]&&typeof a[k]==='object'){b[k]=merge(b[k]||{},a[k]);}else{b[k]=a[k];}}return b;}
function loadCfg(){try{fetch(API+'/api/data/settings',{cache:'no-store'}).then(function(r){return r.json();}).then(function(j){if(j&&j.settings&&j.settings.sounds){merge(CFG,j.settings.sounds);}}).catch(function(){});}catch(e){}}
loadCfg();setInterval(loadCfg,60000);
window.MKSND={play:play,ack:ack,preview:function(p,v){unlock();playPreset(p,v==null?0.8:v);},setConfig:function(c){if(c)merge(CFG,c);},config:function(){return CFG;},unlock:unlock,defaults:DEF};
var path=(location.pathname||'').split('/').pop();
var ROLE=path==='supervisor.html'?'supervisor':path==='driver.html'?'driver':path==='track.html'?'customer':path==='admin.html'?'admin':null;
if(ROLE==='supervisor'){window.beep=function(){play('supervisor');};var _act=window.act;if(_act){window.act=function(){ack('supervisor');return _act.apply(this,arguments);};}var _ts=window.toggleSound;if(_ts){window.toggleSound=function(){var r=_ts.apply(this,arguments);if(isMuted('supervisor'))stopRepeat('supervisor');return r;};}}
if(ROLE==='driver'){var _load=window.load;if(_load){window.load=function(){var pp=(typeof POOL!=='undefined'?POOL:[]).map(function(o){return o.id;}).join(',');var pa=(typeof ORDERS!=='undefined'?ORDERS:[]).filter(function(o){return ['driver_assigned','driver_at_restaurant','out_for_delivery'].indexOf(o.status)>=0;}).map(function(o){return o.id;}).join(',');var pr=_load.apply(this,arguments);return Promise.resolve(pr).then(function(r){var np=(typeof POOL!=='undefined'?POOL:[]).map(function(o){return o.id;}).join(',');var na=(typeof ORDERS!=='undefined'?ORDERS:[]).filter(function(o){return ['driver_assigned','driver_at_restaurant','out_for_delivery'].indexOf(o.status)>=0;}).map(function(o){return o.id;}).join(',');var hasActive=(typeof activeOrder==='function')&&activeOrder();if(np!==pp&&(typeof POOL!=='undefined')&&POOL.length&&!hasActive){play('driver');}if(na!==pa){play('driver');}return r;});};}var _on=window.onAction;if(_on){window.onAction=function(){ack('driver');return _on.apply(this,arguments);};}}
if(ROLE==='customer'){var _render=window.render;if(_render){var lastStatus=null;window.render=function(d){var st=d&&d.order?d.order.status:null;if(lastStatus!==null&&st!==lastStatus){play('customer');}lastStatus=st;return _render.apply(this,arguments);};}}
if(ROLE==='admin'){injectCard();}
/* ===== v3: تسجيل SW + اشتراك Web Push ===== */
if('serviceWorker' in navigator){try{navigator.serviceWorker.register('sw.js',{updateViaCache:'none'});}catch(e){}}
function pushCtx(){var p=(location.pathname||'').split('/').pop();var q=new URLSearchParams(location.search);
if(p==='supervisor.html'){var u={};try{u=JSON.parse(localStorage.getItem('mk_staff_user')||'{}');}catch(e){}return{role:'supervisor',branch_id:u.branchId||null};}
if(p==='driver.html'){var m={};try{m=JSON.parse(localStorage.getItem('mk_driver_me')||'{}');}catch(e){}return{role:'driver',branch_id:m.branchId||null};}
if(p==='track.html')return{role:'customer',order_number:q.get('order')};
if(p==='admin.html')return{role:'admin'};
return null;}
function u8(b64){b64=b64.replace(/-/g,'+').replace(/_/g,'/');while(b64.length%4)b64+='=';var b=atob(b64);var u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u;}
function sendCtx(c){try{navigator.serviceWorker.ready.then(function(reg){if(reg.active)reg.active.postMessage({type:'PUSH_CTX',role:c.role,branch_id:c.branch_id||null,order_number:c.order_number||null});});}catch(e){}}
function postSub(s,c){var j=s.toJSON();fetch(API+'/api/push/subscribe',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({role:c.role,branch_id:c.branch_id||null,order_number:c.order_number||null,subscription:{endpoint:j.endpoint,keys:j.keys}})}).catch(function(){});sendCtx(c);}
function pushSubscribe(){var c=pushCtx();if(!c)return;if(!('serviceWorker' in navigator)||!('PushManager' in window))return;sendCtx(c);
navigator.serviceWorker.ready.then(function(reg){
var go=function(){if(Notification.permission!=='granted')return;reg.pushManager.getSubscription().then(function(ex){if(ex){postSub(ex,c);return;}fetch(API+'/api/push/vapid-public',{cache:'no-store'}).then(function(r){return r.json();}).then(function(j){return reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:u8(j.publicKey)});}).then(function(s){postSub(s,c);}).catch(function(){});});};
if(Notification.permission==='granted'){go();}else if(Notification.permission==='default'){Notification.requestPermission().then(function(p){if(p==='granted')go();});}
}).catch(function(){});}
document.addEventListener('pointerdown',function pon(){document.removeEventListener('pointerdown',pon);pushSubscribe();},{once:true});
function injectCard(){
var tries=0;
var iv=setInterval(function(){tries++;
if(typeof el!=='function'||typeof STATE==='undefined'||!STATE||!STATE.SETTINGS){if(tries>120)clearInterval(iv);return;}
clearInterval(iv);
if(!STATE.SETTINGS.sounds){STATE.SETTINGS.sounds=JSON.parse(JSON.stringify(DEF));}
merge(CFG,STATE.SETTINGS.sounds);
if(el('sndCard'))return;
var sec=(typeof uiSettingsSection==='function'&&uiSettingsSection())||document.querySelector('main > section');
if(!sec)return;
var card=document.createElement('div');card.className='v15-card';card.id='sndCard';
var rows=['supervisor','driver','customer'].map(function(role){
var c=CFG[role]||DEF[role];
var lbl=role==='supervisor'?'👨‍🍳 المشرف':role==='driver'?'🚗 السائق':'🧑 العميل';
var rep=role==='customer'?'':('<label class="cmp-sw"><input type="checkbox" data-sndrep="'+role+'"'+(c.repeat?' checked':'')+'> <span>تكرار حتى الإقرار</span></label>');
return '<div class="cmp-fld" style="gap:.4rem"><label>'+lbl+'</label>'+
'<select class="v15-sel" data-sndpreset="'+role+'" style="width:100%"><option value="A"'+(c.preset==='A'?' selected':'')+'>A — جرس فاخر</option><option value="B"'+(c.preset==='B'?' selected':'')+'>B — ماريمبا ناعمة</option><option value="C"'+(c.preset==='C'?' selected':'')+'>C — بينغ عاجل</option></select>'+
'<div class="v15-row"><button class="v15-clean" data-sndprev="'+role+'">▶ استماع</button>'+
'<input type="range" min="20" max="100" value="'+Math.round((c.volume||0.8)*100)+'" data-sndvol="'+role+'" style="flex:1;accent-color:var(--rust)">'+
'<span class="cmp-val" data-sndvolv="'+role+'">'+Math.round((c.volume||0.8)*100)+'%</span></div>'+rep+'</div>';
}).join('');
card.innerHTML='<h3 id="sndCardTitle">🔔 أصوات التنبيه (مولّدة — بدون ملفات)</h3><div class="cmp-grid">'+rows+'</div><div class="v15-row" style="margin-top:.7rem"><button class="v15-pub" id="sndPub">🚀 نشر الأصوات</button><span id="sndNote" style="font-size:.72rem;font-weight:800;color:var(--muted)">تعمل داخل التطبيق؛ الإشعار المغلق يستخدم صوت النظام.</span></div>';
var anchor=el('cmpCard')||el('modsTitlesCard')||el('v15FeeCard');
if(anchor&&anchor.parentNode===sec){sec.insertBefore(card,anchor.nextSibling);}else{sec.insertBefore(card,sec.firstChild);}
card.addEventListener('change',function(e){
var t=e.target;
if(t.dataset.sndpreset){CFG[t.dataset.sndpreset].preset=t.value;}
if(t.dataset.sndvol){CFG[t.dataset.sndvol].volume=(+t.value)/100;var vv=card.querySelector('[data-sndvolv="'+t.dataset.sndvol+'"]');if(vv)vv.textContent=t.value+'%';}
if(t.dataset.sndrep){CFG[t.dataset.sndrep].repeat=t.checked;}
});
card.addEventListener('input',function(e){var t=e.target;if(t.dataset.sndvol){CFG[t.dataset.sndvol].volume=(+t.value)/100;var vv=card.querySelector('[data-sndvolv="'+t.dataset.sndvol+'"]');if(vv)vv.textContent=t.value+'%';}});
card.addEventListener('click',function(e){
var pv=e.target.closest('[data-sndprev]');
if(pv){var role=pv.dataset.sndprev;window.MKSND.preview(CFG[role].preset,CFG[role].volume);return;}
if(e.target.closest('#sndPub')){
var b=e.target.closest('#sndPub'),old=b.textContent;b.disabled=true;b.textContent='...';
STATE.SETTINGS.sounds=JSON.parse(JSON.stringify(CFG));
var p=(typeof publishSettings==='function')?publishSettings('تحديث أصوات التنبيه'):Promise.resolve();
Promise.resolve(p).then(function(){if(typeof toast==='function')toast('✔ نُشرت الأصوات','success');b.disabled=false;b.textContent=old;}).catch(function(err){if(typeof toast==='function')toast('فشل النشر: '+(err&&err.message),'error');b.disabled=false;b.textContent=old;});
}
});
},500);
}
})();
/* ===== END mk-snd.js (v3) ===== */
