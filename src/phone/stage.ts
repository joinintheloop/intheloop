import { createHash } from 'node:crypto';
import type { UiEvent } from '../app/shared/ipc.js';

/**
 * Pictures of the stage for the phone. The Mac window shows the live site in a frame; the phone
 * can't open the Mac's loopback preview, so the Mac sends a JPEG of what's on stage at phone
 * width instead, refreshed when the stage changes:
 *
 *   event  { type: 'stage-image', key, page?, parts: [{ name, width, height, scale, target? }] }
 *          after every `stage` event; `parts: []` means "draw it yourself" (a slide, a note).
 *   GET    /v2/stage?key=<k>&part=<name>   the JPEG (≤ 200 KB)
 *   call   stage:point [key, part, x, y]   the element under a tap, as `meeting:say`'s anchor
 *
 * Sizes are CSS pixels of the page at phone width; `scale` is image pixels per CSS pixel.
 * `target` is where Claude is pointing (the site item's selector), for the phone's loop and dot.
 */

export type StageEvent = Extract<UiEvent, { type: 'stage' }>;
export type PartName = 'page' | 'before' | 'after';
export const PART_NAMES: readonly PartName[] = ['page', 'before', 'after'];
export const MAX_STAGE_BYTES = 200 * 1024;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Something on the page a tap can land on, in the image's CSS pixels. */
export interface StageElement extends Box {
  selector: string;
  text: string;
}

export interface StagePart {
  name: PartName;
  jpeg: Buffer;
  width: number;
  height: number;
  scale: number;
  target?: Box;
  /** Where the picture's top sits in the whole page, and how tall the page is (for `scroll`). */
  top: number;
  pageHeight: number;
  elements: StageElement[];
}

export interface StageRender {
  /** The page under site/ the picture is of (a deck's slide included), for anchors. */
  page?: string;
  parts: StagePart[];
}

/** Makes the pictures for a stage. One per Mac service: real projects, or the demo. */
export interface StageRenderer {
  /**
   * Changes when what the picture shows changes (a page's mtime, a commit), so showing the same
   * page after a live edit renders it again, and showing it unchanged is free.
   */
  version(e: StageEvent): Promise<string>;
  /** Only called for kinds that have a picture (`hasPicture`). */
  render(e: StageEvent): Promise<StageRender>;
}

export interface StageImageEvent {
  type: 'stage-image';
  key: string;
  page?: string;
  parts: { name: PartName; width: number; height: number; scale: number; target?: Box }[];
}

export interface PointResult {
  /** JSON for `meeting:say`'s second argument (src/core/meeting/anchor.ts). */
  anchor: string;
  box: Box;
  text: string;
}

/** Only pages are pictures; a slide, a note or a decision the phone draws in its own type. */
export function hasPicture(e: StageEvent): boolean {
  return e.item.kind === 'site' || e.item.kind === 'before_after';
}

const KEEP = 6;

/**
 * The last few stage pictures, by key. The newest stage wins: a slow render of an earlier stage
 * is kept for its key but never announced over a newer one, and the same key renders once.
 */
export class StageImages {
  private cache = new Map<string, StageRender>();
  private jobs = new Map<string, Promise<StageRender>>();
  private gen = 0;
  private currentKey?: string;

  constructor(
    private renderer: StageRenderer,
    private onReady: (e: StageImageEvent) => void,
    private log?: (line: string) => void,
  ) {}

  /** A new stage: its picture follows as a `stage-image` event (at once when it has none). */
  update(event: StageEvent): Promise<void> {
    const e = onSlide(event);
    const gen = ++this.gen;
    if (!hasPicture(e)) {
      const key = keyOf(e, '');
      this.currentKey = undefined;
      this.onReady({ type: 'stage-image', key, parts: [] });
      return Promise.resolve();
    }
    return this.picture(e).then(({ key, render }) => {
      if (gen !== this.gen) return;
      this.currentKey = render.parts.length ? key : undefined;
      this.onReady(announce(key, render));
    });
  }

  /** The meeting ended: nothing is on stage. */
  clear(): void {
    this.gen++;
    this.currentKey = undefined;
  }

