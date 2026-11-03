/**
 * Every tip on the Mac, in Claude's words (ADR-092). Edit the copy here; the rules that pick one
 * are in `tips.ts`, and the iPhone's own list is `ios/Sources/InLoopiOS/TipsData.swift`.
 *
 * The voice: Claude telling you, in the first person, one line, a little playful and always
 * clear ("Psst, …", "I keep…"). Say what to do and where; a shortcut goes in the line itself.
 *
 * Order matters: on a screen, the first tip that applies is the one shown.
 */
import type { TipDef } from './tips.js';

/** What Claude says after "No more tips", before it goes. */
export const TIP_BYE = 'Okay, I’ll keep quiet. Settings › About brings my tips back.';

export const TIPS: TipDef[] = [
  // ── Home ────────────────────────────────────────────────────────────────────────────────────
  {
    // The standing row under the loops (ADR-066), until a phone is paired or it's hidden.
    id: 'home-iphone',
    screen: 'home',
    family: 'phone',
    trigger: 'first',
    max: 0,
    line: 'I’m on your iPhone too',
    detail: 'Save ideas and take meetings on the go',
    anchor: 'iphone-row',
    applies: (f) => !f?.paired,
    guide: 'app',
  },
  {
    id: 'home-share-sheet',
    screen: 'home',
    family: 'phone',
    trigger: 'first',
    max: 1,
    line: 'Put me at the top of your iPhone’s share sheet, and anything you find is two taps from a moodboard.',
    show: 'Show me',
    anchor: 'side-moodboards',
    applies: (f) => Boolean(f?.paired && !f.shared),
    guide: 'sheet',
  },

  // ── A loop's page ───────────────────────────────────────────────────────────────────────────
  {
    id: 'loop-share',
    screen: 'loop',
    family: 'app',
    trigger: 'new',
    max: 1,
    line: 'New, in beta: share this loop and we can work on it from two Macs.',
    show: 'Share it',
    anchor: 'loop-share',
    applies: (_f, c) => Boolean(c.canShare),
  },
  {
    id: 'loop-picture',
    screen: 'loop',
    family: 'app',
    trigger: 'first',
    max: 1,
    line: 'I drew this picture for your loop. Click it to pick another, or ask me for a new one.',
    show: 'Change it',
    anchor: 'loop-picture',
    applies: (_f, c) => Boolean(c.picture),
  },
  {
    id: 'loop-moodboard',
    screen: 'loop',
    family: 'app',
    trigger: 'new',
    max: 1,
    line: 'New: this loop has its own moodboard. Pin what you like and I’ll work from it.',
    show: 'Open it',
    anchor: 'loop-moodboard',
    applies: (_f, c) => Boolean(c.loopBoard),
  },

  // ── Moodboards ──────────────────────────────────────────────────────────────────────────────
  {
    // The long way: a file picked with the button, when dragging it in does the same.
    id: 'mood-drop',
    screen: 'moodboard',
    family: 'app',
    trigger: 'longway',
    max: 1,
    line: 'Psst, you can drag anything here and I’ll pin it to the board.',
    anchor: 'mood-add',
    applies: () => true,
  },
  {
    id: 'mood-save-from-phone',
    screen: 'moodboard',
    family: 'phone',
    trigger: 'first',
    max: 1,
    line: 'Spotted something on your phone? Share it to me and I’ll pin it on the right board.',
    show: 'Show me',
    anchor: 'mood-add',
    applies: (f, c) => Boolean(c.boardFromMacOnly) && !f?.shared,
    guide: 'try',
  },

  // ── Work, everything Claude made (⌘F) ───────────────────────────────────────────────────────
  {
    // The long way: Work opened with a click, when ⌘F opens it from anywhere on Home.
    id: 'work-find',
    screen: 'work',
    family: 'app',
    trigger: 'longway',
    max: 1,
    line: 'I keep everything I make in Work. Next time, ⌘F gets you here.',
    anchor: 'work-search',
    applies: () => true,
  },
  {
    // A pause with nothing typed.
    id: 'work-search',
    screen: 'work',
    family: 'app',
    trigger: 'hesitate',
    max: 1,
    line: 'Type anything: a word from a slide, a colour, a name. I look inside the work too.',
    anchor: 'work-search',
    applies: (_f, c) => Boolean(c.hasWork),
  },
  {
    id: 'work-present',
    screen: 'work',
    family: 'app',
    trigger: 'first',
    max: 1,
    line: 'Got a deck to show someone? Click Present and I’ll put it up full screen.',
    anchor: 'work-present',
    applies: (_f, c) => Boolean(c.hasDeck),
  },

  // ── Pre-join, the meeting, After ────────────────────────────────────────────────────────────
  {
    id: 'prejoin-on-phone',
    screen: 'prejoin',
    family: 'phone',
    trigger: 'first',
    max: 2,
    line: 'Rather take this one on your phone? Open me on your iPhone and tap Meet now.',
    show: 'Show me',
    anchor: 'join',
    applies: (f, c) => Boolean(f?.paired && !f.phoneMet && c.meetable),
    guide: 'meet',
  },
  {
    // Talking while muted, mid-meeting: the one kind of tip a meeting gets (the host speaks).
    id: 'meeting-muted-talk',
    screen: 'meeting',
    family: 'meeting',
    trigger: 'stuck',
    max: 3,
    again: true,
    line: 'You’re muted, so I can’t hear you. Click me or press ⌘D.',
    show: 'Unmute',
    anchor: 'mic',
    applies: (_f, c) => Boolean(c.muted),
  },
  {
    id: 'after-on-phone',
    screen: 'after',
    family: 'phone',
    trigger: 'first',
    max: 2,
    line: 'I take meetings on your iPhone too, and keep going when you lock it, like a call.',
    paired: 'Next time, take me on your phone. I keep going when you lock it, like a call.',
    show: 'Show me',
    anchor: 'after-home',
    applies: (f) => !f?.phoneMet,
    guide: 'meet',
  },
];
