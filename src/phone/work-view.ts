import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { openProject } from '../core/project/scaffold.js';
import { splitSlides, type WorkKind } from '../core/work/render.js';
import { themeKey } from '../core/work/theme.js';
import type { Route } from './parity.js';
import { phoneJpeg } from './parity.js';
import type { WorkPiece, WorkPoint, WorkView } from './protocol.js';
import { type Box, hitTest, MAX_STAGE_BYTES } from './stage.js';
import { type Cropper, type FullShot, PHONE_WIDTH, shootFull, sipsCrop } from './stage-render.js';

/**
 * The work at phone width, outside a meeting (ADR-067, phase C: `work:view` and `work:point`).
 *
 * A context of its own, not the meeting stage's: the stage's pictures follow the live meeting and
 * keep six, and a phone looking through a deck mustn't move what a meeting shows. Each piece is
 * shot once per version (its file's time and the loop's look) as a whole page at phone width,
 * kept in memory, and cut into pages and parts as the phone asks:
 *
 *   a deck      one page per slide: the slide's phone card alone (`?card`, ADR-061)
 *   a page, a document, a sheet
 *               pages about a screen and a half tall, cut evenly down the page
 *   an image    one page, the picture itself; a PDF, its first page
 *
 * A part is a JPEG data URL: through Connect at most 30 KB (a sealed 64 KB receipt holds the JPEG
 * as base64 inside JSON, base64'd again), so a page comes in strips about half a screen tall; on
 * the Wi-Fi a page is one part of at most 200 KB. The shelf's thumbnails come from here too, kept
 * on disk in the loop's ignored `.inloop/phone-view/`.
 */

/** A long page's pages: about a screen and a half each, cut evenly. */
export const WORK_PAGE = 1260;
/** Through Connect a page comes in strips about this tall. */
export const STRIP = 420;
export const VIEW_BYTES: Record<Route, number> = { connect: 30_000, lan: MAX_STAGE_BYTES };
/** Output width (px) and JPEG quality, tried in turn until a part fits its route. */
const STEPS: Record<Route, { w: number; q: number }[]> = {
  lan: [
    { w: 780, q: 72 },
    { w: 780, q: 60 },
    { w: 780, q: 48 },
    { w: 585, q: 48 },
    { w: 390, q: 44 },
    { w: 390, q: 32 },
  ],
  connect: [
    { w: 390, q: 50 },
    { w: 390, q: 40 },
    { w: 390, q: 32 },
    { w: 300, q: 32 },
    { w: 240, q: 28 },
    { w: 200, q: 22 },
  ],
};
/** A shelf thumbnail: the top of the first page, small. */
const THUMB = { w: 240, h: 300, q: 55, max: 16_000 };
/** The thumbnails one loop snapshot carries, newest first (Connect's 700 KB document). */
export const THUMB_BUDGET = 140_000;
const THUMBS = 10;
const KEEP_SHOTS = 10;
const KEEP_SHOT_BYTES = 80_000_000;
const KEEP_PARTS = 160;

/** A piece of work the loop's shelf listed (`work:list`), checked by the caller. */
export interface PieceRef {
  project: string;
  path: string;
  kind: WorkKind | string;
  title: string;
  count?: number;
}

export interface WorkViewsOptions {
  /** Makes a whole page's picture; by default the stage's renderer (WebKit or Chromium). */
  shoot?: (req: { siteDir: string; page: string; themeFrom?: string }) => Promise<FullShot>;
  /** Cuts and encodes a part from that picture; by default macOS's `sips`. */
  crop?: Cropper;
  /** An image file as a JPEG at most `px` wide or tall; by default `sips` (parity.ts). */
  image?: (src: string, out: string, px: number, quality: number) => Promise<Buffer | undefined>;
  /** The loop's folder. */
  dirOf?: (project: string) => string;
  /** New thumbnails were made for a loop: its snapshot is out of date. */
  onThumbs?: (project: string) => void;
  log?: (line: string) => void;
}

