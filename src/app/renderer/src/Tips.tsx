/**
 * Tips in the window, as Claude telling you (ADR-092, building on ADR-066): the hooks that pick a
 * screen's one tip, hold the window's one slot and remember what was shown; the moments that
 * bring a tip up (a pause, the long way round); `ClaudeTip`, Claude's mark beside the thing with
 * a speech bubble pointing at it; Home's standing row; and the way any "Show me" opens the
 * iPhone guide. The rules are in shared/tips.ts, the words in shared/tips-data.ts.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import {
  countTip,
  dismissTip,
  type GuideStep,
  markShown,
  noMoreTips,
  type PhoneFacts,
  pickTip,
  placeTip,
  readTips,
  setTipsOn,
  showMeTip,
  type TipContext,
  type TipDef,
  type TipEvent,
  type TipId,
  type TipPlace,
  type TipScreen,
  type TipSide,
  type TipStore,
  tipLine,
  tipsOn,
  writeTips,
} from '../../shared/tips';
import { TIP_BYE } from '../../shared/tips-data';
import { OpenO } from './brand';
import { CloseIcon, PhoneIcon } from './icons';
import { reducedMotion } from './motion';
import { usePhoneStatus } from './Phone';

// ── The store, shared by every tip on screen ────────────────────────────────────────────────

const listeners = new Set<() => void>();
let cached: TipStore | null = null;
/** The one tip on screen in this window, if any (one at a time). */
let slot: TipId | null = null;
/** Moments that happened this session: a pause, the long way round, stuck on the mic. */
let fired: readonly TipId[] = [];

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function current(): TipStore {
  if (!cached) {
    const s = storage();
    cached = s ? readTips(s) : { seen: {} };
  }
  return cached;
}

const notify = () => {
  for (const l of listeners) l();
};

function update(f: (s: TipStore) => TipStore): void {
  const next = f(current());
  if (next === cached) return;
  cached = next;
  const s = storage();
  if (s) writeTips(s, next);
  notify();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  // Another window of the app (or a test) changed it.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== 'inloop.tips') return;
    cached = null;
    l();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
}

export function useTipStore(): TipStore {
  return useSyncExternalStore(subscribe, current, current);
}
const useSlot = () =>
  useSyncExternalStore(
    subscribe,
    () => slot,
    () => slot,
  );
const useFired = () =>
  useSyncExternalStore(
    subscribe,
    () => fired,
    () => fired,
  );

/** Settings' one switch for every tip. */
export function useTipsSwitch(): [boolean, (on: boolean) => void] {
  const s = useTipStore();
  return [tipsOn(s), useCallback((on: boolean) => update((x) => setTipsOn(x, on)), [])];
}

/** Counted in the store and written to the shell's log (ADR-092); nothing leaves the Mac. */
function logTip(id: TipId, what: TipEvent): void {
  try {
    window.inloop?.app?.tip?.(id, what);
  } catch {
    // A shell without a log: the store's count is enough.
  }
}

// ── Moments ─────────────────────────────────────────────────────────────────────────────────

/** A tip's moment happened (a pause, the long way round, stuck): its tip may show now. */
export function fireTip(id: TipId): void {
  if (fired.includes(id)) return;
  fired = [...fired, id];
  notify();
}

function unfire(id: TipId): void {
  if (!fired.includes(id)) return;
  fired = fired.filter((x) => x !== id);
  notify();
}

/**
 * A pause: `ms` on a screen with no click, key or scroll fires `id`'s moment. Moving the mouse
 * around doesn't count as doing something, so hovering, unsure, is a pause too.
 */
export function useHesitation(id: TipId, on: boolean, ms: number): void {
  useEffect(() => {
    if (!on) return;
    let t = setTimeout(() => fireTip(id), ms);
    const again = () => {
      clearTimeout(t);
      t = setTimeout(() => fireTip(id), ms);
    };
    const events = ['pointerdown', 'keydown', 'wheel'] as const;
    for (const e of events) window.addEventListener(e, again, true);
    return () => {
      clearTimeout(t);
      for (const e of events) window.removeEventListener(e, again, true);
    };
  }, [id, on, ms]);
}

// ── What the window knows about the phone ───────────────────────────────────────────────────

/** The phone's facts for the tips, from `PhoneStatus` (none in a shell without a phone). */
export function usePhoneFacts(): PhoneFacts | null {
  const [status] = usePhoneStatus();
  return useMemo(
    () =>
      status
        ? {
            available: true,
            paired: status.phones.length > 0,
            shared: Boolean(status.firsts?.share),
            phoneMet: Boolean(status.firsts?.meeting),
          }
        : null,
    [status],
  );
}

// ── A screen's one tip ──────────────────────────────────────────────────────────────────────

export interface ShownTip {
  def: TipDef;
  facts: PhoneFacts | null;
  /** What Claude says. */
  line: string;
  /** Got it. */
  dismiss: () => void;
  /** Show me (the screen does the showing). */
  showMe: () => void;
  /** No more tips. */
  noMore: () => void;
}

