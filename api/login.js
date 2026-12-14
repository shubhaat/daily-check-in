// POST { user, password, setupCode? }
// First sign-in for a name with no password yet needs the SETUP_CODE set in Vercel; it then saves that password.
import { USERS, redis, hashPassword, checkPassword, safeEqual, setSession, noStore } from './_lib.js';

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== 'POST') return res.status(405).end();
  try {
    const b = req.body || {};
    const user = String(b.user || '').trim().toLowerCase();
    const pw = String(b.password || '');
    if (!USERS.includes(user)) return res.status(401).json({ error: 'That name or password isn’t right.' });

    const rl = 'rl:' + user;
    const n = await redis('INCR', rl);
    if (n === 1) await redis('EXPIRE', rl, 900);
    if (n > 10) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });

    const stored = await redis('GET', 'pw:' + user);
    if (!stored) {
      const code = process.env.SETUP_CODE;
      if (!code) return res.status(500).json({ error: 'SETUP_CODE isn’t set in Vercel yet.' });
      if (!b.setupCode) return res.status(409).json({ setup: true });
      if (!safeEqual(b.setupCode, code)) return res.status(401).json({ setup: true, error: 'That setup code isn’t right.' });
      if (pw.length < 8) return res.status(400).json({ setup: true, error: 'Use at least 8 characters.' });
      const ok = await redis('SET', 'pw:' + user, hashPassword(pw), 'NX');
      if (ok !== 'OK') return res.status(409).json({ error: 'A password was just set for this name. Sign in with it.' });
    } else if (!checkPassword(pw, stored)) {
      return res.status(401).json({ error: 'That name or password isn’t right.' });
    }
    await redis('DEL', rl);
    await setSession(res, user);
    res.status(200).json({ user });
  } catch (e) { res.status(500).json({ error: e.message }); }
}