interface Page {
  shot: FullShot;
  /** Where the page sits in the shot, CSS px. */
  top: number;
  height: number;
  /** The anchor's page: the file, or a deck's `file#n`. */
  anchorPage: string;
  /** For scroll depth: the page's place in the whole piece. */
  depthTop: number;
  depthHeight: number;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const dataUrl = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;
const isPicture = (kind: string, path: string) =>
  (kind === 'image' && !/\.svg$/i.test(path)) || kind === 'pdf';

/** Even cuts of `total` into `n`: [top, height] each. */
export function cuts(total: number, n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const top = Math.round((i * total) / n);
    out.push([top, Math.round(((i + 1) * total) / n) - top]);
  }
  return out;
}

/**
 * A page that's mostly empty below its content (a sheet's body is a screen tall) ends a little
 * under its last element, so the viewer shows no long stretch of blank paper (design review).
 */
export function trimmed(s: FullShot): FullShot {
  if (s.cut || !s.elements.length) return s;
  const bottom = Math.max(...s.elements.map((e) => e.y + e.h));
  const end = Math.max(390, Math.ceil(bottom + 32));
  return end < s.pageHeight - 40 ? { ...s, pageHeight: end } : s;
}

/** How many pages a long page is cut into. */
export const pagesFor = (height: number) => Math.max(1, Math.ceil(height / WORK_PAGE));
/** How many parts a page comes in on a route. */
export const partsFor = (height: number, route: Route) =>
  route === 'lan' ? 1 : Math.max(1, Math.ceil(height / STRIP));

/** A JPEG's pixel size, from its frame header. */
export function jpegSize(b: Buffer): { width: number; height: number } | undefined {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return undefined;
    const marker = b[i + 1]!;
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return undefined;
}

export class WorkViews {
  private shots = new Map<string, FullShot>();
  private jobs = new Map<string, Promise<FullShot>>();
  private parts = new Map<string, Buffer>();
  private line: Promise<unknown> = Promise.resolve();
  private warming = new Set<string>();
  private failed = new Set<string>();

  constructor(private opts: WorkViewsOptions = {}) {}

  private dirOf(project: string): string {
    return this.opts.dirOf ? this.opts.dirOf(project) : openProject(project).dir;
  }

  /**
   * Changes when what the piece shows changes: its file; for rendered work also the loop's look
   * and the newest file anywhere in site/ (a stylesheet, a picture, a sheet a formula reads), so
   * a page whose CSS changed is pictured again (Codex review).
   */
  version(ref: PieceRef): string {
    const dir = this.dirOf(ref.project);
    let mtime = 'missing';
    try {
      mtime = String(statSync(join(dir, 'site', ref.path)).mtimeMs);
    } catch {
      // Gone since the shelf listed it: the view says so when it tries.
    }
    if (isPicture(ref.kind, ref.path)) return sha(JSON.stringify([ref.path, mtime]));
    return sha(JSON.stringify([ref.path, mtime, themeKey(dir), this.siteStamp(dir)]));
  }

  private stamps = new Map<string, { at: number; stamp: number }>();

