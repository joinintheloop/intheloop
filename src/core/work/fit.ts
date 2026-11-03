import { existsSync, readdirSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join, relative, sep } from 'node:path';
import { getBrowser, screenshotProvider, serveSite } from '../builder/screenshot.js';
import { SELECTOR_FOR } from '../preview/selector.js';
import { kindOf } from './render.js';

/**
 * "Does it fit on a phone?" (ADR-061): renders a piece of work at 390×844 in the same headless
 * browser the screenshots use (or the Mac app's offscreen WebKit) and measures it. No model, no
 * pictures to judge: plain-language issues with a selector, for the builder to fix before the
 * meeting and for `scripts/work-shots.ts`.
 *
 * Problems: the page scrolls sideways, something is cut off at the edge, text is smaller than
 * 14 px, a slide doesn't fit its card, an image is wider than the screen, a page has no viewport
 * meta. Warnings: things to tap smaller than 40 px.
 */

export const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
export const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

export type FitKind =
  | 'page-wide'
  | 'cut-off'
  | 'small-text'
  | 'slide-tall'
  | 'image-wide'
  | 'tap-target'
  | 'no-viewport'
  | 'not-checked';

export interface FitIssue {
  kind: FitKind;
  severity: 'problem' | 'warning';
  message: string;
  selector?: string;
}

export interface FitReport {
  page: string;
  viewport: { width: number; height: number };
  issues: FitIssue[];
}

/** Text smaller than this (CSS px, after any scaling) is too small to read on a phone. */
export const MIN_TEXT = 14;
/** A short label in capitals can be this small. */
export const MIN_CAPS = 12;
/** Things to tap smaller than this in either direction are fiddly. */
export const MIN_TAP = 40;
const MAX_PER_KIND = 3;

/**
 * Page-side: measures the page as it is laid out now and returns its issues. An expression, so it
 * runs from `page.evaluate` and inside a posted script alike. `html` says whether the page is
 * builder-written HTML (the viewport meta is only checked there; rendered work always has it);
 * `phone`, whether to hold it to a phone's text and tap sizes (a desktop check is about overflow).
 */
