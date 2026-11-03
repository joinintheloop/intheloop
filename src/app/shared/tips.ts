/**
 * Tips, as Claude telling you (ADR-092, building on ADR-066). Claude's mark appears beside the
 * thing a tip is about and says one line in its own voice. The words are in `tips-data.ts`; the
 * rules live here, apart from the components, so they can be tested.
 *
 * - **One at a time.** A screen shows at most one tip, the first that applies in `TIPS` order,
 *   and the window shows one at once (the renderer's hook holds the one slot).
 * - **At the right moment.** A tip has a trigger: the first time you reach something (`first`),
 *   a feature that just shipped (`new`), a pause on a screen (`hesitate`), something done the
 *   long way when there's a shortcut (`longway`), or being stuck on a meeting's controls
 *   (`stuck`). The last three need their moment to have happened (`ctx.fired`).
 * - **Once, unless it's useful again.** A tip counts one show per day it appears; past its `max`
 *   it's gone, and Got it or Show me ends it. Tips marked `again` (stuck on the mic) can come back
 *   on another day after Show me, until their cap.
 * - **One new tip a day.** An unprompted tip (`first`, `new`, `hesitate`) never seen before waits
 *   if another was seen for the first time today. A tip that answers what you just did
 *   (`longway`, `stuck`) doesn't wait, and Home's standing row doesn't use the day up.
 * - **Never in a meeting,** except about its controls when you seem stuck: the host speaks.
 * - **Never what you've done.** Phone tips end on pairing, a share-sheet save or a phone meeting
 *   (from the service, ADR-066); the others on their own condition.
 * - **Easy to stop.** Got it ends one tip; "No more tips" turns them all off, which is
 *   Settings › About In the Loop › Tips. Turning that back on brings back muted families but not
 *   dismissed tips.
 * - **Counted, locally.** Shown, dismissed, Show me and No more tips are counted per tip in the
 *   store, and the window logs each to the shell's log, so we can see which tips help.
 *
 * Kept in the window's localStorage (`inloop.tips`), like the meeting's own hints.
 */
import { TIPS } from './tips-data.js';

export { TIPS };

/** Where a tip can show. */
export type TipScreen =
  | 'home'
  | 'loop'
  | 'moodboard'
  | 'work'
  | 'prejoin'
  | 'meeting'
  | 'after'
  | 'settings';

/** What the window knows about the phone, from `PhoneStatus`. */
export interface PhoneFacts {
  /** This app has a phone at all (the native Mac app). Without one no phone tip shows. */
  available: boolean;
  paired: boolean;
  /** A save came through the iPhone share sheet. */
  shared: boolean;
  /** A meeting was taken on the phone. */
  phoneMet: boolean;
}

/** What the screen itself says, for tips that depend on it. */
export interface TipContext {
  /** Moodboard: the open board has pins, and every one was pinned on the Mac. */
  boardFromMacOnly?: boolean;
  /** Moodboard: the open board has pins (an empty board's own words say how to add). */
  boardHasPins?: boolean;
  /** Pre-join: the loop has something ready, so the phone's Meet now would start it. */
  meetable?: boolean;
  /** Loop page: the loop's picture can be changed. */
  picture?: boolean;
  /** Loop page: the loop's moodboard card is on the page. */
  loopBoard?: boolean;
  /** Loop page: shared loops (the beta) are on, and this loop isn't shared yet. */
  canShare?: boolean;
  /** Work: a deck is listed, so Present is on screen. */
  hasDeck?: boolean;
  /** Work: something is listed, so searching means something. */
  hasWork?: boolean;
  /** The meeting: you're muted. */
  muted?: boolean;
  /** Moments that happened: `hesitate`, `longway` and `stuck` tips need theirs. */
  fired?: readonly TipId[];
}

export type TipId =
  | 'home-iphone'
  | 'home-share-sheet'
  | 'mood-save-from-phone'
  | 'mood-drop'
  | 'loop-picture'
  | 'loop-moodboard'
  | 'loop-share'
  | 'work-find'
  | 'work-search'
  | 'work-present'
  | 'prejoin-on-phone'
  | 'meeting-muted-talk'
  | 'after-on-phone';

/** Which step of the iPhone guide a tip's "Show me how" opens on. */
export type GuideStep = 'app' | 'pair' | 'sheet' | 'try' | 'meet';

export type TipFamily = 'phone' | 'app' | 'meeting';

/** What brings a tip up (ADR-092). */
export type TipTrigger = 'first' | 'new' | 'hesitate' | 'longway' | 'stuck';

/** Triggers that wait for their moment, fired by the screen. */
const MOMENTS: readonly TipTrigger[] = ['hesitate', 'longway', 'stuck'];
/** Triggers that answer what you just did, so they don't wait for tomorrow. */
const ANSWERS: readonly TipTrigger[] = ['longway', 'stuck'];

