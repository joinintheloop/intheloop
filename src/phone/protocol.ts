import { z } from 'zod';
import { ScreenPart } from '../core/meeting/screens.js';
import { PhoneSave } from '../core/moodboard/contract.js';

/**
 * The companion phone's one message format (ADR-040). The Mac's LAN bridge (HTTP + SSE) and
 * Connect (Firestore, end-to-end encrypted, ADR-041) carry exactly these objects; the transports
 * only frame or encrypt them. `scripts/phone-fixtures.ts` writes one example of each to
 * `ios/Fixtures/`, and the Swift tests decode them, so a change here that the phone can't read
 * fails a test on both sides.
 *
 * Rules for changing it: additive only within a protocol version (new optional fields, new
 * variants the phone decodes as "other"); anything else is PROTOCOL + 1.
 */

export const PROTOCOL = 2;

const id = z.string().min(1).max(80);
const iso = z.string().max(40);
const text = (max: number) => z.string().max(max);

// ── What the phone shows ─────────────────────────────────────────────────────────────────

/**
 * A loop's picture for the phone (ADR-080): the window's `LoopVisual` without its SVG, which the
 * phone can't draw safely. `jpeg` is the picture made on the Mac, 160 px square; without it the
 * phone shows the loop's `color` with the Open O pattern from its name. `kind` is drawn, emoji,
 * photo or pattern; anything newer reads as pattern.
 */
export const PhoneVisual = z.object({
  version: z.string().max(40),
  color: z.string().max(7),
  kind: z.string().max(20),
  source: z.enum(['claude', 'you']),
  locked: z.boolean(),
  drawing: z.boolean().optional(),
  /** A JPEG data URL, ≤ 24 KB. */
  jpeg: z.string().max(32_000).optional(),
  idea: text(200).optional(),
  /** The person's emoji: the phone draws it on `color` when there's no `jpeg`. */
  emoji: z.string().max(16).optional(),
});
export type PhoneVisual = z.infer<typeof PhoneVisual>;

/**
 * A person in a shared loop (ADR-091), as the phone draws them: a name and a disc (their look's
 * colour and initial). `you`: the person holding this phone.
 */
export const PhonePerson = z.object({
  id: text(80),
  name: text(80),
  color: z.string().max(7),
  initial: z.string().max(4),
  you: z.boolean().optional(),
});
export type PhonePerson = z.infer<typeof PhonePerson>;

/**
 * "Done on Sam's Mac" (ADR-091): another Mac took the meeting and did the work, and this Mac
 * pulled it in. The phone shows it on the loop's card and page, with a catch-up meeting
 * (`meeting:start` with `{ kind: 'catch-up' }`) and Dismiss (`sharing:seen`).
 */
export const PhoneElsewhere = z.object({
  id: text(80),
  person: PhonePerson,
  mac: text(80),
  finished: z.boolean(),
  headline: text(200),
  summary: text(300),
  built: z.array(text(200)).max(8),
  decisions: z.array(text(300)).max(6),
  work: z.array(text(300)).max(20),
  meetingAt: iso.optional(),
  at: iso,
});
export type PhoneElsewhere = z.infer<typeof PhoneElsewhere>;

/**
 * A shared loop (ADR-091), on its `LoopSummary`: who's in it, someone meeting or building on
 * another Mac, and the "done on another device" card. Absent for a loop only on the Mac. Older
 * phones ignore it; older Macs never send it.
 */
export const PhoneShared = z
  .object({
    repo: text(200),
    members: z.array(PhonePerson).max(12),
    meeting: z.object({ person: PhonePerson, since: iso }).optional(),
    building: z
      .object({
        person: PhonePerson,
        mac: text(80),
        since: iso,
        quiet: z.boolean().optional(),
      })
      .optional(),
    queued: z.boolean().optional(),
    elsewhere: PhoneElsewhere.optional(),
    /**
     * ok, offline, signed-out, attention, or paused (shared loops are off in the Mac's Settings ›
     * Beta: show only "Shared loop: sync is off", no card or catch-up); anything newer reads as ok.
     */
    sync: z.object({ state: z.string().max(20), note: text(300).optional() }),
  })
  .passthrough();
export type PhoneShared = z.infer<typeof PhoneShared>;

/** A loop as the Mac reports it (`ProjectSummary` in ipc.ts), the fields the phone uses. */
export const LoopSummary = z
  .object({
    name: id,
    title: text(200),
    goal: text(2000),
    status: z.string().max(20),
    openTasks: z.number().int().nonnegative(),
    doneTasks: z.number().int().nonnegative(),
    workCount: z.number().int().nonnegative(),
    changes: z.number().int().nonnegative(),
    openQuestions: z.number().int().nonnegative().optional(),
    lastMeeting: iso.optional(),
    nextMeeting: iso.optional(),
    nextMeetingId: id.optional(),
    progress: z
      .object({ done: z.number(), total: z.number(), current: text(200).optional() })
      .optional(),
    prepared: z
      .object({
        story: text(2000).optional(),
        segments: z.number().int(),
        sections: z.array(text(120)).max(30),
      })
      .optional(),
    /** Its picture (ADR-080). Older Macs send none; the phone draws the pattern from the name. */
    visual: PhoneVisual.optional(),
    /** A shared loop (ADR-091). */
    shared: PhoneShared.optional(),
  })
  .passthrough();
export type LoopSummary = z.infer<typeof LoopSummary>;

/**
 * The picture sheet (`visual:get`, and `visual:set`'s answer): the picture now, Claude's other
 * ideas to pick from, the colours, and what's asked or went wrong.
 */
export const PhoneVisualView = z.object({
  project: id,
  current: PhoneVisual,
  variants: z
    .array(
      z.object({
        id: z.string().max(4),
        idea: text(200),
        jpeg: z.string().max(32_000).optional(),
        chosen: z.boolean(),
      }),
    )
    .max(4),
  colors: z
    .array(z.object({ id: z.string().max(20), name: text(40), hex: z.string().max(7) }))
    .max(12),
  colorId: z.string().max(20),
  problem: text(300).optional(),
  asked: text(300).optional(),
});
export type PhoneVisualView = z.infer<typeof PhoneVisualView>;