export function fitScript(opts: { html: boolean; phone: boolean }): string {
  return `(() => {
  ${SELECTOR_FOR}
  const W = innerWidth, H = innerHeight, MIN_TEXT = ${MIN_TEXT}, MIN_CAPS = ${MIN_CAPS}, MIN_TAP = ${MIN_TAP}, MAX = ${MAX_PER_KIND};
  const issues = [];
  const add = (kind, severity, el, message) => issues.push(el ? { kind, severity, message, selector: selectorFor(el) } : { kind, severity, message });
  const skip = (el) => Boolean(el.closest('[data-inloop-overlay],.notes,script,style,noscript,template,[aria-hidden="true"],[inert]'));
  const shown = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const what = (el) => {
    const t = (el.innerText || el.alt || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ');
    const tag = el.tagName.toLowerCase();
    return t ? '"' + (t.length > 40 ? t.slice(0, 39) + '…' : t) + '"' : tag === 'img' ? 'an image' : 'a <' + tag + '>';
  };
  /** Inside something that scrolls or clips sideways on its own (a table's scroll box, a carousel). */
  const boxedX = (el) => {
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement)
      if (getComputedStyle(p).overflowX !== 'visible') return true;
    return false;
  };
  const all = [...document.body.querySelectorAll('*')].slice(0, 6000).filter((el) => !skip(el));

  // Sideways scrolling, and things cut off at the edge (straddling it: something wholly off
  // screen is usually a closed menu on purpose).
  // Whether it really scrolls sideways (overflow-x:hidden on the body stops that, though the
  // content is still cut off, which the next check finds).
  const hidesX = [document.documentElement, document.body].some((e) => /hidden|clip/.test(getComputedStyle(e).overflowX));
  const wide = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  if (wide > W + 1 && !hidesX)
    add('page-wide', 'problem', null, 'The page is ' + wide + 'px wide on a ' + W + 'px phone, so it scrolls sideways. Let it shrink: max-width:100% on what is wider, wrap rows, or put wide tables in a scroll box.');
  const media = 'IMG,SVG,VIDEO,CANVAS,PICTURE,IFRAME,svg';
  const cut = [], images = [];
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    const isMedia = media.split(',').includes(el.tagName);
    const straddles = (r.left < W - 1 && r.right > W + 1) || (r.right > 1 && r.left < -1);
    if (!isMedia && !straddles) continue;
    if (isMedia && r.width <= W + 1 && !straddles) continue;
    if (boxedX(el) || !shown(el)) continue;
    const list = isMedia ? images : cut;
    if ([...cut, ...images].some((o) => o.contains(el))) continue;
    list.push(el);
  }
  cut.slice(0, MAX).forEach((el) => {
    const r = el.getBoundingClientRect();
    add('cut-off', 'problem', el, what(el) + ' runs past the edge of a ' + W + 'px phone (from ' + Math.round(r.left) + 'px to ' + Math.round(r.right) + 'px).');
  });
  images.slice(0, MAX).forEach((el) => {
    const r = el.getBoundingClientRect();
    add('image-wide', 'problem', el, (el.tagName === 'IMG' ? 'An image' : what(el)) + ' is ' + Math.round(r.width) + 'px wide on a ' + W + 'px phone. Give it max-width:100% and height:auto.');
  });

  if (${opts.phone}) {
  // Small text: every visible run of text, by its own size times any scaling above it.
  const small = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(), seen = 0; node && seen < 4000; node = walker.nextNode(), seen++) {
    if (!node.nodeValue.trim()) continue;
    const el = node.parentElement;
    if (!el || small.has(el) || skip(el) || !shown(el)) continue;
    const scale = el.offsetWidth > 0 ? el.getBoundingClientRect().width / el.offsetWidth : 1;
    const px = parseFloat(getComputedStyle(el).fontSize) * (Number.isFinite(scale) && scale > 0 ? scale : 1);
    // A short label in capitals (an eyebrow, a tag) reads larger than its size: 12px is enough.
    const t = node.nodeValue.trim();
    const caps = t.length <= 24 && (getComputedStyle(el).textTransform === 'uppercase' || (t === t.toUpperCase() && /[A-Z]/.test(t)));
    if (px < (caps ? MIN_CAPS : MIN_TEXT) - 0.5) small.set(el, px);
  }
  const smallList = [...small].filter(([el]) => ![...small.keys()].some((o) => o !== el && o.contains(el)));
  smallList.slice(0, MAX).forEach(([el, px]) =>
    add('small-text', 'problem', el, what(el) + ' is ' + Math.round(px * 10) / 10 + 'px text; on a phone, text needs at least ' + MIN_TEXT + 'px.'));
  if (smallList.length > MAX)
    add('small-text', 'problem', null, 'And ' + (smallList.length - MAX) + ' more pieces of text are under ' + MIN_TEXT + 'px.');
  }

  // Slides: on a phone each is a card a screen tall; wide, the 1280×720 frame clips.
  const slides = [...document.querySelectorAll('section.slide')];
  const stacked = slides.length > 0 && getComputedStyle(slides[0]).position !== 'absolute';
  slides.forEach((s, i) => {
    const n = s.dataset.n || String(i + 1);
    if (stacked) {
      const h = Math.round(s.getBoundingClientRect().height);
      if (h > H + 2) add('slide-tall', 'problem', s, 'Slide ' + n + ' is taller than a phone screen (' + h + 'px of ' + H + 'px), so it scrolls inside its card. Cut words, or split it into two slides.');
      return;
    }
    const f = s.querySelector('.frame');
    if (!f) return;
    const was = s.classList.contains('on');
    s.classList.add('on');
    const over = f.scrollHeight > f.clientHeight + 2 || f.scrollWidth > f.clientWidth + 2;
    if (!was) s.classList.remove('on');
    if (over) add('slide-tall', 'problem', s, 'Slide ' + n + '’s content overflows its 16:9 frame and is cut off. Cut words, or split it into two slides.');
  });

  // Things to tap. A link inside a sentence is exempt, as it is everywhere.
  const taps = [];
  if (${opts.phone})
  for (const el of all) {
    if (!el.matches('a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[onclick]')) continue;
    if (!shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width >= MIN_TAP && r.height >= MIN_TAP) continue;
    if (getComputedStyle(el).display === 'inline' && el.parentElement && el.parentElement.innerText.trim().length > el.innerText.trim().length + 2) continue;
    taps.push([el, r]);
  }
  taps.slice(0, MAX).forEach(([el, r]) =>
    add('tap-target', 'warning', el, what(el) + ' is ' + Math.round(r.width) + '×' + Math.round(r.height) + 'px to tap; ' + MIN_TAP + 'px or more is easier on a phone.'));
  if (taps.length > MAX) add('tap-target', 'warning', null, 'And ' + (taps.length - MAX) + ' more small things to tap.');

  if (${opts.html && opts.phone}) {
    const m = document.querySelector('meta[name="viewport" i]');
    if (!m || !/width\\s*=\\s*device-width/i.test(m.getAttribute('content') || ''))
      add('no-viewport', 'problem', null, 'The page has no <meta name="viewport" content="width=device-width, initial-scale=1"> in its <head>, so a phone shows it shrunk like a desktop page.');
  }
  return issues;
})()`;
}