  private async picture(e: StageEvent): Promise<{ key: string; render: StageRender }> {
    let key = keyOf(e, '?');
    try {
      key = keyOf(e, await this.renderer.version(e));
      const cached = this.cache.get(key);
      if (cached) return { key, render: cached };
      let job = this.jobs.get(key);
      if (!job) {
        job = this.renderer.render(e).finally(() => this.jobs.delete(key));
        this.jobs.set(key, job);
      }
      const render = withinLimit(await job, this.log);
      this.remember(key, render);
      return { key, render };
    } catch (err) {
      // A page that can't be pictured leaves the phone its own drawing of the stage.
      this.log?.(`[phone] stage picture: ${(err as Error).message}`);
      return { key, render: { parts: [] } };
    }
  }

  private remember(key: string, render: StageRender): void {
    this.cache.delete(key);
    this.cache.set(key, render);
    while (this.cache.size > KEEP) this.cache.delete(this.cache.keys().next().value!);
  }

  /** A picture by key and part; without a key, the current stage's first part. */
  get(key?: string, part?: string): { key: string; part: StagePart } | undefined {
    const k = key ?? this.currentKey;
    if (!k) return undefined;
    const render = this.cache.get(k);
    const p = part ? render?.parts.find((x) => x.name === part) : render?.parts[0];
    return p ? { key: k, part: p } : undefined;
  }

  /** The element under a tap, or an error the phone can show. */
  point(key: unknown, part: unknown, x: unknown, y: unknown): PointResult {
    const found =
      typeof key === 'string' && typeof part === 'string' ? this.get(key, part) : undefined;
    if (!found) throw new Error('That picture of the stage is out of date.');
    const render = this.cache.get(found.key)!;
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x + y))
      throw new Error('Nothing to point at there.');
    const hit = hitTest(found.part.elements, x, y);
    if (!hit) throw new Error('Nothing to point at there.');
    const { part: p } = found;
    const depth = p.pageHeight > 0 ? Math.min(1, Math.max(0, (p.top + y) / p.pageHeight)) : 0;
    const text = hit.text.slice(0, 120);
    return {
      anchor: JSON.stringify({
        page: render.page ?? 'index.html',
        selector: hit.selector,
        text,
        scroll: Math.round(depth * 100) / 100,
        pinned: true,
      }),
      box: { x: hit.x, y: hit.y, w: hit.w, h: hit.h },
      text,
    };
  }
}

/** The smallest element whose box holds the point: the most specific thing tapped. */
export function hitTest(elements: StageElement[], x: number, y: number): StageElement | undefined {
  let best: StageElement | undefined;
  for (const el of elements) {
    if (x < el.x || y < el.y || x > el.x + el.w || y > el.y + el.h) continue;
    if (!best || el.w * el.h < best.w * best.h) best = el;
  }
  return best;
}

/**
 * A slide move on the deck that's up (#52) comes as the deck's stage item plus `slide`: the
 * picture is of that slide, so its page (and the picture's key) carries it.
 */
export function onSlide(e: StageEvent): StageEvent {
  if (!e.slide || e.item.kind !== 'site') return e;
  const file = (e.item.page ?? 'index.html').split('#')[0];
  return { ...e, item: { ...e.item, page: `${file}#${e.slide.n}` } };
}

function keyOf(e: StageEvent, version: string): string {
  // The segment isn't part of it: the same page shown for two segments is the same picture.
  return createHash('sha256')
    .update(JSON.stringify([e.item, version]))
    .digest('hex')
    .slice(0, 16);
}

/** A part over the size limit isn't sent: the phone draws the stage instead. */
function withinLimit(render: StageRender, log?: (line: string) => void): StageRender {
  const parts = render.parts.filter((p) => {
    if (p.jpeg.length <= MAX_STAGE_BYTES) return true;
    log?.(`[phone] stage picture ${p.name} too big (${p.jpeg.length} bytes)`);
    return false;
  });
  return { ...render, parts };
}

function announce(key: string, render: StageRender): StageImageEvent {
  return {
    type: 'stage-image',
    key,
    ...(render.page && { page: render.page }),
    parts: render.parts.map((p) => ({
      name: p.name,
      width: p.width,
      height: p.height,
      scale: p.scale,
      ...(p.target && { target: p.target }),
    })),
  };
}