/**
 * The tip `screen` shows now, if any, once it holds the window's one slot; counted as shown when
 * it takes it. `null` for a screen that isn't showing tips right now (Home's first run, Home
 * under a sheet).
 */
export function useTip(screen: TipScreen | null, ctx: TipContext = {}): ShownTip | null {
  const facts = usePhoneFacts();
  const store = useTipStore();
  const moments = useFired();
  const held = useSlot();
  const ctxKey = JSON.stringify(ctx);
  // biome-ignore lint/correctness/useExhaustiveDependencies: ctxKey stands for ctx's values
  const def = useMemo(
    () => (screen ? pickTip(screen, facts, { ...ctx, fired: moments }, store, new Date()) : null),
    [screen, facts, store, moments, ctxKey],
  );
  const id = def?.id;
  const free = held === null || held === id;
  useEffect(() => {
    if (!id || !free) return;
    if (slot === null) {
      slot = id;
      update((s) => markShown(s, id, new Date()));
      logTip(id, 'shown');
      notify();
    }
    return () => {
      if (slot === id) {
        slot = null;
        notify();
      }
    };
  }, [id, free]);
  if (!def || held !== def.id) return null;
  const done = (f: (s: TipStore) => TipStore, what: TipEvent) => () => {
    logTip(def.id, what);
    unfire(def.id);
    update(f);
  };
  return {
    def,
    facts,
    line: tipLine(def, facts),
    dismiss: done((s) => countTip(dismissTip(s, def.id), def.id, 'dismissed'), 'dismissed'),
    showMe: done((s) => showMeTip(s, def.id), 'showMe'),
    noMore: done((s) => noMoreTips(s, def.id), 'noMore'),
  };
}

// ── Opening the guide from anywhere ─────────────────────────────────────────────────────────

const GUIDE_EVENT = 'inloop:phone-guide';

/** Opens the iPhone guide (App hosts it), on `step` or where it makes sense. */
export function showPhoneGuide(step?: GuideStep): void {
  window.dispatchEvent(new CustomEvent(GUIDE_EVENT, { detail: { step } }));
}

/** A phone tip's Show me: the guide, on its step once paired, else from the start. */
export function showPhoneTip(tip: ShownTip): void {
  showPhoneGuide(tip.facts?.paired ? tip.def.guide : undefined);
}

/** For the guide's host: called with the step asked for whenever a "Show me how" is clicked. */
export function useGuideRequests(on: (step: GuideStep | undefined) => void): void {
  useEffect(() => {
    const handle = (e: Event) => on((e as CustomEvent<{ step?: GuideStep }>).detail?.step);
    window.addEventListener(GUIDE_EVENT, handle);
    return () => window.removeEventListener(GUIDE_EVENT, handle);
  }, [on]);
}

// ── Claude, telling you ─────────────────────────────────────────────────────────────────────

/** How long the exit takes; the store changes after it, so the tip can leave on screen. */
const EXIT_MS = 220;
/** How long Claude's goodbye stays after "No more tips". */
const BYE_MS = 2400;

type Phase = 'in' | 'out' | 'bye';

/**
 * A tip, as Claude telling you (ADR-092): Claude's mark, the Open O with its amber dot, perched
 * on the corner of a speech bubble beside the thing it's about, the bubble's tail pointing at it.
 * One line in Claude's words, then Show me (when the screen has something to show), Got it and
 * a quiet "No more tips". It never covers what it points at (`placeTip`). The mark arrives on
 * the orb's spring, its dot sparks once, and it breathes while it waits; reduced motion keeps a
 * fade. With `tone="call"` it's drawn for the meeting's dark room.
 */
