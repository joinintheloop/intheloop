import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type {
  BrainView,
  CharterView,
  FeaturedCard,
  GoogleExport,
  MoodboardHome,
  MoodboardView,
  MoodPin,
  PhoneStatus,
  ProjectSummary,
  Starter,
  StartingReview,
  VoiceSettings,
} from '../app/shared/ipc.js';
import { CLAUDE_VOICES } from '../app/shared/ipc.js';
import { inloopHome } from '../core/config.js';
import { HOST_MODELS } from '../core/host-model.js';
import {
  assetPath,
  type BoardKey,
  boardDir,
  IMAGE_EXTS,
  makeThumb,
  readItems,
} from '../core/moodboard/store.js';
import {
  DUMP_MAX,
  type OuterDumpView,
  type OuterView,
  PROPOSAL_MAX,
} from '../core/outer/shared.js';
import type { Item } from '../core/project/items.js';
import {
  INVOLVE_INFO,
  INVOLVES,
  ROLE_INFO,
  ROLES,
  STEP_INFO,
  STEPS,
} from '../core/project/roles.js';
import type { ProjectStore } from '../core/project/store.js';
import type { VisualView } from '../core/visual/shared.js';
import type { SayAs } from '../core/voice/say-as.js';
import type {
  BoardSnapshot,
  CatalogSnapshot,
  LoopPlan,
  LoopSnapshot,
  MoodboardsSnapshot,
  MoodInboxItem,
  PhoneCharter,
  PhoneDecision,
  PhoneExport,
  PhoneFeedback,
  PhoneListed,
  PhoneOuterDump,
  PhoneOuterView,
  PhonePin,
  PhoneStartingReview,
  PinPicture,
  SettingsSnapshot,
} from './protocol.js';
import { loopSummary, phoneVisualView } from './snapshots.js';
import { WorkViews } from './work-view.js';

/**
 * Everything the phone needs to do what the Mac window does (ADR-067, docs/phone/PARITY.md):
 * the new snapshots (moodboards, a board, the catalog, settings, a loop's detail) and the
 * handlers for the new calls. Each wraps a service method the window already uses, with the
 * phone's own checks on top: arguments parsed strictly per method (a field the window may send
 * but the phone may not, like a file's bytes or the presenter style, is refused or dropped),
 * results reshaped so no path or local address leaves the Mac, and pictures as small JPEGs.
 */

/** What these need from the service: its dispatcher, as the hub has it. */
export interface ParityService {
  call(method: string, args: unknown[]): Promise<unknown>;
  summary(name: string): Promise<ProjectSummary>;
}

/** Which snapshot a write made stale, so the hub sends a fresh one. */
export type Stale =
  | { name: 'home' }
  | { name: 'loop'; project: string }
  | { name: 'moodboards' }
  | { name: 'board'; board: string | null }
  | { name: 'settings' }
  | { name: 'catalog' };

export interface ParityOutcome {
  result: unknown;
  stale: Stale[];
}

/** How the call reached the Mac: pictures are sized for it. */
export type Route = 'lan' | 'connect';

const clip = (s: string | undefined, max: number) => (s ?? '').slice(0, max);
const opt = <T>(v: T | undefined | null | '' | false) => (v ? v : undefined);

// ── pictures ─────────────────────────────────────────────────────────────────────────────

/** A board's thumbnails share this many characters of data URL (Connect's 700 KB, sealed). */
export const BOARD_THUMB_BUDGET = 360_000;
/** One pin's thumb: about 200 px on the long side. */
const THUMB = { px: 200, quality: 50 };
/**
 * A pin's picture through Connect: a 64 KB receipt holds the JPEG as base64 inside JSON, sealed
 * and base64'd again (×1.78 in all), so about 30 KB of JPEG. On the Wi-Fi, 900 KB.
 */
export const PIN_BYTES: Record<Route, number> = { connect: 30_000, lan: 900_000 };
/** The picture sheet's pictures, in all (ADR-080): what a Connect receipt holds, with room. */
const VISUAL_BYTES: Record<Route, number> = { connect: 36_000, lan: 400_000 };
/** A photo for a loop's picture, as base64: about 40 KB of JPEG through Connect, 1.5 MB on Wi-Fi. */
const PHOTO_CHARS: Record<Route, number> = { connect: 56_000, lan: 2_100_000 };
/** `visual:set`'s change, as the phone may send it. */
const VisualSet = z.discriminatedUnion('op', [
  z.object({ op: z.literal('pick'), id: z.string().regex(/^[a-d]$/) }).strict(),
  z.object({ op: z.literal('color'), color: z.string().max(20) }).strict(),
  z.object({ op: z.literal('emoji'), emoji: z.string().min(1).max(16) }).strict(),
  z.object({ op: z.literal('photo'), image: z.string().min(1).max(2_200_000) }).strict(),
  z.object({ op: z.literal('lock'), locked: z.boolean() }).strict(),
  z.object({ op: z.literal('redo'), note: z.string().max(300).optional() }).strict(),
  z.object({ op: z.literal('claude') }).strict(),
]);
const PIN_STEPS: Record<Route, { px: number; quality: number }[]> = {
  connect: [
    { px: 720, quality: 55 },
    { px: 560, quality: 45 },
    { px: 420, quality: 40 },
    { px: 300, quality: 35 },
  ],
  lan: [
    { px: 1600, quality: 72 },
    { px: 1200, quality: 60 },
    { px: 800, quality: 50 },
  ],
};

/**
 * A JPEG of `src` at most `px` on its long side, cached at `out`, with macOS's `sips` (as the
 * board's own thumbs are made), without blocking the service (a meeting may be running).
 * Undefined without `sips` (Linux CI) or for a file it can't read.
 */
