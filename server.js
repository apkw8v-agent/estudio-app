// Estudio: servidor sin dependencias (Node 18+). Codigo generico: sin secretos ni datos personales.
// Seguridad (mismo modelo que el diario de gratitud):
// - La usuaria fija su clave una vez con un enlace unico (SETUP_TOKEN). Solo se guarda un hash PBKDF2-SHA256 con sal y PEPPER.
// - Login -> cookie HttpOnly+Secure+SameSite=Strict; en el almacen solo el hash del id, caducidad deslizante de 30 dias.
// - El agente usa un Bearer token distinto; en env solo esta su hash SHA-256.
// - Fuerza bruta: 5 fallos por IP -> bloqueo de 15 min.
// - /api/* con Cache-Control: no-store; el service worker no cachea la API.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UP_URL = process.env.UPSTASH_REDIS_REST_URL || '';
const UP_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const AGENT_TOKEN_HASH = process.env.AGENT_TOKEN_HASH || '';
const SETUP_TOKEN = process.env.SETUP_TOKEN || '';
const PEPPER = process.env.PEPPER || '';
const PREFIX = process.env.KEY_PREFIX || 'estudio';
// Para reutilizar la clave del diario de gratitud (mismo PEPPER), poner OWNER_KEY=users:owner
const OWNER_KEY = process.env.OWNER_KEY || `${PREFIX}-users:owner`;
const PORT = process.env.PORT || 3000;
const SESSION_TTL_S = 30 * 24 * 3600, MAX_FAILS = 5, LOCK_S = 15 * 60;

