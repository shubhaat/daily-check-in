// GET  -> { docs: { id: body } } for the signed-in person only.
// POST { id, body }   -> save one record.
// POST { import: { id: body, ... } } -> add records from an export, never overwriting ones already here.
import { currentUser, redis, pipeline, noStore } from './_lib.js';

const ID = /^(\d{4}-\d\d-\d\d|(pss|work|home)-\d{4}-\d\d-\d\d|settings)$/;
const MAX = 20000;
const valid = (id, body) => ID.test(id) && body && typeof body === 'object' && !Array.isArray(body) && JSON.stringify(body).length <= MAX;

export default async function handler(req, res) {
  noStore(res);
  try {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: 'Signed out' });
    const k = 'data:' + user;

    if (req.method === 'GET') {
      const flat = (await redis('HGETALL', k)) || [];
      const docs = {};
      for (let i = 0; i < flat.length; i += 2) { try { docs[flat[i]] = JSON.parse(flat[i + 1]); } catch {} }
      return res.status(200).json({ docs });
    }
    if (req.method !== 'POST') return res.status(405).end();

    const b = req.body || {};
    if (b.import && typeof b.import === 'object') {
      const entries = Object.entries(b.import).filter(([id, body]) => valid(id, body));
      if (entries.length > 5000) return res.status(400).json({ error: 'Too many records' });
      const out = await pipeline(entries.map(([id, body]) => ['HSETNX', k, id, JSON.stringify(body)]));
      const added = out.filter(x => x === 1).length;
      return res.status(200).json({ added, skipped: entries.length - added, ignored: Object.keys(b.import).length - entries.length });
    }
    if (!valid(String(b.id), b.body)) return res.status(400).json({ error: 'Bad record' });
    const body = { ...b.body };
    // Voice notes are added and removed only by /api/voice, so a check-in saved from a page that
    // hasn't seen the latest note can't drop it: always keep the list that's stored.
    if (/^\d{4}-\d\d-\d\d$/.test(b.id)) {
      let cur = null;
      try { cur = JSON.parse((await redis('HGET', k, b.id)) || 'null'); } catch {}
      if (cur && Array.isArray(cur.voice)) body.voice = cur.voice; else delete body.voice;
    }
    await redis('HSET', k, b.id, JSON.stringify(body));
    res.status(200).json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
}
