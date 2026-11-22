// ═══════════════════════════════════════════
//  مكرونجي - Cloudflare Worker API (كامل)
//  الإصدار: 3.2 — نسخة مُؤمَّنة، مفحوصة بالتشغيل
//  (التنسيق مضغوط عمداً لتجنّب قصّ المحادثة — الكود كامل)
// ═══════════════════════════════════════════
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
  'X-Content-Type-Options': 'nosniff',
};
const RAW_BASE = 'https://raw.githubusercontent.com/makaronjy/Makaronjy/main/';
const APP_IMG_FALLBACK = ['img/logo.png','img/bg.png','img/welcome.png','img/closed.png','img/icon-192.png','img/icon-512.png','img/missing.png','img/d-jahez.png','img/d-hungerstation.png','img/d-keeta.png'];
const TRASH_DAYS = 30;
const DELIVERY_PHOTO_DAYS = 90;
const APP_DATA_MAX_CHARS = 1500000;
const MAX_ACTIVE_ORDERS_PER_PHONE = 5;
const TZ_OFFSET = '+3 hours';
const TZ_HOURS = 3;
const TZ_LABEL = 'Asia/Riyadh (UTC+3)';
function localDateStr(d) { const base = (d instanceof Date) ? d.getTime() : Date.now(); return new Date(base + TZ_HOURS * 3600000).toISOString().slice(0, 10); }
function localYearMonth(d) { return localDateStr(d).slice(0, 7); }
const MAX_QTY_PER_ITEM = 50, MAX_ITEMS_PER_ORDER = 60, MAX_ORDER_TOTAL = 100000;
const TRACK_RATE_PER_MIN = 300, TRACK_MISS_LIMIT = 30, TRACK_MISS_WINDOW = 300, DATA_RATE_PER_MIN = 240;
const EXPECTED_COLUMNS = {
  branches: ['id','num','name_ar','name_en','addr_ar','addr_en','phone','wa','lat','lng','map_url','delivery_fee','hours_json','is_active','created_at','updated_at'],
  users: ['id','branch_id','name','phone','username','password_hash','password_salt','role','is_active','must_change_password','last_login','created_at','updated_at','token_version'],
  orders: ['id','order_number','branch_id','order_type','lang','customer_name','customer_phone','customer_address','customer_lat','customer_lng','items_json','subtotal','delivery_fee','total','payment_method','payment_status','status','driver_id','driver_lat','driver_lng','delivery_photo','notes','created_at','updated_at','delivered_at'],
  app_data: ['id','menu_json','settings_json','updated_at'],
  order_ledger: ['id','order_number','branch_id','order_type','kind','gross','fees','driver_id','created_at','closed_at']
};
const REQUIRED_BRANCH_COLS = ['id','num','name_ar','name_en','is_active'];
const STATUS_TEXT = { pending:'بانتظار القبول', accepted:'تم قبول الطلب', preparing:'جاري التحضير', ready:'جاهز للتسليم', ready_pickup:'جاهز للاستلام من الفرع', driver_assigned:'تم تعيين السائق', driver_at_restaurant:'السائق في المطعم', out_for_delivery:'في الطريق إليك', delivered:'تم التسليم', delivered_pickup:'تم استلام الطلب من الفرع', cancelled:'تم الإلغاء', archived:'مؤرشف' };
const STATUS_TRANSITIONS = { pending:['accepted','cancelled'], accepted:['preparing','cancelled'], preparing:['ready','cancelled'], ready:[], driver_assigned:['out_for_delivery','ready'], driver_at_restaurant:['out_for_delivery'], out_for_delivery:['delivered'], delivered:['archived'], cancelled:[], archived:[] };
const STATUS_ROLES = { accepted:['supervisor','super_admin'], cancelled:['supervisor','super_admin'], preparing:['supervisor','super_admin'], ready:['supervisor','super_admin'], driver_assigned:['supervisor','driver','super_admin'], driver_at_restaurant:['driver','super_admin'], out_for_delivery:['driver','super_admin'], delivered:['driver','super_admin'], archived:['super_admin'] };
function allowedNext(o) { if (o.status === 'ready') { if (o.order_type === 'pickup') return ['delivered']; if (o.order_type === 'delivery') return ['driver_assigned']; return []; } return STATUS_TRANSITIONS[o.status] || []; }
function allowedRolesFor(o, n) { if (n === 'delivered' && o.order_type === 'pickup') return ['supervisor','super_admin']; if (n === 'ready' && o.status === 'driver_assigned') return ['driver','supervisor','super_admin']; return STATUS_ROLES[n] || []; }
function statusTextFor(o) { if (o.order_type === 'pickup') { if (o.status === 'ready') return STATUS_TEXT.ready_pickup; if (o.status === 'delivered') return STATUS_TEXT.delivered_pickup; } return STATUS_TEXT[o.status] || o.status; }
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...CORS_HEADERS } }); }
function error(message, status = 400, details = null) { const b = { error: message }; if (details) b.details = details; return json(b, status); }
function sanitize(str) { if (!str || typeof str !== 'string') return ''; return str.replace(/[<>]/g, '').replace(/javascript:/gi, '').replace(/on\w+=/gi, '').trim().slice(0, 1000); }
function normLang(v) { return (v === 'en') ? 'en' : 'ar'; }
function getIP(request) { return request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown'; }
async function checkRateLimit(env, key, limit = 100, ttl = 60) { try { const c = parseInt(await env.KV.get(key) || '0'); if (c >= limit) return { allowed: false, remaining: 0 }; await env.KV.put(key, String(c + 1), { expirationTtl: ttl }); return { allowed: true, remaining: limit - c - 1 }; } catch (e) { return { allowed: true, remaining: -1 }; } }
async function r2ListAll(bucket, prefix) { const out = []; let cursor; for (let i = 0; i < 50; i++) { const res = await bucket.list({ prefix, cursor, limit: 1000 }); (res.objects || []).forEach(o => out.push(o)); if (!res.truncated || !res.cursor) break; cursor = res.cursor; } return out; }
function randInt(max) { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % max; }
async function tableColumns(env, table) { try { const r = await env.DB.prepare(`SELECT name FROM pragma_table_info('${table}')`).all(); const s = new Set(); (r.results || []).forEach(x => { if (x && x.name) s.add(x.name); }); return s; } catch (e) { console.error('[MK SCHEMA] فشل قراءة أعمدة ' + table + ':', e.message); return new Set(); } }
async function readAppSettings(env) { try { const row = await env.DB.prepare('SELECT settings_json FROM app_data WHERE id = 1').first(); if (!row || !row.settings_json) return {}; const s = JSON.parse(row.settings_json); return (s && typeof s === 'object') ? s : {}; } catch (e) { console.error('read settings error:', e); return {}; } }
function computeDeliveryFee(settings, branch, orderType) { if (orderType !== 'delivery') return 0; const mode = settings.deliveryFeeMode; if (mode === 'free') return 0; if (mode === 'perBranch') { let fs = null; if (Array.isArray(settings.branches)) { const sb = settings.branches.find(b => b && b.id === branch.id); if (sb && typeof sb.deliveryFee === 'number' && isFinite(sb.deliveryFee)) fs = sb.deliveryFee; } if (fs !== null) return Math.max(0, fs); const fd = parseFloat(branch.delivery_fee); return isFinite(fd) ? Math.max(0, fd) : 0; } if (mode === 'fixed') { const f = parseFloat(settings.deliveryFee); return isFinite(f) ? Math.max(0, f) : 0; } const fb = parseFloat(branch.delivery_fee); return isFinite(fb) ? Math.max(0, fb) : 0; }
function itemAllowedForBranch(sec, it, branchId) { if (sec && sec.hidden === true) return { ok: false, reason: 'hidden' }; if (it && it.hidden === true) return { ok: false, reason: 'hidden' }; const so = (sec && Array.isArray(sec.only)) ? sec.only : []; const io = (it && Array.isArray(it.only)) ? it.only : []; if ((so.length && !so.includes(branchId)) || (io.length && !io.includes(branchId))) return { ok: false, reason: 'branch' }; const sold = (it && Array.isArray(it.so)) ? it.so : []; if (sold.includes(branchId)) return { ok: false, reason: 'sold' }; return { ok: true }; }
function ryNowParts() { const d = new Date(Date.now() + TZ_HOURS * 3600000); return { day: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() }; }
function hmMin(t) { if (!t || typeof t !== 'object') return 0; return (parseInt(t.h, 10) || 0) * 60 + (parseInt(t.m, 10) || 0); }
function branchOpenNow(hours) { if (!Array.isArray(hours) || hours.length !== 7) return { open: true, reason: 'no-schedule' }; const { day, min } = ryNowParts(); const today = hours[day]; const yest = hours[(day + 6) % 7]; if (yest && !yest.closed) { const yo = hmMin(yest.o), yc = hmMin(yest.c); if (yo > yc && min < yc) return { open: true }; } if (!today || today.closed) return { open: false, reason: 'closed-today' }; const o = hmMin(today.o), c = hmMin(today.c); if (o === c) return { open: false, reason: 'same-time' }; if (o < c) return { open: (min >= o && min < c) }; return { open: (min >= o || min < c) }; }
function hoursFromSettings(settings, branchId) { if (!settings || !Array.isArray(settings.branches)) return null; const sb = settings.branches.find(b => b && b.id === branchId); return (sb && Array.isArray(sb.hours)) ? sb.hours : null; }
async function syncBranchesFromSettings(env, settings) {
  const list = (settings && Array.isArray(settings.branches)) ? settings.branches : null;
  if (!list || !list.length) return { ok: false, synced: 0, deactivated: 0, skipped: true, reason: 'لا فروع في الإعدادات — لم يُلمس الجدول', failures: [] };
  const cols = await tableColumns(env, 'branches');
  const missingRequired = REQUIRED_BRANCH_COLS.filter(c => !cols.has(c));
  if (cols.size === 0 || missingRequired.length) return { ok: false, synced: 0, deactivated: 0, reason: 'بنية جدول branches ناقصة — أُلغيت المزامنة حمايةً للفروع', missing_required: missingRequired, failures: [] };
  const allIds = []; let synced = 0; const failures = [];
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (!b || !b.id) { failures.push({ index: i, reason: 'فرع بلا معرّف' }); continue; }
    const id = String(b.id); allIds.push(id);
    const cand = { id, num: (typeof b.num === 'number' && isFinite(b.num)) ? b.num : (i + 1), name_ar: String(b.nameAr || b.nameEn || id), name_en: String(b.nameEn || b.nameAr || id), addr_ar: b.addrAr ? String(b.addrAr) : null, addr_en: b.addrEn ? String(b.addrEn) : null, phone: b.phone ? String(b.phone) : (b.wa ? String(b.wa) : null), wa: b.wa ? String(b.wa) : null, lat: (typeof b.lat === 'number' && isFinite(b.lat)) ? b.lat : null, lng: (typeof b.lng === 'number' && isFinite(b.lng)) ? b.lng : null, map_url: b.map ? String(b.map) : null, delivery_fee: (typeof b.deliveryFee === 'number' && isFinite(b.deliveryFee)) ? b.deliveryFee : 0, hours_json: Array.isArray(b.hours) ? JSON.stringify(b.hours) : null, is_active: 1 };
    const use = Object.keys(cand).filter(k => cols.has(k));
    const ph = use.map(() => '?').join(',');
    const sets = use.filter(k => k !== 'id').map(k => `${k}=excluded.${k}`);
    if (cols.has('updated_at')) sets.push('updated_at=CURRENT_TIMESTAMP');
    const sql = `INSERT INTO branches (${use.join(',')}) VALUES (${ph}) ON CONFLICT(id) DO UPDATE SET ${sets.join(',')}`;
    try { await env.DB.prepare(sql).bind(...use.map(k => cand[k])).run(); synced++; } catch (e) { failures.push({ id, error: e.message }); console.error('[MK BRANCH] فشل مزامنة فرع', id, e.message); }
  }
  let deactivated = 0;
  if (synced > 0 && failures.length === 0 && allIds.length) {
    try { const ph = allIds.map(() => '?').join(','); const stamp = cols.has('updated_at') ? ', updated_at=CURRENT_TIMESTAMP' : ''; const r = await env.DB.prepare(`UPDATE branches SET is_active=0${stamp} WHERE is_active=1 AND id NOT IN (${ph})`).bind(...allIds).run(); deactivated = r.meta?.changes || 0; } catch (e) { console.error('[MK BRANCH] فشل تعطيل الفروع المحذوفة:', e.message); }
  } else if (failures.length) { console.warn('[MK BRANCH] أُلغي التعطيل بسبب فشل المزامنة — حمايةً للفروع العاملة'); }
  const optional = ['addr_ar','addr_en','phone','wa','lat','lng','map_url','delivery_fee','hours_json','updated_at'];
  if (synced || deactivated) console.log('[MK BRANCH] مزامنة', { synced, deactivated, failures: failures.length });
  return { ok: failures.length === 0, synced, deactivated, failures, missing_optional: optional.filter(c => !cols.has(c)) };
}
async function handleSchemaCheck(request, env) {
  const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error;
  const out = {}; let allOk = true;
  for (const table of Object.keys(EXPECTED_COLUMNS)) { const cols = await tableColumns(env, table); const expected = EXPECTED_COLUMNS[table]; const missing = expected.filter(c => !cols.has(c)); const extra = [...cols].filter(c => expected.indexOf(c) < 0); out[table] = { exists: cols.size > 0, detected: [...cols], missing, extra, ok: cols.size > 0 && missing.length === 0 }; if (!out[table].ok) allOk = false; }
  const fixes = [];
  for (const t of Object.keys(out)) { out[t].missing.forEach(c => { if (t === 'branches' && c === 'wa') fixes.push('ALTER TABLE branches ADD COLUMN wa TEXT;'); else if (t === 'branches' && c === 'hours_json') fixes.push('ALTER TABLE branches ADD COLUMN hours_json TEXT;'); else if (t === 'branches' && c === 'map_url') fixes.push('ALTER TABLE branches ADD COLUMN map_url TEXT;'); else if (t === 'branches' && c === 'updated_at') fixes.push('ALTER TABLE branches ADD COLUMN updated_at DATETIME;'); else if (t === 'orders' && c === 'lang') fixes.push("ALTER TABLE orders ADD COLUMN lang TEXT NOT NULL DEFAULT 'ar';"); else if (t === 'orders' && c === 'order_type') fixes.push("ALTER TABLE orders ADD COLUMN order_type TEXT NOT NULL DEFAULT 'delivery';"); else if (t === 'users' && c === 'token_version') fixes.push('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;'); else fixes.push(`-- ناقص: ${t}.${c} — راجع schema.sql`); }); }
  return json({ ok: allOk, tables: out, suggested_fixes: fixes, note: 'نفّذ كل statement منفصلاً في D1 Console — دفعة واحدة تُجهض عند أول خطأ' });
}
async function ledgerInsert(env, order, kind) { try { await env.DB.prepare(`INSERT OR IGNORE INTO order_ledger (order_number, branch_id, order_type, kind, gross, fees, driver_id, created_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`).bind(order.order_number, order.branch_id, order.order_type || 'delivery', kind, order.total || 0, order.delivery_fee || 0, order.driver_id || null, order.created_at, (kind === 'delivered' ? order.delivered_at : order.updated_at) || null).run(); } catch (e) { console.error('ledger error:', e); } }
async function purgeStaleOrders(env) { try { const stale = await env.DB.prepare(`SELECT * FROM orders WHERE status = 'pending' AND created_at < datetime('now', '-24 hours')`).all(); if (!stale.results.length) return 0; for (const o of stale.results) { await ledgerInsert(env, o, 'abandoned'); await env.DB.prepare('DELETE FROM orders WHERE id = ?').bind(o.id).run(); } return stale.results.length; } catch (e) { console.error('purge error:', e); return 0; } }
async function maybePurgeStaleOrders(env) { try { const last = parseInt(await env.KV.get('purge_last') || '0') || 0; if (Date.now() - last < 300000) return; await env.KV.put('purge_last', String(Date.now()), { expirationTtl: 600 }); } catch (e) {} await purgeStaleOrders(env); }
async function generateOrderNumber(db) { const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'; for (let attempt = 0; attempt < 25; attempt++) { const num = randInt(90000) + 10000; const letter = letters[randInt(26)]; const orderNumber = `${num}${letter}`; const used = await db.prepare('SELECT 1 FROM used_order_numbers WHERE order_number = ?').bind(orderNumber).first(); if (used) continue; const exists = await db.prepare('SELECT 1 FROM orders WHERE order_number = ?').bind(orderNumber).first(); if (exists) continue; try { await db.prepare(`INSERT INTO used_order_numbers (order_number, created_at, expires_at) VALUES (?, date('now', '${TZ_OFFSET}'), date('now', '${TZ_OFFSET}', '+1 year'))`).bind(orderNumber).run(); return orderNumber; } catch (e) { continue; } } throw new Error('تعذر توليد رقم طلب فريد'); }
async function trackSig(num, env) { const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.JWT_SECRET || 'mk-track-fallback'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('track:' + num)); return Array.from(new Uint8Array(sig)).slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join(''); }
function generateSalt() { const array = new Uint8Array(16); crypto.getRandomValues(array); return Array.from(array, b => b.toString(16).padStart(2, '0')).join(''); }
async function hashPassword(password, salt) { const encoder = new TextEncoder(); const key = await crypto.subtle.importKey('raw', encoder.encode(password), { name: 'PBKDF2' }, false, ['deriveBits']); const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: encoder.encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256); return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, '0')).join(''); }
async function verifyPassword(password, storedHash, salt) { const hash = await hashPassword(password, salt); return hash === storedHash; }
function base64UrlEncode(str) { const bytes = new TextEncoder().encode(str); let bin = ''; for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]); return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function base64UrlDecode(str) { str = str.replace(/-/g, '+').replace(/_/g, '/'); while (str.length % 4) str += '='; const bin = atob(str); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); return new TextDecoder().decode(bytes); }
async function createJWT(payload, secret) { const encodedHeader = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })); const encodedPayload = base64UrlEncode(JSON.stringify(payload)); const data = `${encodedHeader}.${encodedPayload}`; const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)); const encodedSignature = base64UrlEncode(String.fromCharCode(...new Uint8Array(signature))); return `${data}.${encodedSignature}`; }
async function verifyJWT(token, secret) { try { const [header, payload, signature] = token.split('.'); if (!header || !payload || !signature) return null; const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']); const signatureBuffer = new Uint8Array(base64UrlDecode(signature).split('').map(c => c.charCodeAt(0))); const valid = await crypto.subtle.verify('HMAC', key, signatureBuffer, new TextEncoder().encode(`${header}.${payload}`)); if (!valid) return null; const decoded = JSON.parse(base64UrlDecode(payload)); if (!decoded.exp || decoded.exp < Math.floor(Date.now() / 1000)) return null; return decoded; } catch (e) { return null; } }
function extractToken(request) { const auth = request.headers.get('Authorization'); if (!auth || !auth.startsWith('Bearer ')) return null; return auth.substring(7); }
async function requireAuth(request, env, allowedRoles) { const token = extractToken(request); if (!token) return { error: error('غير مصرح: لا يوجد توكن', 401) }; const payload = await verifyJWT(token, env.JWT_SECRET); if (!payload) return { error: error('غير مصرح: التوكن منتهي أو غير صالح', 401) }; const user = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').bind(payload.userId).first(); if (!user) return { error: error('الحساب معطل أو غير موجود', 403) }; if ((payload.tv || 0) !== (user.token_version || 0)) return { error: error('انتهت الجلسة — سجّل الدخول من جديد', 401) }; if (allowedRoles && !allowedRoles.includes(user.role)) return { error: error('صلاحيات غير كافية', 403) }; return { user }; }
async function handleRecoverOwner(request, env) {
  if (!env.RECOVERY_KEY) return error('الاستعادة غير مفعّلة — أضف متغير RECOVERY_KEY في إعدادات الووركر', 403);
  const ip = getIP(request); const rate = await checkRateLimit(env, `recover:${ip}`, 5, 900); if (!rate.allowed) return error('محاولات كثيرة، حاول بعد 15 دقيقة', 429);
  const body = await request.json().catch(() => null);
  if (!body || body.key !== env.RECOVERY_KEY) return error('مفتاح غير صحيح', 403);
  const np = body.new || '';
  if (np.length < 10 || !/[A-Z]/.test(np) || !/[a-z]/.test(np) || !/[0-9]/.test(np)) return error('كلمة مرور قوية مطلوبة: 10 أحرف على الأقل، حرف كبير وصغير ورقم', 400);
  try { const user = await env.DB.prepare("SELECT id, username FROM users WHERE role = 'super_admin' ORDER BY id LIMIT 1").first(); if (!user) return error('حساب المالك غير موجود في قاعدة البيانات', 404); const salt = generateSalt(); const hash = await hashPassword(np, salt); await env.DB.prepare(`UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 0, is_active = 1, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(hash, salt, user.id).run(); return json({ success: true, message: 'تم تعيين كلمة المرور — سجّل الدخول بها', username: user.username }); } catch (e) { console.error('Recover error:', e); return error('فشل الاستعادة: ' + e.message, 500); }
}
async function handleGetMenu(env) { try { const data = await env.DB.prepare('SELECT menu_json FROM app_data WHERE id = 1').first(); if (!data) return json({ menu: [] }); return json({ menu: JSON.parse(data.menu_json) }); } catch (e) { console.error('Get menu error:', e); return json({ menu: [] }); } }
async function handleSaveMenu(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; try { const body = await request.json(); if (!body.menu || !Array.isArray(body.menu)) return error('بيانات المنيو غير صالحة', 400); const menuStr = JSON.stringify(body.menu); if (menuStr.length > APP_DATA_MAX_CHARS) return error('المنيو كبير جداً — قلّل المحتوى', 413); for (const sec of body.menu) { if (!sec || typeof sec !== 'object') return error('قسم غير صالح في المنيو', 400); const its = Array.isArray(sec.items) ? sec.items : []; for (const it of its) { if (!it || typeof it.id !== 'string' || !it.id) return error('صنف بدون معرّف صالح في المنيو', 400); } } await env.DB.prepare(`UPDATE app_data SET menu_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1`).bind(menuStr).run(); return json({ success: true, message: 'تم حفظ المنيو بنجاح' }); } catch (e) { console.error('Save menu error:', e); return error('فشل حفظ المنيو: ' + e.message, 500); } }
async function handleGetSettings(env) { try { const data = await env.DB.prepare('SELECT settings_json FROM app_data WHERE id = 1').first(); if (!data) return json({ settings: {} }); return json({ settings: JSON.parse(data.settings_json) }); } catch (e) { console.error('Get settings error:', e); return json({ settings: {} }); } }
async function handleSaveSettings(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; try { const body = await request.json(); if (!body.settings || typeof body.settings !== 'object') return error('بيانات الإعدادات غير صالحة', 400); const settingsStr = JSON.stringify(body.settings); if (settingsStr.length > APP_DATA_MAX_CHARS) return error('الإعدادات كبيرة جداً', 413); await env.DB.prepare(`UPDATE app_data SET settings_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1`).bind(settingsStr).run(); const sync = await syncBranchesFromSettings(env, body.settings); if (sync.synced === 0 && !sync.skipped) return error('تم حفظ الإعدادات، لكن فشل تسجيل الفروع في النظام — الطلبات لن تعمل. ' + (sync.reason || 'راجع السجلات أو /api/admin/schema-check'), 409, { branches_synced: 0, failures: sync.failures, missing_required: sync.missing_required || [] }); return json({ success: true, message: sync.ok ? 'تم حفظ الإعدادات ومزامنة الفروع بنجاح' : 'تم حفظ الإعدادات — بعض الفروع لم تُزامن (راجع التفاصيل)', branches_synced: sync.synced, branches_deactivated: sync.deactivated, branch_sync_ok: sync.ok, branch_sync_failures: sync.failures || [], missing_optional_columns: sync.missing_optional || [], skipped: !!sync.skipped }); } catch (e) { console.error('Save settings error:', e); return error('فشل حفظ الإعدادات: ' + e.message, 500); } }
async function handleMigrateFromGithub(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; try { const body = await request.json(); if (!Array.isArray(body.menu) || !body.settings || typeof body.settings !== 'object') return error('بيانات النقل غير صالحة', 400); const menuStr = JSON.stringify(body.menu); const settingsStr = JSON.stringify(body.settings); if (menuStr.length > APP_DATA_MAX_CHARS || settingsStr.length > APP_DATA_MAX_CHARS) return error('البيانات كبيرة جداً', 413); await env.DB.prepare(`UPDATE app_data SET menu_json = ?, settings_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1`).bind(menuStr, settingsStr).run(); const sync = await syncBranchesFromSettings(env, body.settings); return json({ success: true, message: 'تم نقل البيانات ومزامنة الفروع', menu_items: body.menu.length || 0, settings_keys: Object.keys(body.settings).length || 0, branches_synced: sync.synced, branch_sync_ok: sync.ok, branch_sync_failures: sync.failures || [] }); } catch (e) { console.error('Migration error:', e); return error('فشل نقل البيانات: ' + e.message, 500); } }
async function handleLogin(request, env) {
  const ip = getIP(request); const body = await request.json().catch(() => null);
  if (!body || !body.username || !body.password) return error('بيانات ناقصة');
  const username = sanitize(body.username).toLowerCase();
  const ipKey = `login_fail:${ip}`, uKey = `login_fail_u:${username}`;
  let ipFails = 0, uFails = 0;
  try { ipFails = parseInt(await env.KV.get(ipKey) || '0') || 0; } catch (e) {}
  try { uFails = parseInt(await env.KV.get(uKey) || '0') || 0; } catch (e) {}
  if (ipFails >= 20 || uFails >= 5) return error('محاولات كثيرة، حاول بعد 15 دقيقة', 429);
  const user = await env.DB.prepare('SELECT * FROM users WHERE username = ? AND is_active = 1').bind(username).first();
  const valid = await verifyPassword(body.password, user ? user.password_hash : '0'.repeat(64), user ? user.password_salt : 'dummy-salt');
  if (!user || !valid) { try { await env.KV.put(ipKey, String(ipFails + 1), { expirationTtl: 900 }); await env.KV.put(uKey, String(uFails + 1), { expirationTtl: 900 }); } catch (e) {} return error('بيانات الدخول غير صحيحة', 401); }
  try { await env.KV.delete(ipKey); await env.KV.delete(uKey); } catch (e) {}
  let branchName = null;
  if (user.branch_id) { const br = await env.DB.prepare('SELECT name_ar FROM branches WHERE id = ?').bind(user.branch_id).first(); if (br) branchName = br.name_ar; }
  const payload = { userId: user.id, username: user.username, role: user.role, branchId: user.branch_id, mustChangePassword: user.must_change_password === 1, tv: user.token_version || 0, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + (parseInt(env.JWT_DURATION) || 604800) };
  const token = await createJWT(payload, env.JWT_SECRET);
  const sessionToken = generateSalt() + generateSalt();
  await env.DB.prepare(`INSERT INTO sessions (token, user_id, expires_at, ip_address, user_agent) VALUES (?, ?, datetime('now', '+30 days'), ?, ?)`).bind(sessionToken, user.id, ip, request.headers.get('User-Agent') || '').run();
  await env.DB.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').bind(user.id).run();
  return json({ success: true, token, sessionToken, user: { id: user.id, name: user.name, username: user.username, role: user.role, branchId: user.branch_id, branchName, mustChangePassword: user.must_change_password === 1 } });
}
async function handleAdminBridge(request, env) {
  const ip = getIP(request); const rateCheck = await checkRateLimit(env, `bridge:${ip}`, 5, 900); if (!rateCheck.allowed) return error('محاولات كثيرة', 429);
  const body = await request.json().catch(() => null);
  const closedMsg = 'تم إغلاق دخول GitHub — استخدم /api/auth/login باسم المستخدم وكلمة المرور';
  if (!body || !body.github_token) return error(closedMsg, 403);
  const jwtPayload = await verifyJWT(body.github_token, env.JWT_SECRET);
  if (!jwtPayload || jwtPayload.role !== 'super_admin') return error(closedMsg, 403);
  const ownerUser = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND is_active = 1").bind(jwtPayload.userId).first();
  if (!ownerUser || ownerUser.role !== 'super_admin') return error('غير مصرح', 403);
  if ((jwtPayload.tv || 0) !== (ownerUser.token_version || 0)) return error('انتهت الجلسة — سجّل الدخول من جديد', 401);
  return json({ success: true, token: body.github_token, user: { id: ownerUser.id, name: ownerUser.name, username: ownerUser.username, role: 'super_admin' } });
}
async function handleChangePassword(request, env) {
  const auth = await requireAuth(request, env, null); if (auth.error) return auth.error;
  const u = auth.user; const body = await request.json().catch(() => null);
  if (!body || !body.new_password) return error('كلمة المرور الجديدة مطلوبة');
  if (u.must_change_password !== 1) { if (!body.current_password) return error('كلمة المرور الحالية مطلوبة', 400); const ok = await verifyPassword(body.current_password, u.password_hash, u.password_salt); if (!ok) return error('كلمة المرور الحالية غير صحيحة', 403); }
  const np = body.new_password;
  if (np.length < 8) return error('كلمة المرور 8 أحرف على الأقل');
  if (!/[A-Z]/.test(np) || !/[a-z]/.test(np) || !/[0-9]/.test(np)) return error('يجب أن تحتوي حرف كبير وصغير ورقم');
  const salt = generateSalt(); const hash = await hashPassword(np, salt); const newTv = (u.token_version || 0) + 1;
  await env.DB.prepare(`UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 0, token_version = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(hash, salt, newTv, u.id).run();
  const payload = { userId: u.id, username: u.username, role: u.role, branchId: u.branch_id, mustChangePassword: false, tv: newTv, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + (parseInt(env.JWT_DURATION) || 604800) };
  const token = await createJWT(payload, env.JWT_SECRET);
  return json({ success: true, message: 'تم تغيير كلمة المرور', token });
} async function handleCreateOrder(request, env) {
  const ip = getIP(request); const rateCheck = await checkRateLimit(env, `create_order:${ip}`, 10, 60); if (!rateCheck.allowed) return error('محاولات كثيرة، حاول بعد دقيقة', 429);
  const body = await request.json().catch(() => null); if (!body) return error('بيانات ناقصة');
  const customerName = sanitize(body.customer_name); const customerPhone = sanitize(body.customer_phone); const branchId = sanitize(body.branch_id);
  const items = Array.isArray(body.items) ? body.items : []; const notes = sanitize(body.notes || '');
  const orderType = body.order_type === 'pickup' ? 'pickup' : 'delivery'; const orderLang = normLang(body.lang);
  if (!customerName || customerName.length < 2) return error('الاسم مطلوب (حرفان على الأقل)');
  if (customerName.length > 60) return error('الاسم طويل جداً (الحد 60 حرفاً)');
  if (!customerPhone || !/^\d{9,15}$/.test(customerPhone.replace(/[^0-9]/g, ''))) return error('رقم الجوال غير صحيح');
  if (!branchId) return error('الفرع مطلوب');
  if (items.length === 0) return error('السلة فارغة');
  if (items.length > MAX_ITEMS_PER_ORDER) return error(`عدد الأصناف كبير جداً (الحد ${MAX_ITEMS_PER_ORDER} صنف)`, 400);
  const activeCount = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE customer_phone = ? AND status IN ('pending','accepted','preparing','ready','driver_assigned','driver_at_restaurant','out_for_delivery')`).bind(customerPhone).first();
  if ((activeCount?.n || 0) >= MAX_ACTIVE_ORDERS_PER_PHONE) return error('لديك طلبات نشطة كثيرة بهذا الرقم — أكملها أو ألغِها أولاً', 429);
  const branch = await env.DB.prepare('SELECT id, name_ar, phone, delivery_fee FROM branches WHERE id = ? AND is_active = 1').bind(branchId).first();
  if (!branch) { console.error('[MK ORDER] فرع غير موجود أو معطّل في الجدول', { branchId }); return error('الفرع غير موجود أو غير نشط'); }
  const settings = await readAppSettings(env);
  const hours = hoursFromSettings(settings, branchId); const st = branchOpenNow(hours);
  if (!st.open) return error('الفرع مغلق حالياً — لا يمكن استقبال طلبات الآن', 409);
  const menuRow = await env.DB.prepare('SELECT menu_json FROM app_data WHERE id = 1').first();
  let menuData = []; try { menuData = menuRow ? JSON.parse(menuRow.menu_json) : []; } catch (e) { menuData = []; }
  if (!Array.isArray(menuData) || !menuData.length) return error('المنيو غير متاح حالياً — حاول لاحقاً', 503);
  if (orderType === 'delivery') { const da = settings.deliveryAvailability; if (da && typeof da === 'object') { if (da.mode === 'none') return error('التوصيل غير متاح حالياً — اختر الاستلام من الفرع', 409); if (da.mode === 'selected') { const list = Array.isArray(da.branchIds) ? da.branchIds : []; if (!list.includes(branchId)) return error('هذا الفرع للاستلام فقط — لا يتوفر توصيل', 409); } } }
  const menuMap = new Map();
  menuData.forEach(sec => { (sec.items || []).forEach(it => { if (!it || !it.id) return; menuMap.set(it.id, { sec, item: it, prices: Array.isArray(it.prices) ? it.prices : [], name: it.ar || it.name || '', name_ar: it.ar || it.name_ar || '', name_en: it.en || it.name_en || it.ar || '' }); }); });
  let subtotal = 0; const cleanItems = [];
  for (const item of items) {
    const id = sanitize(item && item.id ? item.id : ''); if (!id) return error('صنف بدون معرّف في السلة');
    const dbItem = menuMap.get(id); if (!dbItem) return error(`الصنف غير موجود: ${id}`);
    const avail = itemAllowedForBranch(dbItem.sec, dbItem.item, branchId);
    if (!avail.ok) { const label = dbItem.name_ar || dbItem.name || id; if (avail.reason === 'sold') return error(`الصنف نفد اليوم في هذا الفرع: ${label}`, 409); if (avail.reason === 'branch') return error(`الصنف غير متوفر في هذا الفرع: ${label}`, 409); return error(`الصنف غير متاح حالياً: ${label}`, 409); }
    let qty = parseInt(item.qty, 10); if (!isFinite(qty) || qty < 1) qty = 1;
    if (qty > MAX_QTY_PER_ITEM) return error(`الكمية كبيرة جداً لصنف واحد (الحد ${MAX_QTY_PER_ITEM})`, 400);
    let sizeIdx = parseInt(item.sizeIdx, 10); const prices = dbItem.prices;
    if (!isFinite(sizeIdx) || sizeIdx < 0 || sizeIdx >= prices.length) sizeIdx = 0;
    const price = (typeof prices[sizeIdx] === 'number' && isFinite(prices[sizeIdx]) && prices[sizeIdx] >= 0) ? prices[sizeIdx] : 0;
    subtotal += qty * price;
    cleanItems.push({ id, name: sanitize(dbItem.name), name_ar: sanitize(dbItem.name_ar), name_en: sanitize(dbItem.name_en), qty, price, sizeIdx, size: sanitize(item.size || '') });
  }
  subtotal = Math.round(subtotal * 100) / 100;
  const deliveryFee = computeDeliveryFee(settings, branch, orderType);
  const total = Math.round((subtotal + deliveryFee) * 100) / 100;
  if (total <= 0) return error('إجمالي الطلب غير صالح');
  if (total > MAX_ORDER_TOTAL) return error('إجمالي الطلب يتجاوز الحد المسموح', 400);
  const orderNumber = await generateOrderNumber(env.DB);
  const sig = await trackSig(orderNumber, env);
  let customerLat = parseFloat(body.customer_lat); let customerLng = parseFloat(body.customer_lng);
  customerLat = (isFinite(customerLat) && customerLat >= -90 && customerLat <= 90) ? customerLat : null;
  customerLng = (isFinite(customerLng) && customerLng >= -180 && customerLng <= 180) ? customerLng : null;
  const customerAddress = orderType === 'delivery' ? sanitize(body.customer_address || '') : '';
  const result = await env.DB.prepare(`INSERT INTO orders (order_number, branch_id, order_type, lang, customer_name, customer_phone, customer_address, customer_lat, customer_lng, items_json, subtotal, delivery_fee, total, payment_method, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'cod', 'pending', ?)`).bind(orderNumber, branchId, orderType, orderLang, customerName, customerPhone, customerAddress, customerLat, customerLng, JSON.stringify(cleanItems), subtotal, deliveryFee, total, notes).run();
  const orderId = result.meta.last_row_id;
  await env.DB.prepare(`INSERT INTO order_tracking (order_id, status, notes) VALUES (?, 'pending', ?)`).bind(orderId, orderType === 'pickup' ? 'تم استلام الطلب — استلام من الفرع' : 'تم استلام الطلب').run();
  return json({ success: true, order_number: orderNumber, order_id: orderId, order_type: orderType, lang: orderLang, total, delivery_fee: deliveryFee, branch_name: branch.name_ar, branch_phone: branch.phone, track_url: `${env.SITE_URL || ''}/track.html?order=${encodeURIComponent(orderNumber)}&k=${sig}` }, 201);
}
async function handleTrackOrder(orderNumber, request, env) {
  const ip = getIP(request);
  const rate = await checkRateLimit(env, `track:${ip}`, TRACK_RATE_PER_MIN, 60); if (!rate.allowed) return error('محاولات كثيرة — انتظر قليلاً ثم أعد المحاولة', 429);
  const missKey = `track_miss:${ip}`; let misses = 0; try { misses = parseInt(await env.KV.get(missKey) || '0', 10) || 0; } catch (e) { misses = 0; }
  if (misses >= TRACK_MISS_LIMIT) return error('تم إيقاف المحاولات مؤقتاً — تحقق من رقم الطلب أو رابط التتبع', 429);
  const num = String(orderNumber || '').trim().slice(0, 40); if (!num) return error('الطلب غير موجود', 404);
  const k = new URL(request.url).searchParams.get('k') || '';
  if (k) { const expect = await trackSig(num, env); if (k !== expect) { try { await env.KV.put(missKey, String(misses + 1), { expirationTtl: TRACK_MISS_WINDOW }); } catch (e) {} return error('الطلب غير موجود', 404); } }
  else if (env.TRACK_REQUIRE_SIG === '1') { try { await env.KV.put(missKey, String(misses + 1), { expirationTtl: TRACK_MISS_WINDOW }); } catch (e) {} return error('الطلب غير موجود', 404); }
  const order = await env.DB.prepare(`SELECT o.*, b.name_ar as branch_name, b.phone as branch_phone, b.lat as branch_lat, b.lng as branch_lng, u.name as driver_name, u.phone as driver_phone FROM orders o JOIN branches b ON o.branch_id = b.id LEFT JOIN users u ON o.driver_id = u.id WHERE o.order_number = ?`).bind(num).first();
  if (!order) { try { await env.KV.put(missKey, String(misses + 1), { expirationTtl: TRACK_MISS_WINDOW }); } catch (e) {} return error('الطلب غير موجود', 404); }
  const trackingResult = await env.DB.prepare(`SELECT status, notes, created_at FROM order_tracking WHERE order_id = ? ORDER BY created_at ASC`).bind(order.id).all();
  const isPickup = order.order_type === 'pickup'; let driverLocation = null;
  if (!isPickup && order.driver_id && order.status !== 'delivered' && order.status !== 'cancelled') { driverLocation = await env.DB.prepare(`SELECT lat, lng, created_at FROM driver_locations WHERE driver_id = ? ORDER BY created_at DESC LIMIT 1`).bind(order.driver_id).first(); }
  return json({ order: { number: order.order_number, status: order.status, status_text: statusTextFor(order), order_type: order.order_type || 'delivery', lang: order.lang || 'ar', customer_name: order.customer_name, customer_address: order.customer_address || '', customer_lat: order.customer_lat, customer_lng: order.customer_lng, subtotal: order.subtotal, delivery_fee: order.delivery_fee, total: order.total, payment_method: order.payment_method, created_at: order.created_at, items: JSON.parse(order.items_json), notes: order.notes }, branch: { name: order.branch_name, phone: order.branch_phone, lat: order.branch_lat, lng: order.branch_lng }, driver: (!isPickup && order.driver_id) ? { name: order.driver_name, phone: order.driver_phone, lat: driverLocation?.lat ?? order.driver_lat, lng: driverLocation?.lng ?? order.driver_lng, last_update: driverLocation?.created_at || null } : null, tracking: trackingResult.results, live_mode: env.LIVE_MODE || 'polling' });
}
async function handleSupervisorOrders(request, env) {
  const auth = await requireAuth(request, env, ['supervisor', 'super_admin']); if (auth.error) return auth.error;
  await maybePurgeStaleOrders(env);
  const url = new URL(request.url); let bid = auth.user.branch_id;
  if (auth.user.role === 'super_admin') { const q = url.searchParams.get('branch_id'); if (q) bid = q; }
  if (!bid) return json({ orders: [], count: 0, supervisor_name: auth.user.name, branch_name: null });
  const statusFilter = url.searchParams.get('status');
  let query = `SELECT o.*, u.name as driver_name, u.phone as driver_phone, b.name_ar as branch_name FROM orders o LEFT JOIN users u ON o.driver_id = u.id JOIN branches b ON o.branch_id = b.id WHERE o.branch_id = ?`;
  const params = [bid]; if (statusFilter) { query += ' AND o.status = ?'; params.push(statusFilter); }
  query += ' ORDER BY o.created_at DESC LIMIT 100';
  const result = await env.DB.prepare(query).bind(...params).all();
  const orders = result.results.map(o => ({ id: o.id, number: o.order_number, order_type: o.order_type || 'delivery', lang: o.lang || 'ar', branch_name: o.branch_name, customer_name: o.customer_name, customer_phone: o.customer_phone, customer_address: o.customer_address, customer_lat: o.customer_lat, customer_lng: o.customer_lng, items: JSON.parse(o.items_json), subtotal: o.subtotal, delivery_fee: o.delivery_fee, total: o.total, payment_method: o.payment_method, status: o.status, status_text: statusTextFor(o), driver_id: o.driver_id, driver_name: o.driver_name, driver_phone: o.driver_phone, driver_lat: o.driver_lat, driver_lng: o.driver_lng, notes: o.notes, created_at: o.created_at }));
  return json({ orders, count: orders.length, supervisor_name: auth.user.name, branch_name: orders[0]?.branch_name || null });
}
async function handleSupervisorDrivers(request, env) { const auth = await requireAuth(request, env, ['supervisor', 'super_admin']); if (auth.error) return auth.error; const result = await env.DB.prepare(`SELECT id, name, phone, username, is_active FROM users WHERE branch_id = ? AND role = 'driver' AND is_active = 1 ORDER BY name`).bind(auth.user.branch_id).all(); return json({ drivers: result.results }); }
async function handleBranchPool(request, env) {
  const auth = await requireAuth(request, env, ['driver', 'supervisor', 'super_admin']); if (auth.error) return auth.error;
  await maybePurgeStaleOrders(env);
  let branchId = auth.user.branch_id;
  if (auth.user.role === 'super_admin') { const q = new URL(request.url).searchParams.get('branch_id'); if (q) branchId = q; if (!branchId) return json({ orders: [], count: 0, driver_location: null }); }
  if (!branchId) return json({ orders: [], count: 0, driver_location: null });
  const result = await env.DB.prepare(`SELECT o.*, b.name_ar as branch_name, b.lat as branch_lat, b.lng as branch_lng FROM orders o JOIN branches b ON o.branch_id = b.id WHERE o.branch_id = ? AND o.order_type = 'delivery' AND o.status = 'ready' AND o.driver_id IS NULL ORDER BY o.created_at ASC LIMIT 50`).bind(branchId).all();
  const orders = result.results.map(o => ({ id: o.id, number: o.order_number, branch_name: o.branch_name, branch_lat: o.branch_lat, branch_lng: o.branch_lng, lang: o.lang || 'ar', customer_name: o.customer_name, customer_phone: o.customer_phone, customer_address: o.customer_address, customer_lat: o.customer_lat, customer_lng: o.customer_lng, items: JSON.parse(o.items_json), subtotal: o.subtotal, delivery_fee: o.delivery_fee, total: o.total, payment_method: o.payment_method, notes: o.notes, created_at: o.created_at }));
  let driverLocation = null;
  if (auth.user.role === 'driver') { const loc = await env.DB.prepare(`SELECT lat, lng, created_at FROM driver_locations WHERE driver_id = ? ORDER BY created_at DESC LIMIT 1`).bind(auth.user.id).first(); if (loc) driverLocation = { lat: loc.lat, lng: loc.lng, at: loc.created_at }; }
  return json({ orders, count: orders.length, branch_id: branchId, driver_location: driverLocation });
}
async function handleClaim(orderId, request, env) {
  const auth = await requireAuth(request, env, ['driver']); if (auth.error) return auth.error;
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first(); if (!order) return error('الطلب غير موجود', 404);
  if (order.branch_id !== auth.user.branch_id) return error('الطلب ليس من فرعك', 403);
  if (order.order_type !== 'delivery') return error('طلبات الاستلام لا تحتاج سائقاً', 409);
  if (order.status !== 'ready') return error('الطلب لم يعد جاهزاً للتعيين', 409);
  if (order.driver_id !== null) return error('الطلب مُسند لسائق آخر', 409);
  const result = await env.DB.prepare(`UPDATE orders SET status = 'driver_assigned', driver_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'ready' AND driver_id IS NULL AND order_type = 'delivery'`).bind(auth.user.id, orderId).run();
  if (result.meta.changes === 0) return error('الطلب لم يعد متاحاً — استلمه سائق آخر', 409);
  await env.DB.prepare(`INSERT INTO order_tracking (order_id, status, notes) VALUES (?, 'driver_assigned', ?)`).bind(orderId, `تم تعيين السائق: ${auth.user.name}`).run();
  return json({ success: true, order_id: orderId, order_number: order.order_number, lang: order.lang || 'ar', driver_id: auth.user.id, driver_name: auth.user.name });
}
async function handleDriverOrders(request, env) {
  const auth = await requireAuth(request, env, ['driver']); if (auth.error) return auth.error;
  await maybePurgeStaleOrders(env);
  const result = await env.DB.prepare(`SELECT o.*, b.name_ar as branch_name FROM orders o JOIN branches b ON o.branch_id = b.id WHERE o.driver_id = ? AND o.order_type = 'delivery' AND o.status IN ('driver_assigned','driver_at_restaurant','out_for_delivery','delivered') ORDER BY o.created_at DESC LIMIT 50`).bind(auth.user.id).all();
  const orders = [];
  for (const o of result.results) { const sig = await trackSig(o.order_number, env); orders.push({ id: o.id, number: o.order_number, branch_name: o.branch_name, lang: o.lang || 'ar', customer_name: o.customer_name, customer_phone: o.customer_phone, customer_address: o.customer_address, customer_lat: o.customer_lat, customer_lng: o.customer_lng, items: JSON.parse(o.items_json), total: o.total, delivery_fee: o.delivery_fee, status: o.status, status_text: statusTextFor(o), created_at: o.created_at, track_url: `${env.SITE_URL || ''}/track.html?order=${encodeURIComponent(o.order_number)}&k=${sig}` }); }
  const today = await env.DB.prepare(`SELECT COUNT(*) as total_delivered, SUM(delivery_fee) as earnings FROM orders WHERE driver_id = ? AND status = 'delivered' AND date(delivered_at, '${TZ_OFFSET}') = date('now', '${TZ_OFFSET}')`).bind(auth.user.id).first();
  return json({ orders, stats: { delivered_today: today?.total_delivered || 0, earnings_today: today?.earnings || 0 } });
}
async function handleUpdateStatus(orderId, request, env) {
  const auth = await requireAuth(request, env, null); if (auth.error) return auth.error;
  const user = auth.user; const body = await request.json().catch(() => null);
  if (!body || !body.status) return error('الحالة مطلوبة');
  const newStatus = body.status;
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first(); if (!order) return error('الطلب غير موجود', 404);
  const allowed = allowedNext(order); if (!allowed.includes(newStatus)) return error(`لا يمكن الانتقال من ${order.status} إلى ${newStatus}`, 409);
  const rolesAllowed = allowedRolesFor(order, newStatus); if (!rolesAllowed.includes(user.role)) return error('ليس لديك صلاحية لهذا الإجراء', 403);
  if (user.role === 'supervisor' && user.branch_id !== order.branch_id) return error('هذا الطلب ليس من فرعك', 403);
  if (user.role === 'driver' && order.driver_id !== user.id) return error('هذا الطلب ليس مسنداً إليك', 403);
  if (newStatus === 'driver_assigned' && !order.driver_id) return error('استخدم تعيين السائق أو استلامه من الحوض', 409);
  const isDecline = (newStatus === 'ready' && order.status === 'driver_assigned');
  if (newStatus === 'delivered') {
    const r = await env.DB.prepare(`UPDATE orders SET status = ?, delivered_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?`).bind(newStatus, orderId, order.status).run();
    if (!r.meta.changes) return error('تغيّرت حالة الطلب — حدّث ثم أعد المحاولة', 409);
    const fresh = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first(); await ledgerInsert(env, fresh, 'delivered');
  } else if (isDecline) {
    const r = await env.DB.prepare(`UPDATE orders SET status = 'ready', driver_id = NULL, driver_lat = NULL, driver_lng = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'driver_assigned'`).bind(orderId).run();
    if (!r.meta.changes) return error('تغيّرت حالة الطلب — حدّث ثم أعد المحاولة', 409);
  } else {
    const r = await env.DB.prepare(`UPDATE orders SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?`).bind(newStatus, orderId, order.status).run();
    if (!r.meta.changes) return error('تغيّرت حالة الطلب — حدّث ثم أعد المحاولة', 409);
    if (newStatus === 'cancelled') { const fresh = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first(); await ledgerInsert(env, fresh, 'cancelled'); }
  }
  await env.DB.prepare(`INSERT INTO order_tracking (order_id, status, notes) VALUES (?, ?, ?)`).bind(orderId, newStatus, sanitize(body.notes || '')).run();
  return json({ success: true, order_id: orderId, old_status: order.status, new_status: newStatus, lang: order.lang || 'ar' });
}
async function handleAssignDriver(orderId, request, env) {
  const auth = await requireAuth(request, env, ['supervisor', 'super_admin']); if (auth.error) return auth.error;
  const body = await request.json().catch(() => null); if (!body || !body.driver_id) return error('معرف السائق مطلوب');
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first(); if (!order) return error('الطلب غير موجود', 404);
  if (order.order_type === 'pickup') return error('طلبات الاستلام من الفرع لا تحتاج سائقاً', 409);
  if (auth.user.role === 'supervisor' && auth.user.branch_id !== order.branch_id) return error('هذا الطلب ليس من فرعك', 403);
  if (order.status !== 'ready') return error('الطلب ليس في حالة جاهز', 409);
  const driver = await env.DB.prepare(`SELECT * FROM users WHERE id = ? AND role = 'driver' AND is_active = 1 AND branch_id = ?`).bind(body.driver_id, order.branch_id).first();
  if (!driver) return error('السائق غير موجود في هذا الفرع أو معطل', 404);
  const r = await env.DB.prepare(`UPDATE orders SET status = 'driver_assigned', driver_id = ?, driver_lat = NULL, driver_lng = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'ready'`).bind(driver.id, orderId).run();
  if (!r.meta.changes) return error('تغيّرت حالة الطلب — حدّث ثم أعد المحاولة', 409);
  await env.DB.prepare(`INSERT INTO order_tracking (order_id, status, notes) VALUES (?, 'driver_assigned', ?)`).bind(orderId, `تم تعيين السائق: ${driver.name}`).run();
  return json({ success: true, order_id: orderId, lang: order.lang || 'ar', driver_id: driver.id, driver_name: driver.name, driver_phone: driver.phone });
}
async function handleDriverLocation(request, env) {
  const auth = await requireAuth(request, env, ['driver']); if (auth.error) return auth.error;
  const rl = await checkRateLimit(env, `driver_loc:${auth.user.id}`, 30, 60); if (!rl.allowed) return error('تحديثات موقع كثيرة جداً', 429);
  const body = await request.json().catch(() => null); if (!body) return error('بيانات ناقصة');
  const orderId = body.order_id ? parseInt(body.order_id) : null;
  const lat = parseFloat(body.lat); const lng = parseFloat(body.lng); const speed = parseFloat(body.speed) || 0; const heading = parseFloat(body.heading) || 0;
  if (!isFinite(lat) || !isFinite(lng)) return error('إحداثيات غير صالحة');
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return error('إحداثيات خارج النطاق', 400);
  if (orderId) { const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND driver_id = ? AND order_type = 'delivery' AND status IN ('driver_assigned','driver_at_restaurant','out_for_delivery')`).bind(orderId, auth.user.id).first(); if (order) { await env.DB.prepare(`INSERT INTO driver_locations (order_id, driver_id, lat, lng, speed, heading) VALUES (?, ?, ?, ?, ?, ?)`).bind(orderId, auth.user.id, lat, lng, speed, heading).run(); await env.DB.prepare('UPDATE orders SET driver_lat = ?, driver_lng = ? WHERE id = ?').bind(lat, lng, orderId).run(); return json({ success: true, received_at: new Date().toISOString() }); } }
  await env.DB.prepare(`INSERT INTO driver_locations (order_id, driver_id, lat, lng, speed, heading) VALUES (NULL, ?, ?, ?, ?, ?)`).bind(auth.user.id, lat, lng, speed, heading).run();
  return json({ success: true, received_at: new Date().toISOString() });
}
async function handleUploadPhoto(orderId, request, env) {
  const auth = await requireAuth(request, env, ['driver', 'super_admin']); if (auth.error) return auth.error;
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first(); if (!order) return error('الطلب غير موجود', 404);
  if (order.order_type === 'pickup') return error('لا توجد صورة إثبات لطلبات الاستلام', 409);
  if (auth.user.role === 'driver' && order.driver_id !== auth.user.id) return error('هذا الطلب ليس مسنداً إليك', 403);
  const contentType = request.headers.get('Content-Type') || ''; let bytes = null;
  if (contentType.includes('multipart/form-data')) { const form = await request.formData(); const file = form.get('photo'); if (!file || typeof file === 'string') return error('لا توجد صورة'); if (file.size > 5 * 1024 * 1024) return error('حجم الصورة كبير جداً (الحد 5MB)', 413); bytes = new Uint8Array(await file.arrayBuffer()); }
  else { const body = await request.json().catch(() => null); if (!body || !body.photo_base64) return error('لا توجد صورة'); let binary; try { const base64 = String(body.photo_base64).replace(/^data:image\/\w+;base64,/, ''); binary = atob(base64); } catch (e) { return error('بيانات الصورة غير صالحة', 400); } bytes = new Uint8Array(binary.length); for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i); if (bytes.length > 5 * 1024 * 1024) return error('حجم الصورة كبير جداً (الحد 5MB)', 413); }
  const ct = sniffImageType(bytes); if (!ct) return error('الملف ليس صورة صالحة (PNG/JPG/WebP/GIF فقط)', 400);
  const photoKey = `deliveries/${order.order_number}/${Date.now()}.jpg`;
  if (order.delivery_photo && order.delivery_photo !== photoKey) { try { await env.IMAGES.delete(order.delivery_photo); } catch (e) {} }
  await env.IMAGES.put(photoKey, bytes, { httpMetadata: { contentType: ct } });
  await env.DB.prepare('UPDATE orders SET delivery_photo = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(photoKey, orderId).run();
  return json({ success: true, photo_key: photoKey });
}
async function handleGetPhoto(orderId, request, env) {
  const auth = await requireAuth(request, env, ['supervisor', 'super_admin', 'driver']); if (auth.error) return auth.error;
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first(); if (!order) return error('الطلب غير موجود', 404);
  if (auth.user.role === 'driver' && order.driver_id !== auth.user.id) return error('هذا الطلب ليس مسنداً إليك', 403);
  if (auth.user.role === 'supervisor' && auth.user.branch_id !== order.branch_id) return error('هذا الطلب ليس من فرعك', 403);
  if (!order.delivery_photo) return error('لا توجد صورة لهذا الطلب', 404);
  const obj = await env.IMAGES.get(order.delivery_photo); if (!obj) return error('الصورة غير موجودة في التخزين', 404);
  return new Response(obj.body, { headers: { 'Content-Type': obj.httpMetadata?.contentType || 'image/jpeg', 'Cache-Control': 'private, max-age=3600', ...CORS_HEADERS } });
}
async function handleAdminOrders(request, env) {
  const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error;
  await maybePurgeStaleOrders(env);
  const url = new URL(request.url);
  const branchId = url.searchParams.get('branch_id'); const status = url.searchParams.get('status'); const type = url.searchParams.get('type'); const search = url.searchParams.get('search'); const dateFrom = url.searchParams.get('from'); const dateTo = url.searchParams.get('to');
  let query = `SELECT o.*, b.name_ar as branch_name, u.name as driver_name FROM orders o JOIN branches b ON o.branch_id = b.id LEFT JOIN users u ON o.driver_id = u.id WHERE 1=1`;
  const params = [];
  if (branchId) { query += ' AND o.branch_id = ?'; params.push(branchId); }
  if (status) { query += ' AND o.status = ?'; params.push(status); }
  if (type) { query += ' AND o.order_type = ?'; params.push(type); }
  if (search) { query += ' AND (o.order_number LIKE ? OR o.customer_phone LIKE ? OR o.customer_name LIKE ?)'; const s = `%${search}%`; params.push(s, s, s); }
  if (dateFrom) { query += ` AND date(o.created_at, '${TZ_OFFSET}') >= ?`; params.push(dateFrom); }
  if (dateTo) { query += ` AND date(o.created_at, '${TZ_OFFSET}') <= ?`; params.push(dateTo); }
  query += ' ORDER BY o.created_at DESC LIMIT 200';
  const result = await env.DB.prepare(query).bind(...params).all();
  const orders = result.results.map(o => ({ id: o.id, number: o.order_number, branch_name: o.branch_name, order_type: o.order_type || 'delivery', lang: o.lang || 'ar', customer_name: o.customer_name, customer_phone: o.customer_phone, total: o.total, delivery_fee: o.delivery_fee, payment_method: o.payment_method, payment_status: o.payment_status, status: o.status, status_text: statusTextFor(o), driver_name: o.driver_name, created_at: o.created_at, has_photo: !!o.delivery_photo }));
  return json({ orders, count: orders.length });
} async function handleAdminUsersList(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; const result = await env.DB.prepare(`SELECT u.id, u.name, u.phone, u.username, u.role, u.branch_id, u.is_active, u.must_change_password, u.last_login, u.created_at, b.name_ar as branch_name FROM users u LEFT JOIN branches b ON u.branch_id = b.id ORDER BY u.role, u.name`).all(); return json({ users: result.results }); }
async function handleAdminUsersCreate(request, env) {
  const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error;
  const body = await request.json().catch(() => null); if (!body) return error('بيانات ناقصة');
  const name = sanitize(body.name); const phone = sanitize(body.phone || ''); const username = sanitize(body.username).toLowerCase(); const password = body.password || null; const role = body.role; const branchId = sanitize(body.branch_id || '');
  if (!name || !username) return error('الاسم واسم المستخدم مطلوبان');
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) return error('اسم المستخدم: أحرف إنجليزية صغيرة وأرقام و . _ - فقط (3-30)');
  if (!['supervisor', 'driver'].includes(role)) return error('دور غير صالح');
  if (!branchId) return error('يجب تحديد الفرع');
  const br = await env.DB.prepare('SELECT id FROM branches WHERE id = ?').bind(branchId).first(); if (!br) return error('الفرع غير موجود في النظام — احفظ الإعدادات أولاً لمزامنة الفروع', 409);
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind(username).first(); if (exists) return error('اسم المستخدم مستخدم بالفعل', 409);
  if (password && (password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password))) return error('كلمة المرور المخصصة ضعيفة — 8 أحرف على الأقل، كبير وصغير ورقم');
  const tempPass = password || ('Mk@' + generateSalt().slice(0, 8)); const salt = generateSalt(); const hash = await hashPassword(tempPass, salt);
  const result = await env.DB.prepare(`INSERT INTO users (name, phone, username, password_hash, password_salt, role, branch_id, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`).bind(name, phone, username, hash, salt, role, branchId).run();
  return json({ success: true, user_id: result.meta.last_row_id, username, temp_password: tempPass, note: 'سلّم كلمة المرور للموظف الآن – لن تظهر مرة أخرى' }, 201);
}
async function handleAdminUsersUpdate(userId, request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; const body = await request.json().catch(() => null); if (!body) return error('بيانات ناقصة'); const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first(); if (!user) return error('المستخدم غير موجود', 404); if (user.role === 'super_admin' && body.is_active === 0) return error('لا يمكن تعطيل حساب المالك', 403); if (user.id === auth.user.id && body.is_active === 0) return error('لا يمكنك تعطيل حسابك الحالي', 403); const name = body.name !== undefined ? sanitize(body.name) : user.name; const phone = body.phone !== undefined ? sanitize(body.phone) : user.phone; const branchId = body.branch_id !== undefined ? sanitize(body.branch_id) : user.branch_id; const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : user.is_active; await env.DB.prepare(`UPDATE users SET name = ?, phone = ?, branch_id = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(name, phone, branchId, isActive, userId).run(); return json({ success: true }); }
async function handleAdminUsersDelete(userId, request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first(); if (!user) return error('المستخدم غير موجود', 404); if (user.role === 'super_admin') return error('لا يمكن حذف حساب المالك', 403); if (user.id === auth.user.id) return error('لا يمكنك حذف حسابك الحالي', 403); const hasOrders = await env.DB.prepare('SELECT 1 FROM orders WHERE driver_id = ? LIMIT 1').bind(userId).first(); if (hasOrders) return error('لا يمكن حذف موظف له طلبات — استخدم التعطيل', 409); await env.DB.prepare('DELETE FROM driver_locations WHERE driver_id = ?').bind(userId).run(); await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run(); await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId).run(); return json({ success: true }); }
async function handleAdminUsersReset(userId, request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first(); if (!user) return error('المستخدم غير موجود', 404); const tempPass = 'Mk@' + generateSalt().slice(0, 8); const salt = generateSalt(); const hash = await hashPassword(tempPass, salt); await env.DB.prepare(`UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 1, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(hash, salt, userId).run(); return json({ success: true, username: user.username, temp_password: tempPass, note: 'سلّم كلمة المرور للموظف الآن – لن تظهر مرة أخرى' }); }
async function handleReportsSummary(request, env) {
  const auth = await requireAuth(request, env, ['super_admin', 'supervisor']); if (auth.error) return auth.error;
  const url = new URL(request.url); let branchId = url.searchParams.get('branch_id'); const period = url.searchParams.get('period') || 'today';
  if (auth.user.role === 'supervisor') branchId = auth.user.branch_id;
  const dateCondition = { today: `date(o.created_at, '${TZ_OFFSET}') = date('now', '${TZ_OFFSET}')`, week: `date(o.created_at, '${TZ_OFFSET}') >= date('now', '${TZ_OFFSET}', '-7 days')`, month: `date(o.created_at, '${TZ_OFFSET}') >= date('now', '${TZ_OFFSET}', '-30 days')` }[period] || `date(o.created_at, '${TZ_OFFSET}') = date('now', '${TZ_OFFSET}')`;
  let where = dateCondition; const params = []; if (branchId) { where += ' AND o.branch_id = ?'; params.push(branchId); }
  const totals = await env.DB.prepare(`SELECT COUNT(*) as total_orders, SUM(CASE WHEN o.status = 'delivered' THEN 1 ELSE 0 END) as delivered, SUM(CASE WHEN o.status = 'cancelled' THEN 1 ELSE 0 END) as cancelled, SUM(CASE WHEN o.status = 'delivered' AND o.order_type = 'pickup' THEN 1 ELSE 0 END) as pickup_delivered, SUM(CASE WHEN o.status = 'delivered' AND o.order_type = 'delivery' THEN 1 ELSE 0 END) as delivery_delivered, SUM(CASE WHEN o.status = 'delivered' THEN o.total ELSE 0 END) as revenue, AVG(CASE WHEN o.status = 'delivered' THEN o.total ELSE NULL END) as avg_order FROM orders o WHERE ${where}`).bind(...params).first();
  let perBranch = [];
  if (auth.user.role === 'super_admin') { const pb = await env.DB.prepare(`SELECT b.name_ar as branch_name, COUNT(*) as orders_count, SUM(CASE WHEN o.status = 'delivered' THEN o.total ELSE 0 END) as revenue FROM orders o JOIN branches b ON o.branch_id = b.id WHERE ${dateCondition} GROUP BY o.branch_id ORDER BY revenue DESC`).all(); perBranch = pb.results; }
  const driversParams = branchId ? [branchId] : [];
  const drivers = await env.DB.prepare(`SELECT u.name as driver_name, COUNT(*) as deliveries, SUM(o.delivery_fee) as earnings FROM orders o JOIN users u ON o.driver_id = u.id WHERE o.status = 'delivered' AND ${where.replace(/o\.created_at/g, 'o.delivered_at')} GROUP BY o.driver_id ORDER BY deliveries DESC`).bind(...driversParams).all();
  let topItems = [];
  try { const ti = await env.DB.prepare(`SELECT json_extract(j.value, '$.name') as name, SUM(CAST(json_extract(j.value, '$.qty') AS INTEGER)) as qty FROM orders o, json_each(o.items_json) j WHERE o.status = 'delivered' AND ${where} GROUP BY name ORDER BY qty DESC LIMIT 5`).bind(...(branchId ? [branchId] : [])).all(); topItems = ti.results; } catch (e) { topItems = []; }
  return json({ period, timezone: TZ_LABEL, local_date: localDateStr(), totals: { total_orders: totals?.total_orders || 0, delivered: totals?.delivered || 0, cancelled: totals?.cancelled || 0, pickup_delivered: totals?.pickup_delivered || 0, delivery_delivered: totals?.delivery_delivered || 0, revenue: totals?.revenue || 0, avg_order: Math.round(totals?.avg_order || 0) }, per_branch: perBranch, drivers: drivers.results, top_items: topItems });
}
async function handleReportsAccounting(request, env) {
  const auth = await requireAuth(request, env, ['super_admin', 'supervisor']); if (auth.error) return auth.error;
  const url = new URL(request.url); let branchId = url.searchParams.get('branch_id') || ''; if (auth.user.role === 'supervisor') branchId = auth.user.branch_id || '';
  const ym = localYearMonth(); const from = url.searchParams.get('from') || (ym + '-01'); const to = url.searchParams.get('to') || localDateStr();
  const rows = await env.DB.prepare(`SELECT strftime('%Y-%m', closed_at, '${TZ_OFFSET}') AS ym, kind, order_type, branch_id, driver_id, COUNT(*) AS n, SUM(gross) AS gross, SUM(fees) AS fees FROM order_ledger WHERE date(closed_at, '${TZ_OFFSET}') BETWEEN ? AND ? AND (? = '' OR branch_id = ?) GROUP BY ym, kind, order_type, branch_id, driver_id ORDER BY ym`).bind(from, to, branchId, branchId).all();
  const totals = { orders: 0, delivered: 0, cancelled: 0, abandoned: 0, gross: 0, fees: 0, pickup_gross: 0, delivery_gross: 0 };
  const monthsMap = {}; const branchesMap = {}; const driversMap = {};
  for (const r of rows.results) { const g = r.gross || 0; const f = r.fees || 0; const m = monthsMap[r.ym] || (monthsMap[r.ym] = { ym: r.ym, orders: 0, delivered: 0, cancelled: 0, abandoned: 0, gross: 0, fees: 0 }); m.orders += r.n; totals.orders += r.n; if (r.kind === 'cancelled') { m.cancelled += r.n; totals.cancelled += r.n; } if (r.kind === 'abandoned') { m.abandoned += r.n; totals.abandoned += r.n; } if (r.kind === 'delivered') { m.delivered += r.n; totals.delivered += r.n; m.gross += g; totals.gross += g; m.fees += f; totals.fees += f; if (r.order_type === 'pickup') totals.pickup_gross += g; else totals.delivery_gross += g; if (r.driver_id) { const d = driversMap[r.driver_id] || (driversMap[r.driver_id] = { driver_id: r.driver_id, deliveries: 0, earnings: 0 }); d.deliveries += r.n; d.earnings += f; } } if (r.branch_id) { const b = branchesMap[r.branch_id] || (branchesMap[r.branch_id] = { branch_id: r.branch_id, orders: 0, delivered: 0, gross: 0 }); b.orders += r.n; if (r.kind === 'delivered') { b.delivered += r.n; b.gross += g; } } }
  const months = Object.values(monthsMap).sort((a, b) => a.ym.localeCompare(b.ym));
  totals.gross = Math.round(totals.gross * 100) / 100; totals.fees = Math.round(totals.fees * 100) / 100; totals.pickup_gross = Math.round(totals.pickup_gross * 100) / 100; totals.delivery_gross = Math.round(totals.delivery_gross * 100) / 100;
  totals.avg = totals.delivered ? Math.round(totals.gross / totals.delivered) : 0;
  totals.cancel_rate = totals.orders ? Math.round(((totals.cancelled + totals.abandoned) / totals.orders) * 100) : 0;
  const branches = [];
  if (Object.keys(branchesMap).length) { const brs = await env.DB.prepare('SELECT id, name_ar, name_en FROM branches').all(); const nameById = {}; brs.results.forEach(b => { nameById[b.id] = b; }); for (const id in branchesMap) { const b = branchesMap[id]; branches.push({ ...b, gross: Math.round(b.gross * 100) / 100, branch_name: nameById[id]?.name_ar || id, branch_name_en: nameById[id]?.name_en || id }); } branches.sort((a, b) => b.gross - a.gross); }
  const drivers = [];
  if (Object.keys(driversMap).length) { const usrs = await env.DB.prepare('SELECT id, name FROM users WHERE role = ?').bind('driver').all(); const nameById = {}; usrs.results.forEach(u => { nameById[u.id] = u.name; }); for (const id in driversMap) { const d = driversMap[id]; drivers.push({ ...d, earnings: Math.round(d.earnings * 100) / 100, driver_name: nameById[id] || ('#' + id) }); } drivers.sort((a, b) => b.deliveries - a.deliveries); }
  let topItems = [];
  try { const ti = await env.DB.prepare(`SELECT COALESCE(json_extract(j.value,'$.name_ar'), json_extract(j.value,'$.name')) AS name_ar, json_extract(j.value,'$.name_en') AS name_en, SUM(CAST(json_extract(j.value,'$.qty') AS INTEGER)) AS qty, SUM(CAST(json_extract(j.value,'$.qty') AS INTEGER) * CAST(json_extract(j.value,'$.price') AS REAL)) AS revenue FROM orders o, json_each(o.items_json) j WHERE o.status = 'delivered' AND date(o.delivered_at, '${TZ_OFFSET}') BETWEEN ? AND ? AND (? = '' OR o.branch_id = ?) GROUP BY name_ar ORDER BY qty DESC LIMIT 10`).bind(from, to, branchId, branchId).all(); topItems = ti.results; } catch (e) { topItems = []; }
  return json({ from, to, timezone: TZ_LABEL, totals, months, branches, drivers, top_items: topItems });
}
function imgCt(key) { if (/\.png$/i.test(key)) return 'image/png'; if (/\.(jpg|jpeg)$/i.test(key)) return 'image/jpeg'; if (/\.webp$/i.test(key)) return 'image/webp'; if (/\.gif$/i.test(key)) return 'image/gif'; if (/\.ico$/i.test(key)) return 'image/x-icon'; return 'application/octet-stream'; }
function sniffImageType(b) { if (!b || b.length < 12) return null; if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'image/png'; if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg'; if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'; if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'; return null; }
function validImgKey(key) { return !!key && key.indexOf('..') < 0 && key.indexOf('trash/') !== 0 && key.length < 300; }
async function handleImgServe(key, env) { if (!validImgKey(key)) return error('مفتاح صورة غير صالح', 400); if (!key.startsWith('img/')) return error('غير مصرح بالوصول', 403); try { const obj = await env.IMAGES.get(key); if (obj) return new Response(obj.body, { headers: { 'Content-Type': obj.httpMetadata?.contentType || imgCt(key), 'Cache-Control': 'public, max-age=31536000, immutable', ...CORS_HEADERS } }); } catch (e) {} if (APP_IMG_FALLBACK.indexOf(key) >= 0) { try { const safeUrl = RAW_BASE + key.split('/').map(encodeURIComponent).join('/'); const r = await fetch(safeUrl, { headers: { 'User-Agent': 'makaronjy-worker' } }); if (r.ok) { const buf = await r.arrayBuffer(); if (buf && buf.byteLength > 0) { const bytes = new Uint8Array(buf); const ct = sniffImageType(bytes) || imgCt(key); try { await env.IMAGES.put(key, buf, { httpMetadata: { contentType: ct } }); } catch (e) {} return new Response(buf, { headers: { 'Content-Type': ct, 'Cache-Control': 'public, max-age=86400', ...CORS_HEADERS } }); } } } catch (e) {} } return error('الصورة غير موجودة', 404); }
async function handleImgPut(request, env, key) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; if (!validImgKey(key)) return error('مفتاح صورة غير صالح', 400); if (!key.startsWith('img/')) return error('غير مصرح بالوصول', 403); const body = await request.json().catch(() => null); if (!body || !body.data) return error('لا توجد بيانات صورة', 400); let bytes; try { const b64 = String(body.data).replace(/^data:[^;]+;base64,/, ''); const bin = atob(b64); bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); } catch (e) { return error('بيانات الصورة غير صالحة', 400); } if (bytes.length > 6 * 1024 * 1024) return error('الصورة أكبر من 6MB — قلّل الجودة من إعدادات الضغط', 413); const ct = sniffImageType(bytes); if (!ct) return error('الملف ليس صورة صالحة (PNG/JPG/WebP/GIF فقط)', 400); await env.IMAGES.put(key, bytes, { httpMetadata: { contentType: ct } }); return json({ success: true, key, url: '/api/img/' + key, bytes: bytes.length, contentType: ct }); }
async function handleImgDelete(request, env, key) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; if (!validImgKey(key)) return error('مفتاح صورة غير صالح', 400); if (!key.startsWith('img/')) return error('غير مصرح بالوصول', 403); let trashed = false, trashKey = null; try { const obj = await env.IMAGES.get(key); if (obj) { const buf = await obj.arrayBuffer(); trashKey = 'trash/' + Date.now() + '/' + key; await env.IMAGES.put(trashKey, buf, { httpMetadata: { contentType: obj.httpMetadata?.contentType || imgCt(key) }, customMetadata: { originalKey: key, deletedAt: new Date().toISOString() } }); trashed = true; } } catch (e) { console.error('trash copy failed:', e); } await env.IMAGES.delete(key); return json({ success: true, deleted: key, trashed, trashKey, retentionDays: TRASH_DAYS }); }
async function handleImgList(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; const prefix = new URL(request.url).searchParams.get('prefix') || ''; const objects = await r2ListAll(env.IMAGES, prefix); return json({ files: objects.filter(o => o.key.indexOf('trash/') !== 0).map(o => ({ name: o.key.split('/').pop(), path: o.key, size: o.size, sha: null })) }); }
function parseTrashKey(k) { const rest = k.slice('trash/'.length); const i = rest.indexOf('/'); if (i < 0) return null; const ts = parseInt(rest.slice(0, i), 10); const originalKey = rest.slice(i + 1); if (!isFinite(ts) || !originalKey) return null; return { ts, originalKey }; }
async function handleTrashList(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; const objects = await r2ListAll(env.IMAGES, 'trash/'); const items = []; for (const o of objects) { const p = parseTrashKey(o.key); if (!p) continue; items.push({ trashKey: o.key, originalKey: p.originalKey, name: p.originalKey.split('/').pop(), deletedAt: new Date(p.ts).toISOString(), size: o.size, daysLeft: Math.max(0, TRASH_DAYS - Math.floor((Date.now() - p.ts) / 86400000)) }); } items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)); return json({ items, count: items.length, retentionDays: TRASH_DAYS }); }
async function handleTrashRestore(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; const body = await request.json().catch(() => null); const trashKey = body && body.trashKey; if (!trashKey || trashKey.indexOf('trash/') !== 0) return error('مفتاح سلة مهملات غير صالح', 400); const p = parseTrashKey(trashKey); if (!p) return error('مفتاح سلة مهملات غير صالح', 400); if (!p.originalKey.startsWith('img/')) return error('مفتاح غير صالح', 400); const obj = await env.IMAGES.get(trashKey); if (!obj) return error('العنصر غير موجود في سلة المهملات', 404); const buf = await obj.arrayBuffer(); const bytes = new Uint8Array(buf); await env.IMAGES.put(p.originalKey, buf, { httpMetadata: { contentType: obj.httpMetadata?.contentType || sniffImageType(bytes) || imgCt(p.originalKey) } }); await env.IMAGES.delete(trashKey); return json({ success: true, restored: p.originalKey }); }
async function handleTrashPurgeOne(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; const body = await request.json().catch(() => null); const trashKey = body && body.trashKey; if (!trashKey || trashKey.indexOf('trash/') !== 0) return error('مفتاح سلة مهملات غير صالح', 400); await env.IMAGES.delete(trashKey); return json({ success: true, purged: trashKey }); }
async function purgeOldTrash(env, days) { const cutoff = Date.now() - (days || TRASH_DAYS) * 86400000; const objects = await r2ListAll(env.IMAGES, 'trash/'); let removed = 0; for (const o of objects) { const p = parseTrashKey(o.key); if (p && p.ts < cutoff) { try { await env.IMAGES.delete(o.key); removed++; } catch (e) {} } } return removed; }
async function purgeOldDeliveryPhotos(env, days) { const cutoff = Date.now() - (days || DELIVERY_PHOTO_DAYS) * 86400000; const objects = await r2ListAll(env.IMAGES, 'deliveries/'); let removed = 0; for (const o of objects) { const m = o.key.match(/\/(\d{10,})\.(jpg|jpeg|png|webp|gif)$/i); const ts = m ? parseInt(m[1], 10) : 0; if (ts && ts < cutoff) { try { await env.IMAGES.delete(o.key); removed++; } catch (e) {} } } return removed; }
async function buildAndStoreBackup(env) {
  const [orders, users, branches, tracking, ledger, appRow] = await Promise.all([ env.DB.prepare('SELECT * FROM orders').all(), env.DB.prepare('SELECT id, name, phone, username, role, branch_id, is_active FROM users').all(), env.DB.prepare('SELECT * FROM branches').all(), env.DB.prepare("SELECT * FROM order_tracking WHERE created_at >= datetime('now', '-30 days')").all(), env.DB.prepare('SELECT * FROM order_ledger').all(), env.DB.prepare('SELECT * FROM app_data WHERE id = 1').first() ]);
  let appData = null;
  if (appRow) { let menu = null, settings = null; try { menu = JSON.parse(appRow.menu_json); } catch (e) {} try { settings = JSON.parse(appRow.settings_json); } catch (e) {} appData = { menu, settings, updated_at: appRow.updated_at || null }; }
  let imageKeys = []; try { const objs = await r2ListAll(env.IMAGES, 'img/'); imageKeys = objs.map(o => ({ key: o.key, size: o.size })); } catch (e) {}
  const backup = { exported_at: new Date().toISOString(), local_date: localDateStr(), timezone: TZ_LABEL, version: '3.2', app_data: appData, images_inventory: imageKeys, branches: branches.results, users: users.results, orders: orders.results, order_tracking: tracking.results, order_ledger: ledger.results };
  const key = `backups/backup-${localDateStr()}.json`;
  await env.BACKUPS.put(key, JSON.stringify(backup), { httpMetadata: { contentType: 'application/json' } });
  const list = await env.BACKUPS.list({ prefix: 'backups/' });
  if (list.objects.length > 30) { const sorted = list.objects.sort((a, b) => a.key.localeCompare(b.key)); await env.BACKUPS.delete(sorted.slice(0, list.objects.length - 30).map(o => o.key)); }
  let sections = 0, items = 0; if (appData && Array.isArray(appData.menu)) { sections = appData.menu.length; appData.menu.forEach(s => { items += (s.items || []).length; }); }
  return { key, has_app_data: !!appData, menu_sections: sections, menu_items: items, settings_keys: appData && appData.settings ? Object.keys(appData.settings).length : 0, images_count: imageKeys.length, orders: orders.results.length, users: users.results.length };
}
async function handleBackupNow(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; try { const info = await buildAndStoreBackup(env); return json({ success: true, message: 'تم إنشاء النسخة الاحتياطية (تشمل المنيو والإعدادات)', ...info }); } catch (e) { console.error('Backup now error:', e); return error('فشل النسخ الاحتياطي: ' + e.message, 500); } }
async function handleBackupList(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; const list = await env.BACKUPS.list({ prefix: 'backups/' }); const items = list.objects.map(o => ({ key: o.key, name: o.key.split('/').pop(), size: o.size, uploaded: o.uploaded })).sort((a, b) => b.key.localeCompare(a.key)); return json({ items, count: items.length }); }
async function scanItemOrphans(env) { const row = await env.DB.prepare('SELECT menu_json FROM app_data WHERE id = 1').first(); let menu = []; try { menu = row ? JSON.parse(row.menu_json) : []; } catch (e) { menu = []; } const used = {}; let itemCount = 0; (Array.isArray(menu) ? menu : []).forEach(s => { (s.items || []).forEach(it => { if (it && it.id) { used['img/items/' + it.id + '.png'] = true; itemCount++; } }); }); const objects = await r2ListAll(env.IMAGES, 'img/items/'); const orphans = objects.filter(o => !used[o.key]).map(o => ({ key: o.key, name: o.key.split('/').pop(), size: o.size })); const totalBytes = orphans.reduce((a, b) => a + (b.size || 0), 0); return { ok: itemCount > 0, menu_items: itemCount, images_total: objects.length, orphans, orphan_count: orphans.length, orphan_bytes: totalBytes, ratio: objects.length ? orphans.length / objects.length : 0 }; }
async function handleItemOrphans(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; try { const s = await scanItemOrphans(env); if (!s.ok) return json({ success: false, error: 'المنيو فارغ أو غير قابل للقراءة — أُلغي الفحص حمايةً للصور', menu_items: 0, images_total: s.images_total, orphans: [], orphan_count: 0 }); return json({ success: true, menu_items: s.menu_items, images_total: s.images_total, orphan_count: s.orphan_count, orphan_bytes: s.orphan_bytes, high_risk: s.ratio > 0.8, orphans: s.orphans }); } catch (e) { return error('فشل الفحص: ' + e.message, 500); } }
async function handleItemOrphansClean(request, env) { const auth = await requireAuth(request, env, ['super_admin']); if (auth.error) return auth.error; try { const s = await scanItemOrphans(env); if (!s.ok) return error('المنيو فارغ — أُلغي التنظيف حمايةً للصور', 409); if (!s.orphans.length) return json({ success: true, moved: 0, failed: 0, message: 'لا توجد صور يتيمة' }); let moved = 0, failed = 0; for (const o of s.orphans) { try { const obj = await env.IMAGES.get(o.key); if (obj) { const buf = await obj.arrayBuffer(); await env.IMAGES.put('trash/' + Date.now() + '/' + o.key, buf, { httpMetadata: { contentType: obj.httpMetadata?.contentType || imgCt(o.key) }, customMetadata: { originalKey: o.key, deletedAt: new Date().toISOString(), reason: 'item-orphan' } }); } await env.IMAGES.delete(o.key); moved++; } catch (e) { failed++; } } return json({ success: true, moved, failed, retentionDays: TRASH_DAYS }); } catch (e) { return error('فشل التنظيف: ' + e.message, 500); } }
export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
    const url = new URL(request.url); const path = url.pathname;
    try {
      if (path === '/api/health' && request.method === 'GET') return json({ status: 'ok', version: '3.2', features: ['size-pricing','decline-returns-to-pool','optimistic-status-lock','token-version-revocation','current-password-required','failure-only-login-lockout','github-bridge-closed','recover-owner-post','utf8-jwt','signed-track-optional','crypto-order-numbers','reports-bind-fix','img-prefix-guard','photo-sniff','per-phone-order-cap','delivery-photo-retention','nosniff','riyadh-time-reports','branch-auto-sync','schema-check-endpoint'], live_mode: env.LIVE_MODE || 'polling', timezone: TZ_LABEL, local_date: localDateStr(), trash_days: TRASH_DAYS, limits: { max_qty_per_item: MAX_QTY_PER_ITEM, max_items_per_order: MAX_ITEMS_PER_ORDER, max_active_orders_per_phone: MAX_ACTIVE_ORDERS_PER_PHONE } });
      if (path === '/api/recover-owner' && request.method === 'POST') return await handleRecoverOwner(request, env);
      if (path === '/api/data/menu' && request.method === 'GET') { const r = await checkRateLimit(env, `data:${getIP(request)}`, DATA_RATE_PER_MIN, 60); if (!r.allowed) return error('محاولات كثيرة — انتظر قليلاً', 429); return await handleGetMenu(env); }
      if (path === '/api/data/menu' && request.method === 'PUT') return await handleSaveMenu(request, env);
      if (path === '/api/data/settings' && request.method === 'GET') { const r = await checkRateLimit(env, `data:${getIP(request)}`, DATA_RATE_PER_MIN, 60); if (!r.allowed) return error('محاولات كثيرة — انتظر قليلاً', 429); return await handleGetSettings(env); }
      if (path === '/api/data/settings' && request.method === 'PUT') return await handleSaveSettings(request, env);
      if (path === '/api/migrate/github' && request.method === 'POST') return await handleMigrateFromGithub(request, env);
      if (path === '/api/auth/login' && request.method === 'POST') return await handleLogin(request, env);
      if (path === '/api/auth/admin-bridge' && request.method === 'POST') return await handleAdminBridge(request, env);
      if (path === '/api/auth/change-password' && request.method === 'POST') return await handleChangePassword(request, env);
      if (path === '/api/orders' && request.method === 'POST') return await handleCreateOrder(request, env);
      if (path.startsWith('/api/track/') && request.method === 'GET') return await handleTrackOrder(decodeURIComponent(path.split('/').pop()), request, env);
      if (path === '/api/branch/pool' && request.method === 'GET') return await handleBranchPool(request, env);
      if (path === '/api/supervisor/orders' && request.method === 'GET') return await handleSupervisorOrders(request, env);
      if (path === '/api/supervisor/drivers' && request.method === 'GET') return await handleSupervisorDrivers(request, env);
      if (path === '/api/driver/orders' && request.method === 'GET') return await handleDriverOrders(request, env);
      if (path === '/api/driver/location' && request.method === 'POST') return await handleDriverLocation(request, env);
      let m = path.match(/^\/api\/orders\/(\d+)\/status$/);
      if (m && request.method === 'PUT') return await handleUpdateStatus(parseInt(m[1]), request, env);
      m = path.match(/^\/api\/orders\/(\d+)\/assign$/);
      if (m && request.method === 'PUT') return await handleAssignDriver(parseInt(m[1]), request, env);
      m = path.match(/^\/api\/orders\/(\d+)\/claim$/);
      if (m && request.method === 'POST') return await handleClaim(parseInt(m[1]), request, env);
      m = path.match(/^\/api\/orders\/(\d+)\/photo$/);
      if (m && request.method === 'POST') return await handleUploadPhoto(parseInt(m[1]), request, env);
      if (m && request.method === 'GET') return await handleGetPhoto(parseInt(m[1]), request, env);
      if (path === '/api/admin/orders' && request.method === 'GET') return await handleAdminOrders(request, env);
      if (path === '/api/admin/users' && request.method === 'GET') return await handleAdminUsersList(request, env);
      if (path === '/api/admin/users' && request.method === 'POST') return await handleAdminUsersCreate(request, env);
      m = path.match(/^\/api\/admin\/users\/(\d+)\/reset-password$/);
      if (m && request.method === 'POST') return await handleAdminUsersReset(parseInt(m[1]), request, env);
      m = path.match(/^\/api\/admin\/users\/(\d+)$/);
      if (m && request.method === 'DELETE') return await handleAdminUsersDelete(parseInt(m[1]), request, env);
      if (m && request.method === 'PUT') return await handleAdminUsersUpdate(parseInt(m[1]), request, env);
      if (path === '/api/reports/summary' && request.method === 'GET') return await handleReportsSummary(request, env);
      if (path === '/api/reports/accounting' && request.method === 'GET') return await handleReportsAccounting(request, env);
      if (path === '/api/admin/schema-check' && request.method === 'GET') return await handleSchemaCheck(request, env);
      if (path === '/api/admin/backup-now' && request.method === 'POST') return await handleBackupNow(request, env);
      if (path === '/api/admin/backups' && request.method === 'GET') return await handleBackupList(request, env);
      if (path === '/api/admin/item-orphans' && request.method === 'GET') return await handleItemOrphans(request, env);
      if (path === '/api/admin/item-orphans-clean' && request.method === 'POST') return await handleItemOrphansClean(request, env);
      if (path === '/api/img/trash' && request.method === 'GET') return await handleTrashList(request, env);
      if (path === '/api/img/restore' && request.method === 'POST') return await handleTrashRestore(request, env);
      if (path === '/api/img/purge' && request.method === 'POST') return await handleTrashPurgeOne(request, env);
      if (path === '/api/img' && request.method === 'GET') return await handleImgList(request, env);
      if (path.startsWith('/api/img/')) { const key = decodeURIComponent(path.slice('/api/img/'.length)); if (!key) return error('مفتاح الصورة مطلوب', 400); if (request.method === 'GET') return await handleImgServe(key, env); if (request.method === 'PUT') return await handleImgPut(request, env, key); if (request.method === 'DELETE') return await handleImgDelete(request, env, key); }
      return error('Not found', 404);
    } catch (e) { console.error('Worker error:', e); return error('Internal server error: ' + e.message, 500); }
  },
  async scheduled(event, env, ctx) {
    try {
      if (event.cron === '0 3 * * *') {
        await env.DB.prepare(`DELETE FROM used_order_numbers WHERE expires_at < date('now', '${TZ_OFFSET}')`).run();
        await env.DB.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
        await env.DB.prepare("DELETE FROM driver_locations WHERE created_at < datetime('now', '-7 days')").run();
        await env.DB.prepare(`DELETE FROM order_tracking WHERE order_id IN (SELECT id FROM orders WHERE status = 'archived' AND updated_at < datetime('now', '-90 days'))`).run();
        const old = await env.DB.prepare(`SELECT * FROM orders WHERE status = 'pending' AND created_at < datetime('now', '-24 hours')`).all();
        for (const o of old.results) { await ledgerInsert(env, o, 'abandoned'); await env.DB.prepare('DELETE FROM orders WHERE id = ?').bind(o.id).run(); }
        await env.DB.prepare('DELETE FROM order_tracking WHERE order_id NOT IN (SELECT id FROM orders)').run();
        await env.DB.prepare('DELETE FROM driver_locations WHERE order_id NOT IN (SELECT id FROM orders)').run();
        await env.DB.prepare(`INSERT OR IGNORE INTO order_ledger (order_number, branch_id, order_type, kind, gross, fees, driver_id, created_at, closed_at) SELECT o.order_number, o.branch_id, o.order_type, 'delivered', o.total, o.delivery_fee, o.driver_id, o.created_at, COALESCE(o.delivered_at, o.updated_at) FROM orders o WHERE o.status = 'delivered' AND NOT EXISTS (SELECT 1 FROM order_ledger l WHERE l.order_number = o.order_number AND l.kind = 'delivered')`).run();
        await env.DB.prepare(`INSERT OR IGNORE INTO order_ledger (order_number, branch_id, order_type, kind, gross, fees, driver_id, created_at, closed_at) SELECT o.order_number, o.branch_id, o.order_type, 'cancelled', o.total, o.delivery_fee, o.driver_id, o.created_at, o.updated_at FROM orders o WHERE o.status = 'cancelled' AND NOT EXISTS (SELECT 1 FROM order_ledger l WHERE l.order_number = o.order_number AND l.kind = 'cancelled')`).run();
        try { const s = await readAppSettings(env); const sync = await syncBranchesFromSettings(env, s); console.log('nightly branch sync:', JSON.stringify(sync)); } catch (e) { console.error('branch sync error:', e); }
        try { const info = await buildAndStoreBackup(env); console.log('backup ok:', JSON.stringify(info)); } catch (e) { console.error('backup error:', e); }
        try { const removed = await purgeOldTrash(env, TRASH_DAYS); console.log('trash purged:', removed); } catch (e) { console.error('trash purge error:', e); }
        try { const removedPhotos = await purgeOldDeliveryPhotos(env, DELIVERY_PHOTO_DAYS); console.log('delivery photos purged:', removedPhotos); } catch (e) { console.error('delivery photo purge error:', e); }
      } else { await purgeStaleOrders(env); }
    } catch (e) { console.error('Cron error:', e); }
  },
};
// ═══════════════════════════════════════════
//  نهاية worker/index.js (v3.2) — الملف كامل هنا
// ═══════════════════════════════════════════