export function phoneJpeg(
  src: string,
  out: string,
  px: number,
  quality: number,
): Promise<Buffer | undefined> {
  // One conversion per output at a time: two snapshots built together asked for the same thumb,
  // and one's rename failed and deleted the other's finished file (Codex review of #115, P2).
  const running = converting.get(out);
  if (running) return running;
  const p = convert(src, out, px, quality).finally(() => converting.delete(out));
  converting.set(out, p);
  return p;
}

const converting = new Map<string, Promise<Buffer | undefined>>();

async function convert(
  src: string,
  out: string,
  px: number,
  quality: number,
): Promise<Buffer | undefined> {
  if (process.platform !== 'darwin' || !existsSync(src)) return undefined;
  const tmp = `${out}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp.jpg`;
  try {
    if (!existsSync(out) || statSync(out).mtimeMs < statSync(src).mtimeMs) {
      mkdirSync(dirname(out), { recursive: true });
      await run(
        'sips',
        [
          '-Z',
          String(px),
          '-s',
          'format',
          'jpeg',
          '-s',
          'formatOptions',
          String(quality),
          src,
          '--out',
          tmp,
        ],
        { timeout: 15_000 },
      );
      // Renamed into place, so a half-written file is never read as a thumb.
      renameSync(tmp, out);
    }
    return existsSync(out) ? readFileSync(out) : undefined;
  } catch {
    // Only this conversion's own file: the cached thumb may be another's good output.
    rmSync(tmp, { force: true });
    return undefined;
  }
}

const run = promisify(execFile);

const dataUrl = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;

/** Where a pin's picture comes from: the board's own 640 px thumb if there is one (a PDF's first page), else the file. */
function pictureSource(key: BoardKey, item: ReturnType<typeof readItems>[number], home: string) {
  const src = assetPath(key, item, home);
  if (!src || !existsSync(src)) return undefined;
  const ext = src.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'pdf') return makeThumb(key, item, home);
  return IMAGE_EXTS.has(ext) ? src : undefined;
}

function phoneDir(key: BoardKey, home: string) {
  return join(boardDir(key, home), 'assets', 'thumbs', 'phone');
}

// ── moodboards ───────────────────────────────────────────────────────────────────────────

const Key = z.union([z.null(), z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/)]);
const keyArg = (v: unknown): BoardKey => {
  const r = Key.safeParse(v === undefined || v === '' ? null : v);
  if (!r.success) throw new Error('not a moodboard');
  return r.data;
};

/** When the board last changed: its pins, or Claude's "What this moodboard says" (so a reading
 * that finishes after the board went out is republished through Connect, and re-read). */
function boardUpdatedAt(key: BoardKey, home: string): string | undefined {
  let newest = 0;
  for (const f of ['items.json', 'summary.json']) {
    try {
      newest = Math.max(newest, statSync(join(boardDir(key, home), f)).mtimeMs);
    } catch {
      // Not there yet.
    }
  }
  return newest ? new Date(newest).toISOString() : undefined;
}

