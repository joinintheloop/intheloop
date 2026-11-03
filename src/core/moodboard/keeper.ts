import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { watch } from 'chokidar';
import type {
  MoodAdd,
  MoodboardHome,
  MoodboardKey,
  MoodboardView,
  MoodChange,
  MoodPin,
} from '../../app/shared/ipc.js';
import { inloopHome } from '../config.js';
import { readAboutMe, sharedMemoryList } from '../project/brain.js';
import { openProject } from '../project/scaffold.js';
import { type FiledRecord, fileInbox, readFiled, rememberMove } from './filing.js';
import { inboxDir, readInbox } from './inbox.js';
import type { MoodModel } from './model.js';
import { LinkPreviews } from './previews.js';
import {
  addItem,
  backfillLinkKinds,
  boardChain,
  boardTitle,
  checkKey,
  editItem,
  imageData,
  listBoards,
  loopExists,
  MAX_FILE_BYTES,
  type MoodItem,
  MoodKind,
  moveItem,
  type NewItem,
  readItems,
  removeItem,
} from './store.js';
import { readSummary, summarize, summaryDue } from './summary.js';
import type { Unfurl } from './unfurl.js';

/**
 * The moodboards as the app runs them (ADR-056): the window's methods, and the two background
 * jobs. Filing runs when the app starts and whenever a save lands in the inbox (a phone save, a
 * file another process wrote); a board's summary is written a little after it changes enough,
 * so a burst of drops costs one reading.
 */

export interface KeeperOptions {
  /** Something changed: the window reloads what it shows. */
  onChange: () => void;
  /** Claude, for sorting and summaries; absent means nothing is sorted or read (tests). */
  model?: () => MoodModel;
  home?: () => string;
  log?: (line: string) => void;
  /** How long after a change a board is read again. */
  summaryDelayMs?: number;
  /** How long after a save the inbox is filed (saves come in bursts). */
  fileDelayMs?: number;
  /**
   * A save from a phone (the app or the share sheet) was filed: where, and why. The service
   * sends it on as a `moodboard-filed` event, which reaches the phone that saved it.
   */
  onFiled?: (r: FiledRecord) => void;
  /**
   * Reads a link's page for its preview (ADR-068). Links are read in the background once the
   * keeper is started (the app), with the real reader unless this is given; tests that don't
   * start it read nothing unless they give one.
   */
  unfurl?: Unfurl;
}

/** After a failed sort, the next try waits this long unless a new save arrives. */
const RETRY_MS = 10 * 60_000;

export class MoodboardKeeper {
  private fileTimer?: NodeJS.Timeout;
  private filing?: Promise<void>;
  private again = false;
  private lastError?: string;
  private summaryTimers = new Map<string, NodeJS.Timeout>();
  private reading = new Set<string>();
  private watcher?: ReturnType<typeof watch>;
  /** Background filing and reading only once started (the app); tests call methods directly. */
  private started = false;
  /** Links' previews, read in the background (ADR-068). */
  readonly previews: LinkPreviews;

  constructor(private opts: KeeperOptions) {
    this.previews = new LinkPreviews({
      home: () => this.home,
      ...(opts.unfurl && { unfurl: opts.unfurl }),
      onPreview: () => this.opts.onChange(),
      ...(opts.log && { log: opts.log }),
    });
  }

  private get home(): string {
    return this.opts.home?.() ?? inloopHome();
  }

  /** Starts watching the inbox, and files what's already there. */
  start(): void {
    if (this.started) return;
    this.started = true;
    const dir = inboxDir(this.home);
    mkdirSync(dir, { recursive: true });
    this.watcher = watch(dir, { ignoreInitial: true, depth: 0 }).on('add', (p) => {
      if (p.endsWith('.json')) this.fileSoon();
    });
    this.fileSoon(500);
    // Readings that were due when the app last closed (a summary waits 20 s after a change).
    for (const b of listBoards(this.home)) this.summarySoon(b.key, 5000);
  }

