import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { z } from 'zod';
import { inloopHome } from '../config.js';
import { isActiveLoop, loopNames } from '../project/loop-folders.js';
import { parsePlan } from '../project/plan.js';
import { moodboardRoot, moodId, sniff, webUrl } from './inbox.js';
import { LinkKind, linkKindFor } from './link-kind.js';

/**
 * Moodboards (ADR-056): the inspiration Claude works from, at three levels, like CLAUDE.md files.
 *
 *   ~/InTheLoop/moodboard/              the account's: "Everything you like", in every loop
 *   ~/InTheLoop/<loop>/moodboard/       one loop's
 *   ~/InTheLoop/<sub-loop>/moodboard/   a sub-loop's (a sub-loop is a project with a parent)
 *
 * Each is plain files a person can open:
 *
 *   items.json          the pins, newest first (caption, why, source, who added it, when)
 *   assets/<id>.<ext>   pictures and files, copied in (never linked to where they came from)
 *   assets/thumbs/      small JPEGs for the board, made with macOS `sips` when it's there
 *   summary.json        Claude's "What this moodboard says" (summary.ts)
 *
 * A sub-loop sees its loop's pins and the account's too, nearest first (`boardChain`). The older
 * brain files (about-me.md, memory.md, <loop>/brain/notes.md) stay where they are; the app shows
 * them as the moodboard's words (ADR-017, ADR-032).
 */

export const ACCOUNT_TITLE = 'Everything you like';
export const MAX_ITEMS = 500;
/** The largest file a person can drop on a board. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Which board: the account's (`null`) or a loop's or sub-loop's, by its folder name. */
export type BoardKey = string | null;

export const MoodKind = z.enum(['image', 'link', 'note', 'quote', 'color', 'file']);
export type MoodKind = z.infer<typeof MoodKind>;

export const MoodItem = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  kind: MoodKind,
  /** The caption. */
  title: z.string().max(300).optional(),
  /** Why it's here, in the person's words (or Claude's, when Claude pinned it). */
  why: z.string().max(500).optional(),
  /** A note's or quote's words. */
  text: z.string().max(5000).optional(),
  /** A link, or the page a picture came from. */
  url: z.string().max(2000).optional(),
  /**
   * What a link is (article, news, video, product, place or page), for the board's filters.
   * Optional (ADDITIVE): set when a link is pinned, and filled in for older links when their board
   * opens (`backfillLinkKinds`).
   */
  linkKind: LinkKind.optional(),
  /** `#rrggbb`, for a color. */
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/)
    .optional(),
  /**
   * The copied file, relative to the board: `assets/<id>.<ext>`. A link's is its preview picture
   * (ADR-068): the page's `og:image`, or the picture the share sheet sent with it.
   */
  asset: z
    .string()
    .regex(/^assets\/[A-Za-z0-9_-]{1,80}\.[a-z0-9]{1,8}$/)
    .optional(),
  /**
   * A link's preview (ADR-068), read from the page's card tags in the background after it's
   * pinned (previews.ts). Optional (ADDITIVE): older links get one when their board opens. `at`
   * is when it was tried, so a page is read once per pin, even when that failed (`error`). The
   * picture itself is the pin's `asset`; `w` and `h` are its size, for the card's shape.
   */
  preview: z
    .object({
      at: z.string().max(40),
      site: z.string().max(120).optional(),
      description: z.string().max(400).optional(),
      w: z.number().int().positive().max(100_000).optional(),
      h: z.number().int().positive().max(100_000).optional(),
      error: z.string().max(200).optional(),
    })
    .optional(),
  /** A file's original name. */
  name: z.string().max(200).optional(),
  /** Where it came from, said plainly: "iPhone share sheet", "your kickoff meeting". */
  source: z.string().max(200).optional(),
  addedBy: z.enum(['you', 'claude', 'phone']),
  addedAt: z.string().max(40),
  /**
   * Sent from Brain, the person's notes app (ADR-108): the note's id there. Optional (ADDITIVE).
   * The board shows "from Brain", and Brain never copies a pin with this back into itself.
   */
  fromBrain: z.object({ note: z.string().regex(/^[\w-]{1,128}$/) }).optional(),
  /** How it got here, when it didn't start here: filed from the inbox, or moved. */
  filed: z
    .object({
      by: z.enum(['claude', 'target', 'you']),
      reason: z.string().max(300).optional(),
      at: z.string().max(40),
      /** The board it was on before a move (its key, or "account"). */
      from: z.string().max(80).optional(),
    })
    .optional(),
});
export type MoodItem = z.infer<typeof MoodItem>;