/** Pieces of work the check can measure: pages, decks, documents and sheets. */
export const fits = (path: string) =>
  ['page', 'slides', 'doc', 'sheet'].includes(kindOf(path.split('#')[0]!) ?? '');

/**
 * Checks pages under `siteDir` at a viewport (the phone by default), one page load each. Pages
 * are paths as the stage names them (`index.html`, `pitch.slides.md`). A page that can't be
 * loaded comes back with one `not-checked` warning rather than failing the rest.
 */
export async function checkFit(opts: {
  siteDir: string;
  pages: string[];
  viewport?: { width: number; height: number };
  timeoutMs?: number;
}): Promise<FitReport[]> {
  const viewport = opts.viewport ?? PHONE_VIEWPORT;
  const pages = opts.pages.filter((p) => fits(p) && !p.split('/').includes('..'));
  if (!pages.length) return [];
  return screenshotProvider()
    ? withProvider(opts.siteDir, pages, viewport, opts.timeoutMs ?? 8000)
    : withChromium(opts.siteDir, pages, viewport, opts.timeoutMs ?? 8000);
}

const isPhone = (v: { width: number }) => v.width < 700;

const notChecked = (page: string, viewport: FitReport['viewport'], why: string): FitReport => ({
  page,
  viewport,
  issues: [{ kind: 'not-checked', severity: 'warning', message: `Couldn't check it: ${why}` }],
});

async function withChromium(
  siteDir: string,
  pages: string[],
  viewport: FitReport['viewport'],
  timeout: number,
): Promise<FitReport[]> {
  const b = await getBrowser();
  const { origin, server } = await serveSite(siteDir);
  const context = await b.newContext({ viewport });
  const out: FitReport[] = [];
  try {
    // Only the loopback site server, like the builder's screenshots.
    await context.route('**/*', (route) =>
      route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort(),
    );
    for (const page of pages) {
      const p = await context.newPage();
      try {
        await p.goto(`${origin}/${page}`, { waitUntil: 'load', timeout });
        await p.evaluate('document.fonts && document.fonts.ready');
        const issues = (await p.evaluate(
          fitScript({ html: kindOf(page) === 'page', phone: isPhone(viewport) }),
        )) as FitIssue[];
        out.push({ page, viewport, issues });
      } catch (err) {
        out.push(notChecked(page, viewport, (err as Error).message.split('\n')[0]!));
      } finally {
        await p.close();
      }
    }
  } finally {
    await context.close();
    server.close();
  }
  return out;
}

/**
 * The Mac app's WebKit can't run our script from outside, so the page runs it on load and posts
 * the issues back to the loopback server it came from (like the phone's stage pictures). Not
 * full-page: growing the view to the page's height would measure a different layout.
 */
