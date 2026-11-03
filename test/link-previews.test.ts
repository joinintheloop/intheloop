import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { crc32, deflateSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linkRatio, linkShape, tileLetter } from '../src/app/shared/link-card.js';
import { MoodboardKeeper, pinOf } from '../src/core/moodboard/keeper.js';
import { applyPreview, previewLink } from '../src/core/moodboard/previews.js';
import { addItem, boardDir, moveItem, readItems, removeItem } from '../src/core/moodboard/store.js';
import {
  checkWebUrl,
  isPublicAddress,
  parseMeta,
  pictureSize,
  sniffPicture,
  type Unfurl,
  unfurl,
} from '../src/core/moodboard/unfurl.js';
import { createProject } from '../src/core/project/scaffold.js';
import { PhonePin } from '../src/phone/protocol.js';
import { tmp } from './helpers.js';

/** A real (tiny) PNG of this size: one grey pixel row repeated. */
function png(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const raw = Buffer.alloc((w + 1) * h, 0x80);
  for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const page = (head: string, body = '') =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

describe('reading a page’s card tags (ADR-068)', () => {
  it('takes Open Graph first, then Twitter, then plain HTML', () => {
    const m = parseMeta(
      page(`
        <title>Plain title</title>
        <meta name="twitter:title" content="Twitter title">
        <meta property="og:title" content="Tartine &amp; Co &#8212; Bread">
        <meta content="Bread, pastries &#x26; coffee" property="og:description">
        <meta property='og:site_name' content='Tartine'>
        <meta property="og:image" content="/img/share.jpg">
        <meta name="twitter:image" content="https://cdn.example.com/tw.jpg">
        <link rel="apple-touch-icon" sizes="120x120" href="/small.png">
        <link rel="apple-touch-icon" sizes="180x180" href="/big.png">`),
      'https://tartine.example/menu/',
    );
    expect(m).toEqual({
      title: 'Tartine & Co — Bread',
      description: 'Bread, pastries & coffee',
      site: 'Tartine',
      images: [
        'https://tartine.example/img/share.jpg',
        'https://cdn.example.com/tw.jpg',
        'https://tartine.example/big.png',
        'https://tartine.example/small.png',
      ],
    });
  });

  it('falls back to <title> and the meta description', () => {
    const m = parseMeta(
      page('<title>\n  A  page\n</title><meta name="description" content="Words">'),
      'https://x.example/',
    );
    expect(m).toEqual({ title: 'A page', description: 'Words', images: [] });
  });

  it('ignores tags inside scripts and comments, and addresses that aren’t the web', () => {
    const m = parseMeta(
      page(`<!-- <meta property="og:title" content="commented"> -->
        <script>document.write('<meta property="og:title" content="scripted">')</script>
        <meta property="og:image" content="javascript:alert(1)">
        <meta property="og:image:secure_url" content="data:image/png;base64,AAAA">
        <meta property="og:title" content="Real">`),
      'https://x.example/',
    );
    expect(m.title).toBe('Real');
    expect(m.images).toEqual([]);
  });

  it('caps long words', () => {
    const m = parseMeta(
      page(`<meta property="og:title" content="${'a'.repeat(900)}">`),
      'https://x/',
    );
    expect(m.title?.length).toBe(300);
    expect(m.title?.endsWith('…')).toBe(true);
  });
});

describe('pictures', () => {
  it('knows a picture by its bytes, never an SVG', () => {
    expect(sniffPicture(png(2, 2))).toBe('png');
    expect(sniffPicture(Buffer.from('GIF89a'))).toBe('gif');
    expect(sniffPicture(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe(
      undefined,
    );
    expect(sniffPicture(Buffer.from('<html>'))).toBe(undefined);
  });

  it('reads the size from the header', () => {
    expect(pictureSize(png(1200, 630))).toEqual({ w: 1200, h: 630 });
    const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xc8, 0x00]);
    expect(pictureSize(gif)).toEqual({ w: 320, h: 200 });
    // A JPEG: SOI, an APP0 segment, then SOF0 with height 630 and width 1200.
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x76,
      0x04, 0xb0, 0x03, 0x01, 0x22, 0x00,
    ]);
    expect(pictureSize(jpeg)).toEqual({ w: 1200, h: 630 });
  });
});

describe('what may be fetched', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    '2002:c0a8:0101::1',
    'not an address',
  ])('refuses %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each(['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    'allows %s',
    (ip) => {
      expect(isPublicAddress(ip)).toBe(true);
    },
  );

  it.each([
    'file:///etc/passwd',
    'ftp://example.com/',
    'javascript:alert(1)',
    'http://localhost:3000/',
    'http://app.localhost/',
    'http://printer.local/',
    'http://127.1/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://169.254.169.254/latest/meta-data/',
    'https://user:secret@example.com/',
  ])('refuses %s before connecting', (url) => {
    expect(() => checkWebUrl(url)).toThrow();
  });
});

