import { currentUser, noStore } from './_lib.js';
export default async function handler(req, res) {
  noStore(res);
  try {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ user: null });
    res.status(200).json({ user });
  } catch (e) { res.status(500).json({ error: e.message }); }
}
