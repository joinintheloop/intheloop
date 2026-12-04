// The site's one piece of server code: the waitlists. Every page and file is still served straight
// from the CDN; this runs only for requests that match no file. It stores an email and what the
// person asked to hear about in D1, and nothing else: no IP address, no cookie, no tracking.
//
//   POST /waitlist        email, wants ('computer' with `on` = what they use, 'iphone' or 'mac')
//   POST /waitlist/leave  email: deleted from every list
//
// The site's forms send these with fetch and read JSON. Without JavaScript the browser posts the
// form itself, and gets sent to /done.html instead (ADR-116).

const PLATFORMS = new Set(['windows', 'intel-mac', 'older-macos', 'other']);
// 'computer' is the original list, in the `waitlist` table (ADR-114); the rest go in `signups`.
const WANTS = new Set(['computer', 'iphone', 'mac']);
const EMAIL = /^[^\s@<>",;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const MAX_BYTES = 2048;
// New sign-ups a day, across every list, before the form says to try tomorrow. Far above what a
// pre-launch list sees; it bounds how much junk a script that gets past the other checks can add
// (ADR-116).
export const DAILY_CAP = 500;

// The body, or null once it passes the limit. Counted as it arrives, since a request needn't say
// how long it is.
async function readBody(request) {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

// A browser posting the form itself (no JavaScript) asks for a page, not JSON.
const wantsPage = (request) => (request.headers.get('accept') ?? '').includes('text/html');

// What happened, as JSON for the page's script or as a redirect to /done.html for a plain form.
function answer(request, url, status, body, hash) {
  if (!wantsPage(request)) return json(status, body);
  return new Response(null, {
    status: 303,
    headers: { location: `${url.origin}/done.html${hash}`, 'cache-control': 'no-store' },
  });
}

// The site's own forms only. A browser names the page's origin on every POST; a request that names
// another site, or none at all, didn't come from a form here.
function fromThisSite(request, url) {
  const origin = request.headers.get('origin');
  if (origin) return origin === url.origin;
  const referer = request.headers.get('referer') ?? '';
  return referer.startsWith(`${url.origin}/`);
}

async function readForm(request) {
  const body = await readBody(request);
  if (!body) return { error: 413 };
  try {
    const form = await new Response(body, {
      headers: { 'content-type': request.headers.get('content-type') ?? '' },
    }).formData();
    return { form };
  } catch {
    return { error: 400 };
  }
}

async function joinedToday(db, now) {
  const day = now.toISOString().slice(0, 10);
  const row = await db
    .prepare(
      'SELECT (SELECT count(*) FROM waitlist WHERE created_at >= ?1) + (SELECT count(*) FROM signups WHERE created_at >= ?1) AS n',
    )
    .bind(day)
    .first();
  return Number(row?.n ?? 0);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const leave = url.pathname === '/waitlist/leave';
    if (url.pathname !== '/waitlist' && !leave) return env.ASSETS.fetch(request);
    if (request.method !== 'POST') return json(405, { error: 'POST only' });
    if (!fromThisSite(request, url)) return answer(request, url, 403, { error: 'forbidden' }, '#oops');
    // A few posts a minute from one connection, counted by Cloudflare at the edge and never stored
    // (the RATE binding in wrangler.jsonc; absent in tests and local runs).
    if (env.RATE) {
      const key = request.headers.get('cf-connecting-ip') ?? 'unknown';
      const { success } = await env.RATE.limit({ key });
      if (!success) return answer(request, url, 429, { error: 'slow' }, '#oops');
    }
    const { form, error } = await readForm(request);
    if (error === 413) return answer(request, url, 413, { error: 'too large' }, '#oops');
    if (error) return answer(request, url, 400, { error: 'bad request' }, '#oops');
    try {
      return await handle(request, url, env, form, leave);
    } catch {
      // D1 unavailable or over a limit: say so, and keep nothing half-done.
      return answer(request, url, 503, { error: 'unavailable' }, '#oops');
    }
  },
};

// What the form asked for, once it has passed the checks above.
async function handle(request, url, env, form, leave) {
  // A field people never see; programs that fill in every field give themselves away.
  if (form.get('website')) return answer(request, url, 200, { ok: true }, leave ? '#left' : '');
  const email = String(form.get('email') ?? '')
    .trim()
    .toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) {
    return answer(request, url, 400, { error: 'email' }, '#oops');
  }
  const db = env.WAITLIST;

  if (leave) {
    await db.batch([
      db.prepare('DELETE FROM waitlist WHERE email = ?1').bind(email),
      db.prepare('DELETE FROM signups WHERE email = ?1').bind(email),
    ]);
    // The same answer whether or not the email was there, so the form can't be used to look
    // someone up.
    return answer(request, url, 200, { ok: true }, '#left');
  }

  const wants = String(form.get('wants') ?? 'computer');
  if (!WANTS.has(wants)) return answer(request, url, 400, { error: 'wants' }, '#oops');
  const now = new Date();
  if ((await joinedToday(db, now)) >= DAILY_CAP) {
    return answer(request, url, 429, { error: 'busy' }, '#oops');
  }
  if (wants === 'computer') {
    const on = String(form.get('on') ?? 'other');
    await db
      .prepare(
        'INSERT INTO waitlist (email, platform, created_at) VALUES (?1, ?2, ?3) ON CONFLICT (email) DO UPDATE SET platform = excluded.platform',
      )
      .bind(email, PLATFORMS.has(on) ? on : 'other', now.toISOString())
      .run();
  } else {
    // Asking twice keeps the first date.
    await db
      .prepare(
        'INSERT INTO signups (email, wants, created_at) VALUES (?1, ?2, ?3) ON CONFLICT (email, wants) DO NOTHING',
      )
      .bind(email, wants, now.toISOString())
      .run();
  }
  return answer(request, url, 200, { ok: true }, '');
}