/** A calendar entry (`CalendarEvent` in ipc.ts). */
export const CalendarEntry = z.object({
  project: id,
  title: text(200),
  kind: z.enum(['meeting', 'held', 'build']),
  start: iso,
  end: iso,
  meetingId: id.optional(),
});
export type CalendarEntry = z.infer<typeof CalendarEntry>;

/**
 * Something that needs the person, for Today's "For you": an open question Claude asked, a
 * decision waiting for the next meeting, or feedback they sent and whether it landed.
 */
export const InboxItem = z.object({
  kind: z.enum(['question', 'decision', 'feedback']),
  project: id,
  /** The question, decision or feedback id in the project's files. */
  id,
  text: text(2000),
  /** feedback: queued (on the Mac, not built yet), done (built), dropped. */
  state: z.enum(['open', 'queued', 'done', 'dropped']),
  at: iso.optional(),
});
export type InboxItem = z.infer<typeof InboxItem>;

/** A piece of work on a loop's shelf (`WorkItem` in src/core/work/list.ts). */
export const WorkPiece = z.object({
  path: text(300),
  kind: z.string().max(20),
  title: text(200),
  count: z.number().int().optional(),
  updatedAt: iso,
  /** A small phone-width preview, when the Mac has one (JPEG data URL, ≤ 120 KB). */
  thumb: z.string().max(170_000).optional(),
});
export type WorkPiece = z.infer<typeof WorkPiece>;

/**
 * A piece of work found by `work:library` (ADR-084): the shelf's piece, with its loop, whether
 * it's new since that loop's last meeting, and the words around a match inside it.
 */
export const WorkHit = WorkPiece.omit({ thumb: true }).extend({
  project: id,
  projectTitle: text(200),
  isNew: z.boolean(),
  snippet: text(240).optional(),
});
export type WorkHit = z.infer<typeof WorkHit>;

/** `work:library`'s answer: at most 40 pieces, best first, and how many matched in all. */
export const WorkLibrary = z.object({
  items: z.array(WorkHit).max(40),
  total: z.number().int().nonnegative(),
});
export type WorkLibrary = z.infer<typeof WorkLibrary>;

/** A held meeting, as minutes: what was decided and what Claude built after. */
export const MeetingRecord = z.object({
  id,
  endedAt: iso,
  minutes: z.number().int().nonnegative().optional(),
  decisions: z.array(text(500)).max(30),
  built: z.array(text(300)).max(50),
  /** The last lines of the transcript, for a glance (the full one stays on the Mac). */
  excerpt: z.array(z.object({ who: z.enum(['claude', 'you']), text: text(1000) })).max(12),
});
export type MeetingRecord = z.infer<typeof MeetingRecord>;

/**
 * A phone's save, filed onto a moodboard (ADR-056): the inbox `id` that `moodboard:save`
 * answered, the moodboard (`board` null: the account's), and Claude's reason when it sorted
 * it. Sent as a `moodboard-filed` event (live, over Wi-Fi) and kept on Today for a day
 * (`moodboardFiled`), which is how a phone on Connect, or one that was away, hears it.
 */
export const MoodboardFiled = z.object({
  id,
  board: id.nullable(),
  boardTitle: text(200),
  by: z.enum(['claude', 'target']),
  reason: text(300),
  at: iso.optional(),
});
export type MoodboardFiled = z.infer<typeof MoodboardFiled>;

/** Today: everything the home screen needs, in one snapshot. */
export const HomeSnapshot = z.object({
  mac: z.object({
    name: text(80),
    awake: z.boolean(),
    at: iso,
    /**
     * The hello's capabilities, here too (ADR-067): through Connect the phone never gets the
     * Mac's own hello, so this is how it knows which screens this Mac can serve.
     */
    capabilities: z.array(z.string().max(30)).max(30).optional(),
  }),
  loops: z.array(LoopSummary).max(200),
  calendar: z.array(CalendarEntry).max(500),
  inbox: z.array(InboxItem).max(100),
  /** The meeting running on the Mac now, if any. */
  live: z
    .object({
      project: id,
      title: text(200),
      startedAt: iso,
      /** Where it runs now: the phone, or the Mac after Take over (ADR-046). */
      channel: z.enum(['mac', 'phone']).optional(),
    })
    .optional(),
  /** Saves from a phone filed in the last day, newest first (ADR-056). */
  moodboardFiled: z.array(MoodboardFiled).max(20).optional(),
  /**
   * Shared loops (a beta, ADR-091) are on in the Mac's Settings › Beta. The phone shows the
   * shared-loop card, catch-up and states only when this is true; a shared loop whose
   * `shared.sync.state` is `paused` shows only its quiet "sync is off" line. Older Macs omit it (off).
   */
  sharedLoops: z.boolean().optional(),
});
export type HomeSnapshot = z.infer<typeof HomeSnapshot>;

// ── Parity (ADR-067): what the phone needs to do everything the Mac window does ─────────

/** One of the charter's choices: a role, a step size or what the person decides (ADR-055). */
export const PhoneChoice = z.object({
  id,
  label: text(80),
  line: text(300),
  step: z.string().max(40).optional(),
  involve: z.string().max(40).optional(),
});
export type PhoneChoice = z.infer<typeof PhoneChoice>;

/**
 * The loop charter (`CharterView` in ipc.ts) for the phone: how Claude works with you and each
 * part. The choices' words are in the catalog (they're the same for every loop); a past-work
 * loop's folder stays on the Mac.
 */
export const PhoneCharter = z.object({
  role: z.string().max(40),
  step: z.string().max(40),
  involve: z.string().max(40),
  roleChosen: z.boolean(),
  parts: z
    .array(
      z.object({
        field: z.string().max(40),
        heading: text(120),
        hint: text(300),
        group: text(80),
        text: text(2000),
      }),
    )
    .max(20),
  startedFrom: z
    .object({
      kind: z.enum(['starting-point', 'past-work', 'idea']),
      name: text(200).optional(),
      repo: text(200).optional(),
      draft: z.boolean(),
    })
    .optional(),
});
export type PhoneCharter = z.infer<typeof PhoneCharter>;