const ItemsFile = z.object({ v: z.literal(1), items: z.array(z.unknown()) });

// ── where boards live ────────────────────────────────────────────────────────────────────────

/**
 * The home a project lives in: beside it, or the real home when the project is a copy (a replay
 * in a temp folder), as the brain does.
 */
export function homeOf(projectDir: string): string {
  const beside = dirname(projectDir);
  return existsSync(join(beside, 'moodboard')) || existsSync(join(beside, 'brain'))
    ? beside
    : inloopHome();
}

export function checkKey(key: BoardKey): BoardKey {
  if (key === null) return null;
  if (typeof key !== 'string' || !NAME.test(key) || key === 'moodboard' || key === 'brain')
    throw new Error('not a moodboard');
  return key;
}

export function boardDir(key: BoardKey, home = inloopHome()): string {
  return checkKey(key) === null ? moodboardRoot(home) : join(home, key as string, 'moodboard');
}

/** A loop to pin to: it's there and not archived (ADR-145). */
export function loopExists(name: string, home = inloopHome()): boolean {
  return NAME.test(name) && isActiveLoop(name, home);
}

function parentOfLoop(name: string, home: string): string | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(home, name, 'project.json'), 'utf8')) as {
      parent?: unknown;
    };
    return typeof raw.parent === 'string' && NAME.test(raw.parent) && raw.parent !== name
      ? raw.parent
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The boards a loop sees, nearest first: its own, its parent's (for a sub-loop), and the
 * account's. Three levels at most; a parent that's gone is skipped, an archived one still counts.
 */
export function boardChain(key: BoardKey, home = inloopHome()): BoardKey[] {
  if (checkKey(key) === null) return [null];
  const chain: BoardKey[] = [key];
  const parent = parentOfLoop(key as string, home);
  if (parent && existsSync(join(home, parent, 'plan.md'))) chain.push(parent);
  chain.push(null);
  return chain;
}

/** One board, as the switcher lists it. */
export interface BoardInfo {
  key: BoardKey;
  title: string;
  level: 'account' | 'loop' | 'sub';
  parent?: string;
  /** The loop's goal's first line, for Claude's sorting. */
  goal?: string;
  count: number;
}

function loopTitle(name: string, home: string): { title: string; goal: string } {
  try {
    const plan = parsePlan(readFileSync(join(home, name, 'plan.md'), 'utf8'));
    const goal =
      plan.goal
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l && !/^_not set yet\._$/i.test(l)) ?? '';
    return {
      title: (plan.title.trim() || name).slice(0, 80),
      goal: goal.replace(/^[#>*\-\s]+/, '').slice(0, 140),
    };
  } catch {
    return { title: name, goal: '' };
  }
}

/** Every board in the home: the account's, then each loop with its sub-loops after it. */
export function listBoards(home = inloopHome()): BoardInfo[] {
  const names = loopNames(home).filter((n) => NAME.test(n));
  const info = names.map((name) => {
    const parent = parentOfLoop(name, home);
    const { title, goal } = loopTitle(name, home);
    return {
      key: name,
      title,
      goal,
      ...(parent && names.includes(parent) && { parent }),
      count: readItems(name, home).length,
    };
  });
  const out: BoardInfo[] = [
    { key: null, title: ACCOUNT_TITLE, level: 'account', count: readItems(null, home).length },
  ];
  for (const b of info.filter((b) => !b.parent)) {
    out.push({ ...b, level: 'loop' });
    for (const s of info.filter((x) => x.parent === b.key)) out.push({ ...s, level: 'sub' });
  }
  return out;
}

export function boardTitle(key: BoardKey, home = inloopHome()): string {
  return key === null ? ACCOUNT_TITLE : loopTitle(key, home).title;
}

// ── reading and writing ──────────────────────────────────────────────────────────────────────

/** A board's pins, newest first. A missing or broken file is an empty board, never a throw. */
export function readItems(key: BoardKey, home = inloopHome()): MoodItem[] {
  const file = join(boardDir(key, home), 'items.json');
  try {
    const raw = ItemsFile.parse(JSON.parse(readFileSync(file, 'utf8')));
    return raw.items.flatMap((i) => {
      const r = MoodItem.safeParse(i);
      return r.success ? [r.data] : [];
    });
  } catch {
    return [];
  }
}

function writeItems(key: BoardKey, items: MoodItem[], home: string): void {
  const dir = boardDir(key, home);
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, 'items.json'), `${JSON.stringify({ v: 1, items }, null, 2)}\n`);
}

