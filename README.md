# Daily check-in on Vercel

The same tracker as the claude.ai artifact, with its own sign-in and storage.

- `public/index.html` is the app (unchanged design and features).
- `api/` holds small serverless functions: `login`, `logout`, `me`, `data`, and `voice` for voice notes. The only npm package is `@vercel/blob`, which Vercel installs on deploy.
- Data lives in Upstash Redis (added from the Vercel Marketplace, free tier). Each person's check-ins are stored under their own key, and the server only ever returns the signed-in person's own records.

## Deploy

1. Import this repository in Vercel (Add New → Project). No build settings are needed.
2. In the project, open **Storage** → **Create Database** → **Upstash for Redis** (free), and connect it to the project. This adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` automatically.
3. In **Settings → Environment Variables**, add `SETUP_CODE`: any phrase you choose. It is only needed the first time each person signs in.
4. Redeploy (Deployments → … → Redeploy) so the new settings take effect.

5. For voice notes: **Storage** → **Create Database** → **Blob**, set access to **Private**, and connect it to this project (all environments). Then redeploy. Without it, everything else works and recording shows a message that voice notes aren't set up.

Optional: `TRACKER_USERS` (default `shubha,bala`) sets which names can sign in.

## First sign-in

Each person enters their name (`shubha` or `bala`), picks a password, and enters the setup code once. After that, it's just name and password, and the phone stays signed in for a year.

To reset a forgotten password, delete the key `pw:<name>` in the Upstash console (Data Browser). That person then sets a new password with the setup code. Their check-ins are not touched.

## Moving old entries

In the old claude.ai tracker, open History → **Copy my data**. In the new app, open History → **Import**, paste, and tap Import. Entries already in the new app are never overwritten.

## Voice notes

On the check-in screen, under "What's driving this?", tap **Record**, talk (up to 3 minutes), and tap **Stop and save**. The note is saved straight away to that day, even before you tap Save check-in. Tap ▶ to play it, or Delete (tap twice) to remove it.

Audio is stored in the private Blob store at `voice/<name>/<id>`. It is only served through `/api/voice`, which checks the sign-in and only reads from the signed-in person's own folder, so nobody else can play your notes. Export includes the list of notes but not the audio itself.

Recording works in current Safari (iPhone) and Chrome (Android and desktop). The browser asks for microphone access the first time.

## iPhone app (Home Screen)

The tracker installs on an iPhone as a full-screen app, with no App Store needed:

1. Open the tracker's address in **Safari**.
2. Tap the **Share** button (square with an arrow), scroll down, and tap **Add to Home Screen**, then **Add**.
3. Open it from the new **Check-in** icon and sign in once. (The Home Screen app keeps its own sign-in, separate from Safari.)

It opens without the Safari bars, fits around the notch and home bar, and voice notes work the same way. iPhone users who haven't installed it see a one-time tip on the check-in screen.

Files: `public/manifest.webmanifest` (name, icon, colours), `public/icons/` (app icons), and `public/sw.js`, a small service worker that keeps the app's page so it opens instantly. It never stores check-ins, sign-in or voice notes; those always come from the server.