/** The loop's plan (plan.md): phases and their tasks, as the Mac keeps them. */
export const LoopPlan = z.object({
  title: text(200),
  goal: text(2000),
  phases: z
    .array(
      z.object({
        title: text(200),
        tasks: z
          .array(
            z.object({
              id,
              text: text(500),
              /** todo, doing, done, blocked, dropped. */
              status: z.string().max(10),
            }),
          )
          .max(100),
      }),
    )
    .max(30),
});
export type LoopPlan = z.infer<typeof LoopPlan>;

/** A decision made in a meeting (decisions.md). */
export const PhoneDecision = z.object({
  id,
  text: text(500),
  /** The meeting it was made in. */
  meeting: id.optional(),
});
export type PhoneDecision = z.infer<typeof PhoneDecision>;

/** A note left on the work, and whether Claude has built it (feedback.md). */
export const PhoneFeedback = z.object({
  id,
  text: text(1000),
  state: z.enum(['open', 'queued', 'done', 'dropped']),
  /** Left between meetings (the window's or the phone's), or in which meeting. */
  meeting: id.optional(),
});
export type PhoneFeedback = z.infer<typeof PhoneFeedback>;

/** The latest Google copy of a piece of work (`GoogleExport` in ipc.ts). */
export const PhoneExport = z.object({
  path: text(300),
  app: text(40),
  url: text(500),
  exportedAt: iso,
});
export type PhoneExport = z.infer<typeof PhoneExport>;

/** One loop, in detail. */
export const LoopSnapshot = z.object({
  loop: LoopSummary,
  work: z.array(WorkPiece).max(60),
  meetings: z.array(MeetingRecord).max(30),
  questions: z.array(InboxItem).max(50),
  // ADR-067, all optional: an older Mac sends none of them.
  charter: PhoneCharter.optional(),
  plan: LoopPlan.optional(),
  /** What good looks like and what done means (standard.md), as text. */
  standard: text(4000).optional(),
  decisions: z.array(PhoneDecision).max(100).optional(),
  feedback: z.array(PhoneFeedback).max(50).optional(),
  exports: z.array(PhoneExport).max(60).optional(),
});
export type LoopSnapshot = z.infer<typeof LoopSnapshot>;

/** A pin on a moodboard (`MoodPin` in ipc.ts), with a small picture when it has one. */
export const PhonePin = z.object({
  id,
  /** image, link, note, quote, color, file. */
  kind: z.string().max(20),
  title: text(300).optional(),
  why: text(500).optional(),
  text: text(2000).optional(),
  url: text(2000).optional(),
  /** article, news, video, product, place, page. */
  linkKind: z.string().max(20).optional(),
  color: text(20).optional(),
  /** A file's own name ("brief.pdf"). */
  name: text(200).optional(),
  addedBy: z.string().max(10),
  addedAt: iso,
  /** It has a picture: `thumb` when it fit the board's budget, else ask with `phone:pin`. */
  picture: z.boolean().optional(),
  /** A JPEG data URL, about 240 px on the long side. */
  thumb: z.string().max(40_000).optional(),
  /**
   * A link's preview (ADR-068): what its page says about itself, and its picture's size (the
   * picture is the pin's `picture`). Optional: older Macs and unread links have none.
   */
  preview: z
    .object({
      site: text(120).optional(),
      description: text(400).optional(),
      w: z.number().int().positive().max(100_000).optional(),
      h: z.number().int().positive().max(100_000).optional(),
    })
    .optional(),
  filed: z.object({ by: z.string().max(10), reason: text(300).optional(), at: iso }).optional(),
  /** Shown on a sub-loop's board but pinned on its loop's. */
  inheritedFrom: z.object({ key: id, title: text(200) }).optional(),
});
export type PhonePin = z.infer<typeof PhonePin>;

/** A save waiting in the inbox, or filed lately. */
export const MoodInboxItem = z.object({
  id,
  kind: z.string().max(20),
  title: text(200).optional(),
  savedAt: iso.optional(),
  from: z.string().max(10),
  /** Filed: where it went (`board` null: the account's), by whom, and why. */
  board: id.nullable().optional(),
  boardTitle: text(200).optional(),
  by: z.string().max(10).optional(),
  reason: text(300).optional(),
  at: iso.optional(),
  /** It was moved after (null: to the account's board). */
  movedTo: id.nullable().optional(),
});
export type MoodInboxItem = z.infer<typeof MoodInboxItem>;

/** Every moodboard and the save inbox: the Moodboard tab (`MoodboardHome` in ipc.ts). */
export const MoodboardsSnapshot = z.object({
  boards: z
    .array(
      z.object({
        /** null: the account's, "Everything you like". */
        key: id.nullable(),
        title: text(200),
        level: z.enum(['account', 'loop', 'sub']),
        parent: id.optional(),
        count: z.number().int().nonnegative(),
        /** Connect only: the opaque id of this board's snapshot document. */
        cloudId: z.string().max(80).optional(),
        /** The newest picture on it, as a small JPEG data URL. */
        cover: z.string().max(40_000).optional(),
        /** When its pins or its summary last changed: a phone with an older copy reads it again. */
        updatedAt: iso.optional(),
      }),
    )
    .max(200),
  inbox: z.object({
    waiting: z.array(MoodInboxItem).max(100),
    filed: z.array(MoodInboxItem).max(40),
    sorting: z.boolean(),
    error: text(300).optional(),
  }),
});
export type MoodboardsSnapshot = z.infer<typeof MoodboardsSnapshot>;