function pinOf(p: MoodPin): PhonePin {
  return {
    id: p.id,
    kind: clip(p.kind, 20),
    ...(opt(p.title) && { title: clip(p.title, 300) }),
    ...(opt(p.why) && { why: clip(p.why, 500) }),
    ...(opt(p.text) && { text: clip(p.text, 2000) }),
    // Links only: a pin's url is the web address it came from, never a file.
    ...(p.url && /^https?:\/\//i.test(p.url) && { url: clip(p.url, 2000) }),
    ...(opt(p.linkKind) && { linkKind: clip(p.linkKind, 20) }),
    ...(opt(p.color) && { color: clip(p.color, 20) }),
    ...(opt(p.name) && { name: clip(p.name, 200) }),
    addedBy: clip(p.addedBy, 10),
    addedAt: p.addedAt,
    ...(p.picture && { picture: true }),
    ...(p.preview && {
      preview: {
        ...(opt(p.preview.site) && { site: clip(p.preview.site, 120) }),
        ...(opt(p.preview.description) && { description: clip(p.preview.description, 400) }),
        ...(p.preview.w &&
          p.preview.h && {
            w: Math.min(Math.round(p.preview.w), 100_000),
            h: Math.min(Math.round(p.preview.h), 100_000),
          }),
      },
    }),
    ...(p.filed && {
      filed: {
        by: clip(p.filed.by, 10),
        ...(p.filed.reason && { reason: clip(p.filed.reason, 300) }),
        at: p.filed.at,
      },
    }),
    ...(p.inheritedFrom && {
      inheritedFrom: { key: p.inheritedFrom.key, title: clip(p.inheritedFrom.title, 200) },
    }),
  };
}

function inboxItem(i: Record<string, unknown>): MoodInboxItem {
  const s = (k: string, max: number) =>
    typeof i[k] === 'string' && i[k] ? { [k]: (i[k] as string).slice(0, max) } : {};
  return {
    id: String(i.id).slice(0, 80),
    kind: String(i.kind ?? '').slice(0, 20),
    from: String(i.from ?? '').slice(0, 10),
    ...s('title', 200),
    ...s('savedAt', 40),
    ...('board' in i && { board: (i.board as string | null) ?? null }),
    ...s('boardTitle', 200),
    ...s('by', 10),
    ...s('reason', 300),
    ...s('at', 40),
    ...('movedTo' in i &&
      i.movedTo !== undefined && { movedTo: (i.movedTo as string | null) ?? null }),
  };
}

export class PhoneParity {
  private home: () => string;
  /** The work at phone width, outside a meeting (`work:view`, `work:point`), and the shelf's thumbs. */
  readonly views: WorkViews;

  constructor(
    private service: ParityService,
    opts: {
      home?: () => string;
      log?: (line: string) => void;
      views?: WorkViews;
      /** Snapshots made stale outside a call (new shelf thumbnails). */
      onStale?: (refs: Stale[]) => void;
    } = {},
  ) {
    this.home = opts.home ?? (() => inloopHome());
    this.log = opts.log;
    this.views =
      opts.views ??
      new WorkViews({
        ...(opts.log && { log: opts.log }),
        onThumbs: (project) => opts.onStale?.([{ name: 'loop', project }]),
      });
    this.onStale = opts.onStale;
  }
  private log?: (line: string) => void;
  private onStale?: (refs: Stale[]) => void;
  /** About me's check and write, one at a time, so two phones' edits can't both pass. */
  private aboutMe: Promise<unknown> = Promise.resolve();

  /** The Moodboard tab: every board (with a cover) and the inbox. */
  async moodboards(): Promise<MoodboardsSnapshot> {
    const home = this.home();
    const o = (await this.service.call('moodboard:home', [])) as MoodboardHome;
    let covers = 0;
    const boards = [];
    for (const b of o.boards.slice(0, 200)) {
      const cover = covers < 40 ? await this.cover(b.key, home) : undefined;
      if (cover) covers++;
      boards.push({ b, cover });
    }
    return {
      boards: boards.map(({ b, cover }) => {
        const updatedAt = boardUpdatedAt(b.key, home);
        return {
          key: b.key,
          title: clip(b.title, 200),
          level: b.level,
          ...(b.parent && { parent: b.parent }),
          count: b.count,
          ...(cover && { cover }),
          ...(updatedAt && { updatedAt }),
        };
      }),
      inbox: {
        waiting: o.inbox.waiting.slice(0, 100).map((w) => inboxItem({ ...w })),
        filed: o.inbox.filed.slice(0, 40).map((f) => inboxItem({ ...f, savedAt: undefined })),
        sorting: o.inbox.sorting,
        ...(o.inbox.error && { error: clip(o.inbox.error, 300) }),
      },
    };
  }

  /** The newest picture on a board, small. */
  private async cover(key: BoardKey, home: string): Promise<string | undefined> {
    // Newest first: the first picture that makes a thumb.
    for (const item of readItems(key, home)) {
      // A link whose page only had an icon (ADR-068) is no board's cover.
      const p = item.preview;
      if (item.kind === 'link' && (!p?.w || !p.h || Math.max(p.w, p.h) < 300)) continue;
      const t = await this.thumb(key, item, home);
      if (t) return t;
    }
    return undefined;
  }

  private async thumb(
    key: BoardKey,
    item: ReturnType<typeof readItems>[number],
    home: string,
  ): Promise<string | undefined> {
    const src = pictureSource(key, item, home);
    if (!src) return undefined;
    const jpeg = await phoneJpeg(
      src,
      join(phoneDir(key, home), `${item.id}-${THUMB.px}.jpg`),
      THUMB.px,
      THUMB.quality,
    );
    const url = jpeg && dataUrl(jpeg);
    return url && url.length <= 40_000 ? url : undefined;
  }

  /** One board: its pins (newest first get a thumb, within the budget), summary and words. */
  async board(rawKey: unknown): Promise<BoardSnapshot> {
    const key = keyArg(rawKey);
    const home = this.home();
    const v = (await this.service.call('moodboard:view', [key])) as MoodboardView;
    const items = new Map(readItems(key, home).map((i) => [i.id, i]));
    let budget = BOARD_THUMB_BUDGET;
    const withThumbs = async (pins: MoodPin[], from: BoardKey) => {
      const parentItems =
        from === key ? items : new Map(readItems(from, home).map((i) => [i.id, i]));
      const out: PhonePin[] = [];
      for (const p of pins) {
        const pin = pinOf(p);
        const item = parentItems.get(p.id);
        if (p.picture && item && budget > 0) {
          const t = await this.thumb(from, item, home);
          if (t && t.length <= budget) {
            budget -= t.length;
            pin.thumb = t;
          }
        }
        out.push(pin);
      }
      return out;
    };
    // Newest first (as the board keeps them), so the thumbs the budget allows go to what the
    // person saved last.
    const own = v.pins;
    const kept = own.slice(0, 300);
    const above = v.fromAbove?.slice(0, 300);
    const parentKey = v.fromAbove?.[0]?.inheritedFrom?.key ?? null;
    const pins = await withThumbs(kept, key);
    const fromAbove = above && (await withThumbs(above, parentKey));
    return {
      key: v.key,
      title: clip(v.title, 200),
      level: v.level,
      pins,
      ...(fromAbove && { fromAbove }),
      ...(own.length > kept.length && { more: own.length - kept.length }),
      ...(v.summary && {
        summary: {
          oneLine: clip(v.summary.oneLine, 300),
          style: clip(v.summary.style, 1000),
          palette: v.summary.palette.slice(0, 12).map((c) => clip(c, 20)),
          references: clip(v.summary.references, 1000),
          avoid: clip(v.summary.avoid, 1000),
          at: v.summary.at,
          due: v.summary.due,
        },
      }),
      ...(v.reading && { reading: true }),
      words: v.words.slice(0, 6).map((w) => ({
        label: clip(w.label, 80),
        lines: w.lines.slice(0, 60).map((l) => clip(l, 500)),
      })),
      inherits: v.inherits
        .slice(0, 3)
        .map((i) => ({ key: i.key, title: clip(i.title, 200), count: i.count })),
    };
  }

  /** A pin's picture, as large as the route carries: `thumb` is the board's small one. */
  async pin(rawKey: unknown, rawId: unknown, size: unknown, route: Route): Promise<PinPicture> {
    const key = keyArg(rawKey);
    const id = z.string().min(1).max(80).parse(rawId);
    const home = this.home();
    const item = readItems(key, home).find((i) => i.id === id);
    if (!item) throw new Error('That pin isn’t on this moodboard any more.');
    const src = pictureSource(key, item, home);
    if (!src) throw new Error('That pin has no picture.');
    if (size === 'thumb') {
      const t = await this.thumb(key, item, home);
      if (!t) throw new Error('That picture couldn’t be made smaller.');
      return { id, jpeg: t };
    }
    for (const step of PIN_STEPS[route]) {
      const jpeg = await phoneJpeg(
        src,
        join(phoneDir(key, home), `${item.id}-${step.px}q${step.quality}.jpg`),
        step.px,
        step.quality,
      );
      if (jpeg && jpeg.length <= PIN_BYTES[route]) return { id, jpeg: dataUrl(jpeg) };
    }
    throw new Error('That picture couldn’t be made small enough to send.');
  }

  // ── the catalog ────────────────────────────────────────────────────────────────────────

  async catalog(): Promise<CatalogSnapshot> {
    const charter = this.choices();
    const [starters, featured, past] = await Promise.all([
      this.service.call('projects:starters', []) as Promise<Starter[]>,
      (this.service.call('starting:featured', []) as Promise<FeaturedCard[]>).catch(() => []),
      (this.service.call('pastwork:available', []) as Promise<{ available: boolean }>).catch(
        () => ({ available: false }),
      ),
    ]);
    return {
      starters: starters.slice(0, 60).map((s) => ({
        id: s.id,
        label: clip(s.label, 80),
        blurb: clip(s.blurb, 500),
        ...(s.author && { author: clip(s.author, 80) }),
        source: s.source,
        lengthMinutes: Math.round(s.lengthMinutes),
        frequency: clip(s.frequency, 40),
        ...(s.role && {
          role: { id: s.role.id, label: clip(s.role.label, 80), step: clip(s.role.step, 80) },
        }),
        ...(s.deliverable && { deliverable: clip(s.deliverable, 300) }),
        ...(s.promise && { promise: clip(s.promise, 300) }),
        ...(s.after && { after: clip(s.after, 300) }),
      })),
      featured: featured.slice(0, 40).map((f) => ({
        id: f.id,
        repo: clip(f.repo, 200),
        name: clip(f.name, 200),
        promise: clip(f.promise, 300),
        ...(f.after && { after: clip(f.after, 300) }),
        ...(f.picture &&
          f.picture.length <= 60_000 &&
          /^data:image\/(jpeg|png);base64,/.test(f.picture) && { picture: f.picture }),
        reviewed: { by: clip(f.reviewed.by, 80), date: clip(f.reviewed.date, 40) },
      })),
      choices: charter,
      pastWork: past.available,
    };
  }

  /** The charter's choices: the same for every loop (roles.ts). */
  private choices(): CatalogSnapshot['choices'] {
    return {
      roles: ROLES.map((id) => ({
        id,
        label: clip(ROLE_INFO[id].label, 80),
        line: clip(ROLE_INFO[id].line, 300),
        step: ROLE_INFO[id].step,
        involve: ROLE_INFO[id].involve,
      })),
      steps: STEPS.map((id) => ({
        id,
        label: clip(STEP_INFO[id].label, 80),
        line: clip(STEP_INFO[id].line, 300),
      })),
      involves: INVOLVES.map((id) => ({
        id,
        label: clip(INVOLVE_INFO[id].label, 80),
        line: clip(INVOLVE_INFO[id].line, 300),
      })),
    };
  }

  // ── settings ───────────────────────────────────────────────────────────────────────────

  async settings(mac: string): Promise<SettingsSnapshot> {
    const [me, about, brain, voice, phones, says] = await Promise.all([
      this.service.call('me:get', []) as Promise<{ name: string }>,
      this.service.call('brain:get', []) as Promise<string>,
      this.service.call('brain:view', []) as Promise<BrainView>,
      this.service.call('voice:get', []) as Promise<VoiceSettings>,
      (this.service.call('phone:list', []) as Promise<PhoneStatus>).catch(() => undefined),
      (this.service.call('says:list', []) as Promise<SayAs[]>).catch(() => [] as SayAs[]),
    ]);
    return {
      mac: clip(mac, 80),
      me: { name: clip(me.name, 120) },
      aboutMe: clip(about, 20_000),
      aboutMeRev: aboutMeRev(about),
      memories: brain.memories.slice(0, 300).map((m) => ({
        id: m.id,
        kind: m.kind,
        text: clip(m.text, 1000),
        from: clip(m.from, 80),
        // A learned preference behind the words: Undo after a forget puts it back too.
        ...(m.key && { key: clip(m.key, 80) }),
        ...(m.value !== undefined && { value: clip(m.value, 500) }),
      })),
      loops: brain.loops
        .slice(0, 200)
        .map((l) => ({ name: l.name, title: clip(l.title, 200), leftOut: l.leftOut })),
      voice: {
        listening: voice.listening,
        speak: voice.speak,
        talk: voice.talk,
        claude: voice.claude,
        presenter: voice.presenter,
        naturalReady: voice.naturalReady,
        voices: CLAUDE_VOICES.map((v) => ({ id: v.id, name: v.name, blurb: v.blurb })),
        // ADR-076: which model hosts, and the choices. A phone shows the choice only when
        // `hosts` is here, so it never sends `host` to a Mac that doesn't know it. Another host
        // set up and agreed to on the Mac (ADR-101) is one more choice, in use or not: an older phone
        // shows it as it shows any choice, and picking a Claude goes back to Claude. Keys and
        // setting one up stay on the Mac.
        host: voice.otherHost ? voice.otherHost.kind : clip(voice.host, 40),
        hosts: [
          ...HOST_MODELS.map((m) => ({ id: m.id, name: m.name, blurb: m.blurb })),
          ...(voice.otherHosts ?? []).map((h) => ({
            id: h.kind,
            name: clip(h.name, 40),
            blurb: clip(`${h.model}, on your own key. Set up on the Mac.`, 80),
          })),
        ],
        // ADR-111: the phone's own voice says these words the corrected way too.
        says: (Array.isArray(says) ? says : [])
          .slice(0, 200)
          .map((e) => ({ word: clip(e.word, 60), like: clip(e.like, 80) })),
      },
      // The list only: pairing codes and approvals stay on the Mac.
      phones: (phones?.phones ?? []).slice(0, 20).map(
        (p): PhoneListed => ({
          id: p.id,
          name: clip(p.name, 40),
          ...(p.nickname && { nickname: clip(p.nickname, 40) }),
          ...(p.renamed && { renamed: true }),
          pairedAt: p.pairedAt,
          ...(p.lastSeen && { lastSeen: p.lastSeen }),
          connected: p.connected,
          away: p.away,
        }),
      ),
      connect: {
        on: phones?.connect.on ?? false,
        running: phones?.connect.running ?? false,
        ...(phones?.connect.lastSync && { lastSync: phones.connect.lastSync }),
      },
    };
  }

  // ── a loop, in detail ──────────────────────────────────────────────────────────────────

  /** The loop snapshot's ADR-067 parts: charter, plan, standard, decisions, feedback, exports. */
  async loopDetail(store: ProjectStore, project: string): Promise<Partial<LoopSnapshot>> {
    const [charter, exports] = await Promise.all([
      (this.service.call('charter:get', [project]) as Promise<CharterView>).catch((err: Error) => {
        this.log?.(`[phone] charter for ${project}: ${err.message}`);
        return undefined;
      }),
      (this.service.call('work:exports', [project]) as Promise<Record<string, GoogleExport>>).catch(
        () => ({}) as Record<string, GoogleExport>,
      ),
    ]);
    const standard = store.standard();
    return {
      ...(charter && { charter: phoneCharter(charter) }),
      plan: loopPlan(store),
      ...(standard && { standard: clip(standard, 4000) }),
      decisions: store
        .decisions()
        .slice(-100)
        .reverse()
        .map(
          (d): PhoneDecision => ({
            id: clip(d.id, 80),
            text: clip(d.text, 500),
            ...(d.attrs.mtg && { meeting: clip(d.attrs.mtg, 80) }),
          }),
        ),
      feedback: store
        .feedback()
        .slice(-50)
        .reverse()
        .map(
          (f): PhoneFeedback => ({
            id: clip(f.id, 80),
            text: clip(f.text, 1000),
            state: FEEDBACK_STATE[f.status],
            ...(f.attrs.mtg && { meeting: clip(f.attrs.mtg, 80) }),
          }),
        ),
      exports: Object.values(exports)
        .slice(0, 60)
        .map(
          (e): PhoneExport => ({
            path: clip(e.path, 300),
            app: clip(e.app, 40),
            url: clip(e.url, 500),
            exportedAt: e.exportedAt,
          }),
        ),
    };
  }

  // ── calls ──────────────────────────────────────────────────────────────────────────────

  /** One of the new calls. `undefined`: not one of these (the hub handles it). */
  async run(method: string, args: unknown[], route: Route): Promise<ParityOutcome | undefined> {
    const [a, b, c] = args;
    switch (method) {
      case 'phone:moodboards':
        return { result: await this.moodboards(), stale: [] };
      case 'phone:board':
        return { result: await this.board(a), stale: [] };
      case 'phone:pin':
        return { result: await this.pin(a, b, c, route), stale: [] };
      case 'phone:catalog':
        return { result: await this.catalog(), stale: [] };
      case 'projects:create': {
        const name = Name.parse(a);
        const o = CreateOpts.parse(b ?? {});
        const s = (await this.service.call('projects:create', [name, o])) as ProjectSummary;
        return { result: loopSummary(s), stale: [{ name: 'home' }, { name: 'moodboards' }] };
      }
      case 'starting:review': {
        const from = ReviewFrom.parse(a);
        const r = (await this.service.call('starting:review', [from])) as StartingReview;
        return { result: phoneReview(r), stale: [] };
      }
      case 'starting:start': {
        const id = ReviewId.parse(a);
        const o = z
          .object({ name: Name, title: z.string().max(80).optional() })
          .strict()
          .parse(b);
        const s = (await this.service.call('starting:start', [id, o])) as ProjectSummary;
        return { result: loopSummary(s), stale: [{ name: 'home' }, { name: 'moodboards' }] };
      }
      case 'starting:cancel':
        await this.service.call('starting:cancel', [ReviewId.parse(a)]);
        return { result: { cancelled: true }, stale: [] };
      case 'charter:set': {
        const project = Name.parse(a);
        const patch = CharterPatch.parse(b ?? {});
        const v = (await this.service.call('charter:set', [project, patch])) as CharterView;
        return { result: phoneCharter(v), stale: [{ name: 'loop', project }, { name: 'home' }] };
      }
      case 'moodboard:add': {
        const key = keyArg(a);
        const add = PinAdd.parse(b);
        const pin = (await this.service.call('moodboard:add', [key, add])) as MoodPin;
        return {
          result: pinOf(pin),
          stale: [{ name: 'moodboards' }, { name: 'board', board: key }],
        };
      }
      case 'moodboard:change': {
        const key = keyArg(a);
        const change = PinChange.parse(b);
        await this.service.call('moodboard:change', [key, change]);
        const stale: Stale[] = [{ name: 'moodboards' }, { name: 'board', board: key }];
        if (change.op === 'move') stale.push({ name: 'board', board: change.to });
        return { result: { id: change.id, board: key, changed: true }, stale };
      }
      case 'moodboard:read': {
        const key = keyArg(a);
        // Claude reads it in the background (it takes a while); the board follows when it's
        // done, or when it couldn't be (its "reading" mark goes either way).
        void this.service
          .call('moodboard:read', [key])
          .catch((err: Error) => this.log?.(`[phone] moodboard read: ${err.message}`))
          .finally(() => this.onStale?.([{ name: 'board', board: key }]));
        return { result: { reading: true }, stale: [{ name: 'board', board: key }] };
      }
      case 'brain:set': {
        const text = z.string().max(20_000).parse(a);
        const rev = z.string().max(40).parse(b);
        const write = this.aboutMe.then(async () => {
          const now = (await this.service.call('brain:get', [])) as string;
          if (aboutMeRev(now) !== rev)
            throw new Error(
              'About me changed on your Mac since you started. Your words are still on your phone.',
            );
          await this.service.call('brain:set', [text]);
          // The revision of what the Mac kept (writing it adds a final newline), not of what came.
          return aboutMeRev((await this.service.call('brain:get', [])) as string);
        });
        this.aboutMe = write.catch(() => undefined);
        return { result: { aboutMeRev: await write }, stale: [{ name: 'settings' }] };
      }
      case 'brain:change':
        await this.service.call('brain:change', [BrainChange.parse(a)]);
        return { result: { changed: true }, stale: [{ name: 'settings' }] };
      case 'voice:set':
        // The meeting voice's choices and who hosts; the presenter style is the Mac window's own.
        await this.service.call('voice:set', [VoicePatch.parse(a)]);
        return { result: { changed: true }, stale: [{ name: 'settings' }] };
      case 'work:export': {
        const project = Name.parse(a);
        const path = await this.workPath(project, b);
        const e = (await this.service.call('work:export', [project, path])) as GoogleExport;
        return {
          result: { path: e.path, app: e.app, url: e.url, exportedAt: e.exportedAt },
          stale: [{ name: 'loop', project }],
        };
      }
      case 'visual:get': {
        const project = Name.parse(a);
        const v = (await this.service.call('visual:get', [project])) as VisualView;
        return { result: phoneVisualView(v, VISUAL_BYTES[route]), stale: [] };
      }
      case 'visual:set': {
        const project = Name.parse(a);
        const change = VisualSet.parse(b);
        if (change.op === 'photo' && change.image.length > PHOTO_CHARS[route])
          throw new Error('That picture is too big to send this way.');
        const v = (await this.service.call('visual:set', [project, change, 'phone'])) as VisualView;
        return {
          result: phoneVisualView(v, VISUAL_BYTES[route]),
          stale: [{ name: 'home' }, { name: 'loop', project }],
        };
      }
      case 'build:retry': {
        const project = Name.parse(a);
        const r = (await this.service.call('build:retry', [project])) as { building: boolean };
        return { result: { building: Boolean(r?.building) }, stale: [{ name: 'home' }] };
      }
      case 'work:view': {
        const project = Name.parse(a);
        const piece = await this.workPiece(project, b);
        const at = ViewAt.parse(c ?? {});
        return { result: await this.views.view({ project, ...piece }, at, route), stale: [] };
      }
      case 'work:point': {
        const project = Name.parse(a);
        const piece = await this.workPiece(project, b);
        const [, , version, page, x, y] = args;
        return {
          result: await this.views.point({ project, ...piece }, version, page, x, y),
          stale: [],
        };
      }
      case 'outer:view':
        return {
          result: phoneOuter((await this.service.call('outer:view', [])) as OuterView),
          stale: [],
        };
      case 'outer:dump': {
        const text = z.string().min(1).max(DUMP_MAX).parse(a);
        const r = (await this.service.call('outer:dump', [text, 'phone'])) as { id: string };
        return { result: { id: r.id }, stale: [] };
      }
      case 'outer:decide': {
        const id = DumpId.parse(a);
        const item = z
          .string()
          .regex(/^p\d{1,3}$/)
          .parse(b);
        const decision = Decision.parse(c);
        const d = (await this.service.call('outer:decide', [id, item, decision])) as OuterDumpView;
        // A kept item can change About me, memories, a board or the loops.
        // Sized like the view: a dump too big for one receipt comes as whole items and `more`.
        const fitted = phoneOuter({
          offers: { interview: false, dump: false },
          dumps: [d],
          loops: [],
          boards: [],
        }).dumps[0];
        return {
          result: fitted ?? phoneDump(d),
          stale: [{ name: 'settings' }, { name: 'moodboards' }, { name: 'home' }],
        };
      }
      case 'outer:retry': {
        const r = (await this.service.call('outer:retry', [DumpId.parse(a)])) as { id: string };
        return { result: { id: r.id }, stale: [] };
      }
      default:
        return undefined;
    }
  }

  /** A piece of work the phone named: only one the loop's own shelf lists. */
  private async workPath(project: string, raw: unknown): Promise<string> {
    return (await this.workPiece(project, raw)).path;
  }

  private async workPiece(
    project: string,
    raw: unknown,
  ): Promise<{ path: string; kind: string; title: string; count?: number }> {
    const path = z.string().min(1).max(300).parse(raw);
    const list = (await this.service.call('work:list', [project])) as {
      path: string;
      kind: string;
      title: string;
      count?: number;
    }[];
    const w = list.find((x) => x.path === path);
    if (!w) throw new Error('That isn’t on this loop’s shelf.');
    return {
      path: w.path,
      kind: w.kind,
      title: w.title,
      ...(w.count !== undefined && { count: w.count }),
    };
  }
}

// ── argument shapes, strict: anything the phone may not send fails ───────────────────────

const Name = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'not a loop name');