  stop(): void {
    this.started = false;
    void this.watcher?.close();
    clearTimeout(this.fileTimer);
    for (const t of this.summaryTimers.values()) clearTimeout(t);
    this.summaryTimers.clear();
  }

  /** A save reached the inbox. */
  saved(): void {
    this.opts.onChange();
    this.fileSoon();
  }

  /** Files the inbox a moment from now; one pass at a time, and one more if asked meanwhile. */
  fileSoon(ms = this.opts.fileDelayMs ?? 1500): void {
    if (!this.started) return;
    clearTimeout(this.fileTimer);
    this.fileTimer = setTimeout(() => void this.fileNow(), ms);
  }

  async fileNow(): Promise<void> {
    if (this.filing) {
      this.again = true;
      return this.filing;
    }
    if (!readInbox(this.home).length) return;
    // Held until this pass is over, and cleared only by it (Codex review: a pass that ended
    // before its first await used to leave a settled promise here, and no save was filed again).
    const run = this.fileOnce();
    this.filing = run;
    try {
      await run;
    } finally {
      if (this.filing === run) this.filing = undefined;
      if (this.again) {
        this.again = false;
        this.fileSoon(200);
      }
    }
  }

  private async fileOnce(): Promise<void> {
    try {
      const r = await fileInbox({
        home: this.home,
        ...(this.opts.model && { model: this.opts.model() }),
      });
      this.lastError = r.error;
      if (r.filed.length)
        this.opts.log?.(
          `[moodboard] filed ${r.filed.length} (${r.costUsd.toFixed(4)} USD)${r.error ? `; ${r.error}` : ''}`,
        );
      for (const b of r.boards) {
        this.summarySoon(b);
        this.previewSoon(b);
      }
      for (const f of r.filed) if (f.from !== 'mac') this.opts.onFiled?.(f);
      if (r.filed.length || r.error) this.opts.onChange();
      if (r.error && r.waiting) {
        clearTimeout(this.fileTimer);
        this.fileTimer = setTimeout(() => void this.fileNow(), RETRY_MS);
      }
    } catch (err) {
      this.lastError = (err as Error).message;
      this.opts.log?.(`[moodboard] filing: ${(err as Error).message}`);
    }
  }

  /**
   * Reads the previews of a board's links that have none yet, a few at a time, in the background
   * (ADR-068): once started, or when a reader was given.
   */
  previewSoon(key: MoodboardKey): void {
    if (!this.started && !this.opts.unfurl) return;
    this.previews.board(key);
  }

  /** Reads a board again a little after it changed, if it changed enough. */
  summarySoon(key: MoodboardKey, ms = this.opts.summaryDelayMs ?? 20_000): void {
    if (!this.opts.model || !this.started) return;
    const id = key ?? '';
    clearTimeout(this.summaryTimers.get(id));
    this.summaryTimers.set(
      id,
      setTimeout(() => {
        this.summaryTimers.delete(id);
        if (summaryDue(key, this.home)) void this.read(key, false);
      }, ms),
    );
  }

  private async read(key: MoodboardKey, force: boolean): Promise<void> {
    const id = key ?? '';
    if (this.reading.has(id) || !this.opts.model) return;
    this.reading.add(id);
    this.opts.onChange();
    try {
      await summarize(key, { model: this.opts.model(), home: this.home, force });
    } catch (err) {
      this.opts.log?.(`[moodboard] summary: ${(err as Error).message}`);
    } finally {
      this.reading.delete(id);
      this.opts.onChange();
    }
  }

  // ── the window's methods ───────────────────────────────────────────────────────────────

  overview(): MoodboardHome {
    const home = this.home;
    return {
      boards: listBoards(home).map((b) => ({
        key: b.key,
        title: b.title,
        level: b.level,
        ...(b.parent && { parent: b.parent }),
        count: b.count,
      })),
      inbox: {
        waiting: readInbox(home).map((e) => ({
          id: e.id,
          kind: e.kind,
          ...((e.title || e.text) && { title: (e.title || e.text || '').slice(0, 120) }),
          savedAt: e.savedAt,
          from: e.from,
        })),
        filed: readFiled(home).slice(0, 40),
        sorting: Boolean(this.filing),
        ...(this.lastError && { error: this.lastError }),
      },
    };
  }