/** Read-modify-write of one board under its lock, so the filer and the window can't collide. */
export function changeBoard<T>(
  key: BoardKey,
  fn: (items: MoodItem[]) => T,
  home = inloopHome(),
): T {
  // A loop deleted while Claude was reading its board: its folder isn't made again (ADR-145).
  if (key !== null && !existsSync(join(home, key)))
    throw new Error('That loop isn’t here any more.');
  const dir = boardDir(key, home);
  mkdirSync(dir, { recursive: true });
  return withLock(join(dir, '.lock'), () => {
    const items = readItems(key, home);
    const out = fn(items);
    writeItems(key, items, home);
    return out;
  });
}

/** What adding a pin takes: the item's words, and a file to copy in, if any. */
export interface NewItem {
  kind: MoodKind;
  title?: string;
  why?: string;
  text?: string;
  url?: string;
  /** What a link is, when something already knows (Claude's sort, a move); else from its URL. */
  linkKind?: LinkKind;
  /** A link's preview, when it has one already (a move carries it, with its picture as `file`). */
  preview?: MoodItem['preview'];
  color?: string;
  name?: string;
  source?: string;
  addedBy: MoodItem['addedBy'];
  filed?: MoodItem['filed'];
  /** The Brain note it came from (ADR-108). */
  fromBrain?: MoodItem['fromBrain'];
  /** Keeps an id (an inbox item keeps its own, so filing twice can't pin it twice). */
  id?: string;
  addedAt?: string;
  /** A file to copy onto the board, or its bytes. */
  file?: string;
  bytes?: Uint8Array;
}

const clean = (s: string | undefined, max: number) => {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what's removed
  const t = s?.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  return t ? t.slice(0, max) : undefined;
};

/** `#abc`, `#AABBCC` or `aabbcc` → `#aabbcc`; anything else is undefined. */
export function normalColor(c: string | undefined): string | undefined {
  const m = c?.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return undefined;
  const h = m[1]!.toLowerCase();
  return `#${h.length === 3 ? [...h].map((x) => x + x).join('') : h}`;
}

/** An image or PDF's extension from its bytes; other files keep their own (when it's tame). */
function assetExt(bytes: Uint8Array, name?: string): string {
  const sniffed = sniff(bytes);
  if (sniffed) return sniffed;
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'gif';
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45
  )
    return 'webp';
  const own = extname(name ?? '')
    .slice(1)
    .toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(own) ? own : 'bin';
}

export const IMAGE_EXTS = new Set(['jpg', 'png', 'gif', 'webp', 'heic']);

/**
 * Pins something to a board and returns it. A file is copied into the board's `assets/`; an
 * item whose id is already there is returned as it is (filing again after a crash is harmless).
 */