const DumpId = z.string().regex(/^dump_[0-9a-z]{26}$/, 'not a brain dump');
const Decision = z.union([
  z.object({ action: z.literal('keep'), text: z.string().max(PROPOSAL_MAX).optional() }).strict(),
  z.object({ action: z.literal('edit'), text: z.string().min(1).max(PROPOSAL_MAX) }).strict(),
  z.object({ action: z.enum(['skip', 'undo-skip']) }).strict(),
  z
    .object({
      action: z.literal('move'),
      to: z.union([
        z.object({ dest: z.enum(['about', 'loop']) }).strict(),
        z.object({ dest: z.literal('memory'), memoryKind: z.enum(['do', 'dont']) }).strict(),
        z.object({ dest: z.literal('pin'), board: Name.nullable() }).strict(),
        z.object({ dest: z.literal('note'), loop: Name }).strict(),
      ]),
    })
    .strict(),
]);

/**
 * The Outer Loop for a Connect receipt (64 KB of sealed base64): the whole answer in UTF-8 bytes,
 * times 4/3 for sealing and base64, plus the envelope, stays under it. Words are never cut (they
 * are what Keep writes); whole dumps are left out instead, oldest resolved first: dumps still
 * waiting on the person come first, newest first.
 */
export const OUTER_PHONE_BYTES = 46_000;
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');

