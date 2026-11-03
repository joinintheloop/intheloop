import { z } from 'zod';

/**
 * What a link on a moodboard is (ADR-056, filters): an article, the news, a video, a product, a
 * place, or just a page. It's what lets the board's filters tell "News" from "Articles" when both
 * are links.
 *
 * Decided cheaply and the same way every time from the address alone (the app doesn't fetch the
 * pages it pins, so there's no og:type or schema.org to read): the host (YouTube is video, Maps
 * is a place, Etsy is a product, the BBC is news), then the path (`/news/`, `/products/`,
 * `/blog/`, a date). When the address doesn't say, `classifyLink` answers `undefined`: the filer
 * lets Claude say as part of the sort it already makes (no extra call), and anything still
 * unsure is a `page`.
 */

export const LinkKind = z.enum(['article', 'news', 'video', 'product', 'place', 'page']);
export type LinkKind = z.infer<typeof LinkKind>;

type Sure = Exclude<LinkKind, 'page'>;

/** Hosts, by the end of their name (`youtube.com` also matches `m.youtube.com`). */
const HOSTS: [Sure, string[]][] = [
  [
    'video',
    [
      'youtube.com',
      'youtu.be',
      'vimeo.com',
      'tiktok.com',
      'loom.com',
      'twitch.tv',
      'dailymotion.com',
      'wistia.com',
      'ted.com',
    ],
  ],
  [
    'place',
    [
      'maps.apple.com',
      'maps.google.com',
      'maps.app.goo.gl',
      'yelp.com',
      'tripadvisor.com',
      'opentable.com',
      'resy.com',
      'foursquare.com',
    ],
  ],
  ['product', ['etsy.com', 'ebay.com', 'amzn.to', 'a.co']],
  [
    'news',
    [
      'nytimes.com',
      'washingtonpost.com',
      'wsj.com',
      'theguardian.com',
      'reuters.com',
      'apnews.com',
      'bbc.com',
      'bbc.co.uk',
      'cnn.com',
      'npr.org',
      'bloomberg.com',
      'ft.com',
      'economist.com',
      'axios.com',
      'politico.com',
      'usatoday.com',
      'latimes.com',
      'cnbc.com',
      'nbcnews.com',
      'abcnews.go.com',
      'cbsnews.com',
      'foxnews.com',
      'theverge.com',
      'techcrunch.com',
      'arstechnica.com',
      'wired.com',
      'businessinsider.com',
      'news.ycombinator.com',
      'jsonline.com',
    ],
  ],
  ['article', ['medium.com', 'substack.com', 'dev.to', 'wikipedia.org', 'hbr.org', 'mirror.xyz']],
];

/** Paths, tried in order once the host hasn't decided. */
const PATHS: [Sure, RegExp][] = [
  ['video', /\/(watch|videos?|reels?|shorts|embed)(\/|$)/i],
  ['place', /^\/maps(\/|$)|\/(place|places|biz|restaurant|restaurants|hotel|hotels|rooms)\//i],
  ['product', /\/(products?|dp|gp\/product|listing|itm|ip|shop\/p)\//i],
  ['news', /\/(news|press|press-releases?)(\/|$)/i],
  [
    'article',
    /\/(blog|posts?|articles?|stories|story|essays?|journal|p)\/[^/]+|\/(19|20)\d{2}\/\d{1,2}\//i,
  ],
];

function hostIs(host: string, name: string): boolean {
  return host === name || host.endsWith(`.${name}`);
}

/**
 * What a link is, from its address, or `undefined` when the address doesn't say. Never throws: a
 * malformed address is `undefined` too.
 */
export function classifyLink(url: string | undefined): Sure | undefined {
  if (!url) return undefined;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const path = u.pathname;
  // Google and Amazon live on many country domains; only some of their paths are a kind.
  if (
    /^(maps\.)?google\.[a-z.]+$/.test(host) &&
    (host.startsWith('maps.') || /^\/maps(\/|$)/.test(path))
  )
    return 'place';
  if (/^goo\.gl$/.test(host) && /^\/maps\//.test(path)) return 'place';
  if (/(^|\.)amazon\.[a-z.]+$/.test(host))
    return /\/(dp|gp\/product)\//.test(path) ? 'product' : undefined;
  if (hostIs(host, 'airbnb.com') && /^\/rooms\//.test(path)) return 'place';
  if (hostIs(host, 'booking.com') && /^\/hotel\//.test(path)) return 'place';
  if (hostIs(host, 'instagram.com') && /^\/(reels?|tv)\//.test(path)) return 'video';
  if (hostIs(host, 'bbc.co.uk') || hostIs(host, 'bbc.com'))
    return /^\/(news|sport)(\/|$)/.test(path) ? 'news' : undefined;
  for (const [kind, hosts] of HOSTS) if (hosts.some((h) => hostIs(host, h))) return kind;
  if (/^news\./.test(host)) return 'news';
  if (/^(blog|blogs)\./.test(host)) return 'article';
  if (/^(shop|store)\./.test(host) && /\/(products?|p)\//.test(path)) return 'product';
  for (const [kind, re] of PATHS) if (re.test(path)) return kind;
  return undefined;
}

/** A pin's link kind, for a link that has none yet: its address's, or `page`. */
export function linkKindFor(url: string | undefined, said?: unknown): LinkKind {
  const sure = classifyLink(url);
  if (sure) return sure;
  const p = LinkKind.safeParse(said);
  return p.success ? p.data : 'page';
}