  view(raw: unknown): MoodboardView {
    const key = keyOf(raw);
    const home = this.home;
    if (key !== null && !loopExists(key, home)) throw new Error('That loop isn’t here any more.');
    const s = readSummary(key, home);
    const chain = boardChain(key, home);
    const level = key === null ? 'account' : chain.length === 3 ? 'sub' : 'loop';
    // A sub-loop shows its loop's pins too, after its own; the account's stay on its own board.
    const parent = level === 'sub' ? (chain[1] as string) : undefined;
    // Links pinned before links had kinds get one now, from their address (no model call).
    for (const k of parent ? [key, parent] : [key]) {
      try {
        backfillLinkKinds(k, home);
      } catch (err) {
        // A busy board is filled in next time; showing it matters more.
        this.opts.log?.(`[moodboard] backfill: ${(err as Error).message}`);
      }
      // And links without a preview get one, a few each time the board is shown.
      this.previewSoon(k);
    }
    const parentTitle = parent ? boardTitle(parent, home) : '';
    return {
      key,
      title: boardTitle(key, home),
      level,
      pins: readItems(key, home).map((i) => pinOf(i)),
      ...(parent && {
        fromAbove: readItems(parent, home).map((i) => ({
          ...pinOf(i),
          inheritedFrom: { key: parent, title: parentTitle },
        })),
      }),
      ...(s && {
        summary: {
          oneLine: s.oneLine,
          style: s.style,
          palette: s.palette,
          references: s.references,
          avoid: s.avoid,
          at: s.at,
          due: summaryDue(key, home),
        },
      }),
      ...(this.reading.has(key ?? '') && { reading: true }),
      words: wordsFor(key, home),
      inherits: chain
        .slice(1)
        .map((k) => ({ key: k, title: boardTitle(k, home), count: readItems(k, home).length })),
    };
  }

  image(rawKey: unknown, id: unknown, full: unknown): string | null {
    const key = keyOf(rawKey);
    const item = readItems(key, this.home).find((i) => i.id === id);
    return (item && imageData(key, item, full === true, this.home)) ?? null;
  }

  add(rawKey: unknown, raw: unknown): MoodPin {
    const key = keyOf(rawKey);
    if (key !== null && !loopExists(key, this.home))
      throw new Error('That loop isn’t here any more.');
    const a = (raw ?? {}) as MoodAdd;
    const kind = MoodKind.safeParse(a.kind);
    if (!kind.success) throw new Error('Not something a moodboard can hold.');
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
    let bytes: Buffer | undefined;
    if (typeof a.base64 === 'string' && a.base64) {
      if (a.base64.length > Math.ceil((MAX_FILE_BYTES * 4) / 3) + 8)
        throw new Error('That file is over 25 MB.');
      bytes = Buffer.from(a.base64.replace(/^data:[^,]*,/, ''), 'base64');
    }
    const item = addItem(
      key,
      {
        kind: kind.data,
        addedBy: 'you',
        ...(str(a.title, 300) && { title: str(a.title, 300) }),
        ...(str(a.why, 500) && { why: str(a.why, 500) }),
        ...(str(a.text, 5000) && { text: str(a.text, 5000) }),
        ...(str(a.url, 2000) && { url: str(a.url, 2000) }),
        ...(str(a.color, 20) && { color: str(a.color, 20) }),
        ...(str(a.name, 200) && { name: str(a.name, 200) }),
        ...(bytes && { bytes }),
      },
      this.home,
    );
    this.changed(key);
    if (item.kind === 'link') this.previewSoon(key);
    return pinOf(item);
  }