export function phoneDump(d: OuterDumpView): PhoneOuterDump {
  return {
    id: d.id,
    kind: d.kind,
    from: d.from,
    at: d.at,
    status: d.status,
    ...(d.error && { error: clip(d.error, 300) }),
    excerpt: clip(d.excerpt, 160),
    pending: d.pending,
    items: d.items.map((i) => ({
      id: i.id,
      dest: i.dest,
      text: i.text,
      why: i.why,
      state: i.state,
      ...(i.memoryKind && { memoryKind: i.memoryKind }),
      ...(i.board !== undefined && { board: i.board }),
      ...(i.pinKind && { pinKind: i.pinKind }),
      ...(i.url && { url: i.url }),
      ...(i.color && { color: i.color }),
      ...(i.title && { title: i.title }),
      ...(i.loop && { loop: i.loop }),
      ...(i.result && { result: clip(i.result, 120) }),
    })),
  };
}

export function phoneOuter(v: OuterView, budget = OUTER_PHONE_BYTES): PhoneOuterView {
  const base: PhoneOuterView = {
    offers: v.offers,
    ...(v.interviewed && { interviewed: v.interviewed }),
    dumps: [],
    loops: v.loops.slice(0, 60).map((l) => ({ name: l.name, title: clip(l.title, 80) })),
    boards: v.boards.slice(0, 61).map((b) => ({ key: b.key, title: clip(b.title, 80) })),
  };
  const waiting = (d: OuterDumpView) => d.status !== 'sorted' || d.pending > 0;
  const order = [...v.dumps.filter(waiting), ...v.dumps.filter((d) => !waiting(d))];
  let size = bytes(base);
  for (const d of order) {
    const p = phoneDump(d);
    // Each dump adds its own bytes and a comma.
    const add = bytes(p) + 1;
    if (size + add <= budget) {
      base.dumps.push(p);
      size += add;
      continue;
    }
    // One dump too big for a receipt on its own (24 long items in a heavy script) still shows:
    // whole items, the ones waiting first, and how many more are on the Mac. Words are never cut.
    if (base.dumps.length) continue;
    const items = [...p.items].sort(
      (a, b) => Number(b.state === 'pending') - Number(a.state === 'pending'),
    );
    const part: PhoneOuterDump = { ...p, items: [], more: 0 };
    let partSize = size + bytes(part) + 1;
    for (const i of items) {
      const n = bytes(i) + 1;
      if (partSize + n > budget) break;
      part.items.push(i);
      partSize += n;
    }
    part.more = p.items.length - part.items.length;
    part.items.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
    base.dumps.push(part);
    size = partSize;
  }
  // Back to newest first, as the Mac shows them.
  base.dumps.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  return base;
}

