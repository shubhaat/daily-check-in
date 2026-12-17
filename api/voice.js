// Voice notes. Audio lives in a private Vercel Blob store under voice/<user>/<id>;
// the list of a day's notes lives on that day's record in Redis, so it is saved the moment recording stops.
//
// POST   /api/voice?date=YYYY-MM-DD&dur=SECONDS   body: raw audio   -> { note, day }
// GET    /api/voice?id=ID                                          -> the audio, for the signed-in person only
// DELETE /api/voice?date=YYYY-MM-DD&id=ID                          -> { day }
import { put, get, del } from '@vercel/blob';
import crypto from 'node:crypto';
import { currentUser, redis } from './_lib.js';

const DATE = /^\d{4}-\d\d-\d\d$/;
const ID = /^\d{4}-\d\d-\d\d-[a-f0-9]{16}$/;
const MAX_BYTES = 4 * 1024 * 1024; // Vercel functions accept request bodies up to 4.5 MB
const MAX_NOTES = 10;              // per day
const TYPES = /^audio\/(webm|mp4|ogg|aac|mpeg|x-m4a)\b/;
const BLOB_MS = 25000;             // the Blob SDK retries failures for many minutes; give up long before that
const BODY_MS = 20000;

// Reject with a plain message if a step takes too long, so the app never waits forever.
const within = (ms, p, what) => Promise.race([p, new Promise((_, no) =>
  setTimeout(() => no(Object.assign(new Error(what + ' took too long. Please try again.'), { status: 504 })), ms))]);

const blobPath = (user, id) => `voice/${user}/${id}`;
const blobReady = () => !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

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

// Web-standard handlers (Vercel's documented way to read a raw request body).
const json = (o, status = 200) => new Response(JSON.stringify(o), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

async function start(request) {
  const user = await currentUser({ headers: { cookie: request.headers.get('cookie') || '' } });
  if (!user) return { err: json({ error: 'Signed out' }, 401) };
  if (!blobReady()) return { err: json({ error: 'Voice notes need a private Blob store connected in Vercel, then a redeploy.' }, 503) };
  return { user, q: new URL(request.url).searchParams };
}
const fail = e => {
  console.error('voice:', e);
  const msg = e && e.name === 'BlobRequestAbortedError' ? 'Storing the recording took too long. Please try again.' : (e && e.message) || 'Something went wrong';
  return json({ error: msg }, (e && e.status) || 500);
};

export async function GET(request) {
  try {
    const { user, q, err } = await start(request); if (err) return err;
    const id = q.get('id') || '';
    if (!ID.test(id)) return json({ error: 'Bad id' }, 400);
    const r = await within(BLOB_MS, get(blobPath(user, id), { access: 'private', abortSignal: AbortSignal.timeout(BLOB_MS) }), 'Loading the recording');
    if (!r || r.statusCode !== 200) return json({ error: 'Not found' }, 404);
    return new Response(r.stream, { headers: {
      'Content-Type': r.blob.contentType || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
    } });
  } catch (e) { return fail(e); }
}

export async function POST(request) {
  try {
    const { user, q, err } = await start(request); if (err) return err;
    const date = q.get('date') || '';
    if (!DATE.test(date)) return json({ error: 'Bad date' }, 400);
    const type = String(request.headers.get('content-type') || '').toLowerCase();
    if (!TYPES.test(type)) return json({ error: `That audio format (${type || 'unknown'}) isn’t supported.` }, 415);
    const existing = JSON.parse((await redis('HGET', 'data:' + user, date)) || '{}');
    if ((existing.voice || []).length >= MAX_NOTES) return json({ error: `Up to ${MAX_NOTES} voice notes a day.` }, 400);

    const audio = Buffer.from(await within(BODY_MS, request.arrayBuffer(), 'Receiving the recording'));
    if (audio.length > MAX_BYTES) return json({ error: 'That recording is too long to save.' }, 413);
    if (audio.length < 200) return json({ error: 'That recording is empty.' }, 400);
    const id = date + '-' + crypto.randomBytes(8).toString('hex');
    const ct = type.split(';')[0].trim();
    const t0 = Date.now();
    await within(BLOB_MS, put(blobPath(user, id), audio,
      { access: 'private', contentType: ct, addRandomSuffix: false, abortSignal: AbortSignal.timeout(BLOB_MS) }),
      'Storing the recording');
    console.log('voice: stored', audio.length, 'bytes in', Date.now() - t0, 'ms');
    const dur = Math.max(0, Math.min(600, Math.round(Number(q.get('dur')) || 0)));
    const note = { id, dur, type: ct, t: new Date().toISOString() };
    const day = await updateDay(user, date, d => ({ ...d, voice: [...(d.voice || []), note] }));
    return json({ note, day });
  } catch (e) { return fail(e); }
}

export async function DELETE(request) {
  try {
    const { user, q, err } = await start(request); if (err) return err;
    const date = q.get('date') || '', id = q.get('id') || '';
    if (!DATE.test(date) || !ID.test(id) || !id.startsWith(date)) return json({ error: 'Bad request' }, 400);
    await del(blobPath(user, id)).catch(() => {});
    const day = await updateDay(user, date, d => ({ ...d, voice: (d.voice || []).filter(v => v.id !== id) }));
    return json({ day });
  } catch (e) { return fail(e); }
}