  /**
   * Pins something another part of the app already checked (a kept brain-dump proposal,
   * ADR-069), the same way `add` does: the window hears of it and Claude reads the board again.
   */
  pin(key: MoodboardKey, input: NewItem): MoodPin {
    if (key !== null && !loopExists(key, this.home))
      throw new Error('That loop isn’t here any more.');
    const item = addItem(key, input, this.home);
    this.changed(key);
    return pinOf(item);
  }

  change(rawKey: unknown, raw: unknown): MoodboardView {
    const key = keyOf(rawKey);
    const c = (raw ?? {}) as MoodChange;
    const id = typeof c.id === 'string' ? c.id : '';
    switch (c.op) {
      case 'edit':
        editItem(
          key,
          id,
          {
            ...(typeof c.title === 'string' && { title: c.title }),
            ...(typeof c.why === 'string' && { why: c.why }),
            ...(typeof c.text === 'string' && { text: c.text }),
          },
          this.home,
        );
        break;
      case 'remove':
        if (!removeItem(key, id, this.home))
          throw new Error('That pin isn’t on this moodboard any more.');
        this.changed(key);
        break;
      case 'move': {
        const to = keyOf(c.to);
        if (to !== null && !loopExists(to, this.home))
          throw new Error('That loop isn’t here any more.');
        const { item, was } = moveItem(
          key,
          id,
          to,
          { by: 'you', at: new Date().toISOString() },
          this.home,
        );
        rememberMove({ ...item, ...(was.filed && { filed: was.filed }) }, key, to, this.home);
        this.changed(key);
        this.changed(to);
        this.previewSoon(to);
        break;
      }
      default:
        throw new Error('Not a moodboard change.');
    }
    return this.view(key);
  }

  /** Read the board again now (the Refresh on "What this moodboard says"). */
  async readNow(rawKey: unknown): Promise<MoodboardView> {
    const key = keyOf(rawKey);
    await this.read(key, true);
    return this.view(key);
  }

  private changed(key: MoodboardKey): void {
    this.opts.onChange();
    this.summarySoon(key);
  }
}

function keyOf(raw: unknown): MoodboardKey {
  return checkKey(raw === null || raw === undefined || raw === '' ? null : (raw as string));
}

export function pinOf(i: MoodItem): MoodPin {
  const { asset, preview, ...rest } = i;
  // A link's preview, as the card needs it (ADR-068): when and whether the read worked stay here.
  const look = preview && {
    ...(preview.site && { site: preview.site }),
    ...(preview.description && { description: preview.description }),
    ...(preview.w && preview.h && { w: preview.w, h: preview.h }),
  };
  return {
    ...rest,
    ...(asset && /\.(jpe?g|png|gif|webp|heic|pdf)$/i.test(asset) && { picture: true }),
    ...(look && Object.keys(look).length > 0 && { preview: look }),
  };
}

/** The older brain files, as the board's words (ADR-017, ADR-032): shown, not changed here. */
function wordsFor(key: MoodboardKey, home: string): MoodboardView['words'] {
  if (key === null) {
    const about = readAboutMe(home)
      .replace(/^# About me\s*/, '')
      .split('\n')
      .map((l) => l.trim())
      .filter(
        (l) =>
          l &&
          !l.startsWith('Anything Claude should know') &&
          !l.startsWith('good at, what to avoid'),
      );
    const memories = existsSync(join(home, 'brain')) ? sharedMemoryList(home) : [];
    return [
      ...(about.length ? [{ label: 'About you', lines: about.slice(0, 12) }] : []),
      ...(memories.length
        ? [
            {
              label: 'Claude will remember',
              lines: memories
                .slice(0, 12)
                .map((m) => (m.kind === 'dont' ? `Don’t: ${m.text}` : m.text)),
            },
          ]
        : []),
    ];
  }
  try {
    const store = openProject(key, home);
    const notes = store.notes().map((n) => n.text);
    const description = store.info().description;
    return [
      ...(description ? [{ label: 'What you said when you started', lines: [description] }] : []),
      ...(notes.length ? [{ label: 'Notes Claude keeps', lines: notes.slice(0, 12) }] : []),
    ];
  } catch {
    return [];
  }
}
