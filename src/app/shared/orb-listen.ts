/**
 * Turn and listen (#38): the moment you start talking (the mic hears you) or typing, the orb
 * stops, turns towards you and quiets; when you stop, it goes back to what it was doing. This is
 * when it listens, as a small state machine, so the timing rules are tested:
 * - **Voice starts it at once**, with no settle: the turn must land within half a second.
 * - **Voice ends after a short settle**, so a breath between two words doesn't send it away and
 *   back (the native voice already holds `hearing` through short gaps).
 * - **Typing** starts it with the first character and ends when the message is sent or cleared,
 *   or after a pause in typing: text left in the box doesn't hold the orb forever.
 */

export type ListenBy = 'voice' | 'typing';

export interface ListenState {
  by: ListenBy | null;
  hearing: boolean;
  /** When the mic last stopped hearing you (ms). */
  quietAt?: number;
  /** When you last typed (ms), while the box has text. */
  keyAt?: number;
}

export type ListenEvent =
  | { type: 'hearing'; on: boolean }
  /** The draft changed: `empty` once it's sent or cleared. */
  | { type: 'draft'; empty: boolean }
  /** Time passed (a timer for `nextCheck`). */
  | { type: 'tick' };

export const LISTEN = {
  /** Quiet this long before it stops listening to your voice. */
  settleMs: 350,
  /** A pause in typing this long and it goes back (the text stays in the box). */
  typingIdleMs: 3000,
} as const;

export const LISTEN_START: ListenState = { by: null, hearing: false };

export function listen(s: ListenState, e: ListenEvent, now: number): ListenState {
  let next: ListenState = { ...s };
  if (e.type === 'hearing') {
    if (e.on === s.hearing) return s;
    next.hearing = e.on;
    if (e.on) {
      next.by = 'voice';
      delete next.quietAt;
    } else next.quietAt = now;
  } else if (e.type === 'draft') {
    if (e.empty) {
      delete next.keyAt;
      if (s.by === 'typing') next.by = null;
    } else {
      next.keyAt = now;
      if (s.by === null) next.by = 'typing';
    }
  }
  // What time alone ends.
  if (next.by === 'voice' && !next.hearing && now - (next.quietAt ?? now) >= LISTEN.settleMs)
    next.by = next.keyAt !== undefined && now - next.keyAt < LISTEN.typingIdleMs ? 'typing' : null;
  if (next.by === 'typing' && (next.keyAt === undefined || now - next.keyAt >= LISTEN.typingIdleMs))
    next.by = null;
  if (
    next.by === s.by &&
    next.hearing === s.hearing &&
    next.quietAt === s.quietAt &&
    next.keyAt === s.keyAt
  )
    next = s;
  return next;
}

/** In how many ms the state could change by itself (for a timer), or null. */
export function nextCheck(s: ListenState, now: number): number | null {
  if (s.by === 'voice' && !s.hearing && s.quietAt !== undefined)
    return Math.max(0, s.quietAt + LISTEN.settleMs - now);
  if (s.by === 'typing' && s.keyAt !== undefined)
    return Math.max(0, s.keyAt + LISTEN.typingIdleMs - now);
  return null;
}
