import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { inloopHome } from '../config.js';
import {
  assetPath,
  type BoardKey,
  boardDir,
  changeBoard,
  type MoodItem,
  makeThumb,
  readItems,
  writeAtomic,
} from './store.js';
import { pictureSize, type Unfurl, type Unfurled, unfurlLink } from './unfurl.js';

/**
 * Link previews on the boards (ADR-068): after a link is pinned, by any path (the window, the
 * phone, the inbox's filing, Claude), its page is read once in the background (unfurl.ts) and
 * the pin gets the page's picture as its `asset`, a title if it had none, and a `preview` saying
 * when it was read, the site's name, the page's description and the picture's size. Adding a pin
 * never waits for this. Older links are filled the same way when their board opens, a few at a
 * time. A pin is tried once: `preview.at` is set even when the page couldn't be read.
 */

/** How many links one board opening (or one change) starts on. */
export const PREVIEW_BATCH = 4;
/** How many pages are read at once, across every board. */
const CONCURRENCY = 2;

const clip = (s: string | undefined, max: number) => {
  const t = s?.trim();
  return t ? t.slice(0, max) : undefined;
};

/** Links on a board that haven't been read yet, newest first. */
export function linksWithoutPreview(key: BoardKey, home = inloopHome()): MoodItem[] {
  return readItems(key, home).filter((i) => i.kind === 'link' && i.url && !i.preview);
}

/**
 * Puts what a page said on its pin: the picture as the pin's asset (unless it has one, from the
 * share sheet), a title when it has none, and the preview. Nothing changes if the pin is gone
 * or another reader got there first; a picture nobody took is removed again. Returns the pin as
 * it is now, or undefined when it's gone.
 */
export function applyPreview(
  key: BoardKey,
  id: string,
  read: Unfurled | { error: string },
  home = inloopHome(),
  now = () => new Date(),
): MoodItem | undefined {
  const dir = boardDir(key, home);
  const r: Unfurled = 'error' in read ? {} : read;
  const error = 'error' in read ? clip(read.error, 200) : undefined;
  // The picture goes in first, beside the board, so the pin never points at a missing file.
  let wrote: string | undefined;
  if (r.image) {
    const file = `assets/${id}.${r.image.ext}`;
    if (!existsSync(join(dir, file))) {
      writeAtomic(join(dir, file), r.image.bytes);
      wrote = file;
    }
  }
  let took = false;
  const item = changeBoard(
    key,
    (items) => {
      const at = items.findIndex((i) => i.id === id);
      const was = items[at];
      if (!was || was.kind !== 'link' || was.preview) return was;
      const next: MoodItem = { ...was };
      // A size the pin's schema can hold, or none: a picture claiming 200,000 px across must not
      // make the whole pin unreadable (Codex review).
      const fits = (d?: { w?: number; h?: number }) =>
        d?.w &&
        d.h &&
        Number.isInteger(d.w) &&
        Number.isInteger(d.h) &&
        d.w <= 100_000 &&
        d.h <= 100_000
          ? { w: d.w, h: d.h }
          : undefined;
      let size = fits(r.image);
      if (r.image && !was.asset) {
        next.asset = `assets/${id}.${r.image.ext}`;
        took = true;
      } else if (was.asset) {
        // Its own picture (the share sheet's) stays; its size is read from the file.
        const own = assetPath(key, was, home);
        size = undefined;
        try {
          if (own && existsSync(own))
            size = fits(pictureSize(readFileSync(own).subarray(0, 65_536)));
        } catch {
          // No size: the card uses the wide shape.
        }
      }
      const title = clip(r.title, 300);
      if (!was.title && title) next.title = title;
      const site = clip(r.site, 120);
      const description = clip(r.description, 400);
      next.preview = {
        at: now().toISOString(),
        ...(site && { site }),
        ...(description && { description }),
        ...(size && { w: size.w, h: size.h }),
        ...(error && { error }),
      };
      items[at] = next;
      return next;
    },
    home,
  );
  if (wrote && !took) rmSync(join(dir, wrote), { force: true });
  if (took && item) makeThumb(key, item, home);
  return item;
}

/**
 * Reads one link's page and puts it on the pin, and returns the pin; undefined when there was
 * nothing to read (gone, not a link, read already). A failed read is the pin's `error`.
 */
export async function previewLink(
  key: BoardKey,
  id: string,
  opts: { home?: string; unfurl?: Unfurl; now?: () => Date } = {},
): Promise<MoodItem | undefined> {
  const home = opts.home ?? inloopHome();
  const item = readItems(key, home).find((i) => i.id === id);
  if (!item || item.kind !== 'link' || !item.url || item.preview) return undefined;
  let read: Unfurled | { error: string };
  try {
    read = await (opts.unfurl ?? unfurlLink)(item.url, { image: !item.asset });
  } catch (err) {
    read = { error: (err as Error).message || 'couldn’t read it' };
  }
  return applyPreview(key, id, read, home, opts.now);
}

/**
 * The background reader: boards ask for their links to be read (`board`), a few at a time, and
 * each pin that changes is reported (`onPreview`) so the window and the phone show it.
 */
export class LinkPreviews {
  private queue: { key: BoardKey; id: string }[] = [];
  /** `board/id` of what's queued or being read, so nothing is read twice at once. */
  private pending = new Set<string>();
  private active = 0;
  private waiters: (() => void)[] = [];

  constructor(
    private opts: {
      home: () => string;
      unfurl?: Unfurl;
      onPreview: (key: BoardKey, item: MoodItem) => void;
      log?: (line: string) => void;
    },
  ) {}

  /** Queues up to `max` of a board's unread links, newest first. Returns how many it queued. */
  board(key: BoardKey, max = PREVIEW_BATCH): number {
    let n = 0;
    let links: MoodItem[];
    try {
      links = linksWithoutPreview(key, this.opts.home());
    } catch {
      return 0;
    }
    for (const i of links) {
      if (n >= max) break;
      const k = `${key ?? ''}/${i.id}`;
      if (this.pending.has(k)) continue;
      this.pending.add(k);
      this.queue.push({ key, id: i.id });
      n++;
    }
    this.pump();
    return n;
  }

  /** Resolves once nothing is queued or being read (tests). */
  idle(): Promise<void> {
    if (!this.active && !this.queue.length) return Promise.resolve();
    return new Promise((r) => this.waiters.push(r));
  }

  private pump(): void {
    while (this.active < CONCURRENCY && this.queue.length) {
      const next = this.queue.shift()!;
      this.active++;
      void this.read(next.key, next.id).finally(() => {
        this.active--;
        this.pending.delete(`${next.key ?? ''}/${next.id}`);
        this.pump();
        if (!this.active && !this.queue.length) for (const w of this.waiters.splice(0)) w();
      });
    }
  }

  private async read(key: BoardKey, id: string): Promise<void> {
    try {
      const item = await previewLink(key, id, {
        home: this.opts.home(),
        ...(this.opts.unfurl && { unfurl: this.opts.unfurl }),
      });
      if (item?.preview) {
        if (item.preview.error) this.opts.log?.(`[moodboard] preview ${id}: ${item.preview.error}`);
        this.opts.onPreview(key, item);
      }
    } catch (err) {
      // A busy board: the next opening tries again.
      this.opts.log?.(`[moodboard] preview ${id}: ${(err as Error).message}`);
    }
  }
}
