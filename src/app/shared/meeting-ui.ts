/**
 * Small rules for how the meeting looks from moment to moment (polish wave 2), as pure functions
 * the window and the tests share: when the control bar fades, where plan usage shows, which keys
 * pick a choice, and when a still-open decision earns its one toast.
 */

/** The control bar fades after this long without the pointer or a key, as Meet's does (M3). */
export const IDLE_MS = 3000;

/**
 * Whether the bar may fade. Only in a voice meeting, where captions and the stage carry it; a
 * chat meeting keeps its controls in sight. Never with reduced motion (a bar that vanishes
 * without a fade reads as a glitch), and never while something in the bar needs it: a menu, a
 * toast, a hint, or the keyboard inside it (the window checks hover and focus itself).
 */
export function barCanFade(s: {
  voice: boolean;
  reducedMotion: boolean;
  /** A toast, the next guide or the ⋯ menu is showing. */
  busy: boolean;
}): boolean {
  return s.voice && !s.reducedMotion && !s.busy;
}

/** Plan usage moves into the side panel only when a limit is close (M14); otherwise it's in ⋯. */
export const USAGE_WARN = 0.8;

export function usageIsHigh(u: { fiveHour?: number; week?: number } | null): boolean {
  if (!u) return false;
  return Math.max(u.fiveHour ?? 0, u.week ?? 0) >= USAGE_WARN;
}

/**
 * The option a key picks (M12): "1" for the first, "2" for the second, and so on, as the keycaps
 * on the cards say. Not while typing, and not with a modifier (⌘1 belongs to the app).
 */
export function choiceForKey(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean },
  options: number,
  typing: boolean,
): number | null {
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return null;
  if (!/^[1-9]$/.test(e.key)) return null;
  const i = Number(e.key) - 1;
  return i < options ? i : null;
}

/**
 * Decisions that have just been left open (M20): those in `next` that weren't in `prev` and
 * haven't had their toast yet. Each gets one toast, once; after that the agenda's tag carries it.
 */
export function newlyOpen(prev: string[], next: string[], told: ReadonlySet<string>): string[] {
  return next.filter((id) => !prev.includes(id) && !told.has(id));
}

/**
 * How long "Finish meeting" ignores presses after Next turns into it. It takes Next's place on
 * the last section, so without this a quick double click on Next, or Enter held on it, would end
 * the meeting.
 */
export const FINISH_ARM_MS = 800;

/** Whether "Finish meeting", showing since `since`, takes a press at `now`. */
export function finishArmed(since: number, now: number): boolean {
  return now - since >= FINISH_ARM_MS;
}

/**
 * What Claude says, as the meeting starts, when it can't hear you (the owner, 2026-11-01: "if
 * muted when a meeting starts, make that clear before trying to talk"), in its own voice
 * (ADR-092). Null when it can. The window shows it at the start only, beside the mic button,
 * until it's fixed, typed past or closed. Talking while muted later gets Claude's own tip.
 */
export interface MicNotice {
  kind: 'muted' | 'typing' | 'denied' | 'error';
  title: string;
  detail: string;
  /** The one fix, as a button; none when only the person can fix it elsewhere. */
  action?: { label: string; key?: string; does: 'unmute' | 'turn-on' | 'settings' };
}

export function micNotice(s: {
  muted: boolean;
  micOn: boolean;
  /** The mic as macOS reports it; null until it's known. */
  mic: 'on' | 'off' | 'muted' | 'denied' | 'error' | 'prompt' | null;
  /** The native Mac app, which can open System Settings. */
  native: boolean;
}): MicNotice | null {
  if (!s.micOn) {
    return {
      kind: 'typing',
      title: 'Your mic is off',
      detail: 'You joined to type, so I can’t hear you.',
      action: { label: 'Turn on mic', key: '⌘D', does: 'turn-on' },
    };
  }
  if (s.mic === 'denied') {
    return {
      kind: 'denied',
      title: 'I can’t hear you',
      detail: 'Microphone access is off for In the Loop. Type to me for now.',
      ...(s.native && { action: { label: 'Open System Settings', does: 'settings' as const } }),
    };
  }
  if (s.mic === 'error') {
    return {
      kind: 'error',
      title: 'I can’t hear you',
      detail: 'Your mic didn’t start. Type to me for now, or pick another mic in ⋯.',
    };
  }
  if (s.muted || s.mic === 'muted') {
    return {
      kind: 'muted',
      title: 'You’re muted',
      detail: 'So I can’t hear you yet. Unmute to talk, or just type to me.',
      action: { label: 'Unmute', key: '⌘D', does: 'unmute' },
    };
  }
  return null;
}
