/**
 * The contract between the Electron main process (which runs the meeting core) and the window.
 * The renderer never touches the filesystem or the agents; it sends turns and answers, and gets
 * events back.
 */
import type { Appearance } from '../../core/appearance.js';
import type { HostKind, HostsView, HostTestResult, OtherHostKind } from '../../core/hosts.js';
import type { JobView } from '../../core/meeting/job-view.js';
import type { PutBackChange, PutBackResult } from '../../core/meeting/put-back.js';
import type { BeatMove, StageItem } from '../../core/meeting/stage.js';
import type {
  InterviewAnswer,
  OuterDecision,
  OuterDumpView,
  OuterView,
} from '../../core/outer/shared.js';
import type {
  FolderLook,
  FolderPick,
  FolderProgress,
  FolderReadResult,
  FolderStartRequest,
  PastIdeas,
  PastIdeasRequest,
  PastReadEntry,
  PastSources,
  PastWorkFound,
  PastWorkList,
} from '../../core/pastwork/views.js';

export type { SharedFolderView } from '../../core/project/folder-view.js';

import type { SharedFolderView } from '../../core/project/folder-view.js';
import type {
  BetaSettings,
  DeviceCode,
  ElsewhereCard,
  Joinable,
  MeetingKind,
  SharedLoopView,
  SharedPerson,
  SharedSync,
  SharingAccount,
} from '../../core/sharing/shared.js';
import type { FeaturedCard, ReviewWarning, StartingReview } from '../../core/starting/card.js';
import type { RunGroup, RunInfo, TimelineItem, Why } from '../../core/trace/explore-types.js';
import type { LoopVisual, VisualChange, VisualView } from '../../core/visual/shared.js';
import type { LoginItemState } from './login-item.js';

export type {
  FolderDraft,
  FolderKind,
  FolderLook,
  FolderPick,
  FolderProgress,
  FolderReadResult,
  FolderStartRequest,
  PastFolderView,
  PastIdeas,
  PastIdeasRequest,
  PastReadEntry,
  PastSources,
  PastSuggestionView,
  PastUsage,
  PastWorkFound,
  PastWorkList,
} from '../../core/pastwork/views.js';

export type {
  Appearance,
  BetaSettings,
  DeviceCode,
  ElsewhereCard,
  FeaturedCard,
  Joinable,
  MeetingKind,
  PutBackChange,
  PutBackResult,
  ReviewWarning,
  RunGroup,
  RunInfo,
  SharedLoopView,
  SharedPerson,
  SharedSync,
  SharingAccount,
  StartingReview,
  TimelineItem,
  Why,
};

export type Presence = 'idle' | 'listening' | 'thinking' | 'speaking';
export type ListeningMode = 'always' | 'push-to-talk';

/**
 * Where a project stands, for the home screen.
 * - new: no meeting held yet
 * - building / planning: Claude is working on it now (planning = writing the next meeting's plan)
 * - in-meeting: a meeting is open
 * - ready: there's new work to show; you can meet now, before the booked time
 * - waiting: work is planned but nothing new was built (the app needs to stay open)
 * - idle: nothing new and nothing planned
 */
export type ProjectStatus =
  | 'new'
  | 'building'
  | 'planning'
  | 'in-meeting'
  | 'ready'
  | 'waiting'
  | 'idle';

export interface ProjectSummary {
  name: string;
  title: string;
  goal: string;
  openTasks: number;
  doneTasks: number;
  lastMeeting?: string;
  nextMeeting?: string;
  nextMeetingId?: string;
  status: ProjectStatus;
  /** Which loop it was started from (ADR-024), and its parent if a sub-project. */
  loop: string;
  /**
   * How Claude works on it (ADR-042): report, pair, coach or advise, and the chip's words
   * ("Coaching you"). Older services send neither; the chip just doesn't show.
   */
  mode?: string;
  modeChip?: string;
  /** The role Claude plays in this loop (ADR-055): board, manager, collaborator, employee, intern. */
  role?: string;
  parent?: string;
  /** Pieces of work on the Work shelf (pages, decks, documents, sheets…). */
  workCount: number;
  /** Builder changes since the last meeting: what the next meeting will show. */
  changes: number;
  openQuestions: number;
  /** While building: tasks finished out of those open when it started, and the one in progress. */
  progress?: { done: number; total: number; current?: string };
  /** Claude has written the plan for the next meeting (ADR-016). */
  prepared?: { story?: string; segments: number; sections: string[] };
  /** The last build stopped or paused, and nothing has run since (build-state.ts). */
  lastBuild?: {
    status: 'failed' | 'paused';
    text: string;
    /** Stopped by the plan's usage limit: it tries again by itself then (ISO, B6). */
    retryAt?: string;
  };
  /** It began as a starting point (ADR-065): its name and repo. */
  startedFrom?: { name?: string; repo: string };
  /** It began from a folder of the person's work (ADR-146), and what its first meeting covers. */
  startedFolder?: { name: string; read: boolean; agenda: string[] };
  /** Its picture (ADR-080): Claude's drawing, the person's emoji or photo, or the pattern. */
  visual?: LoopVisual;
  /**
   * A shared loop (ADR-091): who's in it, who's meeting or building on another Mac, and the
   * "done on Sam's Mac" card. Absent for a loop only on this Mac.
   */
  shared?: SharedLoopView;
  /** Its files couldn't be read (a corrupt sessions.json, say); Home says so on its card. */
  unreadable?: boolean;
}

/** A loop you can start a project from, with its suggested defaults (ADR-017, ADR-024). */
/** One thing Claude remembers for every project (ADR-032). */
export interface BrainMemory {
  id: string;
  kind: 'do' | 'dont';
  text: string;
  /** The project it was learned in (folder name). */
  from: string;
  key?: string;
  value?: string;
  /** Where it sat, when just forgotten, so Undo puts it back in its place. */
  position?: number;
}

/** What Claude knows across projects, as the About me sheet shows it. */
export interface BrainView {
  memories: BrainMemory[];
  /** Every project, and whether it's kept out of the others' context. */
  loops: { name: string; title: string; goal: string; leftOut: boolean }[];
}

// ── Moodboards (ADR-056) ─────────────────────────────────────────────────────────────────────

/**
 * Brain, the person's notes app, as Settings shows it (ADR-108). `state`: connected, its helper
 * isn't running (`helper-off`), too old to share moodboards (`not-linked`), looking at another
 * In the Loop folder or none (`elsewhere`), or not on this Mac.
 */
export interface BrainAppView {
  state: 'connected' | 'helper-off' | 'not-linked' | 'elsewhere' | 'not-found';
  vault?: string;
  pinsMirrored?: number;
  sent?: number;
  /** Brain copies moodboards into its notes (Brain's own switch). */
  mirror?: boolean;
  lastMirror?: string;
  /** Brain's MCP server is on this Mac, so Claude could search it. */
  canSearch: boolean;
  /** In the Loop's switch: Claude may search Brain while it builds. */
  search: boolean;
}

/** Which moodboard: the account's (`null`, "Everything you like") or a loop's, by folder name. */
export type MoodboardKey = string | null;

export type MoodPinKind = 'image' | 'link' | 'note' | 'quote' | 'color' | 'file';

/** What a link is, for the board's filters (link-kind.ts). */
export type MoodLinkKind = 'article' | 'news' | 'video' | 'product' | 'place' | 'page';

/** What a link's page said about itself when it was read (ADR-068). All optional. */
export interface MoodLinkPreview {
  /** `og:site_name`: "The New York Times". */
  site?: string;
  description?: string;
  /** The preview picture's size, for the card's shape. */
  w?: number;
  h?: number;
}

