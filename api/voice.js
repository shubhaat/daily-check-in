// Voice notes. Audio lives in a private Vercel Blob store under voice/<user>/<id>;
// the list of a day's notes lives on that day's record in Redis, so it is saved the moment recording stops.
//
// POST   /api/voice?date=YYYY-MM-DD&dur=SECONDS   body: raw audio   -> { note, day }
// GET    /api/voice?id=ID                                          -> the audio, for the signed-in person only
// DELETE /api/voice?date=YYYY-MM-DD&id=ID                          -> { day }
import { put, get, del } from '@vercel/blob';
import crypto from 'node:crypto';
import { currentUser, redis, noStore } from './_lib.js';

const DATE = /^\d{4}-\d\d-\d\d$/;
const ID = /^\d{4}-\d\d-\d\d-[a-f0-9]{16}$/;
const MAX_BYTES = 4 * 1024 * 1024; // Vercel functions accept request bodies up to 4.5 MB
const MAX_NOTES = 10;              // per day
const TYPES = /^audio\/(webm|mp4|ogg|aac|mpeg|x-m4a)\b/;

const blobPath = (user, id) => `voice/${user}/${id}`;
const blobReady = () => !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

async function readBody(req, limit) {
  const chunks = []; let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) throw Object.assign(new Error('That recording is too long to save.'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function updateDay(user, date, fn) {
  const k = 'data:' + user;
  const cur = await redis('HGET', k, date);
  let day = {};
  try { day = cur ? JSON.parse(cur) : {}; } catch {}
  day = fn({ date, ...day });
  day.updatedAt = new Date().toISOString();
  day.createdAt = day.createdAt || day.updatedAt;
  await redis('HSET', k, date, JSON.stringify(day));
  return day;
}

export default async function handler(req, res) {
  noStore(res);
  try {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: 'Signed out' });
    if (!blobReady()) return res.status(503).json({ error: 'Voice notes need a private Blob store connected in Vercel.' });
    const q = new URL(req.url, 'http://x').searchParams;

    if (req.method === 'GET') {
      const id = q.get('id') || '';
      if (!ID.test(id)) return res.status(400).json({ error: 'Bad id' });
      const r = await get(blobPath(user, id), { access: 'private' });
      if (!r || r.statusCode !== 200) return res.status(404).json({ error: 'Not found' });
      res.setHeader('Content-Type', r.blob.contentType || 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      const buf = Buffer.from(await new Response(r.stream).arrayBuffer());
      res.setHeader('Content-Length', buf.length);
      return res.status(200).end(buf);
    }

    if (req.method === 'POST') {
      const date = q.get('date') || '';
      if (!DATE.test(date)) return res.status(400).json({ error: 'Bad date' });
      const type = String(req.headers['content-type'] || '').toLowerCase();
      if (!TYPES.test(type)) return res.status(415).json({ error: 'That audio format isn’t supported.' });
      const existing = JSON.parse((await redis('HGET', 'data:' + user, date)) || '{}');
      if ((existing.voice || []).length >= MAX_NOTES) return res.status(400).json({ error: `Up to ${MAX_NOTES} voice notes a day.` });

      const audio = await readBody(req, MAX_BYTES);
      if (audio.length < 200) return res.status(400).json({ error: 'That recording is empty.' });
      const id = date + '-' + crypto.randomBytes(8).toString('hex');
      await put(blobPath(user, id), audio, {
        access: 'private', contentType: type.split(';')[0].trim(), addRandomSuffix: false,
      });
      const dur = Math.max(0, Math.min(600, Math.round(Number(q.get('dur')) || 0)));
      const note = { id, dur, type: type.split(';')[0].trim(), t: new Date().toISOString() };
      const day = await updateDay(user, date, d => ({ ...d, voice: [...(d.voice || []), note] }));
      return res.status(200).json({ note, day });
    }

    if (req.method === 'DELETE') {
      const date = q.get('date') || '', id = q.get('id') || '';
      if (!DATE.test(date) || !ID.test(id) || !id.startsWith(date)) return res.status(400).json({ error: 'Bad request' });
      await del(blobPath(user, id)).catch(() => {});
      const day = await updateDay(user, date, d => ({ ...d, voice: (d.voice || []).filter(v => v.id !== id) }));
      return res.status(200).json({ day });
    }

    res.status(405).end();
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
}