export function addItem(key: BoardKey, input: NewItem, home = inloopHome()): MoodItem {
  const id = input.id ?? moodId();
  const dir = boardDir(key, home);
  let asset: string | undefined;
  let kind = input.kind;
  const bytes = input.bytes ?? (input.file ? readFileSync(input.file) : undefined);
  if (bytes?.length) {
    if (bytes.length > MAX_FILE_BYTES) throw new Error('That file is over 25 MB.');
    const ext = assetExt(bytes, input.name ?? (input.file && basename(input.file)));
    if (kind === 'image' && !IMAGE_EXTS.has(ext)) kind = 'file';
    asset = `assets/${id}.${ext}`;
    mkdirSync(join(dir, 'assets'), { recursive: true });
    const target = join(dir, asset);
    if (!existsSync(target)) writeAtomic(target, bytes);
  }
  const url = webUrl(input.url);
  const color = normalColor(input.color);
  const item: MoodItem = {
    id,
    kind,
    ...(clean(input.title, 300) && { title: clean(input.title, 300) }),
    ...(clean(input.why, 500) && { why: clean(input.why, 500) }),
    ...(clean(input.text, 5000) && { text: clean(input.text, 5000) }),
    ...(url && { url }),
    ...(kind === 'link' && { linkKind: input.linkKind ?? linkKindFor(url) }),
    ...(kind === 'link' && input.preview && { preview: input.preview }),
    ...(color && { color }),
    ...(asset && { asset }),
    ...(clean(input.name, 200) && { name: clean(input.name, 200) }),
    ...(clean(input.source, 200) && { source: clean(input.source, 200) }),
    addedBy: input.addedBy,
    addedAt: input.addedAt ?? new Date().toISOString(),
    ...(input.filed && { filed: input.filed }),
    ...(input.fromBrain && { fromBrain: input.fromBrain }),
  };
  if (kind === 'color' && !item.color) throw new Error('Pick a color first.');
  if ((kind === 'note' || kind === 'quote') && !item.text && !item.title)
    throw new Error('Write something first.');
  if (kind === 'link' && !item.url) throw new Error('That isn’t a web address.');
  if ((kind === 'image' || kind === 'file') && !item.asset && !item.url)
    throw new Error('Add the picture or file first.');
  const added = changeBoard(
    key,
    (items) => {
      const there = items.find((i) => i.id === id);
      if (there) return there;
      if (items.length >= MAX_ITEMS)
        throw new Error(`A moodboard holds ${MAX_ITEMS} pins. Take some down first.`);
      items.unshift(item);
      return item;
    },
    home,
  );
  if (added === item && asset) makeThumb(key, item, home);
  return added;
}

/** Changes a pin's caption or why (empty clears it). */
export function editItem(
  key: BoardKey,
  id: string,
  patch: { title?: string; why?: string; text?: string; color?: string },
  home = inloopHome(),
): MoodItem {
  return changeBoard(
    key,
    (items) => {
      const i = items.findIndex((x) => x.id === id);
      if (i < 0) throw new Error('That pin isn’t on this moodboard any more.');
      const next: MoodItem = { ...items[i]! };
      for (const f of ['title', 'why', 'text'] as const) {
        if (patch[f] === undefined) continue;
        const v = clean(patch[f], f === 'text' ? 5000 : f === 'why' ? 500 : 300);
        if (v) next[f] = v;
        else delete next[f];
      }
      if (patch.color !== undefined) {
        const c = normalColor(patch.color);
        if (c) next.color = c;
      }
      items[i] = next;
      return next;
    },
    home,
  );
}

/** Takes a pin down, with its files, and returns it. */
export function removeItem(key: BoardKey, id: string, home = inloopHome()): MoodItem | undefined {
  const dir = boardDir(key, home);
  const gone = changeBoard(
    key,
    (items) => {
      const i = items.findIndex((x) => x.id === id);
      return i < 0 ? undefined : items.splice(i, 1)[0];
    },
    home,
  );
  if (gone?.asset) {
    rmSync(join(dir, gone.asset), { force: true });
    rmSync(thumbPath(key, gone, home), { force: true });
  }
  return gone;
}

/**
 * Moves a pin to another board, files and all. `filed` says who moved it and why; the filer
 * remembers a move away from where Claude put something as a lesson (filing.ts).
 */
export function moveItem(
  from: BoardKey,
  id: string,
  to: BoardKey,
  filed: Omit<NonNullable<MoodItem['filed']>, 'from'>,
  home = inloopHome(),
): { item: MoodItem; was: MoodItem } {
  if (from === to) throw new Error('It’s already on that moodboard.');
  const was = readItems(from, home).find((i) => i.id === id);
  if (!was) throw new Error('That pin isn’t on this moodboard any more.');
  const src = was.asset ? join(boardDir(from, home), was.asset) : undefined;
  const item = addItem(
    to,
    {
      ...was,
      ...(src && existsSync(src) && { file: src }),
      filed: { ...filed, from: from ?? 'account' },
    },
    home,
  );
  removeItem(from, id, home);
  return { item, was };
}