export interface TipDef {
  id: TipId;
  screen: TipScreen;
  family: TipFamily;
  trigger: TipTrigger;
  /** Days it may show; 0 is a standing row, shown until it's done or dismissed. */
  max: number;
  /**
   * What Claude says: one line, first person, a little playful, never cute at the cost of
   * clarity. `paired` replaces it once a phone is paired, when the words differ.
   */
  line: string;
  paired?: string;
  /** A second, quieter line (Home's standing row). */
  detail?: string;
  /** The "Show me" button's words, when there's something to show. */
  show?: string;
  /** The element it points at: `[data-tip-anchor="…"]` on the screen. */
  anchor: string;
  /** Can come back on another day after Show me (being stuck recurs). */
  again?: boolean;
  applies: (f: PhoneFacts | null, c: TipContext) => boolean;
  /** The iPhone guide's step, for phone tips. */
  guide?: GuideStep;
}

/** What is counted per tip, locally (ADR-092). */
export interface TipStats {
  shown: number;
  dismissed: number;
  showMe: number;
  noMore: number;
}
export type TipEvent = keyof TipStats;

/** One tip's history. */
export interface TipSeen {
  /** Days it has shown on. */
  n: number;
  /** The last day it showed (local `YYYY-MM-DD`). */
  day?: string;
  /** Got it, or done some other way. */
  done?: boolean;
}

export interface TipStore {
  /** Settings › About In the Loop › Tips, off (also "No more tips"). */
  off?: boolean;
  /** Families turned off with ADR-066's "Don't show tips like this" (kept for old stores). */
  familiesOff?: TipFamily[];
  seen: Partial<Record<TipId, TipSeen>>;
  /** The day a tip was last shown for the first time. */
  firstShownDay?: string;
  /** Shown, dismissed, Show me and No more tips, per tip (ADR-092, additive). */
  stats?: Partial<Record<TipId, TipStats>>;
}

export const TIPS_KEY = 'inloop.tips';

/** Local `YYYY-MM-DD`: a "day" is the person's day, not UTC's. */
export function dayOf(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

const FAMILIES: readonly TipFamily[] = ['phone', 'app', 'meeting'];
const isFamily = (f: unknown): f is TipFamily => FAMILIES.includes(f as TipFamily);

function readStats(raw: unknown): TipStore['stats'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: NonNullable<TipStore['stats']> = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const r = v as Record<string, unknown>;
    const n = (k: TipEvent) => {
      const x = r[k];
      return typeof x === 'number' && x >= 0 ? Math.floor(x) : 0;
    };
    out[id as TipId] = {
      shown: n('shown'),
      dismissed: n('dismissed'),
      showMe: n('showMe'),
      noMore: n('noMore'),
    };
  }
  return Object.keys(out).length ? out : undefined;
}

export function readTips(store: Pick<Storage, 'getItem'>): TipStore {
  try {
    const raw = JSON.parse(store.getItem(TIPS_KEY) ?? '{}') as Partial<TipStore>;
    const stats = readStats(raw.stats);
    return {
      ...(raw.off === true && { off: true }),
      ...(Array.isArray(raw.familiesOff) && { familiesOff: raw.familiesOff.filter(isFamily) }),
      seen: raw.seen && typeof raw.seen === 'object' ? raw.seen : {},
      ...(typeof raw.firstShownDay === 'string' && { firstShownDay: raw.firstShownDay }),
      ...(stats && { stats }),
    };
  } catch {
    return { seen: {} };
  }
}

export function writeTips(store: Pick<Storage, 'setItem'>, s: TipStore): void {
  try {
    store.setItem(TIPS_KEY, JSON.stringify(s));
  } catch {
    // Private mode or a full store: tips just show again.
  }
}

/** The words Claude says for a tip, given what it knows about the phone. */
export function tipLine(def: TipDef, facts: PhoneFacts | null): string {
  return facts?.paired && def.paired ? def.paired : def.line;
}

/**
 * The tip a screen shows now, or none. Pure: it doesn't count the show (`markShown` does, once
 * the tip is on screen).
 */
export function pickTip(
  screen: TipScreen,
  facts: PhoneFacts | null,
  ctx: TipContext,
  s: TipStore,
  now: Date,
  tips: readonly TipDef[] = TIPS,
): TipDef | null {
  if (s.off) return null;
  const today = dayOf(now);
  for (const t of tips) {
    if (t.screen !== screen) continue;
    // Phone tips need a phone (the native Mac app).
    if (t.family === 'phone' && !facts?.available) continue;
    // The meeting's host speaks: the only tips there are about its controls, when stuck.
    if (screen === 'meeting' && t.trigger !== 'stuck') continue;
    if (s.familiesOff?.includes(t.family)) continue;
    if (MOMENTS.includes(t.trigger) && !ctx.fired?.includes(t.id)) continue;
    const seen = s.seen[t.id];
    if (seen?.done) continue;
    if (!t.applies(facts, ctx)) continue;
    if (t.max > 0 && seen) {
      // Shown today already: it stays for the rest of the day. Otherwise, only under its cap.
      if (seen.day !== today && seen.n >= t.max) continue;
    }
    // A new tip waits a day after another new one, unless it answers what you just did
    // (standing rows are exempt too).
    if (t.max > 0 && !seen && s.firstShownDay === today && !ANSWERS.includes(t.trigger)) continue;
    return t;
  }
  return null;
}