/** One pin on a board. */
export interface MoodPin {
  id: string;
  kind: MoodPinKind;
  title?: string;
  why?: string;
  text?: string;
  url?: string;
  /** A link's kind. Optional: older pins (and older Macs) don't say. */
  linkKind?: MoodLinkKind;
  color?: string;
  /** Has a picture the window can ask for (`moodboardImage`). A link's is its page's preview. */
  picture?: boolean;
  /** A link's preview (ADR-068): what the page says about itself, and its picture's size. */
  preview?: MoodLinkPreview;
  /** A file's own name. */
  name?: string;
  source?: string;
  addedBy: 'you' | 'claude' | 'phone';
  addedAt: string;
  filed?: { by: 'claude' | 'target' | 'you'; reason?: string; at: string; from?: string };
  /** Shown on a sub-loop's board but pinned on its loop's: which one ("from Crumb and Co"). */
  inheritedFrom?: { key: string; title: string };
  /** Sent from Brain, the person's notes app (ADR-108): the note's id there. */
  fromBrain?: { note: string };
}

/** One board in the switcher. */
export interface MoodBoardInfo {
  key: MoodboardKey;
  title: string;
  level: 'account' | 'loop' | 'sub';
  parent?: string;
  count: number;
}

/** "What this moodboard says". */
export interface MoodSummary {
  oneLine: string;
  style: string;
  palette: string[];
  references: string;
  avoid: string;
  at: string;
  /** It's out of date: enough has changed that Claude will read it again soon. */
  due: boolean;
}

/** A board, open. */
export interface MoodboardView {
  key: MoodboardKey;
  title: string;
  level: 'account' | 'loop' | 'sub';
  pins: MoodPin[];
  summary?: MoodSummary;
  /** Claude is writing the summary now. */
  reading?: boolean;
  /** The older brain files, shown as the board's words: About you, or this loop's notes. */
  words: { label: string; lines: string[] }[];
  /** The boards above this one, whose pins it sees too. */
  inherits: { key: MoodboardKey; title: string; count: number }[];
  /**
   * A sub-loop's: its loop's pins, each with `inheritedFrom`, shown after its own and filtered
   * with them. The account's pins aren't repeated on every board (the line above links to it).
   */
  fromAbove?: MoodPin[];
}

/** Something filed from the inbox. */
export interface MoodFiled {
  id: string;
  board: MoodboardKey;
  boardTitle: string;
  by: 'claude' | 'target';
  reason: string;
  at: string;
  kind: MoodPinKind;
  title?: string;
  from: 'phone' | 'share' | 'mac' | 'brain';
  movedTo?: MoodboardKey;
}

/** The switcher and the inbox, in one answer. */
export interface MoodboardHome {
  boards: MoodBoardInfo[];
  inbox: {
    /** Saves waiting to be sorted. */
    waiting: { id: string; kind: string; title?: string; savedAt: string; from: string }[];
    /** Filed lately, newest first. */
    filed: MoodFiled[];
    sorting: boolean;
    /** Why some are still waiting, in plain words. */
    error?: string;
  };
}

/** Pinning something from the window: a drop, a paste, a note or a color. */
export interface MoodAdd {
  kind: MoodPinKind;
  title?: string;
  why?: string;
  text?: string;
  url?: string;
  color?: string;
  name?: string;
  /** A dropped or pasted file, as base64 (≤ 25 MB). */
  base64?: string;
}

export type MoodChange =
  | { op: 'edit'; id: string; title?: string; why?: string; text?: string }
  | { op: 'remove'; id: string }
  | { op: 'move'; id: string; to: MoodboardKey };

export type BrainChange =
  | { op: 'edit'; id: string; text: string }
  | { op: 'forget'; id: string }
  | { op: 'restore'; memory: BrainMemory }
  | { op: 'leave-out'; name: string; leftOut: boolean };

export interface Starter {
  id: string;
  label: string;
  blurb: string;
  /** Who wrote it; shipped loops have none. */
  author?: string;
  /** Shipped with the app, or the person's own (`~/InTheLoop/loops/`). */
  source: 'shipped' | 'personal';
  lengthMinutes: number;
  frequency: string;
  /** How Claude starts out involved in this kind of loop (ADR-055), in words for the card. */
  role?: { id: string; label: string; step: string };
  /** The first thing Claude makes after the kickoff. */
  deliverable?: string;
  /** The gallery card's one-line promise, and what you have after the first meeting. */
  promise?: string;
  after?: string;
}

/** One choice on the charter: a role, a step size or what the person decides (ADR-055). */
export interface CharterChoice {
  id: string;
  label: string;
  line: string;
  /** For a role: the step size and say it brings, unless the person picks their own. */
  step?: string;
  involve?: string;
}

/**
 * The loop charter as the app shows it (ADR-055): how Claude is involved (from `project.json`)
 * and each part of `charter.md`, with the words the card needs, so the window never guesses.
 */
export interface CharterView {
  project: string;
  role: string;
  step: string;
  involve: string;
  /** The person picked the role (in a meeting or here), or it's still a suggestion. */
  roleChosen: boolean;
  parts: { field: string; heading: string; hint: string; group: string; text: string }[];
  choices: { roles: CharterChoice[]; steps: CharterChoice[]; involves: CharterChoice[] };
  /**
   * Where the loop came from (ADR-064, ADR-065): a starting point copied from GitHub, the
   * person's past work with Claude (its folder, read only), or an idea Claude suggested. `draft`:
   * the charter is still that draft, marked "Drafted from …, check it", until someone saves it.
   */
  startedFrom?:
    | {
        kind: 'starting-point';
        repo: string;
        sha: string;
        tier: string;
        name?: string;
        draft: boolean;
      }
    /** `name`: started from a folder they picked (ADR-146), by name. */
    | { kind: 'past-work'; folder?: string; name?: string; draft: boolean }
    | { kind: 'idea'; draft: boolean };
}

/** A hand edit to the charter: parts to replace ('' clears one), and how Claude is involved. */
export interface CharterPatch {
  parts?: Record<string, string>;
  role?: string;
  step?: string;
  involve?: string;
}

/**
 * Something dropped or pasted on the kickoff's moodboard zone: a picture (base64 JPEG or PNG, at
 * most 1.5 MB), a link, or a line of text. It goes to the save inbox for this loop.
 */
export interface CharterDrop {
  kind: 'image' | 'link' | 'text';
  url?: string;
  title?: string;
  text?: string;
  image?: string;
}

/** Something Claude made, on the Work shelf (a page, deck, document, sheet, image or PDF). */
export interface WorkItem {
  path: string;
  kind: 'page' | 'slides' | 'doc' | 'sheet' | 'image' | 'pdf';
  title: string;
  count?: number;
  updatedAt: string;
}

/**
 * What a loop's page shows beyond its summary (ADR-087): the plan's phases and tasks, and its
 * last few meetings as minutes (what was decided, what Claude built after). The same reading the
 * iPhone's loop page gets (ADR-067), without the transcript.
 */
export interface LoopDetail {
  plan: {
    phases: {
      title: string;
      /** status: todo, doing, done, blocked or dropped. */
      tasks: { id: string; text: string; status: string }[];
    }[];
  };
  meetings: {
    id: string;
    endedAt: string;
    minutes?: number;
    decisions: string[];
    built: string[];
  }[];
}

/** A piece of work in the library (ADR-084): with its loop, and why a search found it. */
export interface LibraryItem extends WorkItem {
  project: string;
  projectTitle: string;
  /** Made or changed since the loop's last meeting (or there's been no meeting yet). */
  isNew: boolean;
  /** The words around a match inside the work. */
  snippet?: string;
}

export interface WorkLibraryQuery {
  query?: string;
  project?: string;
  kinds?: WorkItem['kind'][];
  limit?: number;
}

export interface WorkLibrary {
  items: LibraryItem[];
  /** How many matched before the limit. */
  total: number;
}

/** The latest Google copy of a piece of work (ADR-022). */
export interface GoogleExport {
  path: string;
  /** "Google Docs", "Google Sheets" or "Google Slides". */
  app: string;
  url: string;
  exportedAt: string;
}

