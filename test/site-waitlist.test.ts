import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error The site's Worker is plain JavaScript with no types.
import worker, { DAILY_CAP } from '../web/worker/index.js';

// The site's waitlists (ADR-114, ADR-116): what they store, and what they turn away. The Worker
// runs against a real SQLite database that speaks the slice of D1's API it uses (prepare, bind,
// run, first, batch), built from the schema it is deployed with.
const SCHEMA = readFileSync(join(import.meta.dirname, '../web/worker/schema.sql'), 'utf8');
const SITE = 'https://site.example';

type Row = Record<string, unknown>;
function d1(db: DatabaseSync) {
  const prepare = (sql: string) => {
    const make = (args: unknown[]) => ({
      bind: (...more: unknown[]) => make(more),
      run: async () => {
        db.prepare(sql).run(...(args as never[]));
        return { success: true };
      },
      first: async () => (db.prepare(sql).get(...(args as never[])) as Row | undefined) ?? null,
    });
    return make([]);
  };
  return {
    prepare,
    batch: async (stmts: { run: () => Promise<unknown> }[]) => {
      db.exec('BEGIN');
      for (const s of stmts) await s.run();
      db.exec('COMMIT');
    },
  };
}

let db: DatabaseSync;
let env: { WAITLIST: ReturnType<typeof d1>; ASSETS: { fetch: () => Promise<Response> } };
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  env = { WAITLIST: d1(db), ASSETS: { fetch: async () => new Response('asset', { status: 404 }) } };
});

function post(path: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
  return worker.fetch(
    new Request(`${SITE}${path}`, {
      method: 'POST',
      body: new URLSearchParams(fields),
      headers: { origin: SITE, accept: 'application/json', ...headers },
    }),
    env,
  ) as Promise<Response>;
}
const rows = (sql: string) => db.prepare(sql).all() as Row[];

