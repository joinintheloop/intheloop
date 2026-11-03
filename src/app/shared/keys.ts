/**
 * The meeting's keyboard, as pure functions the window and the tests share. One table decides
 * what a key does whether it was pressed over the app or inside the work on stage (the stage's
 * page forwards the keys it doesn't own, `inloop:key`, Codex 04), so a presentation clicker or
 * ⌘D behaves the same wherever the last click was.
 *
 * - Space talks only in push-to-talk, and only when no control has focus: on a button it's the
 *   button's (Codex 03).
 * - ←/→ stay for moving focus; ⌘←/⌘→ and PageUp/PageDown move the meeting (Fable K2). In a deck
 *   with focus, ←/→ move a slide, as a presenter expects.
 * - A composing IME keeps every key it's composing with.
 * - With a choice up, "1", "2"… pick its options, as the keycaps on the card say (M12), before
 *   typing to the chat could take them.
 */
import { choiceForKey } from './meeting-ui.js';
import { navKey } from './nav.js';

/** A key press, from the window or forwarded by the stage's page (see `frameKey`). */
export interface KeyPress {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  /** An input method is composing (Japanese, Chinese, dead keys…). */
  composing: boolean;
  /** Focus is in a text field: an input, textarea, select or editable text. */
  editing: boolean;
  /** Focus is on another control (a button, link, tab…), whose Space and Enter are its own. */
  control: boolean;
  /** Forwarded from a slide deck on stage. */
  deck?: boolean;
}

export interface MeetingKeys {
  /** The end screen: the meeting's keys are done. */
  after: boolean;
  micOn: boolean;
  muted: boolean;
  pushToTalk: boolean;
  /** How many options the choice that's up has (0 or absent: no choice up). */
  choices?: number;
}

export type MeetingCommand =
  /** `slideOnly`: a deck's own ←/→, which move a slide but never a section. */
  | { kind: 'next' | 'back'; slideOnly?: boolean }
  | { kind: 'hold' }
  | { kind: 'type'; char: string }
  | { kind: 'escape' }
  | { kind: 'mute' }
  | { kind: 'camera' }
  | { kind: 'panel' }
  | { kind: 'trace' }
  /** Pick the choice's option at this index. */
  | { kind: 'choose'; index: number };

const plain = (e: KeyPress) => !e.metaKey && !e.ctrlKey && !e.altKey;

/** What a key press does in the meeting, or null when it's not the meeting's. */
export function meetingKey(e: KeyPress, at: MeetingKeys): MeetingCommand | null {
  if (e.composing || e.key === 'Process') return null;
  if (e.key === 'Escape' || e.code === 'Escape') return { kind: 'escape' };
  if (e.metaKey && !e.ctrlKey) {
    if (e.altKey && !e.shiftKey && e.code === 'KeyC') return { kind: 'panel' };
    if (!e.altKey && e.shiftKey && e.code === 'KeyD') return { kind: 'trace' };
    if (!e.altKey && !e.shiftKey && e.code === 'KeyD') return { kind: 'mute' };
    if (!e.altKey && !e.shiftKey && e.code === 'KeyE') return { kind: 'camera' };
  }
  if (at.after) return null;
  const dir = navKey(e, e.editing);
  if (dir) return { kind: dir };
  if (
    e.deck &&
    plain(e) &&
    !e.shiftKey &&
    !e.editing &&
    (e.key === 'ArrowRight' || e.key === 'ArrowLeft')
  )
    return { kind: e.key === 'ArrowRight' ? 'next' : 'back', slideOnly: true };
  if (at.choices && !e.deck && !e.repeat) {
    const i = choiceForKey(e, at.choices, e.editing);
    if (i !== null) return { kind: 'choose', index: i };
  }
  if (e.code === 'Space' || e.key === ' ') {
    if (!plain(e) || e.editing || e.control) return null;
    return at.pushToTalk && at.micOn && !at.muted ? { kind: 'hold' } : null;
  }
  // Without the mic, or muted, typing anywhere goes to the chat.
  if (
    (!at.micOn || at.muted) &&
    !e.editing &&
    !e.deck &&
    plain(e) &&
    e.key.length === 1 &&
    e.key !== ' '
  )
    return { kind: 'type', char: e.key };
  return null;
}

/** Keys the stage's page may forward. Anything else in an `inloop:key` message is dropped. */
const FORWARDED = new Set([
  'Escape',
  'PageUp',
  'PageDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'KeyC',
  'KeyD',
  'KeyE',
]);

/**
 * A key forwarded by the previewed page, which is builder-written and so untrusted: only the
 * keys above, short strings and strict booleans. A forwarded key never types into the chat.
 */
export function frameKey(d: unknown): (KeyPress & { phase: 'down' | 'up' }) | null {
  if (!d || typeof d !== 'object') return null;
  const m = d as Record<string, unknown>;
  if (m.type !== 'inloop:key' || (m.phase !== 'down' && m.phase !== 'up')) return null;
  if (typeof m.code !== 'string' || !FORWARDED.has(m.code)) return null;
  const key = typeof m.key === 'string' && m.key.length <= 20 ? m.key : '';
  const yes = (v: unknown) => v === true;
  return {
    phase: m.phase,
    key:
      m.code === 'Space' ? ' ' : /^(Escape|Page(Up|Down)|Arrow(Left|Right))$/.test(key) ? key : '',
    code: m.code,
    metaKey: yes(m.metaKey),
    ctrlKey: yes(m.ctrlKey),
    altKey: yes(m.altKey),
    shiftKey: yes(m.shiftKey),
    repeat: yes(m.repeat),
    composing: yes(m.composing),
    editing: yes(m.editing),
    control: yes(m.control),
    deck: yes(m.deck),
  };
}

/**
 * Whether a key the page forwarded may act. The page is untrusted (a starting point's own script
 * runs in it, ADR-065), so a Space press, which holds the mic in push-to-talk, counts only while
 * the person's focus is really in the work. Letting go always counts.
 */
export function frameKeyAllowed(
  k: { code: string; phase: 'down' | 'up' },
  focusInWork: boolean,
): boolean {
  return !(k.code === 'Space' && k.phase === 'down' && !focusInWork);
}