/** One of the person's own connectors, as their Claude Code reports it (ADR-022). */
export interface Connector {
  name: string;
  /** "Google Drive" for "claude.ai Google Drive". */
  label: string;
  status: string;
  tools: number;
}

/** One block on the home calendar. */
export interface CalendarEvent {
  project: string;
  title: string;
  /** meeting: booked; held: happened; build: Claude worked on it. */
  kind: 'meeting' | 'held' | 'build';
  start: string;
  end: string;
  meetingId?: string;
}

/** The plan for the meeting in progress, for the sidebar. */
/**
 * What the window tells the sample meeting (ADR-147). The same moves as a real meeting's, sent
 * apart from it so nothing here can reach a loop.
 */
export type SampleAction =
  | { do: 'say'; text: string; target?: string; id?: string }
  | { do: 'answer'; answer: Answer }
  | { do: 'go'; go: GoRequest }
  | { do: 'stop' }
  | { do: 'speaking'; on: boolean }
  | { do: 'presenter'; style: PresenterStyle }
  | { do: 'play'; text: string }
  | { do: 'page'; page: string }
  /** What they clicked on the page (an anchor, as JSON), or null when it was cleared. */
  | { do: 'point'; at: string | null };

export interface SampleApi {
  /** Starts it from the top. Nothing is asked of Claude, the network or the microphone. */
  start(): Promise<void>;
  /** Ends it, at any moment; nothing was saved, so nothing is lost. */
  leave(): Promise<void>;
  act(action: SampleAction): Promise<void>;
  /** The sample's pages, for the Work menu. */
  work(): Promise<WorkItem[]>;
}

export interface MeetingPlanView {
  author: 'code' | 'model';
  story?: string;
  segments: { id: string; title: string; section?: string; kind: string; script?: string }[];
}

/**
 * What an `inloop://start?from=…` link opens: the starting point's review (ADR-065). Nothing is
 * fetched until the window asks.
 */
export interface StartLinkInfo {
  start: { from: string };
}

/** What an `inloop://` link opens. */
export type OpenLinkInfo = SessionLinkInfo | StartLinkInfo | LoopLinkInfo | AwayLinkInfo;

/** A link into a loop that's archived or deleted (ADR-145): Home says so, in these words. */
export interface AwayLinkInfo {
  away: string;
}

export const isAwayLink = (l: OpenLinkInfo): l is AwayLinkInfo => 'away' in l;

/** A loop put away, as the Archived sheet lists it (ADR-145). */
export interface ArchivedLoop {
  name: string;
  title: string;
  /** When (ISO); absent when its mark can't be read. */
  at?: string;
}

/** What archiving or restoring a loop also did. */
export interface ArchiveResult {
  name: string;
  /** Archiving cancelled this meeting; restoring booked it again. */
  booking?: { id: string; when: string };
  /** Archiving stopped a build. */
  stopped?: boolean;
}

/** What deleting a loop takes and leaves, for the question before it and the note after. */
export interface DeleteFacts {
  name: string;
  title: string;
  archived: boolean;
  shared: boolean;
  /** Titles of the loops inside it, which stay. */
  inside: string[];
  booking?: { id: string; when: string };
  building?: boolean;
}

/** A booking after it was moved or cancelled. */
export interface BookingChange {
  id: string;
  when: string;
}

export const isStartLink = (l: OpenLinkInfo): l is StartLinkInfo => 'start' in l;

/** An `inloop://loop/…` link: that loop's own page on Home (B12). */
export interface LoopLinkInfo {
  loop: string;
}

export const isLoopLink = (l: OpenLinkInfo): l is LoopLinkInfo => 'loop' in l;

/** What an `inloop://session/…` link points at, for the pre-join screen. */
export interface SessionLinkInfo {
  project: ProjectSummary;
  meetingId: string;
  /**
   * booked: join it. held: it already happened. missing: no such booking (cancelled or
   * rebooked). now: an unbooked meeting started from the project list.
   */
  status: 'booked' | 'held' | 'missing' | 'now';
  when?: string;
  agenda: string[];
  /** Builder changes since the last meeting. 0 means the host will offer to reschedule. */
  changes: number;
  /**
   * A catch-up meeting (ADR-091), asked for with `joinInfo(project, undefined, 'catch-up')`: a
   * few minutes on what was built and decided on another Mac. `agenda` is then its agenda.
   */
  kind?: MeetingKind;
  /** For a catch-up: how long it runs, and whose work it shows. */
  catchUp?: { minutes: number; person: SharedPerson; mac: string };
}

/** Claude's voices: three natural Kokoro voices (ADR-018) and the Mac's own. */
export const CLAUDE_VOICES = [
  { id: 'af_heart', name: 'Heart', blurb: 'Warm, American' },
  { id: 'am_michael', name: 'Michael', blurb: 'Calm, American' },
  { id: 'bf_emma', name: 'Emma', blurb: 'Bright, British' },
  { id: 'mac', name: 'Mac voice', blurb: 'Built into macOS' },
] as const;
export type ClaudeVoiceId = (typeof CLAUDE_VOICES)[number]['id'];

export interface VoiceSettings {
  listening: ListeningMode;
  speak: boolean;
  /**
   * Whether the person uses the mic in meetings. Off: they join without it (it isn't started)
   * and type in the chat, listening to Claude or, with `speak` off too, reading it (#25).
   */
  talk: boolean;
  sttReady: boolean;
  /** Claude's voice. */
  claude: ClaudeVoiceId;
  /** The natural voices have downloaded and loaded (until then, the Mac voice speaks). */
  naturalReady: boolean;
  /** Where Claude presents: its tile, or in the work as the orb (#38). */
  presenter: PresenterStyle;
  /**
   * The model that hosts meetings (ADR-076), one of `HOST_MODELS` unless config.json was edited
   * by hand. Applies from the next meeting.
   */
  host: string;
  /**
   * Another host set up in Settings › Who hosts › More hosts that runs the next meeting instead
   * of Claude (ADR-101). Absent: Claude hosts, as `host` says.
   */
  otherHost?: { kind: OtherHostKind; name: string; model: string };
  /** Every other host set up and agreed to (in use or not), for the phone's choices. */
  otherHosts?: { kind: OtherHostKind; name: string; model: string }[];
}

/** Settings › Who hosts › More hosts (ADR-101). On the Mac only: keys are never typed on a phone. */
export interface HostsApi {
  get(): Promise<HostsView>;
  /** Saves a host's model, or an OpenAI-compatible server's address. */
  set(change: { kind: OtherHostKind; model?: string; baseUrl?: string }): Promise<HostsView>;
  /**
   * Who hosts from the next meeting. Another host needs `consent: true`: the person agreed to
   * what leaves the Mac, as Settings showed it. Model and address, when given, are saved first.
   */
  use(choice: {
    kind: HostKind;
    consent?: boolean;
    model?: string;
    baseUrl?: string;
  }): Promise<HostsView>;
  /** Saves a key in the Keychain for the host's current server, or forgets it (null). */
  key(change: { kind: OtherHostKind; key: string | null }): Promise<HostsView>;
  /** One short exchange, nothing of theirs in it: ok and time to first words, or why not. */
  test(what: { kind: OtherHostKind; model?: string; baseUrl?: string }): Promise<HostTestResult>;
}

export type PresenterStyle = 'classic' | 'orb';

/**
 * The beat of a prepared segment that a sentence of speech belongs to (#38): what the orb points
 * at while it's said. `first`: this sentence starts the beat (later ones hold the move).
 */
export interface SpokenBeat {
  segment: string;
  id: string;
  at?: string;
  move?: BeatMove;
  first: boolean;
}

export type Ask =
  // Claude asks for a folder of existing work (ADR-110): the card opens the Mac's folder picker.
  | { id: string; kind: 'folder'; what: string }
  | {
      id: string;
      kind: 'choice';
      question: string;
      options: { id: string; label: string; detail?: string }[];
    }
  | { id: string; kind: 'confirm'; summary: string }
  | { id: string; kind: 'rate' };

export type { JobView };