const ZERO: TipStats = { shown: 0, dismissed: 0, showMe: 0, noMore: 0 };
function bump(s: TipStore, id: TipId, what: TipEvent): NonNullable<TipStore['stats']> {
  const was = s.stats?.[id] ?? ZERO;
  return { ...s.stats, [id]: { ...was, [what]: was[what] + 1 } };
}

/** Counts one of a tip's events (ADR-092): shown, dismissed, Show me, No more tips. */
export function countTip(s: TipStore, id: TipId, what: TipEvent): TipStore {
  return { ...s, stats: bump(s, id, what) };
}

/** Counts a show: once a day, however often the screen draws it. */
export function markShown(
  s: TipStore,
  id: TipId,
  now: Date,
  tips: readonly TipDef[] = TIPS,
): TipStore {
  const today = dayOf(now);
  const seen = s.seen[id];
  if (seen?.day === today) return s;
  const def = tips.find((t) => t.id === id);
  return {
    ...s,
    seen: { ...s.seen, [id]: { ...seen, n: (seen?.n ?? 0) + 1, day: today } },
    // Standing rows, and tips that answer what you just did, don't use up the day's new tip.
    ...(!seen && def && def.max > 0 && !ANSWERS.includes(def.trigger) && { firstShownDay: today }),
    stats: bump(s, id, 'shown'),
  };
}

/** "Got it": this tip is done. */
export function dismissTip(s: TipStore, id: TipId): TipStore {
  return { ...s, seen: { ...s.seen, [id]: { n: 0, ...s.seen[id], done: true } } };
}

/** "Show me": done, unless it's a tip that can be useful again on another day. */
export function showMeTip(s: TipStore, id: TipId, tips: readonly TipDef[] = TIPS): TipStore {
  const next = countTip(s, id, 'showMe');
  return tips.find((t) => t.id === id)?.again ? next : dismissTip(next, id);
}

/** "No more tips": every tip off, the same as Settings' switch. */
export function noMoreTips(s: TipStore, id: TipId): TipStore {
  return setTipsOn(countTip(s, id, 'noMore'), false);
}

/** ADR-066's "Don't show tips like this": every tip in its family is done. */
export function muteFamily(s: TipStore, family: TipFamily): TipStore {
  const off = new Set(s.familiesOff ?? []);
  off.add(family);
  return { ...s, familiesOff: [...off] };
}

/**
 * Settings' switch. Turning tips back on also brings back the families turned off one at a time,
 * so the switch says what really happens; tips already dismissed stay dismissed.
 */
export function setTipsOn(s: TipStore, on: boolean): TipStore {
  if (!on) return { ...s, off: true };
  const { off: _off, familiesOff: _families, ...rest } = s;
  return rest;
}

/** Whether tips are on, as Settings' switch shows it. */
export function tipsOn(s: TipStore): boolean {
  return !s.off && !(s.familiesOff ?? []).length;
}

// ── Where Claude stands ──────────────────────────────────────────────────────────────────────

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type TipSide = 'below' | 'above' | 'right' | 'left';

/** Where the bubble goes: its corner, the side of the anchor it's on, and where its tail sits. */
export interface TipPlace {
  side: TipSide;
  x: number;
  y: number;
  /** Along the bubble's edge that faces the anchor, px from its start (left or top). */
  tail: number;
}

/**
 * Places the bubble beside the thing it's about, never over it (ADR-092): on the first side in
 * `prefer` where it fits in the window with `pad` to spare (Claude's mark needs room at its
 * corner), slid along that side to stay inside, the tail pointing at the anchor's middle. If
 * nothing fits, the side with the most room.
 */