/** `work:view`'s third argument: which page (from 1) and which part of it (from 0). */
const ViewAt = z
  .object({
    page: z.number().int().min(1).max(500).optional(),
    part: z.number().int().min(0).max(100).optional(),
  })
  .strict();
const ReviewId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, 'not a review id');
const CreateOpts = z
  .object({
    title: z.string().max(80).optional(),
    loop: z.string().max(31).optional(),
    parent: Name.optional(),
    description: z.string().max(4000).optional(),
    lengthMinutes: z.number().int().min(5).max(240).optional(),
    frequency: z.string().max(40).optional(),
  })
  .strict();
const ReviewFrom = z.union([
  z.object({ featured: z.string().min(1).max(41) }).strict(),
  z
    .object({
      link: z
        .string()
        .url()
        .max(300)
        .regex(/^https:\/\/github\.com\//i),
    })
    .strict(),
]);
const CharterPatch = z
  .object({
    parts: z.record(z.string().max(40), z.string().max(2000)).optional(),
    role: z.string().max(40).optional(),
    step: z.string().max(40).optional(),
    involve: z.string().max(40).optional(),
  })
  .strict();
/** No files from the phone: a picture is a save (`moodboard:save` with a target). */
const PinAdd = z
  .object({
    kind: z.enum(['note', 'quote', 'color', 'link']),
    title: z.string().max(300).optional(),
    why: z.string().max(500).optional(),
    text: z.string().max(5000).optional(),
    url: z
      .string()
      .max(2000)
      .regex(/^https?:\/\//i)
      .optional(),
    color: z.string().max(20).optional(),
  })
  .strict();
const PinChange = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('edit'),
      id: z.string().min(1).max(80),
      title: z.string().max(300).optional(),
      why: z.string().max(500).optional(),
      text: z.string().max(5000).optional(),
    })
    .strict(),
  z.object({ op: z.literal('remove'), id: z.string().min(1).max(80) }).strict(),
  z.object({ op: z.literal('move'), id: z.string().min(1).max(80), to: Key }).strict(),
]);
const BrainChange = z.discriminatedUnion('op', [
  z
    .object({ op: z.literal('edit'), id: z.string().min(1).max(80), text: z.string().max(1000) })
    .strict(),
  z.object({ op: z.literal('forget'), id: z.string().min(1).max(80) }).strict(),
  z
    .object({
      op: z.literal('restore'),
      memory: z
        .object({
          id: z.string().min(1).max(80),
          kind: z.enum(['do', 'dont']),
          text: z.string().max(1000),
          from: z.string().max(80),
          key: z.string().max(80).optional(),
          value: z.string().max(500).optional(),
          position: z.number().int().nonnegative().optional(),
        })
        .strict(),
    })
    .strict(),
  z.object({ op: z.literal('leave-out'), name: Name, leftOut: z.boolean() }).strict(),
]);
const VoicePatch = z
  .object({
    listening: z.enum(['always', 'push-to-talk']).optional(),
    speak: z.boolean().optional(),
    talk: z.boolean().optional(),
    claude: z.enum(CLAUDE_VOICES.map((v) => v.id) as [string, ...string[]]).optional(),
    host: z
      .enum(['gemini', 'openai-compatible', ...HOST_MODELS.map((m) => m.id)] as [
        string,
        ...string[],
      ])
      .optional(),
  })
  .strict();