export type UiEvent =
  | { type: 'host'; text: string }
  /**
   * Something Claude is looking into in the background (ADR-093): the chip while it works, then
   * "Claude's answer is ready", and the answer itself in the chat once said. Each change has a
   * new `rev`; a phone acknowledges the ones it showed (ADR-095).
   */
  | { type: 'job'; job: JobView }
  /**
   * Claude finished things a meeting handed it after that meeting ended (ADR-093): they're filed
   * in the loop's notes. `notice`: the one notification for that meeting.
   */
  | { type: 'jobs-filed'; project: string; meetingId: string; count: number; notice?: Notice }
  /**
   * The person cut Claude off (talking over it, Stop, Esc, the orb, Next): of the `host` line
   * `text` (the latest with those words), only `said` was said; `unsaid` never was. Screens show
   * the said part as it was and mark the rest as cut ("you cut in"), so the chat never shows words
   * as said that weren't. A phone that doesn't know it shows nothing new (ADR-079).
   */
  | { type: 'host-cut'; text: string; said: string; unsaid: string }
  /** The sentence of Claude's speech whose sound just started: what the caption shows. */
  | {
      type: 'spoken';
      text: string;
      /** A prepared beat's sentence, said by the app in orb mode (#38). */
      beat?: SpokenBeat;
      /** How long its audio plays, when the voice knows (the natural voices do). */
      ms?: number;
    }
  /** A turn the service took; `id`: the request id it was typed with (absent when spoken). */
  /** `screen`: the line came with a screenshot from the phone (its id, ADR-081). */
  | { type: 'you'; text: string; target?: string; id?: string; screen?: string }
  /**
   * The Mac asks the phone for its latest frame while it shares its screen live (Claude's
   * `look_at_screen`): the phone answers with `meeting:screen`, `from: 'live'`, `why: 'asked'`
   * and `ask: id`. Goes to the phone only; the window ignores it.
   */
  | { type: 'screen-wanted'; id: string }
  /** A deck stepped onto a slide that is its own plan section (#38): that section is up now. */
  | { type: 'segment'; segment: string }
  /**
   * A bridge line for the phone to say while Claude writes (ADR-078, ADR-088): content-free
   * words, never transcript. `ahead`: only make its sound now (the Mac's hub does; not sent).
   */
  | { type: 'bridge'; text: string; ahead?: boolean }
  /** Where the meeting's work is served (the live preview), before anything is on stage. */
  | { type: 'preview'; url: string }
  | {
      type: 'stage';
      item: StageItem;
      /** The plan segment this is, when the host showed one. */
      segment?: string;
      url?: string;
      /** Screenshots as data URLs: before/after, or one per change sha for the overview. */
      images?: Record<string, string>;
      /** The meeting position's generation (src/core/meeting/position.ts). */
      gen?: number;
      /** A slide move on the deck already up: the window keeps the deck and notes the slide. */
      slide?: { n: number; total: number };
    }
  | { type: 'booked'; meetingId: string; when: string }
  | ({ type: 'plan' } & MeetingPlanView)
  /** Whether Claude's replies are spoken (off: you read them). */
  | { type: 'speaking'; on: boolean }
  /** A project's status changed (a build started, progressed, paused or finished). */
  | { type: 'projects-changed' }
  /** How far looking at, or reading, a folder to start from has got (ADR-146). Mac only. */
  | ({ type: 'folder-start' } & FolderProgress)
  /** A moodboard or its inbox changed (ADR-056): a save arrived, Claude filed one, a summary. */
  | { type: 'moodboard-changed' }
  /** The Outer Loop changed: a brain dump was sorted, or something in it kept (ADR-069). */
  | { type: 'outer-changed' }
  /**
   * A phone's save was filed onto a moodboard (ADR-056): `id` is the inbox id `moodboard:save`
   * answered, `board` the loop (null: the account's), and Claude's reason when it sorted it.
   * Goes to the phone (its Save confirmation); the window reloads on `moodboard-changed`.
   */
  | {
      type: 'moodboard-filed';
      id: string;
      board: string | null;
      boardTitle: string;
      by: 'claude' | 'target';
      reason: string;
      from: 'phone' | 'share';
    }
  /** From a shell that captures audio itself (nativeVoice): the level meter. */
  | { type: 'mic'; level: number; hearing: boolean }
  /** From the Mac shell: you seem to be talking while muted (ADR-092); at most every 45 s. */
  | { type: 'muted-talk' }
  /**
   * The Mac shell's word on your speech (ADR-071; never from the service, so never on the phone):
   * it ended and went to be understood (`sent`), came to nothing (`dropped`: a blip, or no words
   * in it), or cut Claude off (`barge-in`: Claude stops).
   */
  | { type: 'utterance'; state: 'sent' | 'dropped' | 'barge-in' }
  /** The Mac shell: your words so far, while you're still talking (Apple's live recognition). */
  | { type: 'you-partial'; text: string }
  /** The microphone's state, so the window can say plainly what's happening. */
  | ({ type: 'audio' } & AudioStatus)
  | { type: 'open-link'; link: OpenLinkInfo }
  /** From the native menu bar: Settings… (⌘,) or Window › Trace (⌘⇧D). */
  | { type: 'menu'; command: 'settings' | 'trace' }
  /** The companion phone's state changed (Settings › Your phone shows it). Mac only. */
  | { type: 'phone-status'; status: PhoneStatus }
  /**
   * A meeting is running from the phone (`project` set), or no longer is (taken over, or over).
   * The window shows "This meeting is on your phone" with Take over. Mac only.
   */
  | { type: 'phone-meeting'; project?: string; title?: string }
  /**
   * Settings changed on this Mac (About me, memories, voice, how you look): a phone's copy is out
   * of date (ADR-067). Mac only.
   */
  | { type: 'settings-changed' }
  /** A loop's charter was edited by hand: a phone's copy of the loop is out of date. Mac only. */
  | { type: 'loop-changed'; project: string }
  /** A voice was installed or removed in System Settings. */
  | { type: 'voices-changed' }
  /**
   * From the native shell: audio devices were plugged in or out, the system default changed,
   * the app came back to the front (say, from System Settings), or a permission was answered.
   * The window rechecks devices, permissions and speech recognition.
   */
  | { type: 'devices-changed'; reason?: 'devices' | 'activated' | 'permission' }
  | { type: 'ask'; ask: Ask }
  | { type: 'answered'; id: string; text: string }
  /** Put it back (#29): what the chip offers now (the before/after up, a live edit), or none. */
  | { type: 'put-back-offer'; change: PutBackChange | null }
  /** A change was put back (or brought back) as a new version; `undo` brings it back. */
  | { type: 'put-back'; label: string; sha: string; undo: PutBackChange; bringBack?: boolean }
  | { type: 'phase'; phase: string }
  /**
   * Signing in to GitHub with a code (ADR-091) finished: `done` with the login, or `failed` /
   * `expired` with a reason to show.
   */
  | {
      type: 'sharing-signin';
      status: 'done' | 'failed' | 'expired';
      login?: string;
      message?: string;
    }
  /**
   * A shared loop changed from another Mac (ADR-091): its work came in, someone started meeting,
   * or its builder went quiet. The window reloads its projects; the Mac shell posts `notice`.
   */
  | { type: 'shared'; project: string; notice?: Notice }
  /** The person changed how Claude works on the project, mid-meeting (ADR-042). */
  | { type: 'mode'; mode: string; chip: string }
  /** The loop charter changed (the host saved a part, or the role changed) (ADR-055). */
  | { type: 'charter'; charter: CharterView }
  /**
   * Words the speech recognizer should listen for (B23): the loop's names, plan, charter and
   * stage words. Sent when a meeting starts and again when its script, charter or pronunciations
   * change; the Mac and the iPhone hand them to Apple's recognizer as contextual strings.
   */
  | { type: 'hears'; words: string[] }
  /**
   * `question`: the floor opened after Claude asked something (or with a card up), so the Mac
   * shell takes a short reply ("yes", "hello") as a turn rather than a blip (ADR-102).
   */
  | { type: 'presence'; presence: Presence; question?: boolean }
  /** `show`: also said on the stage for a moment (the chat is usually closed in a voice meeting). */
  | { type: 'note'; text: string; show?: boolean }
  | {
      type: 'usage';
      fiveHour?: number;
      week?: number;
      billing: 'subscription' | 'api';
      estUsd?: number;
    }
  /** `failed`: the host stopped answering, so the meeting ended early; why, to say on the stage. */
  | { type: 'meeting-ended'; meetingId: string; endedIn: string; failed?: string }
  /**
   * The sample meeting (ADR-147). Its room events travel inside this one, so the Mac shell, a
   * phone and Home never take them for a real meeting's. `ended`: it's over; `finished` when
   * they got to its last section. Mac only.
   */
  | { type: 'sample'; event: UiEvent }
  | { type: 'sample'; ended: { finished: boolean } }
  | {
      type: 'build';
      status: 'started' | 'progress' | 'done' | 'failed' | 'paused';
      text: string;
      project?: string;
      /** For the native shell: the notification to post, if this one earns one. */
      notice?: Notice;
    }
  /**
   * The Mac app's background service: running, stopped and restarting by itself, or stopped
   * again (lost: the window offers Restart).
   */
  | { type: 'service'; state: ServiceState; detail?: string }
  | { type: 'error'; message: string };

