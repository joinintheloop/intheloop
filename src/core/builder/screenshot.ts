import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, sep } from 'node:path';
import type { Browser } from 'playwright';
import { canonicalize, checkPath } from '../guards/paths.js';
import { rendered, renderWork } from '../work/render.js';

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

export interface Shot {
  viewport: ViewportName;
  path: string;
  base64: string;
}

let browser: Promise<Browser> | undefined;
async function getBrowser(): Promise<Browser> {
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
}

export function serveSite(
  siteDir: string,
  opts: SiteServerOptions = {},
): Promise<{ origin: string; server: Server }> {
  const root = canonicalize(siteDir);
  const server = createServer((req, res) => {
    try {
      const rel = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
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
      // Documents, slide decks and spreadsheets are rendered to pages here, so the stage, pins
      // and before/after screenshots treat them like any other page.
      const asPage = rendered(target);
      const type = asPage
        ? TYPES['.html']!
        : (TYPES[extname(target)] ?? 'application/octet-stream');
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      if (asPage || (opts.extras && extname(target) === '.html')) {
        const html = asPage
          ? renderWork(target, readFileSync(target, 'utf8'))
          : readFileSync(target, 'utf8');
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

export async function screenshotSite(opts: {
  projectDir: string;
  page?: string;
  selector?: string;
  viewports?: ViewportName[];
  outDir: string;
  label: string;
}): Promise<Shot[]> {
  const page = opts.page ?? 'index.html';
  // A deck's slide (`#3`) is part of the URL, not the file.
  const verdict = checkPath(opts.projectDir, join('site', page.split('#')[0]!), 'read');
  if (!verdict.ok) throw new Error(verdict.reason);
  mkdirSync(opts.outDir, { recursive: true });

  if (provider) {
    const { origin, server } = await serveSite(join(opts.projectDir, 'site'));
    const shots: Shot[] = [];
    try {
      for (const viewport of opts.viewports ?? ['mobile', 'desktop']) {
        const buffer = await provider({
          url: `${origin}/${page.split(sep).join('/')}`,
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
  const { origin, server } = await serveSite(join(opts.projectDir, 'site'));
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
      await p.goto(`${origin}/${page.split(sep).join('/')}`, { waitUntil: 'load' });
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
              width: VIEWPORTS[viewport].width,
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