// ── shaping ──────────────────────────────────────────────────────────────────────────────

/** A short hash of About me, for `brain:set`'s check. */
export function aboutMeRev(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

const FEEDBACK_STATE: Record<Item['status'], PhoneFeedback['state']> = {
  todo: 'queued',
  doing: 'queued',
  blocked: 'queued',
  done: 'done',
  dropped: 'dropped',
};

export function phoneCharter(v: CharterView): PhoneCharter {
  const from = v.startedFrom;
  return {
    role: v.role,
    step: v.step,
    involve: v.involve,
    roleChosen: v.roleChosen,
    parts: v.parts.slice(0, 20).map((p) => ({
      field: clip(p.field, 40),
      heading: clip(p.heading, 120),
      hint: clip(p.hint, 300),
      group: clip(p.group, 80),
      text: clip(p.text, 2000),
    })),
    // Where it came from, without a past-work folder's path.
    ...(from && {
      startedFrom: {
        kind: from.kind,
        draft: from.draft,
        ...(from.kind === 'starting-point' && {
          repo: clip(from.repo, 200),
          ...(from.name && { name: clip(from.name, 200) }),
        }),
      },
    }),
  };
}

export function loopPlan(store: ProjectStore): LoopPlan {
  const plan = store.readPlan();
  return {
    title: clip(plan.title, 200),
    goal: clip(plan.goal, 2000),
    phases: plan.phases.slice(0, 30).map((p) => ({
      title: clip(p.title, 200),
      tasks: p.tasks
        .slice(0, 100)
        .map((t) => ({ id: clip(t.id, 80), text: clip(t.text, 500), status: clip(t.status, 10) })),
    })),
  };
}

/** A review for the phone: the card's words, without the files' names or the pinned commit. */
export function phoneReview(r: StartingReview): PhoneStartingReview {
  return {
    id: r.id,
    tier: r.tier,
    source: {
      owner: clip(r.source.owner, 100),
      repo: clip(r.source.repo, 100),
      url: clip(r.source.url, 300),
      ...(r.source.stars !== undefined && { stars: r.source.stars }),
      ...(r.source.updatedAt && { updatedAt: r.source.updatedAt }),
      ...(r.source.description && { description: clip(r.source.description, 500) }),
    },
    ...(r.reviewed && {
      reviewed: { by: clip(r.reviewed.by, 80), date: clip(r.reviewed.date, 40) },
    }),
    name: clip(r.name, 200),
    promise: clip(r.promise, 300),
    ...(r.after && { after: clip(r.after, 300) }),
    ...(r.for && { for: clip(r.for, 300) }),
    license: { name: clip(r.license.name, 100), kind: clip(r.license.kind, 40) },
    ...(r.role && {
      role: { id: r.role.id, label: clip(r.role.label, 80), step: clip(r.role.step, 80) },
    }),
    kept: {
      files: r.kept.files,
      work: r.kept.work.slice(0, 30).map((w) => clip(w, 200)),
      pictures: r.kept.pictures,
    },
    removed: r.removed.slice(0, 20).map((g) => ({
      why: clip(g.why, 300),
      paths: g.paths.slice(0, 8).map((x) => clip(x, 200)),
      count: g.count,
      more: g.more + Math.max(0, g.paths.length - 8),
    })),
    warnings: r.warnings.slice(0, 30).map((w) => ({
      level: w.level,
      title: clip(w.title, 200),
      detail: clip(w.detail, 1000),
    })),
    charter: Object.fromEntries(
      Object.entries(r.charter)
        .slice(0, 20)
        .map(([k, v]) => [clip(k, 40), clip(v, 2000)]),
    ),
    kickoff: r.kickoff.slice(0, 20).map((k) => clip(k, 300)),
    ...(r.refused && { refused: clip(r.refused, 500) }),
  };
}