export type ServiceState = 'running' | 'reconnecting' | 'lost';

/** A notification the Mac app posts (src/service/notices.ts decides them). */
export interface Notice {
  /** Stable per project (and booking), so a newer notice replaces an older one. */
  id: string;
  project: string;
  title: string;
  body: string;
  /** Where a click goes: an inloop:// link to that meeting's or that project's pre-join. */
  link: string;
  /** When to deliver it (ISO); absent means now. */
  at?: string;
}

/** Text the window had typed but not sent, keyed by the field it was in. */
export type Draft = { key: string; value: string };

/**
 * What the window gets back after the shell reloaded it to recover: why, whether a meeting was
 * cut short, and the drafts it had stashed.
 */
export interface Recovery {
  reason: 'service' | 'webkit';
  meeting: boolean;
  drafts: Draft[];
}

export interface AudioStatus {
  /** prompt: macOS hasn't asked yet; the window explains before asking (`MediaApi.allowMic`). */
  mic: 'on' | 'off' | 'muted' | 'denied' | 'error' | 'prompt';
  /** Echo cancellation: you can talk while Claude is speaking. */
  echoCancellation: boolean;
  /**
   * Without echo cancellation: still listening while Claude speaks, so speaking up clearly
   * interrupts it. Absent or false: the mic pauses while Claude talks.
   */
  bargeIn?: boolean;
  input?: string;
  output?: string;
}

export interface AudioDevice {
  id: string;
  name: string;
}

export interface AudioDevices {
  inputs: AudioDevice[];
  outputs: AudioDevice[];
  /** Selected ids ('' = the system default). */
  input: string;
  output: string;
  /** The system default devices' ids, so each device is listed once (the native app). */
  inputDefault?: string;
  outputDefault?: string;
  /** The saved devices' names, to say which one isn't connected when it's gone. */
  inputName?: string;
  outputName?: string;
  /** From `select`: the device couldn't be switched to, so the previous one is kept. */
  failed?: 'input' | 'output';
}

/** Whether speech can be turned into text: `MediaApi.checkSpeech`. */
export interface SpeechCheck {
  /** ok, dictation-off (Siri and Dictation are off), or unavailable (no permission or model). */
  state: 'ok' | 'dictation-off' | 'unavailable';
  /** whisper.cpp is set up in the service, so Claude still hears you, more slowly. */
  fallback: boolean;
  /** Speech recognition permission, so "unavailable" can say what would fix it. */
  permission?: 'granted' | 'prompt' | 'denied';
  /**
   * This Mac has Apple's on-device English model. Known before speech permission is asked, so
   * "unavailable" with permission not yet asked can still mean "no model" (B17).
   */
  onDevice?: boolean;
}

/**
 * Microphone and speaker control from a shell that owns audio (the native app). The window
 * uses it for the pre-join device check and the mute button.
 */
export interface MediaApi {
  devices(): Promise<AudioDevices>;
  select(kind: 'input' | 'output', id: string): Promise<AudioDevices>;
  /** Mic on without a meeting, for the level meter on the pre-join screen. */
  preview(on: boolean): Promise<AudioStatus>;
  testSpeaker(): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  /**
   * Opens System Settings at the microphone, camera or speech recognition privacy pane, or
   * Dictation's switch.
   */
  openSettings(pane: 'microphone' | 'camera' | 'speech' | 'dictation'): Promise<void>;
  /**
   * Whether the Mac's speech recognizer will take speech: it refuses everything while Siri and
   * Dictation are off. `fallback`: whisper.cpp is set up, so Claude still hears you, more slowly.
   */
  checkSpeech?(): Promise<SpeechCheck>;
  /** Asks macOS for the microphone (after the window has said why), then starts the preview. */
  allowMic?(): Promise<AudioStatus>;
  voices?(): Promise<VoiceList>;
  selectVoice?(id: string): Promise<VoiceList>;
  /** Speaks a short sample in one voice (onboarding's voice chooser). */
  previewVoice?(id: string): Promise<void>;
  /** System Settings, where the free natural-sounding voices are downloaded. */
  openVoiceSettings?(): Promise<void>;
  /**
   * The call's sounds (ADR-075): joining, leaving, a card landing, a decision made. Played by
   * the shell through the meeting's own audio, so the echo canceller hears them. On by default.
   */
  sounds?(): Promise<boolean>;
  /** Turns them on or off; turning them on plays one. */
  setSounds?(on: boolean): Promise<boolean>;
}

export interface AccountStatus {
  /** api-key: the person's key, in the Keychain. login: their own Claude Code login. */
  mode: 'api-key' | 'login' | 'none';
  /** The key's last four characters, e.g. "…a1b2". */
  keyHint: string;
  /** Claude Code seems to be set up on this Mac (a hint; its credentials are never read). */
  loginLikely: boolean;
  /** The person's own Claude Code is installed, which every mode runs on (ADR-021). */
  claudeCode: boolean;
  /** Set when that Claude Code is too old for this app (ADR-148): its version, e.g. "2.1.144". */
  outdated?: string;
  /** Only from `setKey`: the key was saved, but its account has no credit (B3). */
  noCredit?: boolean;
}

export interface AccountApi {
  status(): Promise<AccountStatus>;
  /** Checks the key with Anthropic, then saves it in the Keychain. Rejects with a reason. */
  setKey(key: string): Promise<AccountStatus>;
  /** Whether the saved key's account still has no credit (B3); asks Anthropic for one token. */
  checkCredit?(): Promise<{ noCredit: boolean }>;
  chooseLogin(): Promise<AccountStatus>;
  forgetKey(): Promise<AccountStatus>;
  openKeyPage(): Promise<void>;
  /** Runs Anthropic's installer for Claude Code (B35). Rejects with a line to show. */
  installClaudeCode?(): Promise<AccountStatus>;
  /**
   * Claude Code's own browser sign-in (B35): resolves once it's signed in, with the login chosen.
   * Waits on the person in the browser for up to ten minutes; rejects with a line to show.
   */
  signIn?(): Promise<AccountStatus>;
  /** Stops a sign-in still waiting on the browser. */
  cancelSignIn?(): Promise<void>;
}

export interface VoiceList {
  voices: { id: string; name: string; quality: 'premium' | 'enhanced' | 'basic' }[];
  selected: string;
  quality: 'premium' | 'enhanced' | 'basic';
}

/**
 * Moving the meeting by click or key (#36): the next or previous section of the plan, a section
 * picked on the agenda, or the deck on stage moved to another slide. It cuts Claude off.
 */
