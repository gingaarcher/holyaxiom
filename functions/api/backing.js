// Cloudflare Pages Function — POST /api/backing
//
// Stores backer registrations and card-waitlist signups from fund.html in a
// KV namespace bound as BACKERS (Pages project → Settings → Functions →
// KV namespace bindings). Without the binding it returns 503 and the page
// falls back to a pre-filled email to fund@holyaxiom.io, so nothing is lost.
//
// List entries:  npx wrangler kv key list --binding BACKERS
//            or: Cloudflare dashboard → Workers & Pages → KV → BACKERS

const MAX_FIELD = 200;
const TYPES = new Set(['backing', 'card-waitlist']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

export async function onRequestPost({ request, env }) {
  if (!env.BACKERS) return json(503, { ok: false, error: 'storage not configured' });

  let input;
  try {
    input = await request.json();
  } catch {
    return json(400, { ok: false, error: 'invalid JSON' });
  }

  const type = TYPES.has(input.type) ? input.type : null;
  const clean = (v) => String(v ?? '').trim().slice(0, MAX_FIELD);
  const record = {
    type,
    name:   clean(input.name),
    email:  clean(input.email),
    tier:   clean(input.tier),
    wallet: clean(input.wallet),
    tx:     clean(input.tx),
    receivedAt: new Date().toISOString(),
    country: request.cf?.country || null,
  };

  if (!type) return json(400, { ok: false, error: 'unknown type' });
  if (!EMAIL_RE.test(record.email)) return json(400, { ok: false, error: 'invalid email' });
  if (type === 'backing' && !record.name) return json(400, { ok: false, error: 'name required' });

  const key = `${type}:${record.receivedAt}:${crypto.randomUUID()}`;
  await env.BACKERS.put(key, JSON.stringify(record));
  return json(200, { ok: true, id: key });
}
