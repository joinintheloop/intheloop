import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, sep } from 'node:path';
import type { Browser } from 'playwright';
import { canonicalize, checkPath } from '../guards/paths.js';
import { previewPolicy } from '../starting/preview-policy.js';
import { coverPage } from '../work/cover.js';
import { isPlaceholder } from '../work/placeholder.js';
import { kindOf, rendered, renderWork } from '../work/render.js';

/**
 * Screenshots run in the app process (headless Chromium via Playwright), not in the builder's
 * shell, which it doesn't have. That keeps Playwright out of every project and makes every
 * screenshot a traced tool call.
 */

export const VIEWPORTS = {
  mobile: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 },
} as const;
export type ViewportName = keyof typeof VIEWPORTS;
const MAX_SHOT_HEIGHT = 6000;
const MAX_SHEET_WIDTH = 3000;
/** A sheet scrolls in a box the height of the window; this opens the box to its full size. */
const WHOLE_SHEET = '.wrap{max-height:none;overflow:visible}';

export interface Shot {
  viewport: ViewportName;
  path: string;
  base64: string;
}

let browser: Promise<Browser> | undefined;
/** The one headless Chromium, shared with the phone's stage pictures (src/phone/stage-render.ts). */
export async function getBrowser(): Promise<Browser> {
  if (!browser) {
    browser = import('playwright').then(({ chromium }) => chromium.launch({ headless: true }));
  }
  return browser;
}

export async function closeBrowser(): Promise<void> {
  if (browser) await (await browser).close();
  browser = undefined;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
};

/**
 * Serves only `site/` on loopback. Pages are builder-written HTML, so loading them from file://
 * would let an iframe or <img> render any local file into the screenshot (Codex review). Here every
 * path is canonicalized (which resolves symlinks) and must stay inside site/, and dotfiles are
 * refused.
 */
export interface SiteServerOptions {
  /**
   * Extra routes under /__inloop/ and a script injected into HTML pages. Only the app's live
   * preview uses this; screenshots get the plain site.
   */
  extras?: {
    handle: (path: string, req: IncomingMessage, res: ServerResponse) => boolean;
    inject: string;
  };
  /**
   * The loop whose look rendered work takes (ADR-063), when the site isn't in it: a revision
   * exported to a temp folder for a before/after.
   */
  themeFrom?: string;
}

/**
 * Only names that mean this Mac. A page elsewhere can point its own name at 127.0.0.1 (DNS
 * rebinding) and then read the preview as same-origin; it still sends its own name as Host.
 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function localHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, '').toLowerCase();
  return LOCAL_HOSTS.has(name);
}

export function serveSite(
  siteDir: string,
  opts: SiteServerOptions = {},
): Promise<{ origin: string; server: Server }> {
  const root = canonicalize(siteDir);
  // A loop copied from an unreviewed link runs a stranger's page: it may not reach the network.
  const csp = previewPolicy(join(root, '..'), opts.themeFrom);
  const server = createServer((req, res) => {
    if (!localHost(req.headers.host)) {
      res.writeHead(421).end();
      return;
    }
    if (csp) res.setHeader('content-security-policy', csp);
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      const rel = decodeURIComponent(url.pathname);
      if (opts.extras && rel.startsWith('/__inloop/') && opts.extras.handle(rel, req, res)) return;
      const target = canonicalize(join(root, rel.endsWith('/') ? `${rel}index.html` : rel));
      const inside = target.startsWith(root + sep);
      const dotfile = target
        .slice(root.length)
        .split(sep)
        .some((p) => p.startsWith('.'));
      if (!inside || dotfile || !existsSync(target) || !statSync(target).isFile()) {
        res.writeHead(404).end();
        return;
      }
      // An image on its own page, so it can be screenshotted like one: a bare SVG document
      // never finishes a full-page screenshot (ADR-058).
      if (url.searchParams.has('frame') && kindOf(target) === 'image') {
        res.writeHead(200, { 'content-type': TYPES['.html']!, 'cache-control': 'no-store' });
        res.end(framePage(rel));
        return;
      }
      // Documents, slide decks and spreadsheets are rendered to pages here, so the stage, pins
      // and before/after screenshots treat them like any other page.
      const asPage = rendered(target);
      const type = asPage
        ? TYPES['.html']!
        : (TYPES[extname(target)] ?? 'application/octet-stream');
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      if (asPage || extname(target) === '.html') {
        const text = readFileSync(target, 'utf8');
        // The template's placeholder is never shown as it is: the loop's cover stands in for
        // it, on the stage, the phone's stage picture and in a browser alike (cover.ts).
        const html = asPage
          ? renderWork(target, text, { ...(opts.themeFrom && { projectDir: opts.themeFrom }) })
          : isPlaceholder(text)
            ? coverPage(opts.themeFrom ?? join(root, '..'))
            : text;
        if (!opts.extras) {
          res.end(html);
          return;
        }
        res.end(
          html.includes('</body>')
            ? html.replace('</body>', `${opts.extras.inject}</body>`)
            : html + opts.extras.inject,
        );
      } else {
        res.end(readFileSync(target));
      }
    } catch {
      res.writeHead(400).end();
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ origin: `http://127.0.0.1:${port}`, server });
    });
  });
}

/** An image alone on a plain page, at its own size up to the window. */
function framePage(rel: string): string {
  const src = rel
    .split('/')
    .map((p) => encodeURIComponent(p))
    .join('/');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;height:100%;background:#fff}body{display:grid;place-items:center}img{max-width:92vw;max-height:92vh}</style></head><body><img src="${src}" alt=""></body></html>`;
}