async function withProvider(
  siteDir: string,
  pages: string[],
  viewport: FitReport['viewport'],
  timeout: number,
): Promise<FitReport[]> {
  const shoot = screenshotProvider()!;
  let waiting: ((issues: FitIssue[] | null) => void) | undefined;
  let html = false;
  const { origin, server } = await serveSite(siteDir, {
    extras: {
      inject: '<script src="/__inloop/fit.js"></script>',
      handle: (path, r, res) => {
        if (path === '/__inloop/fit.js') {
          res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
          res.end(
            `addEventListener('load', () => setTimeout(() => { let v; try { v = ${fitScript({ html, phone: isPhone(viewport) })}; } catch (e) { v = null; } fetch('/__inloop/fit', { method: 'POST', body: JSON.stringify(v) }); }, 50));`,
          );
          return true;
        }
        if (path !== '/__inloop/fit' || r.method !== 'POST') return false;
        void readBody(r).then((v) => {
          waiting?.(Array.isArray(v) ? (v as FitIssue[]) : null);
          res.writeHead(204).end();
        });
        return true;
      },
    },
  });
  const out: FitReport[] = [];
  try {
    for (const page of pages) {
      html = kindOf(page) === 'page';
      const posted = new Promise<FitIssue[] | null>((r) => {
        waiting = r;
      });
      try {
        const shot = shoot({
          url: `${origin}/${page}`,
          ...viewport,
          fullPage: false,
          maxHeight: 6000,
        });
        const issues = await Promise.race([
          posted,
          shot.then(() => new Promise<null>((r) => setTimeout(() => r(null), timeout))),
        ]);
        // A page whose own <script> replaced the document or never loaded doesn't post.
        out.push(
          issues ? { page, viewport, issues } : notChecked(page, viewport, 'the page did not load'),
        );
        await shot.catch(() => undefined);
      } catch (err) {
        out.push(notChecked(page, viewport, (err as Error).message.split('\n')[0]!));
      }
    }
  } finally {
    server.close();
  }
  return out;
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= 500_000) chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(size <= 500_000 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

/**
 * What a commit changed that the check should look at: the pieces of work it touched under
 * `site/`, and when a stylesheet or script changed, every HTML page (any of them might use it).
 * Paths come back relative to `site/`, at most `max` of them, only ones that still exist.
 */
export function pagesToCheck(siteDir: string, changed: string[], max = 8): string[] {
  const inSite = changed.filter((f) => f.startsWith('site/')).map((f) => f.slice('site/'.length));
  const pages = inSite.filter((f) => fits(f) && existsSync(join(siteDir, f)));
  // A stylesheet or script, even a deleted one, can change any page.
  if (inSite.some((f) => /\.(css|js)$/i.test(f))) pages.push(...htmlPages(siteDir));
  return [...new Set(pages)].slice(0, max);
}

function htmlPages(siteDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || out.length > 50) return;
    let names: string[];
    try {
      names = readdirSync(dir, { withFileTypes: true }).map(
        (d) => d.name + (d.isDirectory() ? '/' : ''),
      );
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (name.startsWith('.') || name === 'node_modules/') continue;
      if (name.endsWith('/')) walk(join(dir, name), depth + 1);
      else if (kindOf(name) === 'page')
        out.push(relative(siteDir, join(dir, name)).split(sep).join('/'));
    }
  };
  walk(siteDir, 0);
  // The home page first: it's the one most likely to be shown.
  return out.sort((a, b) => Number(b === 'index.html') - Number(a === 'index.html'));
}

/** Problems first, then warnings; counts of each. */
export function fitCounts(reports: FitReport[]): { problems: number; warnings: number } {
  let problems = 0;
  let warnings = 0;
  for (const r of reports)
    for (const i of r.issues) i.severity === 'problem' ? problems++ : warnings++;
  return { problems, warnings };
}

/** The check's findings in plain language, for the builder (commit_task's result) and people. */
export function fitSummary(reports: FitReport[]): string {
  if (!reports.length) return '';
  const { problems, warnings } = fitCounts(reports);
  const size = `${reports[0]!.viewport.width}×${reports[0]!.viewport.height}`;
  const names = reports.map((r) => r.page).join(', ');
  if (!problems && !warnings) return `Phone check (${size}): ${names} fit a phone.`;
  const lines = [
    `Phone check (${size}) on ${names}: ${problems} problem${problems === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}.`,
  ];
  for (const r of reports) {
    const sorted = [...r.issues].sort(
      (a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning'),
    );
    for (const i of sorted)
      lines.push(
        `- ${r.page}${i.severity === 'warning' ? ' (warning)' : ''}: ${i.message}${i.selector ? ` [${i.selector}]` : ''}`,
      );
  }
  return lines.join('\n');
}