/**
 * Gives every link on a board that has no `linkKind` yet one from its address (no model call;
 * an address that doesn't say is a `page`). Older boards are filled in this way the first time
 * they're opened; a board with nothing to fill isn't written. Returns how many it filled.
 */
export function backfillLinkKinds(key: BoardKey, home = inloopHome()): number {
  if (!readItems(key, home).some((i) => i.kind === 'link' && !i.linkKind)) return 0;
  return changeBoard(
    key,
    (items) => {
      let n = 0;
      for (const [at, i] of items.entries())
        if (i.kind === 'link' && !i.linkKind) {
          items[at] = { ...i, linkKind: linkKindFor(i.url) };
          n++;
        }
      return n;
    },
    home,
  );
}

// ── pictures ─────────────────────────────────────────────────────────────────────────────────

export function assetPath(key: BoardKey, item: MoodItem, home = inloopHome()): string | undefined {
  return item.asset ? join(boardDir(key, home), item.asset) : undefined;
}

export function thumbPath(key: BoardKey, item: MoodItem, home = inloopHome()): string {
  return join(boardDir(key, home), 'assets', 'thumbs', `${item.id}.jpg`);
}

/**
 * A small JPEG of a picture or PDF (its first page), with macOS's own `sips`, for the board and
 * for Claude's sorting. Best effort: without `sips` (Linux CI) or for a file it can't read,
 * there's no thumb and the board shows the original when it's small.
 */
export function makeThumb(key: BoardKey, item: MoodItem, home = inloopHome()): string | undefined {
  const src = assetPath(key, item, home);
  if (!src || !existsSync(src) || process.platform !== 'darwin') return undefined;
  const ext = extname(src).slice(1);
  if (!IMAGE_EXTS.has(ext) && ext !== 'pdf') return undefined;
  const out = thumbPath(key, item, home);
  if (existsSync(out)) return out;
  try {
    mkdirSync(dirname(out), { recursive: true });
    execFileSync(
      'sips',
      ['-Z', '640', '-s', 'format', 'jpeg', '-s', 'formatOptions', '72', src, '--out', out],
      { stdio: 'ignore', timeout: 15_000 },
    );
    return existsSync(out) ? out : undefined;
  } catch {
    rmSync(out, { force: true });
    return undefined;
  }
}

const MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};

/**
 * A pin's picture as a data URL, for the window (its pictures are data URLs only): the thumb,
 * or the original when it's small enough and the browser can show it. `full`: the original, up
 * to 8 MB.
 */
export function imageData(
  key: BoardKey,
  item: MoodItem,
  full = false,
  home = inloopHome(),
): string | undefined {
  const src = assetPath(key, item, home);
  if (!src || !existsSync(src)) return undefined;
  const ext = extname(src).slice(1);
  const thumb = full ? undefined : (makeThumb(key, item, home) ?? undefined);
  if (thumb) return `data:image/jpeg;base64,${readFileSync(thumb).toString('base64')}`;
  const max = full ? 8 * 1024 * 1024 : 600 * 1024;
  const mime = MIME[ext];
  if (!mime || statSync(src).size > max) return undefined;
  return `data:${mime};base64,${readFileSync(src).toString('base64')}`;
}

// ── file helpers ─────────────────────────────────────────────────────────────────────────────

export function writeAtomic(file: string, data: string | Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

/** The brain's mkdir lock (brain.ts): atomic across processes, stale after 10 s. */
export function withLock<T>(lock: string, fn: () => T): T {
  const deadline = Date.now() + 5000;
  while (true) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000)
          rmSync(lock, { recursive: true, force: true });
      } catch {
        // Released between the failed mkdir and the stat; just retry.
      }
      if (Date.now() > deadline) throw new Error('the moodboard is busy; try again');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
