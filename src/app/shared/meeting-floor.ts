/**
 * Who has the floor in a voice meeting, worked out from real signals, so the room shows one
 * speaker at a time (ADR-071). Plain functions, tested on their own (test/meeting-floor.test.ts).
 *
 * The service's `presence` alone isn't enough: it says "speaking" as soon as the first sentence
 * starts being made, a second or more before any sound, and it can't know about the moments
 * before a spoken turn reaches it (your speech being understood). So the room also follows:
 * - `spoken`: the sound of a sentence started (the shell played it). Until the first one after
 *   Claude starts thinking, Claude is still thinking, whatever presence says.
 * - the shell's `utterance` events: your speech ended and went to be understood (`sent`), came to
 *   nothing (`dropped`), or cut Claude off (`barge-in`).
 * - `you`: a turn the service took (typed or spoken).
 * - the mic's `hearing`: the shell hears you talking now. While Claude speaks, that's only true
 *   for a real interruption (the shell's echo threshold), so it means a barge-in.
 */
import type { Presence } from './ipc.js';

/** What the room shows: nobody yet, the floor open, you talking, Claude thinking or speaking. */
export type Floor = 'idle' | 'listening' | 'hearing' | 'thinking' | 'speaking';

export interface FloorTrack {
  /** The service's presence, as last sent. */
  presence: Presence;
  /** A sentence of Claude's has made a sound since Claude last started thinking. */
  sounded: boolean;
  /** When Claude started on what it's doing now (a turn, or more work mid-reply). */
  thinkingSince: number | null;
  /**
   * When your turn left you (your speech went to be understood, or a turn was taken), until
   * the service says what Claude is doing about it.
   */
  awaitingSince: number | null;
  /** The service took that turn (its `you` came back), so the next open floor ends the wait. */
  taken: boolean;
  /** Something was said in this meeting already, so a pause is a pause, not the start. */
  spokeYet: boolean;
}

export type FloorEvent =
  | { type: 'presence'; presence: Presence }
  | { type: 'spoken' }
  | { type: 'you' }
  | { type: 'utterance'; state: 'sent' | 'dropped' | 'barge-in' }
  /** Claude's voice turned on or off. */
  | { type: 'speaking'; on: boolean };

export const FLOOR_START: FloorTrack = {
  presence: 'thinking',
  sounded: false,
  thinkingSince: null,
  awaitingSince: null,
  taken: false,
  spokeYet: false,
};

/** A pause longer than this says "Thinking…" in the caption lane; shorter ones just flow. */
export const THINKING_LINE_MS = 600;
/**
 * How long a turn that left you waits for the service before the room stops showing Claude as
 * thinking about it. Generous: a slow transcription on a busy Mac takes seconds. A turn the
 * service takes says "thinking" itself, so this only ends a turn that never arrived.
 */
export const AWAIT_MAX_MS = 20_000;

export function floorStep(t: FloorTrack, e: FloorEvent, now: number): FloorTrack {
  switch (e.type) {
    case 'presence': {
      const p = e.presence;
      if (p === 'thinking')
        return {
          ...t,
          presence: p,
          sounded: false,
          // Thinking started when your turn left you, if it did: that's the wait you feel.
          thinkingSince: t.thinkingSince ?? t.awaitingSince ?? now,
          awaitingSince: null,
          taken: false,
        };
      if (p === 'speaking')
        return {
          ...t,
          presence: p,
          // Still silent: Claude is getting its first words ready, which is thinking too.
          thinkingSince: t.sounded ? null : (t.thinkingSince ?? t.awaitingSince ?? now),
          awaitingSince: null,
          taken: false,
        };
      // The floor opens (or nobody's there). A turn on its way still counts: after an
      // interruption, the cut reply ends after your words went off to be understood but before
      // the service has them. One it already took is over (Claude asked something, say).
      return {
        ...t,
        presence: p,
        sounded: false,
        thinkingSince: null,
        ...(t.taken && { awaitingSince: null, taken: false }),
      };
    }
    case 'spoken':
      return {
        ...t,
        sounded: true,
        thinkingSince: null,
        awaitingSince: null,
        taken: false,
        spokeYet: true,
      };
    case 'you':
      return { ...t, spokeYet: true, awaitingSince: t.awaitingSince ?? now, taken: true };
    case 'utterance':
      if (e.state === 'sent') return { ...t, spokeYet: true, awaitingSince: now, taken: false };
      if (e.state === 'dropped') return { ...t, awaitingSince: null, taken: false };
      // Claude stops for you: its reply is over as far as the room goes.
      return { ...t, sounded: false, thinkingSince: null };
    case 'speaking':
      // The voice turned on mid-reply: the next sound decides; off: nothing will sound.
      return { ...t, sounded: false };
  }
}

export interface FloorNow {
  /** The shell hears you talking now (only a real interruption while Claude speaks). */
  hearing: boolean;
  /** Claude's voice is on (off: it writes, and its "speaking" is never heard). */
  voiceOn: boolean;
  now: number;
}

function awaiting(t: FloorTrack, now: number): boolean {
  return t.awaitingSince !== null && now - t.awaitingSince < AWAIT_MAX_MS;
}

export function floorOf(t: FloorTrack, n: FloorNow): Floor {
  // You have the floor whenever you're talking, including over Claude (it stops for you).
  if (n.hearing) return 'hearing';
  if (t.presence === 'speaking') return n.voiceOn && !t.sounded ? 'thinking' : 'speaking';
  if (t.presence === 'thinking') return 'thinking';
  if (awaiting(t, n.now)) return 'thinking';
  return t.presence === 'idle' ? 'idle' : 'listening';
}

/** The presence Claude's tile and orb show for a floor. */
export function shownPresence(f: Floor): Presence {
  return f === 'hearing' ? 'listening' : f;
}

/**
 * When Claude started thinking, for the "Thinking…" line: null when it isn't, or when nothing
 * has been said yet (the meeting getting ready has its own words).
 */
export function thinkingFrom(t: FloorTrack, f: Floor): number | null {
  if (f !== 'thinking' || !t.spokeYet) return null;
  return t.thinkingSince ?? t.awaitingSince;
}

/** Whether the caption lane says "Thinking…": only once the wait is long enough to notice. */
export function showsThinking(t: FloorTrack, f: Floor, now: number): boolean {
  const from = thinkingFrom(t, f);
  return from !== null && now - from >= THINKING_LINE_MS;
}

/**
 * The next moment the room's view of the floor changes with no event (the "Thinking…" line
 * appearing, a lost turn giving up), so the window can look again then. Null: nothing pending.
 */
export function floorNextCheck(t: FloorTrack, f: Floor, now: number): number | null {
  const at: number[] = [];
  const from = thinkingFrom(t, f);
  if (from !== null && now - from < THINKING_LINE_MS) at.push(from + THINKING_LINE_MS);
  if (awaiting(t, now) && t.awaitingSince !== null) at.push(t.awaitingSince + AWAIT_MAX_MS);
  return at.length ? Math.min(...at) : null;
}

/**
 * Your mic level as the room shows it (your tile, the mic button's ring). While Claude has the
 * floor the mic mostly hears Claude's own voice from the speakers, so it shows nothing, unless
 * you really are talking (then the floor is yours: `hearing`).
 */
export function meterLevel(f: Floor, s: { level: number; muted: boolean; micOn: boolean }): number {
  if (s.muted || !s.micOn) return 0;
  if (f === 'speaking' || f === 'thinking') return 0;
  return s.level;
}