  /** The newest file time in site/ (bounded, like the shelf's walk), kept for two seconds. */
  private siteStamp(dir: string): number {
    const kept = this.stamps.get(dir);
    const now = Date.now();
    if (kept && now - kept.at < 2000) return kept.stamp;
    let newest = 0;
    let seen = 0;
    const walk = (d: string, depth: number) => {
      let names: string[];
      try {
        names = readdirSync(d);
      } catch {
        return;
      }
      for (const name of names) {
        if (++seen > 4000 || name.startsWith('.') || name === 'node_modules') continue;
        try {
          const st = lstatSync(join(d, name));
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) {
            if (depth < 4) walk(join(d, name), depth + 1);
          } else if (st.mtimeMs > newest) newest = st.mtimeMs;
        } catch {
          // Gone while we looked.
        }
      }
    };
    walk(join(dir, 'site'), 0);
    this.stamps.set(dir, { at: now, stamp: newest });
    return newest;
  }

  /** One part of one page, sized for the route. */
  async view(ref: PieceRef, at: { page?: number; part?: number }, route: Route): Promise<WorkView> {
    const version = this.version(ref);
    if (isPicture(ref.kind, ref.path)) return this.picture(ref, version, route, at);
    const pages = await this.pageCount(ref, version);
    const page = Math.min(Math.max(1, Math.floor(at.page ?? 1)), pages);
    const p = await this.page(ref, version, page);
    const parts = partsFor(p.height, route);
    const index = Math.min(Math.max(0, Math.floor(at.part ?? 0)), parts - 1);
    const [top, height] = cuts(p.height, parts)[index]!;
    const key = `${ref.project}|${ref.path}|${version}|${page}|${route}|${index}`;
    let jpeg = this.parts.get(key);
    if (!jpeg) {
      jpeg = await this.encode(p.shot, p.top + top, height, route);
      this.keepPart(key, jpeg);
    }
    return {
      path: ref.path,
      kind: ref.kind,
      title: ref.title.slice(0, 200),
      version,
      page,
      pages,
      width: PHONE_WIDTH,
      height: p.height,
      parts,
      part: { index, top, height, jpeg: dataUrl(jpeg) },
      ...(p.shot.cut && page === pages && ref.kind !== 'slides' && { cut: true }),
    };
  }

  /** The element under a tap on a page (CSS px in that page), as `work:note`'s anchor. */
  async point(
    ref: PieceRef,
    version: unknown,
    rawPage: unknown,
    x: unknown,
    y: unknown,
  ): Promise<WorkPoint> {
    if (typeof version !== 'string' || version !== this.version(ref))
      throw new Error('That piece changed since you opened it. Pull down to see it as it is now.');
    if (isPicture(ref.kind, ref.path)) throw new Error('A picture has nothing to point at.');
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x + y))
      throw new Error('Nothing to point at there.');
    const pages = await this.pageCount(ref, version);
    const page = typeof rawPage === 'number' ? Math.floor(rawPage) : 0;
    if (page < 1 || page > pages) throw new Error('That page isn’t there any more.');
    const p = await this.page(ref, version, page);
    const hit = hitTest(p.shot.elements, x, p.top + y);
    if (!hit) throw new Error('Nothing to point at there.');
    const depth = p.depthHeight > 0 ? (p.depthTop + y) / p.depthHeight : 0;
    const text = hit.text.slice(0, 120);
    const box: Box = { x: hit.x, y: hit.y - p.top, w: hit.w, h: hit.h };
    return {
      // As the stage's pointing makes it (stage.ts), so `work:note` reads it the same way.
      anchor: JSON.stringify({
        page: p.anchorPage,
        selector: hit.selector,
        text,
        scroll: Math.round(Math.min(1, Math.max(0, depth)) * 100) / 100,
        pinned: true,
      }),
      box,
      text,
    };
  }

  // ── the shelf's thumbnails ───────────────────────────────────────────────────────────────

  /**
   * The shelf with the thumbnails this Mac has made, newest first within a budget. Pieces without
   * one get one in the background, and the loop's snapshot follows (`onThumbs`).
   */
  withThumbs(project: string, work: WorkPiece[]): WorkPiece[] {
    let dir: string;
    try {
      dir = this.dirOf(project);
    } catch {
      return work;
    }
    let budget = THUMB_BUDGET;
    const missing: PieceRef[] = [];
    const out = work.map((w, i) => {
      if (i >= THUMBS || w.kind === 'pdf') return w;
      const ref: PieceRef = { project, path: w.path, kind: w.kind, title: w.title };
      const file = this.thumbFile(dir, ref);
      if (!existsSync(file)) {
        if (!this.failed.has(file)) missing.push(ref);
        return w;
      }
      const url = dataUrl(readFileSync(file));
      if (url.length > budget) return w;
      budget -= url.length;
      return { ...w, thumb: url };
    });
    if (missing.length) this.warm(project, dir, missing);
    return out;
  }

  private thumbFile(dir: string, ref: PieceRef): string {
    return join(dir, '.inloop', 'phone-view', `thumb-${sha(ref.path)}-${this.version(ref)}.jpg`);
  }

  private warm(project: string, dir: string, refs: PieceRef[]): void {
    if (this.warming.has(project)) return;
    this.warming.add(project);
    void (async () => {
      let made = 0;
      for (const ref of refs) {
        const file = this.thumbFile(dir, ref);
        try {
          const jpeg = await this.thumb(ref, dir);
          mkdirSync(join(dir, '.inloop', 'phone-view'), { recursive: true });
          // Older thumbnails of the same piece go.
          const prefix = `thumb-${sha(ref.path)}-`;
          for (const f of readdirSync(join(dir, '.inloop', 'phone-view')))
            if (f.startsWith(prefix))
              rmSync(join(dir, '.inloop', 'phone-view', f), { force: true });
          writeFileSync(file, jpeg);
          made++;
        } catch (err) {
          this.failed.add(file);
          this.opts.log?.(`[phone] thumbnail of ${ref.path}: ${(err as Error).message}`);
        }
      }
      this.warming.delete(project);
      if (made) this.opts.onThumbs?.(project);
    })();
  }

  private async thumb(ref: PieceRef, dir: string): Promise<Buffer> {
    const version = this.version(ref);
    if (isPicture(ref.kind, ref.path)) {
      const out = join(dir, '.inloop', 'phone-view', `pic-${sha(ref.path)}-${version}-t.jpg`);
      const b = await this.imageJpeg(join(dir, 'site', ref.path), out, THUMB.w, THUMB.q);
      if (!b) throw new Error('no picture');
      return b;
    }
    const p = await this.page(ref, version, 1);
    const height = Math.min(p.height, Math.round((PHONE_WIDTH * THUMB.h) / THUMB.w));
    const crop = this.opts.crop ?? sipsCrop;
    const s = p.shot.scale;
    for (const q of [THUMB.q, 40, 30]) {
      const jpeg = await crop(p.shot.png, {
        top: Math.round(p.top * s),
        height: Math.max(1, Math.round(height * s)),
        width: Math.round(PHONE_WIDTH * s),
        quality: q,
        outWidth: THUMB.w,
      });
      if (jpeg.length <= THUMB.max) return jpeg;
    }
    throw new Error('too detailed for a thumbnail');
  }

  // ── pages ──────────────────────────────────────────────────────────────────────────────

  private async pageCount(ref: PieceRef, version: string): Promise<number> {
    if (ref.kind === 'slides') {
      if (ref.count && ref.count > 0) return ref.count;
      try {
        const src = readFileSync(join(this.dirOf(ref.project), 'site', ref.path), 'utf8');
        return Math.max(1, splitSlides(src).length);
      } catch {
        return 1;
      }
    }
    return pagesFor(trimmed(await this.shot(ref, version, ref.path)).pageHeight);
  }

  private async page(ref: PieceRef, version: string, page: number): Promise<Page> {
    if (ref.kind === 'slides') {
      const shot = await this.shot(ref, version, `${ref.path}#${page}`);
      const card = shot.card && shot.card.h > 0 && shot.card.y < shot.pageHeight ? shot.card : null;
      const top = card ? Math.max(0, card.y) : 0;
      const height = Math.max(1, Math.min(card?.h ?? shot.pageHeight, shot.pageHeight - top));
      const n = await this.pageCount(ref, version);
      // A deck's scroll depth is how far through the deck, as the stage counts it.
      return {
        shot,
        top,
        height,
        anchorPage: `${ref.path}#${page}`,
        depthTop: (page - 1) * height,
        depthHeight: n * height,
      };
    }
    const shot = trimmed(await this.shot(ref, version, ref.path));
    const n = pagesFor(shot.pageHeight);
    const [top, height] = cuts(shot.pageHeight, n)[Math.min(page, n) - 1]!;
    return {
      shot,
      top,
      height: Math.max(1, height),
      anchorPage: ref.path,
      depthTop: top,
      depthHeight: shot.pageHeight,
    };
  }

  /** A whole page's picture, once per version, one at a time on this Mac. */
  private shot(ref: PieceRef, version: string, page: string): Promise<FullShot> {
    const key = `${ref.project}|${page}|${version}`;
    const kept = this.shots.get(key);
    if (kept) {
      this.shots.delete(key);
      this.shots.set(key, kept);
      return Promise.resolve(kept);
    }
    let job = this.jobs.get(key);
    if (!job) {
      const dir = this.dirOf(ref.project);
      if (!existsSync(join(dir, 'site', ref.path)))
        return Promise.reject(new Error('That piece isn’t on the shelf any more.'));
      const shoot = this.opts.shoot ?? shootFull;
      const run = () => shoot({ siteDir: join(dir, 'site'), page });
      job = this.line.then(run, run).then((s) => {
        this.keepShot(key, s);
        return s;
      });
      this.line = job.catch(() => undefined);
      const done = () => this.jobs.delete(key);
      job.then(done, done);
      this.jobs.set(key, job);
    }
    return job;
  }

  private keepShot(key: string, s: FullShot): void {
    this.shots.set(key, s);
    let bytes = 0;
    for (const v of this.shots.values()) bytes += v.png.length;
    while (this.shots.size > KEEP_SHOTS || (bytes > KEEP_SHOT_BYTES && this.shots.size > 1)) {
      const oldest = this.shots.keys().next().value!;
      bytes -= this.shots.get(oldest)!.png.length;
      this.shots.delete(oldest);
    }
  }

  private keepPart(key: string, b: Buffer): void {
    this.parts.set(key, b);
    while (this.parts.size > KEEP_PARTS) this.parts.delete(this.parts.keys().next().value!);
  }

  /** A stretch of the shot as a JPEG small enough for the route. */
  private async encode(shot: FullShot, top: number, height: number, route: Route): Promise<Buffer> {
    const crop = this.opts.crop ?? sipsCrop;
    const s = shot.scale;
    const width = Math.round(PHONE_WIDTH * s);
    let last: Buffer | undefined;
    for (const step of STEPS[route]) {
      last = await crop(shot.png, {
        top: Math.round(top * s),
        height: Math.max(1, Math.round(height * s)),
        width,
        quality: step.q,
        outWidth: Math.min(step.w, width),
      });
      if (last.length <= VIEW_BYTES[route]) return last;
    }
    throw new Error(`That page is too detailed to send this way (${last?.length ?? 0} bytes).`);
  }

  /** An image, or a PDF's first page: one page, one part, the picture itself made small. */
  private async picture(
    ref: PieceRef,
    version: string,
    route: Route,
    at: { page?: number; part?: number },
  ): Promise<WorkView> {
    if ((at.page ?? 1) > 1 || (at.part ?? 0) > 0) throw new Error('That page isn’t there.');
    const dir = this.dirOf(ref.project);
    const src = join(dir, 'site', ref.path);
    if (!existsSync(src)) throw new Error('That piece isn’t on the shelf any more.');
    const key = `${ref.project}|${ref.path}|${version}|pic|${route}`;
    let jpeg = this.parts.get(key);
    if (!jpeg) {
      for (const step of STEPS[route]) {
        // The long side: a tall picture keeps the phone's width.
        const px = step.w * 2;
        const out = join(
          dir,
          '.inloop',
          'phone-view',
          `pic-${sha(ref.path)}-${version}-${px}-${step.q}.jpg`,
        );
        const b = await this.imageJpeg(src, out, px, step.q);
        if (!b) throw new Error('This Mac couldn’t make a picture of that.');
        if (b.length <= VIEW_BYTES[route]) {
          jpeg = b;
          break;
        }
      }
      if (!jpeg) throw new Error('That picture is too big to send this way.');
      this.keepPart(key, jpeg);
    }
    const size = jpegSize(jpeg) ?? { width: PHONE_WIDTH, height: PHONE_WIDTH };
    const height = Math.max(1, Math.round((PHONE_WIDTH * size.height) / Math.max(1, size.width)));
    return {
      path: ref.path,
      kind: ref.kind,
      title: ref.title.slice(0, 200),
      version,
      page: 1,
      pages: 1,
      width: PHONE_WIDTH,
      height,
      parts: 1,
      part: { index: 0, top: 0, height, jpeg: dataUrl(jpeg) },
      ...(ref.kind === 'pdf' && { firstOnly: true }),
    };
  }

  private imageJpeg(src: string, out: string, px: number, q: number): Promise<Buffer | undefined> {
    return (this.opts.image ?? phoneJpeg)(src, out, px, q);
  }
}