/** One moodboard, open (`MoodboardView` in ipc.ts). */
export const BoardSnapshot = z.object({
  key: id.nullable(),
  title: text(200),
  level: z.enum(['account', 'loop', 'sub']),
  pins: z.array(PhonePin).max(300),
  /** A sub-loop's: its loop's pins, after its own. */
  fromAbove: z.array(PhonePin).max(300).optional(),
  /** Pins left out to fit (the newest are kept). */
  more: z.number().int().nonnegative().optional(),
  summary: z
    .object({
      oneLine: text(300),
      style: text(1000),
      palette: z.array(text(20)).max(12),
      references: text(1000),
      avoid: text(1000),
      at: iso,
      due: z.boolean(),
    })
    .optional(),
  /** Claude is reading it now. */
  reading: z.boolean().optional(),
  /** The older brain files, shown as the board's words. */
  words: z.array(z.object({ label: text(80), lines: z.array(text(500)).max(60) })).max(6),
  inherits: z
    .array(z.object({ key: id.nullable(), title: text(200), count: z.number().int() }))
    .max(3),
});
export type BoardSnapshot = z.infer<typeof BoardSnapshot>;

/** A loop template on the New loop sheet (`Starter` in ipc.ts). */
export const PhoneStarter = z.object({
  id,
  label: text(80),
  blurb: text(500),
  author: text(80).optional(),
  source: z.enum(['shipped', 'personal']),
  lengthMinutes: z.number().int(),
  frequency: text(40),
  role: z.object({ id, label: text(80), step: text(80) }).optional(),
  deliverable: text(300).optional(),
  promise: text(300).optional(),
  after: text(300).optional(),
});
export type PhoneStarter = z.infer<typeof PhoneStarter>;

/** A featured starting point (`FeaturedCard`, ADR-065). */
export const PhoneFeatured = z.object({
  id,
  repo: text(200),
  name: text(200),
  promise: text(300),
  after: text(300).optional(),
  /** The tile's picture, when small enough (a JPEG or PNG data URL). */
  picture: z.string().max(60_000).optional(),
  reviewed: z.object({ by: text(80), date: text(40) }),
});
export type PhoneFeatured = z.infer<typeof PhoneFeatured>;

/** What a new loop can start from, and the charter's choices: the New loop sheet. */
export const CatalogSnapshot = z.object({
  starters: z.array(PhoneStarter).max(60),
  featured: z.array(PhoneFeatured).max(40),
  choices: z.object({
    roles: z.array(PhoneChoice).max(12),
    steps: z.array(PhoneChoice).max(12),
    involves: z.array(PhoneChoice).max(12),
  }),
  /** Claude Code has worked in folders on this Mac, so "From past work" can offer something. */
  pastWork: z.boolean().optional(),
});
export type CatalogSnapshot = z.infer<typeof CatalogSnapshot>;

/** A paired phone as the Mac lists it (`PhoneEntry` in ipc.ts). */
export const PhoneListed = z.object({
  /** The Wi-Fi pairing's id, or `c:<uid>` for a phone paired only through Connect. */
  id: text(140),
  /** As the Mac shows it: its rename, else the phone's nickname. */
  name: text(40),
  /** What the phone calls itself, when the Mac renamed it. */
  nickname: text(40).optional(),
  renamed: z.boolean().optional(),
  pairedAt: iso,
  lastSeen: iso.optional(),
  connected: z.boolean(),
  away: z.boolean(),
});
export type PhoneListed = z.infer<typeof PhoneListed>;

/** Settings, as the phone's You tab shows them. */
export const SettingsSnapshot = z.object({
  mac: text(80),
  me: z.object({ name: text(120) }),
  /** About me, in the person's words (≤ 20,000 characters). */
  aboutMe: text(20_000),
  /**
   * A hash of About me as it is now. `brain:set` takes it back as its second argument, so an
   * edit that waited for a sleeping Mac never overwrites a newer one made there.
   */
  aboutMeRev: z.string().max(40),
  /** What Claude remembers across loops. */
  memories: z
    .array(
      z.object({
        id,
        kind: z.enum(['do', 'dont']),
        text: text(1000),
        /** The loop it was learned in. */
        from: text(80),
        /** The preference it records, if any (sent back as is on Undo). */
        key: text(80).optional(),
        value: text(500).optional(),
      }),
    )
    .max(300),
  /** Every loop, and whether it's kept out of the others' context. */
  loops: z.array(z.object({ name: id, title: text(200), leftOut: z.boolean() })).max(200),
  voice: z.object({
    listening: z.enum(['always', 'push-to-talk']),
    speak: z.boolean(),
    talk: z.boolean(),
    claude: z.string().max(20),
    presenter: z.string().max(20).optional(),
    naturalReady: z.boolean(),
    voices: z.array(z.object({ id, name: text(40), blurb: text(80) })).max(10),
    /** ADR-076: the model that hosts meetings (a model id), and the ones to choose from. */
    host: z.string().max(40).optional(),
    hosts: z
      .array(z.object({ id: z.string().max(40), name: text(40), blurb: text(80) }))
      .max(6)
      .optional(),
    /**
     * ADR-111: words the person corrected, and how each is said. The phone's own voice swaps
     * them in as the Mac's does; what's shown keeps the word as written. Absent from an older Mac.
     */
    says: z
      .array(z.object({ word: text(60), like: text(80) }))
      .max(200)
      .optional(),
  }),
  phones: z.array(PhoneListed).max(20),
  connect: z.object({ on: z.boolean(), running: z.boolean(), lastSync: iso.optional() }),
});
export type SettingsSnapshot = z.infer<typeof SettingsSnapshot>;

/** A pin's picture, larger (`phone:pin`): ≤ 40 KB through Connect, ≤ 900 KB on the Wi-Fi. */
export const PinPicture = z.object({
  id,
  /** A JPEG data URL. */
  jpeg: z.string().max(1_250_000),
});
export type PinPicture = z.infer<typeof PinPicture>;

/**
 * `work:view`'s answer (ADR-067, phase C): one part of one page of a piece of work, as a picture
 * at phone width, rendered on the Mac in a context of its own (not the meeting stage's). A deck
 * is one page per slide, each its phone card (ADR-061); a page, document or sheet is cut into
 * pages about a screen and a half tall; an image or a PDF's first page is one. Through Connect a
 * page comes in parts of at most 30 KB of JPEG (a 64 KB receipt), on the Wi-Fi in one.
 */