describe('the site waitlists', () => {
  it('keeps the computer list as it was: the email, what they use and a date, nothing else', async () => {
    const res = await post('/waitlist', { email: ' Dana@Example.com ', on: 'windows' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const all = rows('select * from waitlist');
    expect(all).toHaveLength(1);
    expect(Object.keys(all[0] ?? {})).toEqual(['email', 'platform', 'created_at']);
    expect(all[0]).toMatchObject({ email: 'dana@example.com', platform: 'windows' });
    expect(rows('select * from signups')).toEqual([]);
  });

  it('takes an email with an apostrophe, and an unknown platform as other', async () => {
    await post('/waitlist', { email: "o'brien@example.com", on: 'beos' });
    expect(rows('select email, platform from waitlist')).toEqual([
      { email: "o'brien@example.com", platform: 'other' },
    ]);
  });

  it('records an iPhone sign-up on its own list, beside a computer one for the same email', async () => {
    await post('/waitlist', { email: 'ana@example.com', on: 'intel-mac' });
    const res = await post('/waitlist', { email: 'ana@example.com', wants: 'iphone' });
    expect(res.status).toBe(200);
    expect(rows('select email, wants from signups')).toEqual([
      { email: 'ana@example.com', wants: 'iphone' },
    ]);
    expect(rows('select email, wants, detail from everyone order by wants')).toEqual([
      { email: 'ana@example.com', wants: 'computer', detail: 'intel-mac' },
      { email: 'ana@example.com', wants: 'iphone', detail: null },
    ]);
  });

  it('keeps the first date when someone asks twice', async () => {
    db.exec("insert into signups values ('ana@example.com', 'iphone', '2026-12-01T00:00:00.000Z')");
    await post('/waitlist', { email: 'ana@example.com', wants: 'iphone' });
    expect(rows('select created_at from signups')).toEqual([
      { created_at: '2026-12-01T00:00:00.000Z' },
    ]);
  });

  it('takes the launch-day Mac list too, and refuses a list it does not know', async () => {
    expect((await post('/waitlist', { email: 'b@example.com', wants: 'mac' })).status).toBe(200);
    const unknown = await post('/waitlist', { email: 'b@example.com', wants: 'android' });
    expect(unknown.status).toBe(400);
    expect(rows('select wants from signups')).toEqual([{ wants: 'mac' }]);
  });

  it('upgrades a database that only has the original table and keeps its rows; applying again changes nothing', async () => {
    db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE waitlist (email TEXT PRIMARY KEY, platform TEXT NOT NULL, created_at TEXT NOT NULL)',
    );
    db.exec("insert into waitlist values ('old@example.com', 'windows', '2026-11-20T00:00:00Z')");
    db.exec(SCHEMA);
    env.WAITLIST = d1(db);
    await post('/waitlist', { email: 'new@example.com', wants: 'iphone' });
    db.exec(SCHEMA);
    expect(rows('select email, wants from everyone order by email')).toEqual([
      { email: 'new@example.com', wants: 'iphone' },
      { email: 'old@example.com', wants: 'computer' },
    ]);
  });

  it('turns away a bad email, and says which field', async () => {
    const res = await post('/waitlist', { email: 'not an email', wants: 'iphone' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'email' });
  });

  it('turns away posts from another site, or naming no site at all', async () => {
    const elsewhere = await post(
      '/waitlist',
      { email: 'a@b.co' },
      { origin: 'https://evil.example' },
    );
    expect(elsewhere.status).toBe(403);
    const bare = await worker.fetch(
      new Request(`${SITE}/waitlist`, {
        method: 'POST',
        body: new URLSearchParams({ email: 'a@b.co' }),
      }),
      env,
    );
    expect(bare.status).toBe(403);
    expect(rows('select * from everyone')).toEqual([]);
  });

  it('accepts a same-site referer when a browser sends no origin', async () => {
    const res = await worker.fetch(
      new Request(`${SITE}/waitlist`, {
        method: 'POST',
        body: new URLSearchParams({ email: 'a@b.co', wants: 'iphone' }),
        headers: { referer: `${SITE}/` },
      }),
      env,
    );
    expect(res.status).toBe(200);
  });

  it('pretends to take a filled-in hidden field, and stores nothing', async () => {
    const res = await post('/waitlist', { email: 'bot@b.co', wants: 'iphone', website: 'x' });
    expect(res.status).toBe(200);
    expect(rows('select * from everyone')).toEqual([]);
  });

  it('turns away a long body, counted as it arrives', async () => {
    // No Content-Length to trust: the body is a stream.
    const long = new Request(`${SITE}/waitlist`, {
      method: 'POST',
      headers: { origin: SITE, 'content-type': 'application/x-www-form-urlencoded' },
      body: new Blob([`email=a@b.co&x=${'y'.repeat(10_000)}`]).stream(),
      duplex: 'half',
    } as RequestInit);
    expect((await worker.fetch(long, env)).status).toBe(413);
  });

  it('stops taking sign-ups for the day at the cap', async () => {
    const today = new Date().toISOString();
    const insert = db.prepare('insert into signups values (?, ?, ?)');
    for (let i = 0; i < DAILY_CAP; i++) insert.run(`p${i}@example.com`, 'iphone', today);
    const res = await post('/waitlist', { email: 'late@example.com', wants: 'iphone' });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'busy' });
    expect(rows("select * from signups where email = 'late@example.com'")).toEqual([]);
  });

  it('takes someone off every list, and answers the same when they were never on one', async () => {
    await post('/waitlist', { email: 'ana@example.com', on: 'windows' });
    await post('/waitlist', { email: 'ana@example.com', wants: 'iphone' });
    await post('/waitlist', { email: 'bo@example.com', wants: 'iphone' });
    const off = await post('/waitlist/leave', { email: 'Ana@example.com' });
    expect(await off.json()).toEqual({ ok: true });
    expect(rows('select email from everyone')).toEqual([{ email: 'bo@example.com' }]);
    const never = await post('/waitlist/leave', { email: 'nobody@example.com' });
    expect(never.status).toBe(200);
    expect(await never.json()).toEqual({ ok: true });
  });

  it('sends a plain form post (no JavaScript) to the done page', async () => {
    const page = { accept: 'text/html,application/xhtml+xml' };
    const joined = await post('/waitlist', { email: 'a@b.co', wants: 'iphone' }, page);
    expect(joined.status).toBe(303);
    expect(joined.headers.get('location')).toBe(`${SITE}/done.html`);
    const left = await post('/waitlist/leave', { email: 'a@b.co' }, page);
    expect(left.headers.get('location')).toBe(`${SITE}/done.html#left`);
    const bad = await post('/waitlist', { email: 'nope' }, page);
    expect(bad.headers.get('location')).toBe(`${SITE}/done.html#oops`);
    const elsewhere = await post(
      '/waitlist',
      { email: 'a@b.co' },
      { ...page, origin: 'https://evil.example' },
    );
    expect(elsewhere.status).toBe(303);
    expect(elsewhere.headers.get('location')).toBe(`${SITE}/done.html#oops`);
  });

  it('turns a connection away once the edge rate limit says so, before reading the body', async () => {
    const keys: string[] = [];
    const limited = {
      ...env,
      RATE: {
        limit: async ({ key }: { key: string }) => {
          keys.push(key);
          return { success: false };
        },
      },
    };
    const res = await worker.fetch(
      new Request(`${SITE}/waitlist`, {
        method: 'POST',
        body: new URLSearchParams({ email: 'a@b.co', wants: 'iphone' }),
        headers: { origin: SITE, 'cf-connecting-ip': '203.0.113.7' },
      }),
      limited,
    );
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'slow' });
    expect(keys).toEqual(['203.0.113.7']);
    expect(rows('select * from everyone')).toEqual([]);
  });

  it('says the list is unavailable when the database fails, instead of throwing', async () => {
    env.WAITLIST = {
      prepare: () => {
        throw new Error('D1 down');
      },
      batch: async () => {},
    } as unknown as ReturnType<typeof d1>;
    const res = await post('/waitlist', { email: 'a@b.co', wants: 'iphone' });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable' });
  });

  it('runs before the static files for the form paths, so a form posted without JavaScript arrives', () => {
    // Found live on 2026-12-03: a plain form POST is a navigation, and Cloudflare's assets answered
    // it with a blank 405 before the Worker saw it.
    const config = readFileSync(join(import.meta.dirname, '../web/wrangler.jsonc'), 'utf8');
    const first = config.match(/"run_worker_first":\s*(\[[^\]]*\])/)?.[1];
    expect(first && JSON.parse(first)).toEqual(['/waitlist', '/waitlist/*']);
  });

  it('leaves every other request to the static files, and takes only POST', async () => {
    expect(await (await worker.fetch(new Request(`${SITE}/nope`), env)).text()).toBe('asset');
    expect((await worker.fetch(new Request(`${SITE}/waitlist`), env)).status).toBe(405);
  });
});
