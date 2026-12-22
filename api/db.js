// Shared plan data for the site. Anyone can read it; saving needs the edit code (EDIT_CODE in the Vercel project settings).
const crypto = require('crypto');
const seed = require('../data.json');

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const CODE = process.env.EDIT_CODE || '';
const KEY = 'seoul:docs';
const PATH = /^(days|todo|costs|notes|flights|stays|trip)\/[\w-]{1,40}$/;

const redis = async (cmds, path = '/multi-exec') => {
  const r = await fetch(URL_.replace(/\/$/, '') + path, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN }, body: JSON.stringify(cmds) });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error('storage');
  if (j.some(x => x.error)) throw new Error('storage');
  return j.map(x => x.result);
};
const seedDocs = () => {
  const o = {};
  for (const k in seed) if (k !== 'logos') for (const id in seed[k]) o[k + '/' + id] = seed[k][id];
  return o;
};
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const out = (s, o) => res.status(s).json(o);
  if (!URL_ || !TOKEN || CODE.length < 8) return out(503, { error: 'setup', missing: [(!URL_ || !TOKEN) && 'storage', CODE.length < 8 && 'EDIT_CODE'].filter(Boolean) });
  try {
    if (req.method === 'GET') {
      const id = req.query.img;
      if (id !== undefined) {
        if (!/^u[a-f0-9]{24}$/.test(id)) return out(404, {});
        const [b] = await redis([['GET', 'seoul:img:' + id]]);
        if (!b) return out(404, {});
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.status(200).send(Buffer.from(b, 'base64'));
      }
      const [flat] = await redis([['HGETALL', KEY]]);
      const docs = {};
      for (let i = 0; i < (flat || []).length; i += 2) if (flat[i] !== '_seeded') docs[flat[i]] = JSON.parse(flat[i + 1]);
      return out(200, { docs: (flat || []).includes('_seeded') ? docs : seedDocs() });
    }
    if (req.method !== 'POST') return out(405, {});

    // ten wrong codes from one address lock it out for 15 minutes
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x', lock = 'seoul:try:' + ip;
    const [tries] = await redis([['GET', lock]]);
    if (+tries >= 10) return out(429, { error: 'wait' });
    if (!same(String(req.headers['x-edit-code'] || ''), encodeURIComponent(CODE))) {
      await redis([['INCR', lock], ['EXPIRE', lock, 900]]);
      return out(401, { error: 'code' });
    }
    const b = req.body || {};
    if (b.login) return out(200, { ok: true });
    if (b.img !== undefined) {
      if (typeof b.img !== 'string' || b.img.length > 900000 || !/^\/9j\/[\w+/]+=*$/.test(b.img)) return out(400, { error: 'img' });
      const id = 'u' + crypto.randomBytes(12).toString('hex');
      await redis([['SET', 'seoul:img:' + id, b.img]]);
      return out(200, { id });
    }
    if (!PATH.test(b.path || '')) return out(400, { error: 'path' });
    const v = b.data === null ? null : JSON.stringify(b.data);
    if (v !== null && (typeof b.data !== 'object' || Array.isArray(b.data) || v.length > 60000)) return out(400, { error: 'data' });
    // the first save copies the starting plan into the storage
    const [seeded] = await redis([['HEXISTS', KEY, '_seeded']]);
    const cmds = [];
    if (!seeded) { const s = seedDocs(); for (const p in s) cmds.push(['HSETNX', KEY, p, JSON.stringify(s[p])]); cmds.push(['HSET', KEY, '_seeded', '1']); }
    cmds.push(v === null ? ['HDEL', KEY, b.path] : ['HSET', KEY, b.path, v]);
    await redis(cmds);
    return out(200, { ok: true });
  } catch (e) { return out(502, { error: 'storage' }); }
};