export const WorkView = z.object({
  path: text(300),
  kind: z.string().max(20),
  title: text(200),
  /** Changes when the piece changes: `work:point` sends it back, and the phone's cache keys on it. */
  version: z.string().max(40),
  /** Which page, from 1: a deck's slide, or a stretch of a long page. */
  page: z.number().int().positive(),
  pages: z.number().int().positive(),
  /** The page in CSS pixels at phone width (390 wide). */
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** How many parts this page comes in on this route. Ask for each with `{ page, part }`. */
  parts: z.number().int().positive(),
  part: z.object({
    index: z.number().int().nonnegative(),
    /** Where the part sits in the page, CSS px. */
    top: z.number().int().nonnegative(),
    height: z.number().int().positive(),
    /** A JPEG data URL: ≤ 30 KB through Connect, ≤ 200 KB on the Wi-Fi. */
    jpeg: z.string().max(300_000),
  }),
  /** Only the first page of a PDF is shown. */
  firstOnly: z.boolean().optional(),
  /** On the last page: the piece goes on past what a picture can hold (12,000 px). */
  cut: z.boolean().optional(),
});
export type WorkView = z.infer<typeof WorkView>;

/**
 * `work:point`'s answer: the element under a tap on a work view, as the anchor `work:note` takes
 * (its third argument). The phone keeps it with the note, so a note queued for a sleeping Mac
 * still says what it's about.
 */
export const WorkPoint = z.object({
  anchor: text(2000),
  box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  text: text(120),
});
export type WorkPoint = z.infer<typeof WorkPoint>;

/** `phone:hello`'s argument: what the phone calls itself. */
export const PhoneIntro = z.object({
  /** A short nickname; "iPhone" by default. */
  name: text(40),
  /** The model, when the phone knows it ("iPhone 16 Pro"). */
  model: text(60).optional(),
  /** The app's version, for the Mac's log. */
  app: text(20).optional(),
  /**
   * Goes up by one each time the person changes the nickname (kept on the phone), so a hello
   * that waited in Connect's mailbox never undoes a newer one. Absent: the envelope's time.
   */
  rev: z.number().int().nonnegative().optional(),
});
export type PhoneIntro = z.infer<typeof PhoneIntro>;

/** `phone:hello`'s answer: this phone as the Mac knows it. */
export const PhoneWelcome = z.object({
  id: text(140),
  /** How the Mac shows it: the Mac's rename, else the nickname. */
  name: text(40),
  nickname: text(40),
  renamedOnMac: z.boolean(),
});
export type PhoneWelcome = z.infer<typeof PhoneWelcome>;

/** A starting point's review (`StartingReview`, ADR-065), for the phone's review card. */
export const PhoneStartingReview = z.object({
  id,
  tier: z.enum(['featured', 'link']),
  source: z.object({
    owner: text(100),
    repo: text(100),
    url: text(300),
    stars: z.number().int().optional(),
    updatedAt: iso.optional(),
    description: text(500).optional(),
  }),
  reviewed: z.object({ by: text(80), date: text(40) }).optional(),
  name: text(200),
  promise: text(300),
  after: text(300).optional(),
  for: text(300).optional(),
  license: z.object({ name: text(100), kind: text(40) }),
  role: z.object({ id, label: text(80), step: text(80) }).optional(),
  kept: z.object({
    files: z.number().int(),
    work: z.array(text(200)).max(30),
    pictures: z.number().int(),
  }),
  /** What was taken out before anything was copied, and why (paths inside the repo). */
  removed: z
    .array(
      z.object({
        why: text(300),
        paths: z.array(text(200)).max(8),
        count: z.number().int(),
        more: z.number().int(),
      }),
    )
    .max(20)
    .optional(),
  warnings: z
    .array(
      z.object({
        level: z.enum(['stop', 'warn', 'note']),
        title: text(200),
        detail: text(1000),
      }),
    )
    .max(30),
  charter: z.record(z.string().max(40), text(2000)),
  kickoff: z.array(text(300)).max(20),
  refused: text(500).optional(),
});
export type PhoneStartingReview = z.infer<typeof PhoneStartingReview>;

/**
 * A meeting event, as the phone gets it: the window's `UiEvent`, minus what stays on the Mac
 * (screenshots, mic levels, local URLs). Kept loose on purpose: the phone decodes the types it
 * knows and shows nothing for the rest.
 */
export const PhoneEvent = z.object({ type: z.string().max(40) }).passthrough();
export type PhoneEvent = z.infer<typeof PhoneEvent>;

// ── What the phone asks ──────────────────────────────────────────────────────────────────

/**
 * Service methods a phone may call (the allowlist). Each call carries a command id; the Mac
 * applies a given id once, so a retry after a dropped connection never leaves two notes.
 */