export function ClaudeTip({
  tip,
  onShowMe,
  prefer,
  tone = 'paper',
}: {
  tip: ShownTip;
  /** Show me. Without it there's no button. */
  onShowMe?: (() => void) | undefined;
  prefer?: readonly TipSide[];
  tone?: 'paper' | 'call';
}) {
  const bubble = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<(TipPlace & { lost?: boolean }) | null>(null);
  const [phase, setPhase] = useState<Phase>('in');
  const { anchor } = tip.def;
  const preferKey = prefer?.join(',');

  // Where it stands: beside its anchor, measured again as the window or the screen moves.
  // biome-ignore lint/correctness/useExhaustiveDependencies: preferKey stands for prefer
  useLayoutEffect(() => {
    const measure = () => {
      const b = bubble.current;
      if (!b) return;
      const size = { w: b.offsetWidth, h: b.offsetHeight };
      const view = { w: window.innerWidth, h: window.innerHeight };
      const el = document.querySelector(`[data-tip-anchor="${anchor}"]`);
      const r = el?.getBoundingClientRect();
      if (!r || (r.width === 0 && r.height === 0)) {
        // Nothing to point at: Claude waits in the window's corner, with no tail.
        setPlace({
          side: 'above',
          x: view.w - size.w - 24,
          y: view.h - size.h - 24,
          tail: 0,
          lost: true,
        });
        return;
      }
      const p = placeTip({ x: r.left, y: r.top, w: r.width, h: r.height }, size, view, prefer);
      setPlace((was) =>
        was &&
        !was.lost &&
        was.side === p.side &&
        was.x === p.x &&
        was.y === p.y &&
        was.tail === p.tail
          ? was
          : p,
      );
    };
    measure();
    // Sheets and cards settle after they mount: look again once they have.
    const later = setTimeout(measure, 360);
    const el = document.querySelector(`[data-tip-anchor="${anchor}"]`);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (el) ro?.observe(el);
    if (bubble.current) ro?.observe(bubble.current);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      clearTimeout(later);
      ro?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [anchor, preferKey, phase]);

  const leave = useCallback((then: () => void) => {
    setPhase('out');
    setTimeout(then, reducedMotion() ? 0 : EXIT_MS);
  }, []);
  useEffect(() => {
    if (phase !== 'bye') return;
    const t = setTimeout(() => leave(tip.noMore), BYE_MS);
    return () => clearTimeout(t);
  }, [phase, leave, tip.noMore]);

  const show = onShowMe && tip.def.show;
  const showMe = () => {
    onShowMe?.();
    leave(tip.showMe);
  };
  const side = place?.lost ? 'corner' : (place?.side ?? 'below');
  return createPortal(
    <aside
      className={`claude-tip ct-${side} ct-${tone}${phase === 'out' ? ' leaving' : ''}${place ? '' : ' measuring'}`}
      style={
        {
          left: place?.x ?? 0,
          top: place?.y ?? 0,
          '--ct-tail': `${place?.tail ?? 0}px`,
        } as React.CSSProperties
      }
      aria-label="A tip from Claude"
      data-tip-id={tip.def.id}
      data-no-drag
    >
      <div className="ct-bubble" ref={bubble}>
        <p className="ct-line" aria-live="polite">
          {phase === 'bye' ? TIP_BYE : tip.line}
        </p>
        {phase !== 'bye' && (
          <div className="ct-actions">
            {show && (
              <button type="button" className="ct-show" onClick={showMe}>
                {tip.def.show}
              </button>
            )}
            <button type="button" className="ct-got" onClick={() => leave(tip.dismiss)}>
              Got it
            </button>
            <button type="button" className="ct-quiet" onClick={() => setPhase('bye')}>
              No more tips
            </button>
          </div>
        )}
      </div>
      {/* Claude: "tap me" works where there's something to show (the mic: unmute). */}
      {show ? (
        <button
          type="button"
          className="ct-mark"
          aria-label={tip.def.show}
          tabIndex={-1}
          onClick={showMe}
        >
          <OpenO size={22} />
        </button>
      ) : (
        <span className="ct-mark" aria-hidden="true">
          <OpenO size={22} />
        </span>
      )}
    </aside>,
    document.body,
  );
}

/**
 * Home's standing row, under the loops until a phone is paired: Claude saying it's on your
 * iPhone too, shaped like the Moodboards and Settings rows beside it, with a quiet × to hide it.
 */
export function IphoneRow({ tip }: { tip: ShownTip }) {
  return (
    <div className="iphone-row" data-tip-id={tip.def.id} data-tip-anchor={tip.def.anchor}>
      <button type="button" className="iphone-row-go" onClick={() => showPhoneGuide()}>
        <span className="iphone-row-icon" aria-hidden="true">
          <OpenO size={16} />
        </span>
        <span className="iphone-row-text">
          <span className="iphone-row-title">{tip.line}</span>
          {tip.def.detail && <span className="iphone-row-line">{tip.def.detail}</span>}
        </span>
      </button>
      <button
        type="button"
        className="iphone-row-hide icon-only"
        aria-label="Hide this"
        data-tip="Hide this. It’s in Settings › Your phone too."
        onClick={tip.dismiss}
      >
        <CloseIcon size={11} />
      </button>
    </div>
  );
}

/**
 * The moodboards' empty board and empty Inbox: how saving from the iPhone works, in one line with
 * a phone chip, and "Show me how" until the first share-sheet save. Part of the empty state, not
 * a tip: it says how the screen fills, so the tips switch doesn't hide it.
 */
export function SaveFromPhone({ children }: { children?: React.ReactNode }) {
  const facts = usePhoneFacts();
  if (!facts) return children ? <p>{children}</p> : null;
  return (
    <p className="save-from-phone">
      <span className="save-from-phone-chip" aria-hidden="true">
        <PhoneIcon size={14} />
      </span>
      <span>
        {facts.shared
          ? 'From your iPhone, share any photo, page or post to In the Loop, and Claude pins it on the right moodboard.'
          : 'Save from your iPhone: share any photo, page or post to In the Loop.'}
        {!facts.shared && (
          <>
            {' '}
            <button
              type="button"
              className="link"
              onClick={() => showPhoneGuide(facts.paired ? 'sheet' : undefined)}
            >
              Show me how
            </button>
          </>
        )}
      </span>
    </p>
  );
}
