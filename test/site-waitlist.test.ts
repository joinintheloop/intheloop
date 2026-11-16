import { describe, expect, it } from 'vitest';
// @ts-expect-error The site's Worker is plain JavaScript with no types.
import worker from '../web/worker/index.js';

// The site's waitlist (ADR-114): what it stores, and what it turns away.

function env() {
  const rows: unknown[][] = [];
  return {
    rows,
    ASSETS: { fetch: async () => new Response('asset', { status: 404 }) },
    WAITLIST: {
      prepare: () => ({
        bind: (...values: unknown[]) => ({
          run: async () => {
            rows.push(values);
          },
        }),
      }),
    },
  };
}

function post(fields: Record<string, string>, headers: Record<string, string> = {}) {
  return new Request('https://site.example/waitlist', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}

describe('the site waitlist', () => {
  it('stores the email, the platform and a date, and nothing else', async () => {
    const e = env();
    const res = await worker.fetch(post({ email: ' Dana@Example.com ', on: 'windows' }), e);
    expect(res.status).toBe(200);
    expect(e.rows).toHaveLength(1);
    expect(e.rows[0]?.slice(0, 2)).toEqual(['dana@example.com', 'windows']);
    expect(e.rows[0]).toHaveLength(3);
  });

  it('takes an email with an apostrophe', async () => {
    const e = env();
    const res = await worker.fetch(post({ email: "o'brien@example.com" }), e);
    expect(res.status).toBe(200);
    expect(e.rows[0]?.[1]).toBe('other');
  });

  it('turns away a bad email, another site, a long body and a filled-in hidden field', async () => {
    const e = env();
    expect((await worker.fetch(post({ email: 'nope' }), e)).status).toBe(400);
    const elsewhere = post({ email: 'a@b.co' }, { origin: 'https://evil.example' });
    expect((await worker.fetch(elsewhere, e)).status).toBe(403);
    // No Content-Length to trust: the body is a stream, counted as it arrives.
    const long = new Request('https://site.example/waitlist', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new Blob([`email=a@b.co&x=${'y'.repeat(10_000)}`]).stream(),
      duplex: 'half',
    } as RequestInit);
    expect((await worker.fetch(long, e)).status).toBe(413);
    expect((await worker.fetch(post({ email: 'bot@b.co', website: 'x' }), e)).status).toBe(200);
    expect(e.rows).toHaveLength(0);
  });

  it('leaves every other request to the static files', async () => {
    const res = await worker.fetch(new Request('https://site.example/nope'), env());
    expect(await res.text()).toBe('asset');
  });
});