/** The URL path a page is screenshotted at: an image gets its own frame page. */
export function shotPath(page: string): string {
  const path = page.split(sep).join('/');
  return kindOf(path.split('#')[0]!) === 'image' ? `${path}?frame` : path;
}

/**
 * Something other than Playwright that can screenshot a URL: the Mac app's offscreen WebKit,
 * so the packaged app doesn't need a separate Chromium download. It must load only `url`'s own
 * loopback origin, like the Playwright route below.
 */
export type ScreenshotProvider = (req: {
  url: string;
  width: number;
  height: number;
  fullPage: boolean;
  maxHeight: number;
  selector?: string;
}) => Promise<Buffer>;

let provider: ScreenshotProvider | undefined;
export function setScreenshotProvider(p: ScreenshotProvider | undefined): void {
  provider = p;
}
export function screenshotProvider(): ScreenshotProvider | undefined {
  return provider;
}

export async function screenshotSite(opts: {
  projectDir: string;
  page?: string;
  selector?: string;
  viewports?: ViewportName[];
  outDir: string;
  label: string;
  /** The loop whose look the work takes, when `projectDir` is an exported copy (ADR-063). */
  themeFrom?: string;
  /**
   * Shoot a sheet with every row and column showing, not the part its box shows before
   * scrolling. For the eval judge, which can't scroll (#305); Playwright only.
   */
  whole?: boolean;
}): Promise<Shot[]> {
  const page = opts.page ?? 'index.html';
  // A deck's slide (`#3`) is part of the URL, not the file.
  const verdict = checkPath(opts.projectDir, join('site', page.split('#')[0]!), 'read');
  if (!verdict.ok) throw new Error(verdict.reason);
  mkdirSync(opts.outDir, { recursive: true });

  if (provider) {
    const { origin, server } = await serveSite(join(opts.projectDir, 'site'), {
      ...(opts.themeFrom && { themeFrom: opts.themeFrom }),
    });
    const shots: Shot[] = [];
    try {
      for (const viewport of opts.viewports ?? ['mobile', 'desktop']) {
        const buffer = await provider({
          url: `${origin}/${shotPath(page)}`,
          ...VIEWPORTS[viewport],
          fullPage: !opts.selector,
          maxHeight: MAX_SHOT_HEIGHT,
          ...(opts.selector && { selector: opts.selector }),
        });
        const path = join(opts.outDir, `${opts.label}-${viewport}.png`);
        writeFileSync(path, buffer);
        shots.push({ viewport, path, base64: buffer.toString('base64') });
      }
    } finally {
      server.close();
    }
    return shots;
  }

  const b = await getBrowser();
  const { origin, server } = await serveSite(join(opts.projectDir, 'site'), {
    ...(opts.themeFrom && { themeFrom: opts.themeFrom }),
  });
  const shots: Shot[] = [];
  try {
    for (const viewport of opts.viewports ?? ['mobile', 'desktop']) {
      const context = await b.newContext({ viewport: VIEWPORTS[viewport] });
      // Only our loopback site server. Everything else (remote URLs, file://, data from other
      // origins) is blocked: it's either a forbidden dependency or a way to read local files.
      await context.route('**/*', (route) =>
        route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort(),
      );
      const p = await context.newPage();
      await p.goto(`${origin}/${shotPath(page)}`, { waitUntil: 'load' });
      let width: number = VIEWPORTS[viewport].width;
      if (opts.whole && kindOf(page) === 'sheet') {
        await p.addStyleTag({ content: WHOLE_SHEET });
        const needs = (await p.evaluate('document.documentElement.scrollWidth')) as number;
        width = Math.max(width, needs);
        await p.setViewportSize({ width, height: VIEWPORTS[viewport].height });
        const tall = (await p.evaluate('document.documentElement.scrollHeight')) as number;
        // Never a part of the sheet passed off as all of it (Codex review).
        if (width > MAX_SHEET_WIDTH || tall > MAX_SHOT_HEIGHT)
          throw new Error(`${page} is too big to show whole (${width} by ${tall} pixels)`);
      }
      const path = join(opts.outDir, `${opts.label}-${viewport}.png`);
      const target = opts.selector ? p.locator(opts.selector).first() : undefined;
      const buffer = target
        ? await target.screenshot({ path, timeout: 5000 })
        : await p.screenshot({
            path,
            // Full page, but capped: an endless page shouldn't produce an ungradeable image.
            fullPage: true,
            clip: {
              x: 0,
              y: 0,
              width,
              height: Math.min(
                (await p.evaluate('document.documentElement.scrollHeight')) as number,
                MAX_SHOT_HEIGHT,
              ),
            },
          });
      shots.push({ viewport, path, base64: buffer.toString('base64') });
      await context.close();
    }
  } finally {
    server.close();
  }
  return shots;
}
