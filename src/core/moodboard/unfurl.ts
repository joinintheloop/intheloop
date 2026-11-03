import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';

/**
 * Link previews (ADR-068): what a page says about itself when it's shared in a chat, read the
 * way iMessage and Slack read it. One GET of the page for its Open Graph and Twitter card tags
 * (`og:image`, `og:title`, `og:description`, `og:site_name`, else `<title>` and the
 * apple-touch-icon), then one GET of its picture.
 *
 * Nothing here runs a script, keeps a cookie or follows more than three redirects, and nothing
 * reaches the Mac's own network: every address a name resolves to is checked when the socket
 * connects (so a name can't pass the check and then point somewhere else), on every hop, and an
 * address inside the Mac, the local network or a cloud metadata service is refused. Each GET has
 * a deadline and a size cap; a page is read up to its first 1.5 MB (the tags are in its head), a
 * picture is refused over 5 MB.
 */

export const UNFURL_LIMITS = {
  /** Each GET, from connecting to the last byte. */
  timeoutMs: 8000,
  /** How much of a page is read: the tags are in its head. */
  htmlBytes: 1_500_000,
  /** A bigger picture is refused, not cut. */
  imageBytes: 5 * 1024 * 1024,
  redirects: 3,
};

/**
 * Safari's, with the card readers' names on the end, as iMessage sends: some sites only put
 * their card tags in the page for those (X, Amazon), and a plain browser's is what the rest
 * expect. The page sees no cookie and runs no script either way.
 */
export const UNFURL_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15 facebookexternalhit/1.1 Facebot Twitterbot/1.0';

// ── which addresses are out of bounds ───────────────────────────────────────────────────────

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, and cloud metadata (169.254.169.254)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and broadcast
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // old site-local
  ['ff00::', 8], // multicast
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv6');