export const PHONE_METHODS = [
  'phone:home',
  'phone:loop',
  'projects:list',
  'projects:calendar',
  'work:list',
  'work:note',
  'questions:answer',
  'join:info',
  'meeting:start',
  'meeting:say',
  'meeting:answer',
  'meeting:next',
  'meeting:leave',
  'meeting:speaking',
  /**
   * Jump the meeting to a section of its plan: args `[{ how: 'jump', to: segmentId }]`, as the
   * window's agenda does (`meeting:go`). Hello lists 'jump' when the Mac takes it.
   */
  'meeting:go',
  /**
   * The person left the phone app mid-meeting (args `[true]`) or came back and pressed Resume
   * (`[false]`), ADR-083. The Mac stops Claude and holds the agenda while they're away, and ends
   * the meeting after ten minutes. A phone sends it to any Mac; one that doesn't know it says so.
   */
  'meeting:away',
  /**
   * Where the phone cut Claude off in a meeting it voices: args `[{ said, unsaid, text? }]` (the
   * line's words heard, never said, and the line). The host hears it; every screen marks the line.
   */
  'meeting:cut',
  /** A tap on the stage's picture → the element there, as an anchor (src/phone/stage.ts). */
  'stage:point',
  /**
   * The "done on Sam's Mac" card was dismissed (ADR-091): args `[project]`, answer `{ ok: true }`.
   * A catch-up meeting is `meeting:start` with args `[project, null, { kind: 'catch-up' }]`.
   * Hello lists 'shared' when the Mac takes both.
   */
  'sharing:seen',
  /**
   * The phone is unpairing itself: the Mac forgets it (its Wi-Fi secret and its Connect
   * membership) and its Settings list updates. Sent before the phone wipes; through Connect it
   * waits in the mailbox for a sleeping Mac.
   */
  'phone:leave',
  /**
   * Something saved for a moodboard (ADR-056): args `[MoodboardSave]`. The Mac writes it to
   * `~/InTheLoop/moodboard/inbox/` once (a command, so a retry never saves twice) and answers
   * `MoodboardSaved`; Claude files it onto a moodboard after. Hello lists 'moodboard' when the
   * Mac can take one.
   */
  'moodboard:save',
  /**
   * A screenshot of the phone's screen, sent into the live meeting on the person's trigger
   * (ADR-081: the Shortcut, the share sheet, or the meeting's own button): args `[PhoneScreen]`,
   * answer `PhoneScreenReceived`. Over the Wi-Fi in one part; through Connect in up to twelve
   * (each a sealed command under 64 KB), in any order. When the last part is in, it goes on
   * stage as "Your screen" and to Claude as a picture. Live only. Hello lists 'screen'.
   * Frames from a live share come the same way with `from: 'live'` and `why` (`hold`: it goes
   * with the next `meeting:say`; `ask`: the `screen-wanted` request it answers).
   */
  'meeting:screen',
  /**
   * A live share of the phone's screen started or stopped: args `[{ on: boolean }]`, answer
   * `{ ok: true }`. Live only, meetings only. Hello lists 'screen-live' when the Mac takes it.
   */
  'meeting:sharing',

  // ── ADR-067: everything the Mac window does (docs/phone/PARITY.md) ──
  // Reads. Each answers what its snapshot carries, for a pull to refresh.
  /** Every moodboard and the save inbox: `MoodboardsSnapshot`. */
  'phone:moodboards',
  /** One board: args `[key | null]` (null: the account's). `BoardSnapshot`. */
  'phone:board',
  /** A pin's picture, larger: args `[key | null, pinId]`. `PinPicture`, sized for the route. */
  'phone:pin',
  /** Templates, featured starting points and the charter's choices: `CatalogSnapshot`. */
  'phone:catalog',
  /** About me, memories, voice, the Mac's phones and Connect: `SettingsSnapshot`. */
  'phone:settings',
  /**
   * The phone says what it calls itself: args `[PhoneIntro]`, answer `PhoneWelcome`. Sent after
   * each connect and when the nickname changes. Last one (by envelope time) wins; the Mac's own
   * rename, if any, still wins on the Mac.
   */
  'phone:hello',
  // Writes: commands, applied once per id.
  /**
   * args `[name, { title?, loop?, parent?, description?, lengthMinutes?, frequency? }]`; no loop:
   * From scratch. Live only: refused if it waited more than two minutes.
   */
  'projects:create',
  /** args `[{ featured } | { link }]`: fetches and reviews on the Mac. `PhoneStartingReview`. */
  'starting:review',
  /** args `[reviewId, { name, title? }]`. */
  'starting:start',
  'starting:cancel',
  /** args `[project, CharterPatch]`: `PhoneCharter` as saved. */
  'charter:set',
  /** args `[key | null, { kind: note|quote|color|link, title?, why?, text?, url?, color? }]`. */
  'moodboard:add',
  /** args `[key | null, { op: edit|remove|move, id, … }]`: `BoardSnapshot` after. */
  'moodboard:change',
  /** args `[key | null]`: Claude reads the board again now (a little plan). */
  'moodboard:read',
  /** args `[text, aboutMeRev]`: About me, whole; refused if it changed on the Mac since. */
  'brain:set',
  /** args `[BrainChange]`: edit, forget, restore a memory, or keep a loop out. */
  'brain:change',
  /** args `[{ listening?, speak?, talk?, claude? }]`: Claude's voice in meetings on the Mac. */
  'voice:set',
  /**
   * args `[VoiceRating]`: a score from the phone's Voice lab (ADR-073), appended to
   * `.inloop/voice-lab.jsonl` under the In the Loop home. `{ recorded: true }`.
   */
  'voice:rate',
  /** args `[project, workPath]`: a Google copy through the person's connectors. */
  'work:export',
  /** args `[project]`: start a stopped build again. */
  'build:retry',
  // Phase C: the work at phone width, outside a meeting. Reads, live only (never queued).
  /**
   * args `[project, workPath, { page?, part? }]`: `WorkView`, one part of one page. The path is
   * one the loop's shelf lists; pictures are made and kept on the Mac.
   */
  'work:view',
  /**
   * args `[project, workPath, version, page, x, y]` (CSS px in that page): `WorkPoint`, the
   * element there as `work:note`'s anchor. Refused if the piece changed since `version`.
   */
  'work:point',
  /**
   * ADR-084: the work library, one loop's or every loop's: args `[{ query?, project?, kinds? }]`,
   * `WorkLibrary` (≤ 40 pieces). Searches titles, kinds, loop names and the words inside, on the
   * Mac. A read; hello lists 'work-search' when the Mac takes it.
   */
  'work:library',
  // ADR-069: the Outer Loop. A brain dump said on the phone is sorted on the Mac; the review
  // (Keep, Skip, Move) works from either.
  /** The Outer Loop's page: `PhoneOuterView` (the newest dumps, capped for a receipt). */
  'outer:view',
  /** args `[text]` (≤ 12,000 characters): kept word for word, sorted by Claude. `{ id }`. */
  'outer:dump',
  /** args `[dumpId, itemId, OuterDecision]`: the dump after, as in `outer:view`. */
  'outer:decide',
  /** args `[dumpId]`: sort a failed dump again. */
  'outer:retry',
  // ADR-080: the loop's picture.
  /** args `[project]`: `PhoneVisualView`. */
  'visual:get',
  /**
   * args `[project, change]`, change one of `{ op: pick, id }`, `{ op: color, color }` (an id from
   * `colors`), `{ op: emoji, emoji }`, `{ op: photo, image }` (base64 JPEG; ≤ 40 KB through
   * Connect), `{ op: lock, locked }`, `{ op: redo, note? }` (Claude draws again, in the
   * background: `current.drawing` says so) or `{ op: claude }` (back to Claude's). Answers
   * `PhoneVisualView`.
   */
  'visual:set',
  /**
   * New lines from the phone's own log (ADR-086): args `[PhoneLogBatch]`, answer `PhoneLogAck`.
   * Kept in `phone.log` beside the Mac's `shell.log`, never in a project. Not a command: the
   * Mac drops lines it already has by `seq`, so a resend after a lost answer is harmless. A
   * phone sends it only to a Mac that lists 'logs'.
   */
  'log:append',
  // ADR-095: background jobs in a meeting (ADR-093). Hello lists 'jobs' when the Mac has them.
  /**
   * The job chip: args `[{ id, action, rev? }]`, action `tell` (say the answer now, or ask Claude
   * for what it has), `cancel`, `seen` (the phone showed revision `rev` of the `job` event: the
   * Mac stops resending it), or `heard` (the phone played the answer's line to the end). Answers
   * `{ ok: true, job? }` with the job as the Mac has it now. In meetings only.
   */
  'meeting:job',
  /**
   * Every job of the meeting on now, `{ jobs: JobView[] }`, for a phone that reconnects
   * mid-meeting: the chip comes back as it is, not as it was. A read.
   */
  'meeting:jobs',
  /**
   * Who has the floor, as the phone hears it: args `[{ floor }]`, one of idle, listening,
   * hearing (the person is talking), thinking, speaking. A background answer waits while
   * they're talking. Not a command; in meetings only.
   */
  'meeting:floor',
] as const;
export type PhoneMethod = (typeof PHONE_METHODS)[number];