async function redis(...cmd) {
  const r = await fetch(UP_URL, { method: 'POST', headers: { Authorization: `Bearer ${UP_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  if (!r.ok) throw new Error('store');
  const d = await r.json();
  if (d.error) throw new Error('store');
  return d.result;
}
const k = (ns, key) => `${PREFIX}-${ns}:${key}`;
const getJ = async (ns, key) => { const v = await redis('GET', k(ns, key)); return v == null ? null : JSON.parse(v); };
const setJ = (ns, key, val) => redis('SET', k(ns, key), JSON.stringify(val));
const del = (ns, key) => redis('DEL', k(ns, key));
async function listJ(ns) {
  const keys = (await redis('KEYS', k(ns, '*'))) || [];
  if (!keys.length) return [];
  const vals = await redis('MGET', ...keys);
  return vals.filter(Boolean).map((v) => JSON.parse(v));
}
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const nowS = () => Math.floor(Date.now() / 1000);
const nowIso = () => new Date().toISOString();
function pbkdf2(secret, salt) {
  return new Promise((res, rej) => crypto.pbkdf2(secret + PEPPER, salt, 210000, 32, 'sha256', (e, b) => e ? rej(e) : res(b.toString('hex'))));
}
function safeEq(a, b) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); }

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, { 'Content-Type': isBuf ? 'application/octet-stream' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(isBuf ? body : JSON.stringify(body));
}
function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(new Error('bad')); } });
  });
}
const ipOf = (req, scope) => `${scope}:${(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim()}`;
async function gate(key) { const r = await getJ('fail', key); const n = nowS(); return r && r.locked_until > n ? r.locked_until - n : 0; }
async function fail(key) {
  const r = await getJ('fail', key); const f = (r?.fails || 0) + 1; const lock = f >= MAX_FAILS;
  await setJ('fail', key, { fails: lock ? 0 : f, locked_until: lock ? nowS() + LOCK_S : null });
  await redis('EXPIRE', k('fail', key), 3600);
  return lock ? LOCK_S : 0;
}
const cookieOf = (req, name) => { for (const p of (req.headers.cookie || '').split(';')) { const [a, ...b] = p.trim().split('='); if (a === name) return b.join('='); } return null; };
const originOk = (req) => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch { return false; } };
const cookieHdr = (sid, age) => `sid=${sid}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;

async function newSession() {
  const sid = crypto.randomUUID() + crypto.randomUUID().replaceAll('-', '');
  const n = nowS();
  await setJ('sess', sha(sid), { expires_at: n + SESSION_TTL_S });
  await redis('EXPIRE', k('sess', sha(sid)), SESSION_TTL_S);
  return sid;
}
async function sessionOk(req) {
  const sid = cookieOf(req, 'sid');
  if (!sid || sid.length < 32 || sid.length > 128) return false;
  const h = sha(sid), row = await getJ('sess', h);
  if (!row) return false;
  const n = nowS();
  if (row.expires_at <= n) { await del('sess', h); return false; }
  if (row.expires_at - n < SESSION_TTL_S / 2) { await setJ('sess', h, { expires_at: n + SESSION_TTL_S }); await redis('EXPIRE', k('sess', h), SESSION_TTL_S); }
  return true;
}
async function authenticate(req) {
  if (await sessionOk(req)) return { who: 'session' };
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) {
    const key = ipOf(req, 'agent'); const wait = await gate(key);
    if (wait) return { err: [429, { error: 'locked' }, { 'Retry-After': String(wait) }] };
    const t = h.slice(7).trim();
    if (t.length >= 32 && t.length <= 128 && AGENT_TOKEN_HASH && safeEq(sha(t), AGENT_TOKEN_HASH)) return { who: 'agent' };
    const w = await fail(key);
    return { err: [401, { error: 'unauthorized' }, w ? { 'Retry-After': String(w) } : {}] };
  }
  return null;
}
const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
async function api(req, res, p, q) {
  const m = req.method;
  const ownerRow = async () => { const v = await redis('GET', OWNER_KEY); return v ? JSON.parse(v) : null; };
  if (p === '/api/setup/status' && m === 'GET') return send(res, 200, { configured: !!(await ownerRow()) });
  if (p === '/api/setup' && m === 'POST') {
    if (!originOk(req)) return send(res, 403, { error: 'forbidden' });
    const key = ipOf(req, 'setup'); const wait = await gate(key);
    if (wait) return send(res, 429, { error: 'locked' }, { 'Retry-After': String(wait) });
    if (await ownerRow()) return send(res, 403, { error: 'already_configured' });
    const b = await readBody(req);
    if (!SETUP_TOKEN || b.setupToken !== SETUP_TOKEN) { await fail(key); return send(res, 403, { error: 'invalid_setup_link' }); }
    if (typeof b.secret !== 'string' || b.secret.length < 12 || b.secret.length > 64) return send(res, 400, { error: 'weak_secret' });
    const salt = crypto.randomBytes(16);
    await redis('SET', OWNER_KEY, JSON.stringify({ salt: salt.toString('base64'), hash: await pbkdf2(b.secret, salt), created_at: nowIso() }));
    return send(res, 200, { ok: true }, { 'Set-Cookie': cookieHdr(await newSession(), SESSION_TTL_S) });
  }
  if (p === '/api/login' && m === 'POST') {
    if (!originOk(req)) return send(res, 403, { error: 'forbidden' });
    const key = ipOf(req, 'login'); const wait = await gate(key);
    if (wait) return send(res, 429, { error: 'locked', retry_after: wait }, { 'Retry-After': String(wait) });
    const b = await readBody(req); const u = await ownerRow();
    const ok = u && typeof b.secret === 'string' && b.secret.length <= 64 && safeEq(await pbkdf2(b.secret, Buffer.from(u.salt, 'base64')), u.hash);
    if (!ok) { const w = await fail(key); return send(res, 401, { error: 'invalid' }, w ? { 'Retry-After': String(w) } : {}); }
    await del('fail', key);
    return send(res, 200, { ok: true }, { 'Set-Cookie': cookieHdr(await newSession(), SESSION_TTL_S) });
  }
  if (p === '/api/logout' && m === 'POST') {
    const sid = cookieOf(req, 'sid'); if (sid) await del('sess', sha(sid));
    return send(res, 200, { ok: true }, { 'Set-Cookie': cookieHdr('', 0) });
  }
  const auth = await authenticate(req);
  if (auth?.err) return send(res, ...auth.err);
  if (!auth) return send(res, 401, { error: 'unauthorized' });
  const write = m !== 'GET';
  if (write && !originOk(req)) return send(res, 403, { error: 'forbidden' });

  if (p === '/api/session') return send(res, 200, { authenticated: true, via: auth.who });

  // ---- entradas de estudio ----
  const strc = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const fields = (o, e) => {
    for (const [f, n] of [['topic', 120], ['title', 300], ['source', 300], ['body', 20000]]) if (o[f] !== undefined) e[f] = strc(o[f], n);
    if (o.tags !== undefined) e.tags = (Array.isArray(o.tags) ? o.tags : []).map((t) => strc(t, 40)).filter(Boolean).slice(0, 12);
    if (o.order !== undefined) e.order = Number(o.order) || 0;
    return e;
  };
  if (p === '/api/entries' && m === 'GET') return send(res, 200, { entries: await listJ('e') });
  if (p === '/api/entries' && m === 'POST') {
    const e = fields(await readBody(req, 300000), {});
    if (!e.title || !e.body) return send(res, 400, { error: 'bad_request' });
    e.topic = e.topic || 'General'; e.tags = e.tags || []; e.order = e.order || 0; e.source = e.source || '';
    e.id = crypto.randomUUID(); e.created_at = e.updated_at = nowIso();
    await setJ('e', e.id, e); return send(res, 201, { ok: true, id: e.id });
  }
  const mm = p.match(/^\/api\/entries\/([0-9a-f-]{36})$/);
  if (mm) {
    const e = await getJ('e', mm[1]); if (!e) return send(res, 404, { error: 'not_found' });
    if (m === 'PUT') { fields(await readBody(req, 300000), e); e.updated_at = nowIso(); await setJ('e', e.id, e); return send(res, 200, { ok: true }); }
    if (m === 'DELETE') { await del('e', e.id); return send(res, 200, { ok: true }); }
  }
  return send(res, 404, { error: 'not_found' });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PUB = path.join(__dirname, 'public');
const SEC = { 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' };

http.createServer(async (req, res) => {
  for (const [a, b] of Object.entries(SEC)) res.setHeader(a, b);
  const url = new URL(req.url, 'http://x'); const p = url.pathname;
  try {
    if (p === '/healthz') return send(res, 200, { ok: true });
    if (p.startsWith('/api/')) return await api(req, res, p, url.searchParams);
    const rel = p === '/' ? 'index.html' : p.slice(1);
    const file = path.join(PUB, rel);
    if (!file.startsWith(PUB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('No encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': ['.js', '.html', '.css', '.webmanifest'].includes(path.extname(file)) ? 'no-cache' : 'public, max-age=86400' });
    fs.createReadStream(file).pipe(res);
  } catch (e) { if (!res.headersSent) send(res, 500, { error: 'server' }); }
}).listen(PORT, () => console.log('listo', PORT));