/** The IPv4 address inside an IPv6 one that carries it (mapped, compatible, NAT64, 6to4). */
function embeddedV4(ip: string): string | undefined {
  const lower = ip.toLowerCase();
  const dotted = lower.match(/^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const hex = lower.match(/^(?:::ffff:|::|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = Number.parseInt(hex[1]!, 16);
    const lo = Number.parseInt(hex[2]!, 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  const sixToFour = lower.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/);
  if (sixToFour) {
    const hi = Number.parseInt(sixToFour[1]!, 16);
    const lo = Number.parseInt(sixToFour[2]!, 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return undefined;
}

/** An address on the public internet: not this Mac, its network, or anything reserved. */
export function isPublicAddress(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const v = isIP(bare);
  if (v === 4) return !PRIVATE.check(bare, 'ipv4');
  if (v !== 6) return false;
  const v4 = embeddedV4(bare);
  if (v4) return isIP(v4) === 4 && !PRIVATE.check(v4, 'ipv4');
  return !PRIVATE.check(bare, 'ipv6');
}

// ── one guarded GET ─────────────────────────────────────────────────────────────────────────

export interface Address {
  address: string;
  family: number;
}

export interface FetchOptions {
  /** Resolves a name (tests point names at a local server). */
  resolve?: (host: string) => Promise<Address[]>;
  /** Which addresses may be reached; by default the public internet only. */
  allow?: (ip: string) => boolean;
  limits?: Partial<typeof UNFURL_LIMITS>;
}

export interface Fetched {
  /** Where it ended up, after redirects. */
  url: string;
  /** The content type, lowercased, without parameters. */
  type: string;
  charset?: string;
  body: Buffer;
  /** The body stopped at the size cap (a page only). */
  cut: boolean;
}

export class UnfurlError extends Error {}

const defaultResolve = async (host: string): Promise<Address[]> =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => ({
    address: a.address,
    family: a.family,
  }));

/** A web address this may fetch: http or https, no password in it, not a local name. */
export function checkWebUrl(raw: string, allow: (ip: string) => boolean = isPublicAddress): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new UnfurlError('not a web address');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new UnfurlError('not http');
  if (u.username || u.password) throw new UnfurlError('a password in the address');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new UnfurlError('no host');
  if (isIP(host)) {
    if (!allow(host)) throw new UnfurlError('a private address');
  } else if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new UnfurlError('a private address');
  }
  return u;
}

/** How much of a response to read, by its content type; `cut`: keep what fits, else fail. */
export type Cap = (type: string) => { max: number; cut: boolean };

/**
 * GETs `url` within the limits, following up to three redirects, each one checked again. The
 * name is resolved inside the socket's own lookup, so the address that's checked is the one
 * that's connected to. A body over its cap is cut there (`cut`) or fails, as `cap` says.
 */
export async function guardedGet(
  url: string,
  opts: FetchOptions & { accept: string; cap: Cap },
): Promise<Fetched> {
  const limits = { ...UNFURL_LIMITS, ...opts.limits };
  const allow = opts.allow ?? isPublicAddress;
  const resolve = opts.resolve ?? defaultResolve;
  let at = checkWebUrl(url, allow);
  for (let hop = 0; ; hop++) {
    const r = await getOnce(at, { ...opts, allow, resolve, timeoutMs: limits.timeoutMs });
    if ('location' in r) {
      if (hop >= limits.redirects) throw new UnfurlError('too many redirects');
      let next: string;
      try {
        next = new URL(r.location, at).toString();
      } catch {
        throw new UnfurlError('a broken redirect');
      }
      at = checkWebUrl(next, allow);
      continue;
    }
    return r;
  }
}

function getOnce(
  u: URL,
  o: {
    accept: string;
    cap: Cap;
    allow: (ip: string) => boolean;
    resolve: (host: string) => Promise<Address[]>;
    timeoutMs: number;
  },
): Promise<Fetched | { location: string }> {
  return new Promise((done, fail) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let req: http.ClientRequest | undefined;
    let res: http.IncomingMessage | undefined;
    let body: Readable | undefined;
    // However it ends (read, cut, redirected, refused, late), the socket and any decompressor
    // are torn down now, so nothing keeps reading past the deadline or the cap (Codex review).
    const finish = (err: Error | undefined, value?: Fetched | { location: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (body && body !== res) body.destroy();
      res?.destroy();
      req?.destroy();
      if (err) fail(err);
      else done(value!);
    };
    // The socket asks here for the address to connect to; every address the name has must be
    // public, and only those are handed back (no second lookup can differ).
    const lookup = (
      hostname: string,
      options: { all?: boolean },
      cb: (err: Error | null, address: string | Address[], family?: number) => void,
    ) => {
      o.resolve(hostname).then(
        (addrs) => {
          if (!addrs.length) return cb(new UnfurlError('no address'), '');
          if (addrs.some((a) => !o.allow(a.address)))
            return cb(new UnfurlError('a private address'), '');
          if (options.all) cb(null, addrs);
          else cb(null, addrs[0]!.address, addrs[0]!.family);
        },
        () => cb(new UnfurlError('no address'), ''),
      );
    };
    const get = u.protocol === 'https:' ? https.get : http.get;
    req = get(
      u,
      {
        agent: false,
        lookup: lookup as never,
        headers: {
          'user-agent': UNFURL_AGENT,
          accept: o.accept,
          'accept-language': 'en;q=0.9, *;q=0.5',
          'accept-encoding': 'gzip, deflate, br',
        },
      },
      (r) => {
        res = r;
        const status = r.statusCode ?? 0;
        if (status >= 300 && status < 400 && r.headers.location)
          return finish(undefined, { location: r.headers.location });
        if (status < 200 || status >= 300)
          return finish(new UnfurlError(`the site answered ${status}`));
        const [type = '', ...params] = String(res.headers['content-type'] ?? '')
          .toLowerCase()
          .split(';')
          .map((s) => s.trim());
        const charset = params.find((p) => p.startsWith('charset='))?.slice(8);
        const declared = Number(r.headers['content-length'] ?? 0);
        const encoding = String(r.headers['content-encoding'] ?? '').toLowerCase();
        const { max, cut } = o.cap(type);
        if (!cut && !encoding && declared > max) return finish(new UnfurlError('too big'));
        if (encoding === 'gzip' || encoding === 'x-gzip') body = r.pipe(zlib.createGunzip());
        else if (encoding === 'deflate') body = r.pipe(zlib.createInflate());
        else if (encoding === 'br') body = r.pipe(zlib.createBrotliDecompress());
        else if (encoding && encoding !== 'identity')
          return finish(new UnfurlError('an unknown encoding'));
        else body = r;
        const parts: Buffer[] = [];
        let size = 0;
        const end = (wasCut: boolean) =>
          finish(undefined, {
            url: u.toString(),
            type,
            ...(charset && { charset }),
            body: Buffer.concat(parts).subarray(0, max),
            cut: wasCut,
          });
        body.on('data', (chunk: Buffer) => {
          if (settled) return;
          size += chunk.length;
          parts.push(chunk);
          if (size > max) {
            // Counted after decompressing, so a small gzip can't unpack into a huge page.
            if (cut) end(true);
            else finish(new UnfurlError('too big'));
          }
        });
        body.on('end', () => end(false));
        body.on('error', (e) => finish(new UnfurlError(`couldn’t read it (${e.message})`)));
        r.on('error', (e) => finish(new UnfurlError(`couldn’t read it (${e.message})`)));
      },
    );
    req.on('error', (e) =>
      finish(e instanceof UnfurlError ? e : new UnfurlError(`couldn’t reach it (${e.message})`)),
    );
    timer = setTimeout(() => finish(new UnfurlError('it took too long')), o.timeoutMs);
  });
}

// ── reading a page's card tags ──────────────────────────────────────────────────────────────

export interface PageMeta {
  title?: string;
  description?: string;
  site?: string;
  /** Absolute http(s) addresses, best first. */
  images: string[];
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  middot: '·',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const words = (s: string | undefined, max: number) => {
  const t = decodeEntities(s ?? '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what's removed
    .replace(/[\u0000-\u001f\u007f\s]+/g, ' ')
    .trim();
  return t ? (t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t) : undefined;
};

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
  ))
    out[m[1]!.toLowerCase()] ??= m[3] ?? m[4] ?? m[5] ?? '';
  return out;
}

const absolute = (href: string | undefined, base: string): string | undefined => {
  if (!href) return undefined;
  try {
    const u = new URL(decodeEntities(href.trim()), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
};

/**
 * A page's card: its Open Graph tags, then Twitter's, then plain HTML (`<title>`, the meta
 * description, the apple-touch-icon). Reads tags only, from the head when there is one; nothing
 * on the page runs.
 */
export function parseMeta(html: string, base: string): PageMeta {
  const headEnd = html.search(/<\/head\s*>/i);
  // Comments and scripts can hold tag-shaped text that isn't the page's.
  const head = (headEnd > 0 ? html.slice(0, headEnd) : html.slice(0, 400_000))
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, '');
  const meta = new Map<string, string>();
  for (const m of head.matchAll(/<meta\b([^>]*)>/gi)) {
    const a = attrs(m[1]!);
    const key = (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase().trim();
    if (key && a.content !== undefined && !meta.has(key)) meta.set(key, a.content);
  }
  const links: { rel: string; href: string; sizes: number }[] = [];
  for (const m of head.matchAll(/<link\b([^>]*)>/gi)) {
    const a = attrs(m[1]!);
    if (!a.rel || !a.href) continue;
    const size = Number(a.sizes?.match(/(\d+)x\d+/i)?.[1] ?? 0);
    links.push({ rel: a.rel.toLowerCase(), href: a.href, sizes: size });
  }
  const titleTag = head.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1];
  const pick = (...keys: string[]) => keys.map((k) => meta.get(k)).find((v) => v?.trim());
  const images = [
    pick('og:image:secure_url', 'og:image', 'og:image:url'),
    pick('twitter:image', 'twitter:image:src'),
    links.find((l) => l.rel.split(/\s+/).includes('image_src'))?.href,
    // An icon is a last resort: the card shows it small, on a tinted tile.
    ...links
      .filter((l) => /(^|\s)apple-touch-icon(-precomposed)?(\s|$)/.test(l.rel))
      .sort((a, b) => b.sizes - a.sizes)
      .map((l) => l.href),
  ]
    .map((h) => absolute(h, base))
    .filter((h): h is string => Boolean(h));
  const title = words(pick('og:title', 'twitter:title') ?? titleTag, 300);
  const description = words(pick('og:description', 'twitter:description', 'description'), 400);
  const site = words(pick('og:site_name', 'application-name'), 120);
  return {
    ...(title && { title }),
    ...(description && { description }),
    ...(site && { site }),
    images: [...new Set(images)],
  };
}

// ── pictures ────────────────────────────────────────────────────────────────────────────────

export type PictureExt = 'jpg' | 'png' | 'gif' | 'webp';

/** What a picture's first bytes say it is, among those a board shows. SVG never: it can script. */
export function sniffPicture(b: Uint8Array): PictureExt | undefined {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
  if (
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  )
    return 'webp';
  return undefined;
}

/** A picture's width and height from its header, without decoding it. */
export function pictureSize(b: Uint8Array): { w: number; h: number } | undefined {
  const at = (i: number) => b[i] ?? 0;
  const be16 = (i: number) => (at(i) << 8) | at(i + 1);
  const le16 = (i: number) => at(i) | (at(i + 1) << 8);
  const be32 = (i: number) =>
    ((at(i) << 24) | (at(i + 1) << 16) | (at(i + 2) << 8) | at(i + 3)) >>> 0;
  const ok = (w: number, h: number) => (w > 0 && h > 0 ? { w, h } : undefined);
  switch (sniffPicture(b)) {
    case 'png':
      return ok(be32(16), be32(20));
    case 'gif':
      return ok(le16(6), le16(8));
    case 'webp': {
      const chunk = String.fromCharCode(at(12), at(13), at(14), at(15));
      if (chunk === 'VP8 ') return ok(le16(26) & 0x3fff, le16(28) & 0x3fff);
      if (chunk === 'VP8L')
        return ok(
          1 + (((at(22) & 0x3f) << 8) | at(21)),
          1 + (((at(24) & 0xf) << 10) | (at(23) << 2) | (at(22) >> 6)),
        );
      if (chunk === 'VP8X')
        return ok(
          1 + (at(24) | (at(25) << 8) | (at(26) << 16)),
          1 + (at(27) | (at(28) << 8) | (at(29) << 16)),
        );
      return undefined;
    }
    case 'jpg': {
      // Walk the segments to the first frame header (SOF0–SOF15, not DHT, JPG or DAC).
      let i = 2;
      while (i + 9 < b.length) {
        if (at(i) !== 0xff) return undefined;
        const marker = at(i + 1);
        if (marker === 0xff) {
          i++;
          continue;
        }
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
          return ok(be16(i + 7), be16(i + 5));
        if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        i += 2 + be16(i + 2);
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

// ── the whole preview ───────────────────────────────────────────────────────────────────────

export interface Unfurled {
  title?: string;
  description?: string;
  site?: string;
  image?: { bytes: Buffer; ext: PictureExt; w?: number; h?: number };
}

export type Unfurl = (url: string, want: { image: boolean }) => Promise<Unfurled>;

function decode(f: Fetched): string {
  const sniffed =
    f.charset ??
    f.body
      .subarray(0, 2048)
      .toString('latin1')
      .match(/<meta[^>]+charset=["']?([-\w]+)/i)?.[1];
  try {
    return new TextDecoder(sniffed ?? 'utf-8').decode(f.body);
  } catch {
    return new TextDecoder('utf-8').decode(f.body);
  }
}

/**
 * Reads a link's preview: the page's card tags and its picture. A link straight to a picture is
 * its own picture. Throws when the page can't be read at all; a page without a picture (or
 * whose picture is too big, broken or not a picture) still gives its words.
 */
export async function unfurl(
  url: string,
  opts: FetchOptions & { image?: boolean } = {},
): Promise<Unfurled> {
  const limits = { ...UNFURL_LIMITS, ...opts.limits };
  const wantImage = opts.image !== false;
  const page = await guardedGet(url, {
    ...opts,
    accept: 'text/html,application/xhtml+xml;q=0.9,image/*;q=0.8,*/*;q=0.5',
    // A page is read up to the cap (its tags are near the top); a picture is whole or refused.
    cap: (type) =>
      type.startsWith('image/')
        ? { max: limits.imageBytes, cut: false }
        : { max: limits.htmlBytes, cut: true },
  });
  if (page.type.startsWith('image/')) {
    const ext = sniffPicture(page.body);
    if (!ext) throw new UnfurlError('not a picture this can show');
    return wantImage ? { image: { bytes: page.body, ext, ...pictureSize(page.body) } } : {};
  }
  if (page.type && !/^(text\/html|application\/xhtml\+xml|text\/plain)$/.test(page.type))
    throw new UnfurlError('not a web page');
  const html = decode(page);
  const meta = parseMeta(html, page.url);
  const out: Unfurled = {
    ...(meta.title && { title: meta.title }),
    ...(meta.description && { description: meta.description }),
    ...(meta.site && { site: meta.site }),
  };
  if (!wantImage) return out;
  // The first candidate that's really a picture, within the cap; at most three tries.
  for (const src of meta.images.slice(0, 3)) {
    try {
      const pic = await guardedGet(src, {
        ...opts,
        accept: 'image/avif;q=0.1,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.5',
        cap: () => ({ max: limits.imageBytes, cut: false }),
      });
      const ext = sniffPicture(pic.body);
      if (!ext) continue;
      return { ...out, image: { bytes: pic.body, ext, ...pictureSize(pic.body) } };
    } catch {
      // Too big, gone, private, or slow: the next candidate, else no picture.
    }
  }
  return out;
}

/** The default unfurler, as the keeper uses it. */
export const unfurlLink: Unfurl = (url, want) => unfurl(url, { image: want.image });