export interface GoRequest {
  how: 'next' | 'back' | 'jump' | 'slide';
  /** The plan segment to put on stage (next, back, jump). */
  to?: string;
  /** Where the deck on stage is now (slide). */
  slide?: { n: number; total: number };
  /** Decision segments the person moved past without deciding, still theirs to make. */
  open?: string[];
}

/** A word and how Claude's voice says it. */
export interface SaidLike {
  word: string;
  like: string;
  at: string;
}

export type Answer =
  | { id: string; kind: 'choice'; optionId: string }
  | { id: string; kind: 'confirm'; yes: boolean }
  // Never a path: the window shares the folder itself (`folders.choose`), then says it did.
  | { id: string; kind: 'folder'; given: boolean }
  | { id: string; kind: 'rate'; score: number; note: string };

export interface Me {
  name: string;
  appearance: Appearance;
}

/** A paired phone, as Settings › Your phone lists it. */
export interface PhoneEntry {
  /** The LAN pairing's id, or `c:<uid>` for a phone paired only through Connect. */
  id: string;
  /** As the Mac shows it: its own rename (`rename`), else what the phone calls itself. */
  name: string;
  /** What the phone calls itself, when the Mac renamed it ("calls itself …") (ADR-067). */
  nickname?: string;
  /** Renamed on this Mac: the phone's own nickname no longer changes it here. */
  renamed?: boolean;
  pairedAt: string;
  lastSeen?: string;
  /** An event stream is open now. */
  connected: boolean;
  /** It can reach this Mac away from home (Connect). */
  away: boolean;
}

/** Connect, the away-from-home relay (ADR-041), as the Phone pane shows it. */
export interface ConnectView {
  on: boolean;
  /** Relaying now (signed in, listening to the phones' mailboxes). */
  running: boolean;
  /** Turning on or off right now. */
  busy?: 'on' | 'off';
  /** When the Mac last talked to the relay, ISO. */
  lastSync?: string;
  problem?: string;
}

/** A pairing code on screen (Pair a phone). */
export interface PairingView {
  /** `inloop://pair?…`: the LAN secret, and Connect's invite when Connect is on. */
  link: string;
  /** Epoch ms when the code stops working. */
  expiresAt: number;
  /** The code carries a Connect invite too. */
  connect: boolean;
  /** A phone has used it. */
  done: boolean;
  /** The phone that used it, once it has. */
  name?: string;
  /** Connect was on but its invite couldn't be made: the code works on Wi-Fi only. */
  problem?: string;
}

/** A phone asked to join through Connect: the person approves it on the Mac (ADR-041). */
export interface PhoneApproval {
  invite: string;
  phone: string;
  /** The phone's own name, from its sealed claim ("Jack's iPhone"). */
  label: string;
}

/** Everything Settings › Your phone shows. */
export interface PhoneStatus {
  /** The LAN bridge is up. */
  serving: boolean;
  /** It couldn't start (port in use, say). */
  problem?: string;
  phones: PhoneEntry[];
  pairing?: PairingView;
  approval?: PhoneApproval;
  connect: ConnectView;
  /** A meeting running from the phone now. */
  live?: { project: string; title?: string };
  /**
   * When the phone first did what the tips and the iPhone guide care about (ADR-066): a save
   * through the share sheet, a save in the app, a meeting on the phone. Optional: older services
   * don't say, and then nothing counts as done.
   */
  firsts?: { share?: string; save?: string; meeting?: string };
}

/** Taking a phone meeting over: what the window needs to show the room mid-meeting. */
export interface TakeoverResult {
  project: ProjectSummary;
  /** The meeting's events so far, in order, to replay into the room. */
  events: UiEvent[];
}

