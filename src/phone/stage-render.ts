import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { getBrowser, screenshotProvider, serveSite } from '../core/builder/screenshot.js';
import { SELECTOR_FOR } from '../core/preview/selector.js';
import { exportPath, resolveRev } from '../core/project/git.js';
import { openProject } from '../core/project/scaffold.js';
import { themeKey } from '../core/work/theme.js';
import {
  type Box,
  MAX_STAGE_BYTES,
  type PartName,
  type StageElement,
  type StageEvent,
  type StagePart,
  type StageRender,
  type StageRenderer,
} from './stage.js';

/**
 * Renders a page of the site at phone width for the phone's stage (src/phone/stage.ts), with the
 * box of the element Claude points at and a map of what a tap could land on. Two ways, like the
 * builder's screenshots: headless Chromium (dev, the CLI), or the Mac app's own offscreen WebKit
 * (`setScreenshotProvider`), which can't run our JavaScript, so the page measures itself and
 * posts the numbers back to the loopback server it was served from.
 */

export const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
/** About one and a half screens: the phone scrolls within it and pinches to zoom. */
const WINDOW = 1260;
const MIN_WINDOW = 420;
const MAX_PAGE = 6000;
const QUALITIES = [72, 60, 48, 36];
const PAGE = /^[A-Za-z0-9._/-]{1,120}(#\d{1,3})?$/;

/** What a tap can point at: the things people mean when they say "this". */
const POINTABLE =
  'a,button,img,h1,h2,h3,h4,h5,h6,p,li,label,input,select,textarea,[role=button],figure,blockquote,td,th';

interface Measure {
  height: number;
  target: Box | null;
  elements: StageElement[];
  /** A deck's current slide, when the deck lays out as phone cards (ADR-061). */
  card?: Box | null;
}

/** JSON that is safe inside a <script> as well as in evaluate(). */
const js = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

/** Page-side: the page's height, the target's box and the pointable elements, in page px. */
function measureScript(selector: string | undefined): string {
  return `(() => {
  ${SELECTOR_FOR}
  const label = el => (el.innerText || el.alt || el.getAttribute('aria-label') || '').trim().slice(0, 120);
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
  let target = null;
  try { const t = ${js(selector ?? '')} && document.querySelector(${js(selector ?? '')}); if (t) target = box(t); } catch (e) {}
  const elements = [];
  for (const el of document.querySelectorAll(${js(POINTABLE)})) {
    if (elements.length >= 3000) break;
    const b = box(el);
    if (b.w < 4 || b.h < 4) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') continue;
    elements.push({ ...b, selector: selectorFor(el), text: label(el) });
  }
  // A deck at phone width is a column of cards, one per slide: the picture is the slide's card.
  const on = document.querySelector('section.slide.on');
  const card = on && getComputedStyle(on).position !== 'absolute' ? box(on) : null;
  return { height: document.documentElement.scrollHeight, target, elements, card };
})()`;
}

/**
 * Where the picture's window sits: a deck's slide card exactly (one card per picture), else the
 * target a third of the way down, else the top.
 */
export function windowFor(
  pageHeight: number,
  target: Box | null,
  mode: 'target' | 'top',
  height = WINDOW,
  card?: Box | null,
): { top: number; height: number } {
  if (card && card.h > 0 && card.y < pageHeight) {
    const top = Math.max(0, card.y);
    return { top, height: Math.max(1, Math.min(card.h, height, pageHeight - top)) };
  }
  const h = Math.max(1, Math.min(height, pageHeight));
  if (mode === 'top' || !target) return { top: 0, height: h };
  const top = Math.round(target.y + target.h / 2 - h / 3);
  return { top: Math.max(0, Math.min(top, pageHeight - h)), height: h };
}

/** The page's measurements, moved into the window's coordinates and cut to what's in it. */
export function inWindow(m: Measure, top: number, height: number) {
  const visible = (b: Box) => b.y + b.h > top && b.y < top + height;
  const shift = (b: Box): Box => ({ x: b.x, y: b.y - top, w: b.w, h: b.h });
  return {
    target: m.target && visible(m.target) ? shift(m.target) : undefined,
    elements: m.elements
      .filter(visible)
      .slice(0, 400)
      .map((e) => ({ ...e, ...shift(e) })),
  };
}

export interface PageRequest {
  siteDir: string;
  page: string;
  selector?: string;
  name: PartName;
  mode: 'target' | 'top';
  /** The loop whose look rendered work takes, when `siteDir` is an exported copy (ADR-063). */
  themeFrom?: string;
}

/** Makes a JPEG from the provider's full-page PNG. sips is part of macOS; tests swap it. */
export type Cropper = (
  png: Buffer,
  crop: {
    top: number;
    height: number;
    width: number;
    quality: number;
    /** Resample the crop to this many pixels wide (the work viewer's smaller parts). */
    outWidth?: number;
  },
) => Promise<Buffer>;

/**
 * A deck's slide alone (`?card`, ADR-061): at phone width it's one card, so a later slide isn't
 * past the full-page height limit of a column of cards.
 */
export const pageUrl = (page: string) => {
  const [file, hash] = page.split('#') as [string, string | undefined];
  return file.toLowerCase().endsWith('.slides.md') ? `${file}?card${hash ? `#${hash}` : ''}` : page;
};

/** One page as a stage picture, by whichever renderer this Mac has. */
export async function renderPage(req: PageRequest, crop: Cropper = sipsCrop): Promise<StagePart> {
  if (!PAGE.test(req.page) || req.page.split('/').includes('..'))
    throw new Error(`not a page: ${req.page}`);
  return screenshotProvider() ? renderWithProvider(req, crop) : renderWithChromium(req);
}

async function renderWithChromium(req: PageRequest): Promise<StagePart> {
  const b = await getBrowser();
  const { origin, server } = await serveSite(req.siteDir, {
    ...(req.themeFrom && { themeFrom: req.themeFrom }),
  });
  const context = await b.newContext({
    viewport: { width: PHONE_WIDTH, height: PHONE_HEIGHT },
    deviceScaleFactor: 2,
  });
  try {
    // Only the loopback site server, like the builder's screenshots.
    await context.route('**/*', (route) =>
      route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort(),
    );
    const p = await context.newPage();
    await p.goto(`${origin}/${pageUrl(req.page)}`, { waitUntil: 'load' });
    const m = (await p.evaluate(measureScript(req.selector))) as Measure;
    const pageHeight = Math.min(m.height, MAX_PAGE);
    let wanted = WINDOW;
    for (;;) {
      const { top, height } = windowFor(pageHeight, m.target, req.mode, wanted, m.card);
      for (const quality of QUALITIES) {
        const jpeg = await p.screenshot({
          type: 'jpeg',
          quality,
          fullPage: true,
          clip: { x: 0, y: top, width: PHONE_WIDTH, height },
        });
        if (jpeg.length <= MAX_STAGE_BYTES || (height <= MIN_WINDOW && quality === 36))
          return part(req.name, jpeg, height, 2, top, pageHeight, m);
      }
      wanted = Math.max(MIN_WINDOW, Math.round(height * 0.7));
    }
  } finally {
    await context.close();
    server.close();
  }
}

async function renderWithProvider(req: PageRequest, crop: Cropper): Promise<StagePart> {
  const { png, m: measured } = await providerShot(
    req.siteDir,
    pageUrl(req.page),
    req.selector,
    req.themeFrom,
  );
  const shotHeight = pngHeight(png) ?? PHONE_HEIGHT;
  const m: Measure = measured ?? { height: shotHeight, target: null, elements: [] };
  const pageHeight = Math.min(m.height, shotHeight);
  let wanted = WINDOW;
  for (;;) {
    const { top, height } = windowFor(pageHeight, m.target, req.mode, wanted, m.card);
    for (const quality of QUALITIES) {
      const jpeg = await crop(png, { top, height, width: PHONE_WIDTH, quality });
      if (jpeg.length <= MAX_STAGE_BYTES || (height <= MIN_WINDOW && quality === 36))
        return part(req.name, jpeg, height, 1, top, pageHeight, m);
    }
    wanted = Math.max(MIN_WINDOW, Math.round(height * 0.7));
  }
}

/**
 * The Mac app's offscreen WebKit: a full-page PNG at 1x, and the page's own measurements, which
 * it posts back to the loopback server it was served from (the provider can't run our script).
 */
async function providerShot(
  siteDir: string,
  url: string,
  selector: string | undefined,
  themeFrom: string | undefined,
  before = '',
  maxHeight = MAX_PAGE,
): Promise<{ png: Buffer; m: Measure | undefined }> {
  const shoot = screenshotProvider()!;
  let got: (m: Measure) => void = () => {};
  let latest: Measure | undefined;
  const measured = new Promise<Measure>((r) => {
    got = r;
  });
  // The native screenshot grows the view to the page's full height before it shoots, which can
  // move things (vh units, resize handlers). The page measures again after every resize, and the
  // last measurement is the one that matches the picture (Codex review).
  const post = `fetch('/__inloop/stage-measure', { method: 'POST', body: JSON.stringify(${measureScript(selector)}) })`;
  const { origin, server } = await serveSite(siteDir, {
    ...(themeFrom && { themeFrom }),
    extras: {
      inject: `${before}<script>addEventListener('load', () => ${post}); addEventListener('resize', () => requestAnimationFrame(() => ${post}));</script>`,
      handle: (path, r, res) => {
        if (path !== '/__inloop/stage-measure' || r.method !== 'POST') return false;
        void readJson(r).then((m) => {
          if (m) {
            latest = m as Measure;
            got(latest);
          }
          res.writeHead(204).end();
        });
        return true;
      },
    },
  });
  try {
    const png = await shoot({
      url: `${origin}/${url}`,
      width: PHONE_WIDTH,
      height: PHONE_HEIGHT,
      fullPage: true,
      maxHeight,
    });
    // The page posts as it loads and as it's resized; the snapshot comes after both.
    await Promise.race([measured, new Promise((r) => setTimeout(r, 3000))]);
    await new Promise((r) => setTimeout(r, 150));
    return { png, m: latest };
  } finally {
    server.close();
  }
}

/**
 * A whole page at phone width as one PNG, with what a tap could land on (page px), for the work
 * viewer (src/phone/work-view.ts): it cuts its own pages and parts from it. A deck's slide
 * (`file.slides.md#3`) is that slide's card alone. `scale` is PNG pixels per CSS pixel.
 */
export interface FullShot {
  png: Buffer;
  scale: number;
  /** The page's height in CSS px, at most the shot's limit. */
  pageHeight: number;
  /** The page went on past the limit: the rest isn't in the picture. */
  cut?: boolean;
  elements: StageElement[];
  /** A deck's slide card, where it sits on the page. */
  card?: Box | null;
}

/** The work viewer's pages go further down than the stage's window needs. */
export const MAX_WORK_PAGE = 12_000;

/**
 * For the work viewer, a picture has no scrollbars: a sheet's own scrolling box shows all its
 * rows, and a page wider than the phone is zoomed out to fit (to 60%, past that it's cut at the
 * right edge). Runs before the page measures itself.
 */
const FIT_FOR_PICTURE = `<style>.wrap{max-height:none!important;overflow:visible!important}.table-wrap{overflow:visible!important}</style><script>addEventListener('load',()=>{const w=document.documentElement.scrollWidth,v=innerWidth;if(w>v+2)document.documentElement.style.zoom=String(Math.max(0.6,v/w))});</script>`;

export async function shootFull(req: {
  siteDir: string;
  page: string;
  themeFrom?: string;
}): Promise<FullShot> {
  if (req.page.split(/[/#]/).includes('..')) throw new Error(`not a page: ${req.page}`);
  const [file, hash] = req.page.split('#') as [string, string | undefined];
  const url = pageUrl(
    `${file.split('/').map(encodeURIComponent).join('/')}${hash ? `#${hash}` : ''}`,
  );
  if (screenshotProvider()) {
    const { png, m } = await providerShot(
      req.siteDir,
      url,
      undefined,
      req.themeFrom,
      FIT_FOR_PICTURE,
      MAX_WORK_PAGE,
    );
    const shotHeight = pngHeight(png) ?? PHONE_HEIGHT;
    const width = pngWidth(png) ?? PHONE_WIDTH;
    const scale = width / PHONE_WIDTH;
    const measured = m?.height ?? Math.round(shotHeight / scale);
    const pageHeight = Math.min(measured, Math.round(shotHeight / scale), MAX_WORK_PAGE);
    return {
      png,
      scale,
      pageHeight,
      ...(measured > pageHeight + 4 && { cut: true }),
      elements: m?.elements ?? [],
      ...(m?.card && { card: m.card }),
    };
  }
  const b = await getBrowser();
  const { origin, server } = await serveSite(req.siteDir, {
    ...(req.themeFrom && { themeFrom: req.themeFrom }),
    extras: { inject: FIT_FOR_PICTURE, handle: () => false },
  });
  const context = await b.newContext({
    viewport: { width: PHONE_WIDTH, height: PHONE_HEIGHT },
    deviceScaleFactor: 2,
  });
  try {
    await context.route('**/*', (route) =>
      route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort(),
    );
    const p = await context.newPage();
    await p.goto(`${origin}/${url}`, { waitUntil: 'load' });
    const m = (await p.evaluate(measureScript(undefined))) as Measure;
    const pageHeight = Math.max(1, Math.min(m.height, MAX_WORK_PAGE));
    const png = await p.screenshot({
      type: 'png',
      fullPage: true,
      clip: { x: 0, y: 0, width: PHONE_WIDTH, height: pageHeight },
    });
    return {
      png,
      scale: 2,
      pageHeight,
      ...(m.height > pageHeight && { cut: true }),
      elements: m.elements,
      ...(m.card && { card: m.card }),
    };
  } finally {
    await context.close();
    server.close();
  }
}

function part(
  name: PartName,
  jpeg: Buffer,
  height: number,
  scale: number,
  top: number,
  pageHeight: number,
  m: Measure,
): StagePart {
  const w = inWindow(m, top, height);
  return {
    name,
    jpeg,
    width: PHONE_WIDTH,
    height,
    scale,
    top,
    pageHeight,
    elements: w.elements,
    ...(name === 'page' && w.target && { target: w.target }),
  };
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= 2_000_000) chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(size <= 2_000_000 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

/** A PNG's height, from its header. */
export function pngHeight(png: Buffer): number | undefined {
  return png.length > 24 && png.readUInt32BE(12) === 0x49484452 ? png.readUInt32BE(20) : undefined;
}

/** A PNG's width, from its header. */
export function pngWidth(png: Buffer): number | undefined {
  return png.length > 24 && png.readUInt32BE(12) === 0x49484452 ? png.readUInt32BE(16) : undefined;
}

const run = promisify(execFile);

/** macOS's own image tool: crop the window, then JPEG at the given quality. */
export const sipsCrop: Cropper = async (png, c) => {
  const dir = mkdtempSync(join(tmpdir(), 'inloop-stage-'));
  try {
    const src = join(dir, 'in.png');
    writeFileSync(src, png);
    // sips has two quirks here. A crop that ends exactly at the picture's bottom edge is ignored
    // (it returns the whole 9150 px page as one "part"), and an offset of 0 0 means "centre the
    // crop" (a page's top came back as its middle). So a crop never starts at row 0 or ends on
    // the last row: it moves a pixel down, and stops a pixel short.
    const full = pngHeight(png);
    const top = c.top === 0 ? 1 : c.top;
    const height = full && top + c.height >= full ? Math.max(1, full - top - 1) : c.height;
    if (c.top === 0 && full !== undefined && c.height >= full) {
      writeFileSync(join(dir, 'crop.png'), png);
    } else {
      await run('sips', [
        '--cropOffset',
        String(top),
        '0',
        '-c',
        String(height),
        String(c.width),
        src,
        '--out',
        join(dir, 'crop.png'),
      ]);
    }
    await run('sips', [
      ...(c.outWidth && c.outWidth < c.width ? ['--resampleWidth', String(c.outWidth)] : []),
      '-s',
      'format',
      'jpeg',
      '-s',
      'formatOptions',
      String(c.quality),
      join(dir, 'crop.png'),
      '--out',
      join(dir, 'out.jpg'),
    ]);
    return readFileSync(join(dir, 'out.jpg'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

// ── for real projects ────────────────────────────────────────────────────────────────────

const pageFile = (page: string | undefined) => (page ?? 'index.html').split('#')[0]!;

/**
 * Pictures of the live meeting's project: the site item's page as it is now, and before/after
 * from git at phone width (the Mac window's before/after are desktop shots).
 */
export function projectStageRenderer(
  project: () => string | undefined,
  lastBase: (name: string) => string | undefined = (n) =>
    openProject(n).lastHeldMeeting()?.base_commit,
): StageRenderer {
  const dirOf = () => {
    const name = project();
    if (!name) throw new Error('no meeting is running');
    return { name, dir: openProject(name).dir };
  };
  const revs = async (
    e: StageEvent,
  ): Promise<{ dir?: string; before?: string; after?: string }> => {
    if (e.item.kind !== 'before_after') return {};
    const { name, dir } = dirOf();
    const b = e.item.before === 'last-meeting' ? lastBase(name) : e.item.before;
    return {
      dir,
      before: b ? await resolveRev(dir, b) : undefined,
      after: await resolveRev(dir, e.item.after ?? 'HEAD'),
    };
  };
  return {
    async version(e) {
      if (e.item.kind === 'site') {
        const { dir } = dirOf();
        try {
          return `${statSync(join(dir, 'site', pageFile(e.item.page))).mtimeMs}-${themeKey(dir)}`;
        } catch {
          return 'missing';
        }
      }
      const r = await revs(e);
      return `${r.before}-${r.after}${r.dir ? `-${themeKey(r.dir)}` : ''}`;
    },
    async render(e) {
      const page = e.item.kind === 'site' || e.item.kind === 'before_after' ? e.item.page : '';
      const p = page ?? 'index.html';
      if (e.item.kind === 'site') {
        const { dir } = dirOf();
        const shot = await renderPage({
          siteDir: join(dir, 'site'),
          page: p,
          ...(e.item.selector && { selector: e.item.selector }),
          name: 'page',
          mode: 'target',
        });
        return { page: p, parts: [shot] };
      }
      const r = await revs(e);
      const parts: StagePart[] = [];
      for (const [name, sha] of [
        ['before', r.before],
        ['after', r.after],
      ] as const) {
        if (!sha || !r.dir) continue;
        const shot = await atRevision(r.dir, sha, p, name);
        if (shot) parts.push(shot);
      }
      return { page: p, parts } satisfies StageRender;
    },
  };
}

async function atRevision(
  dir: string,
  sha: string,
  page: string,
  name: PartName,
): Promise<StagePart | undefined> {
  const tmp = mkdtempSync(join(tmpdir(), 'inloop-stage-'));
  try {
    if (!(await exportPath(dir, sha, 'site', tmp))) return undefined;
    try {
      statSync(join(tmp, 'site', pageFile(page)));
    } catch {
      return undefined; // a new page has no "before"
    }
    return await renderPage({
      siteDir: join(tmp, 'site'),
      page,
      name,
      mode: 'top',
      themeFrom: dir,
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