/**
 * A background job as the phone gets it, in a `job` event (`{ type: 'job', job }`) and in
 * `meeting:jobs` (ADR-095). `state`: working, ready, saying, said, failed, cancelled or filed;
 * anything newer reads as working. Times are ms since the epoch, by the Mac's clock: the phone
 * counts elapsed time from `since` itself. `line`, while `saying`: the exact line the phone will
 * say for it, so it can send `heard` once that line has played.
 */
export const PhoneJob = z
  .object({
    id: z.string().regex(/^job_[0-9a-z]{4,30}$/),
    question: text(200),
    state: z.string().max(20),
    since: z.number().int(),
    endedAt: z.number().int().optional(),
    topic: text(80).optional(),
    note: text(80).optional(),
    line: text(1200).optional(),
    spoken: text(600).optional(),
    detail: text(4000).optional(),
    sources: z
      .array(z.object({ kind: text(20), ref: text(500) }))
      .max(12)
      .optional(),
    confidence: text(20).optional(),
    holds: text(120).optional(),
    rev: z.number().int().nonnegative(),
  })
  .passthrough();
export type PhoneJob = z.infer<typeof PhoneJob>;

/**
 * `voice:rate`'s one argument (ADR-073): how the person scored one voice in the phone's Voice
 * lab. `option` names it as the phone does (`mac:af_heart`, `iphone:<identifier>`,
 * `personal:<identifier>`); `firstMs` is how long the first line took to arrive from the Mac.
 */
export const VoiceRating = z.object({
  option: text(160).min(1),
  kind: z.enum(['mac', 'iphone', 'personal']),
  name: text(80),
  rating: z.number().int().min(1).max(5),
  firstMs: z.number().int().min(0).max(600_000).optional(),
  chosen: z.boolean().optional(),
});
export type VoiceRating = z.infer<typeof VoiceRating>;

/**
 * One line of the phone's log (ADR-086). `seq` goes up by one per line for the life of the
 * app's install (it survives relaunches), so the Mac can drop what it already has. `t` is the
 * phone's clock, ms. `msg` holds no transcript or Claude's words unless the person turned on
 * Detailed meeting logs (You › Developer); `loop` and `mtg` say which meeting it's from.
 */
export const PhoneLogLine = z.object({
  seq: z.number().int().positive(),
  t: z.number().int().nonnegative(),
  /** debug, info, warn or error; anything else reads as info. */
  level: z.string().max(10),
  /** voice, audio, recognizer, transport, meeting, stage, ui, pip, connect, app, screen… */
  cat: z.string().max(20),
  msg: text(2000),
  loop: z.string().max(80).optional(),
  /** The phone's id for one meeting it was in (from joining to leaving). */
  mtg: z.string().max(80).optional(),
});
export type PhoneLogLine = z.infer<typeof PhoneLogLine>;

/**
 * `log:append`'s one argument: lines with `seq` after the last the Mac acknowledged. `install`
 * is random per install of the app, so a reinstall (seq from 1 again) isn't taken for a resend.
 * At most 400 lines and, through Connect, a sealed command under 64 KB: the phone sends ~24 KB.
 */
export const PhoneLogBatch = z.object({
  install: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  app: text(20).optional(),
  /** Detailed meeting logs were on: these lines may hold what was said. */
  detailed: z.boolean().optional(),
  lines: z.array(PhoneLogLine).max(400),
});
export type PhoneLogBatch = z.infer<typeof PhoneLogBatch>;

/** `log:append`'s answer: every line up to `through` is kept (the phone can let them go). */
export const PhoneLogAck = z.object({
  through: z.number().int().nonnegative(),
  kept: z.number().int().nonnegative(),
});
export type PhoneLogAck = z.infer<typeof PhoneLogAck>;

/**
 * `moodboard:save`'s one argument: what was saved, and where it should go.
 *
 *   from     'phone' (saved in the app) or 'share' (the share sheet)
 *   target   { project, sub? } | { account: true } | null (null: Claude sorts it)
 *   kind     'image' | 'link' | 'text', with `image` (base64 JPEG or PNG, ≤ 1.5 MB decoded) or
 *            `url` for an image, `url` for a link, `text` for text
 *   url? title? text? note? (note: why the person saved it)
 *
 * Over Wi-Fi a save may carry the whole 1.5 MB picture. Through Connect a sealed command is at
 * most 64 KB (the Firestore rules), so a phone sends a smaller picture there (about 40 KB:
 * ~800 px on the long side) or the link alone.
 */
export const MoodboardSave = PhoneSave;
export type MoodboardSave = z.input<typeof PhoneSave>;

