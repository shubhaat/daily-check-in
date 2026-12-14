// Shared helpers: Redis (Upstash REST), passwords, signed session cookies.
import crypto from 'node:crypto';

const RURL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const RTOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

export const USERS = (process.env.TRACKER_USERS || 'shubha,bala')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

export async function redis(...cmd) {
  if (!RURL || !RTOKEN) throw new Error('Redis is not connected to this project');
  const r = await fetch(RURL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + RTOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

export async function pipeline(cmds) {
  if (!cmds.length) return [];
  const r = await fetch(RURL + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + RTOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  const j = await r.json();
  if (!Array.isArray(j)) throw new Error(j.error || 'Redis pipeline failed');
  return j.map(x => { if (x.error) throw new Error(x.error); return x.result; });
}

let secret = process.env.SESSION_SECRET || null;
async function getSecret() {
  if (secret) return secret;
  // Generated once and kept in the database, so there's no extra setting to manage.
  await redis('SET', 'cfg:secret', crypto.randomBytes(32).toString('hex'), 'NX');
  secret = await redis('GET', 'cfg:secret');
  return secret;
}

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64);
  return salt.toString('hex') + ':' + h.toString('hex');
}
export function checkPassword(pw, stored) {
  const [s, h] = String(stored).split(':');
  if (!s || !h) return false;
  const a = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const COOKIE = 'dci_session';
const YEAR = 365 * 24 * 3600;

async function sign(payload) {
  return crypto.createHmac('sha256', await getSecret()).update(payload).digest('base64url');
}
export async function setSession(res, user) {
  const exp = Math.floor(Date.now() / 1000) + YEAR;
  const payload = user + '.' + exp;
  const v = payload + '.' + (await sign(payload));
  res.setHeader('Set-Cookie', `${COOKIE}=${v}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`);
}
export function clearSession(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
}
export async function currentUser(req) {
  const raw = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  if (!raw) return null;
  const [user, exp, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!user || !exp || !sig || !USERS.includes(user) || Number(exp) < Date.now() / 1000) return null;
  return safeEqual(sig, await sign(user + '.' + exp)) ? user : null;
}

export function noStore(res) { res.setHeader('Cache-Control', 'no-store'); }
