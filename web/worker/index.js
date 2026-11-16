// The site's one piece of server code: the waitlist. Every page and file is still served straight
// from the CDN; this runs only for requests that match no file. POST /waitlist stores an email and
// what the person uses in D1, and nothing else: no IP address, no cookie, no tracking.

const PLATFORMS = new Set(['windows', 'intel-mac', 'older-macos', 'other']);
const EMAIL = /^[^\s@<>",;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const MAX_BYTES = 2048;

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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/waitlist') return env.ASSETS.fetch(request);
    if (request.method !== 'POST') return json(405, { error: 'POST only' });
    // The form on this site only: a browser names the page's origin on a cross-site POST.
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json(403, { error: 'forbidden' });
    const body = await readBody(request);
    if (!body) return json(413, { error: 'too large' });
    let form;
    try {
      form = await new Response(body, {
        headers: { 'content-type': request.headers.get('content-type') ?? '' },
      }).formData();
    } catch {
      return json(400, { error: 'bad request' });
    }
    // A field people never see; programs that fill in every field give themselves away.
    if (form.get('website')) return json(200, { ok: true });
    const email = String(form.get('email') ?? '')
      .trim()
      .toLowerCase();
    const on = String(form.get('on') ?? 'other');
    if (email.length > 254 || !EMAIL.test(email)) return json(400, { error: 'email' });
    await env.WAITLIST.prepare(
      'INSERT INTO waitlist (email, platform, created_at) VALUES (?1, ?2, ?3) ON CONFLICT (email) DO UPDATE SET platform = excluded.platform',
    )
      .bind(email, PLATFORMS.has(on) ? on : 'other', new Date().toISOString())
      .run();
    return json(200, { ok: true });
  },
};
