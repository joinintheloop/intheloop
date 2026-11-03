/**
 * The lifecycle of a pin on a previewed page (Codex 21), the one the meeting's stage follows:
 * the page is told whether clicks point every time it loads or says it's ready (a reload, a link
 * followed inside the frame, a live edit), a pin comes back on the same page and is dropped on
 * another, the page's own Esc and "unpointed" are heard, and clearing takes the ring off the page
 * as well as the chip off the screen. The rules are a pure function so they're tested on their
 * own; `usePreviewPin` wires them to a frame.
 *
 * The Work view uses it today. The meeting's stage (App.tsx) has the same rules inline plus its
 * own (hints, page choices, what you're looking at); it can move onto this once the meeting's
 * layout work has landed, so the two can't drift.
 */
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { type Look, toLook } from './look.js';

export interface PinState {
  /** Clicks on the page point instead of acting. */
  pointing: boolean;
  pinned: Look | null;
}

/** A message to post to the page. */
export type PageMessage =
  | { type: 'inloop:point-mode'; on: boolean; color: string }
  | { type: 'inloop:pin'; selector: string; at?: { x: number; y: number } }
  | { type: 'inloop:clear-pin' };

/**
 * What a message from the page does to the pin, and what to tell the page back. `pinOnce`: a
 * point ends pointing (Work), rather than staying on to point again (the meeting).
 */
export function pinOnMessage(
  state: PinState,
  data: Record<string, unknown>,
  opts: { color: string; pinOnce: boolean },
): { state: PinState; send: PageMessage[] } {
  const look = toLook(data);
  const mode = (pointing: boolean): PageMessage => ({
    type: 'inloop:point-mode',
    on: pointing,
    color: opts.color,
  });
  switch (data.type) {
    case 'inloop:ready': {
      // A page loaded. The pin returns on the page it was made on and goes on any other.
      const pin = state.pinned;
      const samePage = pin && look && pin.page.split('#')[0] === look.page.split('#')[0];
      if (pin && !samePage) {
        return { state: { ...state, pinned: null }, send: [mode(state.pointing)] };
      }
      const restore: PageMessage[] = pin?.selector
        ? [{ type: 'inloop:pin', selector: pin.selector, ...(pin.at && { at: pin.at }) }]
        : [];
      return { state, send: [mode(state.pointing), ...restore] };
    }
    case 'inloop:pointed': {
      if (!state.pointing || !look?.selector) return { state, send: [] };
      const pointing = !opts.pinOnce;
      return {
        state: { pointing, pinned: look },
        send: pointing ? [] : [mode(false)],
      };
    }
    case 'inloop:unpointed':
      // The page took the ring off itself (a second click on the same part).
      return { state: { ...state, pinned: null }, send: [] };
    case 'inloop:escape':
      // Esc inside the page: stop pointing first, then let go of the pin.
      if (state.pointing) return { state: { ...state, pointing: false }, send: [mode(false)] };
      if (state.pinned)
        return { state: { ...state, pinned: null }, send: [{ type: 'inloop:clear-pin' }] };
      return { state, send: [] };
    default:
      return { state, send: [] };
  }
}

/** A frame's pin, kept in step with the page through every load, point, Esc and clear. */
export function usePreviewPin(
  frame: RefObject<HTMLIFrameElement | null>,
  opts: { color: string; pinOnce?: boolean },
) {
  const [state, setState] = useState<PinState>({ pointing: false, pinned: null });
  const latest = useRef(state);
  latest.current = state;
  const color = useRef(opts.color);
  color.current = opts.color;
  const pinOnce = opts.pinOnce ?? true;

  const post = useCallback(
    (m: PageMessage | { type: 'inloop:embedded' }) =>
      frame.current?.contentWindow?.postMessage(m, '*'),
    [frame],
  );
  const apply = useCallback((next: PinState) => {
    latest.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    // The previewed page is builder-written, so its messages are untrusted: only our own
    // frame's count, and toLook keeps only short, well-formed fields.
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const d = e.data as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') return;
      const r = pinOnMessage(latest.current, d, { color: color.current, pinOnce });
      if (r.state !== latest.current) apply(r.state);
      for (const m of r.send) post(m);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [frame, pinOnce, post, apply]);

  // The page hears about pointing whenever it changes, and when the colour does.
  useEffect(() => {
    post({ type: 'inloop:point-mode', on: state.pointing, color: opts.color });
  }, [state.pointing, opts.color, post]);

  return {
    pointing: state.pointing,
    pinned: state.pinned,
    setPointing: (on: boolean) => apply({ ...latest.current, pointing: on }),
    /** Lets go of the pin: off the screen and off the page together. */
    clear: () => {
      apply({ ...latest.current, pinned: null });
      post({ type: 'inloop:clear-pin' });
    },
    /** Lets go of the pin only if it's still this one (a note sent with it, say). */
    clearIf: (was: Look | null) => {
      if (!was || latest.current.pinned !== was) return;
      apply({ ...latest.current, pinned: null });
      post({ type: 'inloop:clear-pin' });
    },
    /** The frame finished loading: it's embedded, and told whether clicks point. */
    onLoad: () => {
      post({ type: 'inloop:embedded' });
      post({ type: 'inloop:point-mode', on: latest.current.pointing, color: color.current });
    },
  };
}