export interface InLoopApi {
  listProjects(): Promise<ProjectSummary[]>;
  /**
   * `loop`: which loop to start from (`kind` is the older name); none is the open loop.
   * `description`: what they want to work on, in their words. `lengthMinutes` and `frequency`:
   * only when they changed them from the defaults shown (ADR-034).
   */
  createProject(
    name: string,
    opts?: {
      /** The name as the person wrote it, in any language; `name` is the folder (Codex 38). */
      title?: string;
      loop?: string;
      kind?: string;
      parent?: string;
      description?: string;
      lengthMinutes?: number;
      frequency?: string;
    },
  ): Promise<ProjectSummary>;
  /** Everything Claude has made for a project. */
  workList(project: string): Promise<WorkItem[]>;
  /** A loop's plan and recent minutes, for its page (ADR-087). Older shells have none. */
  loopDetail?(project: string): Promise<LoopDetail>;
  /**
   * The work library (ADR-084): one loop's work or every loop's, searched by title, kind, loop
   * and the words inside, with what's new since each loop's last meeting. Older shells have none.
   */
  workLibrary?(query: WorkLibraryQuery): Promise<WorkLibrary>;
  /** A preview of a project's work to browse between meetings (off: stop it). */
  workPreview(project: string, on: boolean): Promise<{ origin: string } | null>;
  /** A note on the work between meetings, about what's pinned (anchor JSON), for Claude. */
  workNote(
    project: string,
    text: string,
    anchor?: string,
  ): Promise<{ id: string; building: boolean }>;
  /** The latest Google copy of each piece of work, by path. */
  workExports(project: string): Promise<Record<string, GoogleExport>>;
  /** Makes a Google Doc, Sheet or Slides copy through the person's own connectors. */
  workExport(project: string, path: string): Promise<GoogleExport>;
  /**
   * A copy of one piece of work that opens anywhere (ADR-150): `share` opens the Mac's share menu
   * under `at` (where the button is, in window points), `save` asks where to put it.
   */
  sendCopy?(
    project: string,
    path: string,
    how: 'share' | 'save',
    at?: { x: number; y: number; width: number; height: number },
  ): Promise<CopySent>;
  /** The connectors the person has in Claude (refresh: ask Claude Code again). */
  connectors(refresh?: boolean): Promise<Connector[]>;
  /** The loops you can start a project from, with their suggested defaults (the open loop too). */
  starters(): Promise<Starter[]>;
  /** The loop charter (ADR-055). Older shells have none; the card then doesn't show. */
  charter?(project: string): Promise<CharterView>;
  /** A hand edit to the charter; returns it as saved. */
  setCharter?(project: string, patch: CharterPatch): Promise<CharterView>;
  /** Saves a drop from the kickoff's moodboard zone to the save inbox, for this loop. */
  dropOnCharter?(project: string, drop: CharterDrop): Promise<{ id: string }>;
  /** A loop's picture sheet (ADR-080). Older shells have none; the picture can't be changed. */
  visual?(project: string): Promise<VisualView>;
  /** Changes the picture; returns the sheet as it is after. */
  setVisual?(project: string, change: VisualChange): Promise<VisualView>;
  /** Starting points (ADR-065): the featured list, shipped with the app. */
  startingFeatured?(): Promise<FeaturedCard[]>;
  /** Downloads (or reads) and reviews one: a featured id, or a GitHub link as pasted. */
  startingReview?(from: { featured: string } | { link: string }): Promise<StartingReview>;
  /** "Start my loop from this": the person's own copy, as a new project. */
  startingStart?(id: string, opts: { name: string; title?: string }): Promise<ProjectSummary>;
  /** Cancel: the quarantined files go. */
  startingCancel?(id: string): Promise<void>;
  /**
   * Finding past work with Claude (ADR-064). Folders and suggestions travel by id; nothing is
   * read before `read`, and only the folders it names, from the last `list`.
   */
  /**
   * How Claude's voice says a word the person corrected (ADR-111). Only the sound: what's
   * written stays as it is.
   */
  says?: {
    list(): Promise<SaidLike[]>;
    set(word: string, like: string): Promise<SaidLike[]>;
    remove(word: string): Promise<SaidLike[]>;
    /** Says the word aloud, as `like` if given, else as saved. */
    hear(word: string, like?: string): Promise<void>;
  };
  /**
   * Folders of existing work the person lets a loop's Claude read (ADR-110). The Mac app only:
   * `choose` opens the Mac's own folder picker, so a path is never typed or sent from elsewhere.
   */
  folders?: {
    list(project: string): Promise<SharedFolderView[]>;
    /** Null: nothing was picked. `refused`: why the folder picked can't be shared. */
    choose(
      project: string,
      via?: 'picker' | 'meeting',
    ): Promise<{ folders: SharedFolderView[]; added?: string; refused?: string } | null>;
    remove(project: string, path: string): Promise<SharedFolderView[]>;
  };
  /**
   * Starting a loop from any folder (ADR-146). The Mac app only: `choose` opens the Mac's own
   * window and the folder goes by id from then on, so the page never sends a path.
   */
  folderStart?: {
    /** Null: nothing was picked. */
    choose(): Promise<FolderPick | null>;
    /** Counts what's in it, from names alone. */
    look(id: string): Promise<FolderLook>;
    /** Reads a capped amount and asks Claude for the draft. */
    read(id: string): Promise<FolderReadResult>;
    cancel(id: string): Promise<void>;
    start(id: string, req: FolderStartRequest): Promise<ProjectSummary>;
  };
  pastWork?: {
    /** Is there anything to look at (folder names only)? */
    available(): Promise<{ available: boolean }>;
    /** The folders Claude Code has worked in, by name and time. */
    list(): Promise<PastWorkList>;
    /** Reads the ticked folders within the caps and asks Claude for suggestions. */
    read(ids: string[]): Promise<PastWorkFound>;
    /** What the ideas step could use, for its ticks. */
    sources(): Promise<PastSources>;
    ideas(req: PastIdeasRequest): Promise<PastIdeas>;
    /** Makes the loop from a suggestion. */
    add(id: string, opts?: { pinNotes?: boolean }): Promise<ProjectSummary>;
    /** Everything read, newest first. */
    log(): Promise<PastReadEntry[]>;
  };
  /**
   * The Outer Loop (ADR-069): brain dumps, the set-me-up interview, what Claude sorted them into,
   * and the quiet offers on empty states. Nothing is written anywhere until `decide` keeps it.
   */
  outer?: {
    view(): Promise<OuterView>;
    /** Says a lot at once; Claude sorts it in the background (`outer-changed` when done). */
    dump(text: string): Promise<{ id: string }>;
    interview(answers: InterviewAnswer[]): Promise<{ id: string }>;
    decide(id: string, item: string, decision: OuterDecision): Promise<OuterDumpView>;
    retry(id: string): Promise<{ id: string }>;
    /** "Not now" on an empty state's offer. */
    dismiss(offer: 'interview' | 'dump'): Promise<OuterView['offers']>;
  };
  /** The person's own brain: what Claude should know in every project. */
  getAboutMe(): Promise<string>;
  /**
   * The person: their name from the Mac account, and how they appear in meetings (#23), kept in
   * `~/InTheLoop/config.json` for every loop.
   */
  getMe?(): Promise<Me>;
  /** Saves how the person appears, as the default for every future meeting. */
  setMe?(patch: { appearance: Partial<Appearance> }): Promise<Me>;
  setAboutMe(text: string): Promise<void>;
  /** What Claude remembers across projects, and the index of projects it can see. */
  brainView?(): Promise<BrainView>;
  /** Edits, forgets or puts back a memory, or keeps a project out; returns the new view. */
  changeBrain?(change: BrainChange): Promise<BrainView>;
  /** Moodboards (ADR-056): every board and the inbox. */
  moodboards?(): Promise<MoodboardHome>;
  /** One board, open. */
  moodboard?(key: MoodboardKey): Promise<MoodboardView>;
  /** A pin's picture as a data URL (`full`: the original), or null. */
  moodboardImage?(key: MoodboardKey, id: string, full?: boolean): Promise<string | null>;
  moodboardAdd?(key: MoodboardKey, add: MoodAdd): Promise<MoodPin>;
  moodboardChange?(key: MoodboardKey, change: MoodChange): Promise<MoodboardView>;
  /** Asks Claude to read the board again now. */
  moodboardRead?(key: MoodboardKey): Promise<MoodboardView>;
  getVoice(): Promise<VoiceSettings>;
  setVoice(
    v: Partial<
      Pick<VoiceSettings, 'listening' | 'speak' | 'claude' | 'talk' | 'presenter' | 'host'>
    >,
  ): Promise<VoiceSettings>;
  /** Plays a short sample in one of Claude's voices (waits for a natural voice to load). */
  /** `fellBack`: the natural voice couldn't load (offline, say), so the Mac voice spoke. */
  previewClaudeVoice(id: ClaudeVoiceId): Promise<{ fellBack?: boolean } | undefined>;
  /**
   * `bookingId`: the booked meeting this is (from a calendar link); default whichever is due.
   * `talk`: false joins without the mic, so a shell that captures audio doesn't start it.
   */
  startMeeting(
    project: string,
    bookingId?: string,
    talk?: boolean,
    /** `catch-up`: a short meeting about work done on another Mac (ADR-091). */
    opts?: { kind?: MeetingKind },
  ): Promise<void>;
  /**
   * Shared loops (ADR-091): GitHub sign-in, sharing a loop with someone, joining one, taking the
   * builder over from a quiet Mac, and the "done on Sam's Mac" card. Older shells have none.
   */
  /** Settings › Connected tools › Brain (ADR-108): the notes app, found or not. Older shells have none. */
  brainApp?(): Promise<BrainAppView>;
  setBrainApp?(patch: { search?: boolean }): Promise<BrainAppView>;
  /** Settings › Beta (ADR-091): features off by default. Older shells have none. */
  beta?(): Promise<BetaSettings>;
  setBeta?(patch: Partial<BetaSettings>): Promise<BetaSettings>;
  sharing?: {
    account(): Promise<SharingAccount>;
    /** `device`: a code to type at github.com/login/device (`sharing-signin` says when it's done). `gh`: reuse the GitHub CLI's login. */
    signIn(how: 'device' | 'gh'): Promise<DeviceCode | SharingAccount>;
    cancelSignIn(): Promise<void>;
    signOut(): Promise<SharingAccount>;
    /** Shares a loop: a private repo of the sharer's, pushed, and `github` invited to it. */
    share(project: string, github: string): Promise<SharedLoopView>;
    /** Invites one more person to a loop already shared. */
    invite(project: string, github: string): Promise<SharedLoopView>;
    /** Invitations waiting for this person, and shared loops they can reach but haven't joined. */
    joinable(): Promise<Joinable[]>;
    /** Joins: by invitation, by repo ("owner/name"), or from a link as pasted. */
    join(from: { invitation?: string; repo?: string; link?: string }): Promise<ProjectSummary>;
    /** Yes: this Mac takes the builder over from a Mac that went quiet. No: keep waiting. */
    takeOver(project: string, yes: boolean): Promise<SharedLoopView>;
    /** The "done on Sam's Mac" card was seen (dismissed); it stays gone until new work comes in. */
    seen(project: string): Promise<void>;
    /** Pull and push now. */
    sync(project: string): Promise<SharedLoopView>;
  };
  /**
   * Opens a booking's invite in Calendar, or a prefilled event in Google Calendar. `cancelled`:
   * the invite that takes a cancelled booking's event out again (ADR-145).
   */
  addToCalendar(
    project: string,
    meetingId: string,
    where: 'ics' | 'google' | 'cancelled',
  ): Promise<void>;
  /** Moves a booking, or books a cancelled or missed one again. Older shells have none. */
  moveBooking?(project: string, meetingId: string, when: string): Promise<BookingChange>;
  cancelBooking?(project: string, meetingId: string): Promise<BookingChange>;
  /** Archiving, restoring and deleting loops (ADR-145). Older shells have none. */
  loops?: {
    archive(project: string): Promise<ArchiveResult>;
    restore(project: string): Promise<ArchiveResult>;
    archived(): Promise<ArchivedLoop[]>;
    /** What deleting it would take and leave. */
    beforeDelete(project: string): Promise<DeleteFacts>;
    /** Moves the loop's folder to the Mac's Trash. */
    delete(project: string): Promise<DeleteFacts>;
  };
  /** A link the app was opened with before the window was ready. */
  pendingLink(): Promise<OpenLinkInfo | null>;
  /** What the pre-join screen shows for a project (and a booking, if one is given or due). */
  joinInfo(project: string, meetingId?: string, kind?: MeetingKind): Promise<SessionLinkInfo>;
  /** Booked, held and build blocks for every project, from `from` for `days` days. */
  calendar(from: string, days: number): Promise<CalendarEvent[]>;
  /**
   * A typed turn. `requestId` (chat.ts): the service takes each id once, so a retry after a
   * failure that had in fact arrived doesn't send it twice. Rejects when no meeting is running.
   */
  say(text: string, target?: string, requestId?: string): Promise<void>;
  /** Turns Claude's voice on or off for this and later meetings. */
  setSpeaking(on: boolean): Promise<void>;
  /** Speaks one line now, even with the voice off (the play button on a line). */
  playLine(text: string): Promise<void>;
  audio(wav: ArrayBuffer, target?: string): Promise<string>;
  answer(a: Answer): Promise<void>;
  leave(): Promise<void>;
  stopSpeaking(): Promise<void>;
  /** Starts a project's build again after it stopped (the end screen's Try again). */
  retryBuild?(project: string): Promise<{ building: boolean }>;
  /**
   * The end screen's recap picture (B31): makes the card for the meeting that just ended, then the
   * shell asks where to save it. `empty`: the meeting left nothing to show.
   */
  saveRecap?(project: string): Promise<RecapSaved>;
  /** Next, back, a jump from the agenda, or a slide move: stops Claude and moves the stage. */
  go(req: GoRequest): Promise<void>;
  /**
   * The work on stage is showing another page (a link followed inside it). It moves the meeting
   * position (position.ts) without cutting Claude off; the host sees it with the next turn.
   */
  showingPage?(page: string): Promise<void>;
  /** Puts back (or brings back) the change the chip offers: a new version, never a rewrite. */
  putBack(change: Pick<PutBackChange, 'before' | 'after'>): Promise<PutBackResult>;
  /**
   * A background job's chip (ADR-093): Tell me (say the answer now, or ask Claude for what it
   * has) or Cancel.
   */
  jobAction?(id: string, action: 'tell' | 'cancel'): Promise<unknown>;
  /**
   * Who has the floor, as the window works it out (meeting-floor.ts), for the job delivery.
   * `hold`: the person is muted or typing, so the app doesn't nudge them (ADR-102).
   */
  meetingFloor?(
    floor: 'idle' | 'listening' | 'hearing' | 'thinking' | 'speaking',
    hold?: boolean,
  ): Promise<unknown>;
  onEvent(fn: (e: UiEvent) => void): () => void;
  /** The trace viewer: read-only views over a project's `runs/*.jsonl`. */
  traceRuns(project: string): Promise<{ groups: RunGroup[]; billing: 'subscription' | 'api' }>;
  traceRun(project: string, runId: string): Promise<{ info: RunInfo; items: TimelineItem[] }>;
  traceWhy(project: string, ref: string): Promise<Why>;
  rateRun(
    project: string,
    runId: string,
    score: number,
    note: string,
  ): Promise<{ candidate: boolean }>;
  /** Dev builds only: turn a run into an eval case skeleton under evals/cases. */
  promoteRun(project: string, runId: string, name: string): Promise<string>;
  /**
   * Present when the shell captures and plays audio natively (the SwiftUI shell, with echo
   * cancellation). The window then runs no microphone of its own and shows the shell's level.
   */
  nativeVoice?: {
    hold(down: boolean): void;
    setTarget(selector: string | null): void;
    /** A moment for the shell's log, with its milliseconds (the orb turning to listen). */
    mark?(what: string): void;
    /** Starts the mic mid-meeting, for someone who joined without it (asks permission once). */
    start?(): Promise<AudioStatus>;
  };
  /** Present in the native app: device choice, mic preview, speaker test, mute. */
  media?: MediaApi;
  /** Present in the native app: how it reaches Claude (ADR-002). */
  account?: AccountApi;
  hosts?: HostsApi;
  /** Present in the native app: what this Mac still needs (git comes with Apple's tools). */
  app?: {
    /** `developer`: developer tools (the trace viewer) are shown. `version`: e.g. "0.1.0 (412)". */
    checks(): Promise<{ git: boolean; developer?: boolean; version?: string }>;
    installTools(): Promise<void>;
    /** The background service's state, for a window that loads after it changed. */
    serviceState?(): Promise<{ state: ServiceState; detail?: string }>;
    /** Starts the background service again after it was lost. */
    restartService?(): Promise<void>;
    /** Opens Terminal, for Connect Claude's install line (B14). */
    openTerminal?(): Promise<void>;
    /** Open at login (B9): whether macOS opens the app when the person logs in. */
    loginItem?(): Promise<LoginItemState>;
    /** Turns Open at login on or off; rejects with what to do in System Settings instead. */
    setLoginItem?(on: boolean): Promise<LoginItemState>;
    /** System Settings › General › Login Items, where macOS asks for approval. */
    openLoginItems?(): Promise<void>;
    /** Keeps the window's unsent text with the shell, which outlives the page. */
    stashDrafts?(drafts: Draft[]): void;
    /** Once, after the shell reloaded the window to recover; otherwise null. */
    recovery?(): Promise<Recovery | null>;
    /** The window full screen or not, for presenting work (ADR-084). */
    fullScreen?(on: boolean): Promise<void>;
    /**
     * A tip shown, dismissed, "Show me" or "No more tips" (ADR-092), for the shell's log, so
     * which tips help can be read on this Mac. Nothing leaves it.
     */
    tip?(id: string, event: string): void;
  };
  /** Tests only (INLOOP_FAKE_MIC): a WAV to feed the mic pipeline instead of the OS microphone. */
  fakeMic(): Promise<ArrayBuffer | null>;
  /** The sample meeting (ADR-147); absent in a copy too old to have it. */
  sample?: SampleApi;
  /** Present in the native app: the companion phone (ADR-040, ADR-041). */
  phone?: {
    status(): Promise<PhoneStatus>;
    /** Shows a pairing code (the same one while it's still good). */
    pair(): Promise<PhoneStatus>;
    /** Takes the code down; an unused one stops working. */
    cancelPair(): Promise<PhoneStatus>;
    unpair(id: string): Promise<PhoneStatus>;
    /**
     * A short name for a paired phone on this Mac (1 to 30 characters); '' goes back to the
     * phone's own name. Older shells have none, and Rename doesn't show.
     */
    rename?(id: string, name: string): Promise<PhoneStatus>;
    /** Connect on or off. Off deletes everything this Mac kept in the relay. */
    setConnect(on: boolean): Promise<PhoneStatus>;
    approve(invite: string, phone: string, yes: boolean): Promise<PhoneStatus>;
    /**
     * Renames a phone on this Mac (ADR-067): the Mac's name wins here; '' goes back to the
     * phone's own nickname. Older shells have none.
     */
    rename?(id: string, name: string): Promise<PhoneStatus>;
  };
  /**
   * Moves a meeting running from the phone to the Mac: the voice comes back on (native app).
   * `talk`: false takes it over without the mic, as joining without it does.
   */
  takeover?(talk?: boolean): Promise<TakeoverResult>;
}

/** What sending a copy came to. `partial`: something the page loads as it runs couldn't come. */
export type CopySent = ({ saved: string } | { shared: true } | { cancelled: true }) & {
  partial?: boolean;
};

/** What saving a recap picture came to: where it went, the save sheet cancelled, or nothing to show. */
export type RecapSaved = { saved: string } | { cancelled: true } | { empty: true };