// ── against a local server (names resolved by the test, never the network) ────────────────

type Route = (req: IncomingMessage, res: ServerResponse) => void;
let server: Server;
let port = 0;
const routes = new Map<string, Route>();

beforeAll(async () => {
  server = createServer((req, res) => {
    const route = routes.get(req.url ?? '');
    if (route) route(req, res);
    else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** Every `*.test` name is the local server; `inner.test` is a private address elsewhere. */
const resolve = async (host: string) =>
  host === 'inner.test'
    ? [{ address: '192.168.1.5', family: 4 }]
    : host.endsWith('.test')
      ? [{ address: '127.0.0.1', family: 4 }]
      : [];
/** The local server stands in for the internet; anything else private stays refused. */
const allow = (ip: string) => ip === '127.0.0.1' || isPublicAddress(ip);
const at = (path: string, host = 'site.test') => `http://${host}:${port}${path}`;
const html = (body: string, headers: Record<string, string> = {}) =>
  ((_q, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
    res.end(body);
  }) as Route;

describe('unfurl, against a local server', () => {
  it('reads the page and its picture', async () => {
    routes.set(
      '/a',
      html(
        page(`<meta property="og:title" content="A"><meta property="og:image" content="/a.png">`),
      ),
    );
    routes.set('/a.png', (_q, res) => {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(png(1200, 630));
    });
    const r = await unfurl(at('/a'), { resolve, allow });
    expect(r.title).toBe('A');
    expect(r.image).toMatchObject({ ext: 'png', w: 1200, h: 630 });
  });

  it('refuses a name that resolves to this Mac, by default', async () => {
    await expect(unfurl(at('/a'), { resolve })).rejects.toThrow(/private/);
  });

  it('refuses a redirect to a private address, and one to a name that resolves to one', async () => {
    routes.set('/to-metadata', (_q, res) => {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    });
    routes.set('/to-inner', (_q, res) => {
      res.writeHead(301, { location: `http://inner.test:${port}/a` });
      res.end();
    });
    await expect(unfurl(at('/to-metadata'), { resolve, allow })).rejects.toThrow(/private/);
    await expect(unfurl(at('/to-inner'), { resolve, allow })).rejects.toThrow(/private/);
  });

  it('follows three redirects, not four', async () => {
    for (const n of [1, 2, 3, 4])
      routes.set(`/hop${n}`, (_q, res) => {
        res.writeHead(302, { location: n === 4 ? '/a' : `/hop${n + 1}` });
        res.end();
      });
    await expect(unfurl(at('/hop2'), { resolve, allow })).resolves.toMatchObject({ title: 'A' });
    await expect(unfurl(at('/hop1'), { resolve, allow })).rejects.toThrow(/redirects/);
  });

  it('a picture on a private address is left out, the words kept', async () => {
    routes.set(
      '/private-pic',
      html(
        page(
          `<meta property="og:title" content="P"><meta property="og:image" content="http://10.0.0.8/x.png">`,
        ),
      ),
    );
    const r = await unfurl(at('/private-pic'), { resolve, allow });
    expect(r).toEqual({ title: 'P' });
  });

  it('reads a page up to the cap, and refuses a picture over it', async () => {
    const head =
      '<meta property="og:title" content="Big"><meta property="og:image" content="/big.png">';
    routes.set('/big', html(page(head, 'x'.repeat(300_000))));
    routes.set('/big.png', (_q, res) => {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(Buffer.concat([png(10, 10), Buffer.alloc(200_000)]));
    });
    const r = await unfurl(at('/big'), {
      resolve,
      allow,
      limits: { htmlBytes: 50_000, imageBytes: 100_000 },
    });
    expect(r.title).toBe('Big');
    expect(r.image).toBeUndefined();
  });

  it('counts a compressed page unpacked, so a small gzip can’t become a huge one', async () => {
    const bomb = gzipSync(
      Buffer.from(page('<meta property="og:title" content="Zip">', ' '.repeat(5_000_000))),
    );
    expect(bomb.length).toBeLessThan(50_000);
    routes.set('/zip', (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
      res.end(bomb);
    });
    const r = await unfurl(at('/zip'), { resolve, allow, limits: { htmlBytes: 100_000 } });
    expect(r.title).toBe('Zip');
  });

  it('a link straight to a picture is its own picture; an SVG is not one', async () => {
    routes.set('/photo', (_q, res) => {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(png(600, 800));
    });
    routes.set('/drawing', (_q, res) => {
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    });
    expect((await unfurl(at('/photo'), { resolve, allow })).image).toMatchObject({
      w: 600,
      h: 800,
    });
    await expect(unfurl(at('/drawing'), { resolve, allow })).rejects.toThrow();
  });

  it('gives up on a slow site', async () => {
    routes.set('/slow', () => {
      // Never answers.
    });
    await expect(
      unfurl(at('/slow'), { resolve, allow, limits: { timeoutMs: 150 } }),
    ).rejects.toThrow(/too long/);
  });

  it('sends a browser’s agent and no cookie', async () => {
    let seen: IncomingMessage['headers'] = {};
    routes.set('/who', (req, res) => {
      seen = req.headers;
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'a=1' });
      res.end(page('<title>Who</title>'));
    });
    await unfurl(at('/who'), { resolve, allow });
    await unfurl(at('/who'), { resolve, allow });
    expect(seen['user-agent']).toMatch(/^Mozilla\/5\.0 .*Safari/);
    expect(seen.cookie).toBeUndefined();
  });
});

// ── on the board ─────────────────────────────────────────────────────────────────────────

const wide = {
  title: 'The page',
  site: 'Site',
  description: 'About it',
  image: { bytes: png(1200, 630), ext: 'png' as const, w: 1200, h: 630 },
};

describe('a link’s preview on its pin', () => {
  it('puts the picture on the pin, fills an empty title, and records the try', () => {
    const home = tmp();
    const pin = addItem(null, { kind: 'link', url: 'https://x.example/', addedBy: 'you' }, home);
    const after = applyPreview(null, pin.id, wide, home, () => new Date('2026-11-01T00:00:00Z'));
    expect(after).toMatchObject({
      title: 'The page',
      asset: `assets/${pin.id}.png`,
      preview: {
        at: '2026-11-01T00:00:00.000Z',
        site: 'Site',
        description: 'About it',
        w: 1200,
        h: 630,
      },
    });
    expect(existsSync(join(boardDir(null, home), after!.asset!))).toBe(true);
    expect(pinOf(after!)).toMatchObject({
      picture: true,
      preview: { site: 'Site', description: 'About it', w: 1200, h: 630 },
    });
    expect(pinOf(after!).preview).not.toHaveProperty('at');
  });

  it('keeps the person’s title, and a picture the share sheet sent', () => {
    const home = tmp();
    const pin = addItem(
      null,
      {
        kind: 'link',
        url: 'https://x.example/',
        title: 'Mine',
        bytes: png(400, 500),
        addedBy: 'phone',
      },
      home,
    );
    expect(pin.asset).toBe(`assets/${pin.id}.png`);
    const after = applyPreview(null, pin.id, { ...wide, image: undefined }, home);
    expect(after?.title).toBe('Mine');
    expect(after?.asset).toBe(pin.asset);
    // Its size comes from its own picture.
    expect(after?.preview).toMatchObject({ w: 400, h: 500 });
  });

  it('a picture claiming an impossible size doesn’t make the pin unreadable', () => {
    const home = tmp();
    const pin = addItem(null, { kind: 'link', url: 'https://x.example/', addedBy: 'you' }, home);
    const huge = { ...wide, image: { ...wide.image, w: 200_000, h: 630 } };
    const after = applyPreview(null, pin.id, huge, home);
    expect(after?.preview?.w).toBeUndefined();
    expect(readItems(null, home).map((i) => i.id)).toEqual([pin.id]);
  });

  it('a pin taken down while its page was read leaves no picture behind', () => {
    const home = tmp();
    const pin = addItem(null, { kind: 'link', url: 'https://x.example/', addedBy: 'you' }, home);
    removeItem(null, pin.id, home);
    expect(applyPreview(null, pin.id, wide, home)).toBeUndefined();
    expect(existsSync(join(boardDir(null, home), `assets/${pin.id}.png`))).toBe(false);
  });

  it('reads a page once, even when that failed', async () => {
    const home = tmp();
    const pin = addItem(null, { kind: 'link', url: 'https://x.example/', addedBy: 'you' }, home);
    let calls = 0;
    const failing: Unfurl = async () => {
      calls++;
      throw new Error('the site answered 500');
    };
    const after = await previewLink(null, pin.id, { home, unfurl: failing });
    expect(after?.preview?.error).toBe('the site answered 500');
    expect(after?.asset).toBeUndefined();
    expect(await previewLink(null, pin.id, { home, unfurl: failing })).toBeUndefined();
    expect(calls).toBe(1);
    // A failed read shows nothing on the card.
    expect(pinOf(after!).preview).toBeUndefined();
  });

  it('a move carries the preview and its picture; taking it down removes them', async () => {
    const home = tmp();
    await createProject('crumb', home, { title: 'Crumb' });
    const pin = addItem(null, { kind: 'link', url: 'https://x.example/', addedBy: 'you' }, home);
    applyPreview(null, pin.id, wide, home);
    const { item } = moveItem(null, pin.id, 'crumb', { by: 'you', at: 'now' }, home);
    expect(item.preview).toMatchObject({ site: 'Site', w: 1200, h: 630 });
    expect(item.asset).toBe(`assets/${pin.id}.png`);
    expect(existsSync(join(boardDir('crumb', home), item.asset!))).toBe(true);
    expect(existsSync(join(boardDir(null, home), item.asset!))).toBe(false);
    removeItem('crumb', pin.id, home);
    expect(existsSync(join(boardDir('crumb', home), item.asset!))).toBe(false);
  });
});

describe('the keeper reads links in the background', () => {
  it('fills older links a few at a time as their board is shown, and says so', async () => {
    const home = tmp();
    for (let n = 0; n < 6; n++)
      addItem(null, { kind: 'link', url: `https://x.example/${n}`, addedBy: 'you' }, home);
    const read: string[] = [];
    let changes = 0;
    const keeper = new MoodboardKeeper({
      onChange: () => changes++,
      home: () => home,
      unfurl: async (url) => {
        read.push(url);
        return { title: `Page ${url.slice(-1)}` };
      },
    });
    keeper.view(null);
    await keeper.previews.idle();
    expect(read).toHaveLength(4);
    expect(changes).toBe(4);
    keeper.view(null);
    await keeper.previews.idle();
    expect(read).toHaveLength(6);
    expect(new Set(read).size).toBe(6);
    expect(readItems(null, home).every((i) => i.preview && i.title?.startsWith('Page'))).toBe(true);
    keeper.view(null);
    await keeper.previews.idle();
    expect(read).toHaveLength(6);
  });

  it('reads a link added from the window without holding up the add', async () => {
    const home = tmp();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const keeper = new MoodboardKeeper({
      onChange: () => {},
      home: () => home,
      unfurl: async () => {
        await gate;
        return wide;
      },
    });
    const pin = keeper.add(null, { kind: 'link', url: 'https://x.example/' });
    expect(pin.picture).toBeUndefined();
    release();
    await keeper.previews.idle();
    const shown = keeper.view(null).pins.find((p) => p.id === pin.id);
    expect(shown).toMatchObject({ title: 'The page', picture: true, preview: { w: 1200 } });
  });

  it('reads nothing when it wasn’t started and has no reader (tests, the CLI)', async () => {
    const home = tmp();
    addItem(null, { kind: 'link', url: 'https://x.example/', addedBy: 'you' }, home);
    const keeper = new MoodboardKeeper({ onChange: () => {}, home: () => home });
    keeper.view(null);
    await keeper.previews.idle();
    expect(readItems(null, home)[0]?.preview).toBeUndefined();
  });
});

describe('the card’s shape, on the Mac and the phone', () => {
  it('wide for landscape, own for tall (no taller than 4:5), an icon when small, a tile with none', () => {
    expect(linkShape({ picture: true, preview: { w: 1200, h: 630 } })).toBe('wide');
    expect(linkShape({ picture: true })).toBe('wide');
    expect(linkShape({ picture: true, preview: { w: 800, h: 800 } })).toBe('own');
    expect(linkRatio({ picture: true, preview: { w: 800, h: 800 } })).toBe(1);
    expect(linkRatio({ picture: true, preview: { w: 600, h: 1200 } })).toBe(0.8);
    expect(linkShape({ picture: true, preview: { w: 180, h: 180 } })).toBe('icon');
    expect(linkShape({})).toBe('none');
    expect(tileLetter('www.nytimes.com')).toBe('N');
    expect(tileLetter('m.youtube.com')).toBe('Y');
    expect(tileLetter('maps.apple.com')).toBe('A');
    expect(tileLetter('bbc.co.uk')).toBe('B');
    expect(tileLetter('localhost')).toBe('L');
  });

  it('the phone gets the preview through the protocol', () => {
    const pin = PhonePin.parse({
      id: 'p',
      kind: 'link',
      url: 'https://x.example/',
      addedBy: 'you',
      addedAt: '2026-11-01T00:00:00.000Z',
      picture: true,
      preview: { site: 'Site', w: 1200, h: 630 },
    });
    expect(pin.preview).toEqual({ site: 'Site', w: 1200, h: 630 });
  });
});