/** `meeting:screen`'s one argument (ADR-081): one part of a screenshot. See `ScreenPart`. */
export const PhoneScreen = ScreenPart;
export type PhoneScreen = z.infer<typeof ScreenPart>;

/** `meeting:screen`'s answer: `complete` once every part is in (and it's on stage). */
export const PhoneScreenReceived = z.object({
  id: z.string(),
  part: z.number().int(),
  complete: z.boolean(),
});
export type PhoneScreenReceived = z.infer<typeof PhoneScreenReceived>;

/** `moodboard:save`'s answer: the inbox item's id. Where it lands is decided after. */
export const MoodboardSaved = z.object({ id, saved: z.literal(true) });
export type MoodboardSaved = z.infer<typeof MoodboardSaved>;

// ── The Outer Loop (ADR-069) ────────────────────────────────────────────────────────────

/** One sorted proposal, as the phone shows it in a brain dump's review. */
export interface PhoneOuterItem {
  id: string;
  dest: 'about' | 'memory' | 'pin' | 'note' | 'loop';
  text: string;
  why: string;
  state: 'pending' | 'kept' | 'skipped';
  memoryKind?: 'do' | 'dont';
  /** pin: a loop's board, or null for Everything you like. */
  board?: string | null;
  pinKind?: 'note' | 'quote' | 'color' | 'link';
  url?: string;
  color?: string;
  title?: string;
  /** note: the loop it's for. */
  loop?: string;
  /** What keeping it did, in words. */
  result?: string;
}

export interface PhoneOuterDump {
  id: string;
  kind: 'dump' | 'interview';
  from: 'mac' | 'phone';
  at: string;
  status: 'sorting' | 'sorted' | 'failed';
  error?: string;
  excerpt: string;
  pending: number;
  items: PhoneOuterItem[];
  /**
   * Items left out because this one dump alone is bigger than a receipt: they're on the Mac, and
   * come once the ones shown are kept or skipped. Absent when every item is here.
   */
  more?: number;
}

/** `outer:view`'s answer: the newest dumps that fit a receipt, and where Move can send things. */
export interface PhoneOuterView {
  offers: { interview: boolean; dump: boolean };
  interviewed?: string;
  dumps: PhoneOuterDump[];
  loops: { name: string; title: string }[];
  boards: { key: string | null; title: string }[];
}

// ── The envelope ─────────────────────────────────────────────────────────────────────────

const Hello = z.object({
  kind: z.literal('hello'),
  mac: text(80),
  protocol: z.number().int(),
  /** Which optional features this Mac has (e.g. 'connect', 'meetings', 'previews'). */
  capabilities: z.array(z.string().max(30)).max(30),
});

const Call = z.object({
  kind: z.literal('call'),
  method: z.enum(PHONE_METHODS),
  args: z.array(z.unknown()).max(8),
});

const Result = z.object({
  kind: z.literal('result'),
  /** The call's envelope id. */
  for: id,
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.object({ message: text(500) }).optional(),
  /** The Mac already applied this command id earlier (a retry): same result, no new effect. */
  repeat: z.boolean().optional(),
});

const Events = z.object({
  kind: z.literal('events'),
  /** Increases by one per batch, per Mac service run, so a reconnect can see a gap. */
  seq: z.number().int().nonnegative(),
  /** Changes when the Mac's service restarts. */
  boot: id,
  events: z.array(PhoneEvent).max(200),
});

const Snapshot = z.discriminatedUnion('name', [
  z.object({
    kind: z.literal('snapshot'),
    name: z.literal('home'),
    rev: z.number().int(),
    data: HomeSnapshot,
  }),
  z.object({
    kind: z.literal('snapshot'),
    name: z.literal('loop'),
    rev: z.number().int(),
    project: id,
    data: LoopSnapshot,
  }),
  // ADR-067. An older phone decodes these as "other" and ignores them.
  z.object({
    kind: z.literal('snapshot'),
    name: z.literal('moodboards'),
    rev: z.number().int(),
    data: MoodboardsSnapshot,
  }),
  z.object({
    kind: z.literal('snapshot'),
    name: z.literal('board'),
    rev: z.number().int(),
    /** null: the account's board. */
    board: id.nullable(),
    data: BoardSnapshot,
  }),
  z.object({
    kind: z.literal('snapshot'),
    name: z.literal('catalog'),
    rev: z.number().int(),
    data: CatalogSnapshot,
  }),
  z.object({
    kind: z.literal('snapshot'),
    name: z.literal('settings'),
    rev: z.number().int(),
    data: SettingsSnapshot,
  }),
]);

/** The snapshots there are: Today, a loop, and (ADR-067) the moodboards, a board, the catalog, settings. */
export const SNAPSHOT_NAMES = [
  'home',
  'loop',
  'moodboards',
  'board',
  'catalog',
  'settings',
] as const;
export type SnapshotName = (typeof SNAPSHOT_NAMES)[number];

export const PhoneEnvelope = z.object({
  v: z.literal(PROTOCOL),
  /** Unique per message; for a call, the command id the Mac de-duplicates on. */
  id,
  /** Milliseconds since the epoch, by the sender's clock. */
  ts: z.number().int(),
  from: z.enum(['mac', 'phone']),
  body: z.union([Hello, Call, Result, Events, Snapshot]),
});
export type PhoneEnvelope = z.infer<typeof PhoneEnvelope>;
export type EnvelopeBody = PhoneEnvelope['body'];

/** A fresh envelope id: time-ordered and random, like a ULID but readable. */
export function newId(now = Date.now()): string {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  return `${now.toString(36).padStart(9, '0')}-${rand}`;
}

export function envelope(
  from: 'mac' | 'phone',
  body: EnvelopeBody,
  now = Date.now(),
): PhoneEnvelope {
  return { v: PROTOCOL, id: newId(now), ts: now, from, body };
}

/** Parses an envelope from the wire. Untrusted: anything malformed is null, never a throw. */
export function parseEnvelope(raw: unknown): PhoneEnvelope | null {
  const r = PhoneEnvelope.safeParse(raw);
  return r.success ? r.data : null;
}