export function placeTip(
  anchor: Box,
  bubble: { w: number; h: number },
  view: { w: number; h: number },
  prefer: readonly TipSide[] = ['below', 'above', 'right', 'left'],
  gap = 12,
  pad = 16,
): TipPlace {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const room: Record<TipSide, number> = {
    below: view.h - (anchor.y + anchor.h) - gap - bubble.h - pad,
    above: anchor.y - gap - bubble.h - pad,
    right: view.w - (anchor.x + anchor.w) - gap - bubble.w - pad,
    left: anchor.x - gap - bubble.w - pad,
  };
  const fits = (side: TipSide) =>
    room[side] >= 0 &&
    (side === 'below' || side === 'above'
      ? bubble.w + pad * 2 <= view.w
      : bubble.h + pad * 2 <= view.h);
  const sides: TipSide[] = ['below', 'above', 'right', 'left'];
  const side =
    prefer.find(fits) ?? sides.reduce((a, b) => (room[b] > room[a] ? b : a), prefer[0] ?? 'below');
  const cx = anchor.x + anchor.w / 2;
  const cy = anchor.y + anchor.h / 2;
  const maxX = Math.max(pad, view.w - bubble.w - pad);
  const maxY = Math.max(pad, view.h - bubble.h - pad);
  if (side === 'below' || side === 'above') {
    const x = clamp(cx - bubble.w / 2, pad, maxX);
    const y =
      side === 'below'
        ? clamp(anchor.y + anchor.h + gap, pad, maxY)
        : clamp(anchor.y - gap - bubble.h, pad, maxY);
    return { side, x, y, tail: clamp(cx - x, 20, bubble.w - 20) };
  }
  const y = clamp(cy - bubble.h / 2, pad, maxY);
  const x =
    side === 'right'
      ? clamp(anchor.x + anchor.w + gap, pad, maxX)
      : clamp(anchor.x - gap - bubble.w, pad, maxX);
  return { side, x, y, tail: clamp(cy - y, 18, bubble.h - 18) };
}

// ── The app's link ───────────────────────────────────────────────────────────────────────────

/**
 * Where to get In the Loop for iPhone: an App Store or TestFlight link, set when there is one
 * (RELEASE.md). Until then it's undefined, and nothing offers a link: the tips and the guide say
 * "If you have In the Loop on your iPhone…" instead, never a link that goes nowhere.
 */
export const IPHONE_APP_URL: string | undefined = undefined;

/** The App Store and TestFlight hosts a "Get the app" link may point at. */
const APP_HOSTS = new Set(['apps.apple.com', 'testflight.apple.com']);

/**
 * A usable "Get the app" link, or null. Only https links to the App Store or TestFlight count, so
 * a typo or a placeholder never becomes a button.
 */
export function appLink(url: string | undefined = IPHONE_APP_URL): {
  href: string;
  where: 'App Store' | 'TestFlight';
} | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !APP_HOSTS.has(u.hostname)) return null;
    if (u.pathname.length <= 1) return null;
    return {
      href: u.toString(),
      where: u.hostname === 'testflight.apple.com' ? 'TestFlight' : 'App Store',
    };
  } catch {
    return null;
  }
}

// ── The iPhone guide ─────────────────────────────────────────────────────────────────────────

export const GUIDE_STEPS: GuideStep[] = ['app', 'pair', 'sheet', 'try', 'meet'];

export const GUIDE_KEY = 'inloop.phoneGuide';

/** What the person ticked by hand, and the step they last looked at. */
export interface GuideStore {
  at?: GuideStep;
  ticked: GuideStep[];
}

export function readGuide(store: Pick<Storage, 'getItem'>): GuideStore {
  try {
    const raw = JSON.parse(store.getItem(GUIDE_KEY) ?? '{}') as Partial<GuideStore>;
    const isStep = (x: unknown): x is GuideStep => GUIDE_STEPS.includes(x as GuideStep);
    return {
      ...(isStep(raw.at) && { at: raw.at }),
      ticked: Array.isArray(raw.ticked) ? raw.ticked.filter(isStep) : [],
    };
  } catch {
    return { ticked: [] };
  }
}

export function writeGuide(store: Pick<Storage, 'setItem'>, g: GuideStore): void {
  try {
    store.setItem(GUIDE_KEY, JSON.stringify(g));
  } catch {
    // Not remembered; the guide opens on the first step not done.
  }
}

/**
 * Which steps are done. What the app sees wins (paired, a share-sheet save, a phone meeting);
 * the two it can't see (having the app, the share sheet's order) can be ticked by hand, and
 * pairing or sharing implies them.
 */
export function guideDone(f: PhoneFacts, g: GuideStore): Record<GuideStep, boolean> {
  const by = (s: GuideStep) => g.ticked.includes(s);
  return {
    app: f.paired || f.shared || f.phoneMet || by('app'),
    pair: f.paired,
    sheet: f.shared || by('sheet'),
    try: f.shared,
    meet: f.phoneMet,
  };
}

/** Where the guide opens: the step asked for, else the last one looked at, else the first to do. */
export function guideStart(f: PhoneFacts, g: GuideStore, asked?: GuideStep): GuideStep {
  if (asked) return asked;
  const done = guideDone(f, g);
  if (g.at && !done[g.at]) return g.at;
  return GUIDE_STEPS.find((s) => !done[s]) ?? 'app';
}
