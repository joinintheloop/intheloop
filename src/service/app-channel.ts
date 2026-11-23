import { randomBytes } from 'node:crypto';
import type {
  Answer,
  Ask,
  GoRequest,
  Presence,
  PresenterStyle,
  SpokenBeat,
  UiEvent,
} from '../app/shared/ipc.js';
import { readsAsAgreement } from '../core/meeting/agreement.js';
import { parseAnchor } from '../core/meeting/anchor.js';
import { BeatLedger, type BeatsHeard, beatSentences } from '../core/meeting/beats-heard.js';
import { Bridge } from '../core/meeting/bridge.js';
import type {
  Captured,
  Channel,
  LiveFrame,
  ScreenLook,
  TurnGo,
  UserTurn,
} from '../core/meeting/channels.js';
import type { JobView } from '../core/meeting/job-view.js';
import { goText, putBackText } from '../core/meeting/navigate.js';
import { cardNudgeLine, lastQuestion, NUDGE_MS, NUDGE_RECHECK_MS } from '../core/meeting/nudge.js';
import { plainSpeech } from '../core/meeting/plain-speech.js';
import { MeetingPosition } from '../core/meeting/position.js';
import type { PutBackChange, PutBackResult } from '../core/meeting/put-back.js';
import { QUIET_SCREEN_TEXT, type ScreenPart, type ScreenWhy } from '../core/meeting/screens.js';
import { speechSentences } from '../core/meeting/speech-stream.js';
import type { Beat, DecisionOptionT, StageItem } from '../core/meeting/stage.js';
import type { LivePreview } from '../core/preview/live.js';
import type { TextToSpeech } from '../core/voice/providers.js';
import { pageKey } from '../core/work/anchors.js';

/** How long a meeting waits for a person who left the phone app before it ends (ADR-083). */
export const AWAY_LIMIT_MS = 10 * 60_000;

/** How long `look_at_screen` waits for the phone's frame. */
export const LOOK_TIMEOUT_MS = 5000;
/** Live frames kept for the person's next line: at most this many, for at most this long. */
export const HELD_FRAMES = 3;
export const HELD_FRAME_MS = 2 * 60_000;

/** A bridge line on its way (ADR-078): dropped if it isn't sounding in time. */
interface BridgeLine {
  dropped: boolean;
  sounding: boolean;
  abort?: AbortController;
}

/** How long after it's due a bridge line may still start sounding. */
const BRIDGE_LATE_MS = 1000;

/** What the window or the phone says about the floor (`meeting:floor`), from real signals. */
export type ReportedFloor = 'idle' | 'listening' | 'hearing' | 'thinking' | 'speaking';
/** A reported "hearing" this old no longer counts: the screen that said it may have gone. */
export const FLOOR_STALE_MS = 15_000;
/**
 * How long a phone meeting waits for the phone to say it played a background answer
 * (`meeting:job` heard) before taking it as not heard (ADR-095): long enough to say it, plus
 * the phone's own lag. A phone too old to acknowledge costs that wait, at most twice.
 */
export const phoneHeardMs = (text: string): number =>
  15_000 + 450 * text.split(/\s+/).filter(Boolean).length;

/** Said while finding a folder for Claude: the folder card stays up. Nothing else keeps it. */
const FOLDER_WAIT =
  /^(ok(ay)?|sure|yes|yep|yeah|alright|all right)?[\s,.!]*((one|just a|give me a|wait a) (sec|second|moment|minute)|hang on|hold on|let me (find|look|see|get|grab|check)\b[^?]{0,40}|looking)?[\s.!]*$/i;

/**
 * The meeting's Channel for the app window. Same contract as the terminal and transcript
 * channels, so the meeting core is unchanged: turns come from typing or voice, choices and
 * confirmations from a click or a spoken answer, and everything the host says is shown and
 * spoken.
 */
export class AppChannel implements Channel {
  readonly kind = 'voice' as const;
  readonly mode = 'live' as const;
  private turns: UserTurn[] = [];
  private turnWaiter: ((t: UserTurn | null) => void) | undefined;
  private pending:
    | { ask: Ask; resolve: (a: Answer | { said: string } | { skipped: true } | null) => void }
    | undefined;
  private n = 0;
  /** The last typed messages' request ids, so a retry isn't taken twice. */
  private taken: string[] = [];
  private left = false;
  private speech?: AbortController;
  private speaking: Promise<void> = Promise.resolve();
  /** Bumped by stop/leave: queued speech from before then is dropped, not spoken. */
  private speechGen = 0;
  /** Sentences queued or being said. Presence leaves "speaking" only when it's back to 0. */
  private queued = 0;
  /** Whether part of the message the host is writing was already queued (`sayAhead`). */
  private aheadInMessage = false;
  /**
   * Speech was stopped (an interruption, or the voice turned off) during this host response:
   * nothing more of it is said, including text after a tool call. Cleared when the host starts
   * its next response.
   */
  private responseStopped = false;
  /**
   * The rest of the reply in flight is neither said nor shown, and its stage changes are dropped.
   * - go: the person moved the meeting on (Next, Back, a jump), so a cut-off reply can't pull the
   *   stage back. Cleared when their move reaches the host.
   * - stop: they pressed Stop while Claude was writing with the voice off (with the voice on,
   *   Stop silences the reply but still shows it). Cleared when the host starts another reply.
   */
  private replyCut: 'go' | 'stop' | false = false;
  /** Told to the host with the person's next turn: they cut it off, and where. */
  private pendingCut: { heard?: string } | undefined;
  /** Whether the host was last told the person is reading (voice off) rather than listening. */
  private hostKnowsReading = false;
  /**
   * The person left the phone app (ADR-083): when, and the timer that ends the meeting if they
   * don't come back. While away, the host's stage moves are held and its words aren't said.
   */
  private awaySince: number | undefined;
  private awayTimer: NodeJS.Timeout | undefined;
  /** Told to the host with the person's next turn: they were away this long. */
  private pendingAway: { seconds: number } | undefined;
  /** The phone is sharing its screen live, and what the host was last told about it. */
  private sharingOn = false;
  private hostKnowsSharing = false;
  /** Live frames waiting for the person's next line (`hold`), with when they came. */
  private held: { frame: LiveFrame; at: number }[] = [];
  /** A quiet screen update still waiting for the host: a newer one replaces its frame. */
  private quietTurn: UserTurn | undefined;
  /** The host's `look_at_screen` waiting for the phone's frame. */
  private asked: { id: string; resolve: (r: ScreenLook) => void } | undefined;
  private lastPresence: Presence = 'thinking';
  /** The last sentence said aloud, or with the voice off the last reply shown. */
  private lastSaid = '';
  /** The meeting plan's segments, so next, back and jumps can put one up at once (#36). */
  private plan: PlanSegment[] = [];
  /**
   * Where the meeting is (position.ts): the session's, once it calls `follow`. Host moves wait
   * while a reply is cut (the person moved on or stopped it).
   */
  private position = this.guarded(new MeetingPosition());
  /**
   * Claude's lines whose speech isn't over (voice on): how many of their sentences are queued,
   * have started to sound, and are over. A cut marks each on every screen (`host-cut`).
   */
  private voicing: VoicedLine[] = [];
  /** The line the message being written belongs to, while its sentences are said ahead. */
  private aheadLine: VoicedLine | undefined;
  /** The prepared beats being said now (#38), so a cut can tell the host what wasn't heard. */
  private beatRun: BeatLedger | undefined;
  /** Told how each run of beats went once it's over: the transcript records what was heard. */
  private beatListeners: ((o: BeatsHeard) => void)[] = [];
  /**
   * The bridge (ADR-078): a few content-free words while Claude writes its reply. Off unless
   * `setBridge(true)`.
   */
  private bridge: Bridge | undefined;
  /** Bridge lines queued or playing: while they're all that's queued, a stop silences only them. */
  private bridgeQueued = 0;
  /** The bridge line in flight, until it sounds. */
  private bridgeLine: BridgeLine | undefined;

  /**
   * Put it back (#29): what the chip offers now. `stage`: the before/after on stage; `live`: a
   * live edit just made; `undo`: a put-back, to bring back. A new stage replaces a `stage` offer;
   * the page itself (a `site` stage) keeps a `live` or `undo` one.
   */
  private offer: { change: PutBackChange; kind: 'stage' | 'live' | 'undo' } | null = null;

  // ── background jobs (ADR-093, ADR-094) ──────────────────────────────────────────────────
  /** The floor as the window or phone last reported it, and when. */
  private reportedFloor: { floor: ReportedFloor; at: number } | undefined;
  /** The window says the person is muted or typing: no nudge while that holds (ADR-102). */
  private holdNudge = false;
  // ── the one nudge after a quiet stretch (ADR-102) ───────────────────────────────────────
  /** How long the floor stays open and quiet after a question before the nudge; 0 is off. */
  private nudgeMs = NUDGE_MS;
  /** The question Claude's latest line ended on, until the person takes a turn. */
  private hostAsked: string | undefined;
  /** Nudged since the person's last turn: never twice in one quiet stretch. */
  private nudged = false;
  private nudgeTimer: NodeJS.Timeout | undefined;
  private nudgeListeners: ((n: {
    quietMs: number;
    kind: 'choice' | 'confirm';
    said: string;
  }) => void)[] = [];
  /** The last moment anyone said or did anything: a sentence ended, a turn, a move. */
  private lastActivity = now();
  /** The person's last Next, Back or jump. */
  private lastMove = 0;
  /** Each job as last shown, for a screen that reconnects (`meeting:jobs`). */
  private jobViews = new Map<string, JobView>();
  private jobAction: ((id: string, action: 'tell' | 'cancel') => void) | undefined;
  /** A phone meeting's answer being said on the phone, until the phone says it played it. */
  private phoneHeard: { job: string; line: string; resolve: (heard: boolean) => void } | undefined;
  private putBackHandler:
    | ((change: PutBackChange, via: 'click' | 'host') => Promise<PutBackResult>)
    | undefined;

  constructor(
    private send: (e: UiEvent) => void,
    private preview: LivePreview,
    private tts: TextToSpeech | undefined,
    /** Screenshots for a before/after or the overview of changes, as data URLs. */
    private images?: (item: StageItem) => Promise<Record<string, string>>,
    /** Off: Claude's replies are shown, not spoken, and the person reads along. */
    private speakingOn = true,
    /** Where Claude presents (#38): with `orb`, the app says prepared beats itself. */
    private presenter: PresenterStyle = 'classic',
    /**
     * The meeting runs on the phone, which says Claude's replies in its own speaker (ADR-070):
     * the Mac's voice is off, but the person is listening, not reading, so the host is never told
     * to write for reading (the owner's phone meeting, 2026-11-01, got a bold numbered list).
     */
    private voicedOnPhone = false,
  ) {}

  /**
   * A link followed inside the work: the position follows the page, and nothing else happens
   * (no cut-off, no turn); the host sees it with the person's next turn (Codex 22).
   */
  showingPage(page: string): void {
    if (!this.left) this.position.move({ kind: 'page', page }, 'person');
  }

  /** Follows the meeting's one position instead of its own. */
  follow(position: MeetingPosition): void {
    this.position = this.guarded(position);
  }

  private guarded(p: MeetingPosition): MeetingPosition {
    // Held too while the person is away from the phone app (ADR-083).
    p.setGuard(() => !this.replyCut && this.awaySince === undefined);
    return p;
  }

  /**
   * The orb presents beats now: it's on, and the reply in flight wasn't stopped or overtaken by
   * a move (Codex review: a `show_segment` finishing after Stop mustn't speak a stale section).
   */
  get presentsBeats(): boolean {
    return this.presenter === 'orb' && !this.left && !this.replyCut && !this.responseStopped;
  }

  /** The presenter style, mid-meeting (the person put Claude back in its tile, or out). */
  setPresenter(style: PresenterStyle): void {
    this.presenter = style;
  }

  /** Voice on or off, mid-meeting. Turning it off stops what's being said. */
  setSpeaking(on: boolean): void {
    this.speakingOn = on;
    if (!on) {
      // The rest of this reply is still shown, just not said: it's read now, not cut off.
      this.cutSpeech();
      this.responseStopped = true;
      this.voicing = [];
      this.aheadLine = undefined;
    }
    this.send({ type: 'speaking', on });
  }

  /** The person's turns so far in a phone meeting: the bridge's lines are made after the first. */
  private phoneTurns = 0;

  /** Taken over on the Mac: the phone no longer says Claude's replies. */
  setVoicedOnPhone(on: boolean): void {
    this.voicedOnPhone = on;
  }

  /**
   * Turns the bridge on or off (ADR-078). On, every turn the person hands Claude gets a short
   * acknowledgement if Claude hasn't started its reply within moments, and one more line if it's
   * slow. The phrases' sound is made ahead, so they play at once.
   */
  setBridge(on: boolean): void {
    this.bridge?.cancel();
    this.bridge =
      on && this.tts
        ? new Bridge((text) => this.sayBridge(text), {
            prepare: (text) => {
              // A phone meeting's lines are made by the phone's voice route (hub.ts), and only
              // once the person has spoken: at the start they'd queue in the one Kokoro worker
              // ahead of Claude's opening. The Mac's own voice off, nothing is made here.
              if (this.voicedOnPhone) {
                if (this.phoneTurns > 0) this.send({ type: 'bridge', text, ahead: true });
              } else if (this.speakingOn) this.tts?.prepare?.(text, { continues: false });
            },
          })
        : undefined;
  }

  /**
   * A bridge line, unless Claude has started, been stopped, or the voice is off. A line whose
   * sound isn't ready in time (a busy Mac) is dropped rather than said late, and so is one
   * still waiting when Claude starts: a late "One moment." would land on Claude's answer.
   */
  private sayBridge(text: string): void {
    // On the phone (ADR-088): the phone says it in Claude's voice, unless Claude's reply has
    // reached it first; it drops a line it can't sound in time, as here.
    if (this.voicedOnPhone && !this.speakingOn) {
      if (!this.left && !this.replyCut) this.send({ type: 'bridge', text });
      return;
    }
    if (!this.speakingOn || this.left || this.replyCut || this.queued > this.bridgeQueued) return;
    const line: BridgeLine = { dropped: false, sounding: false };
    this.bridgeLine = line;
    setTimeout(() => this.dropBridge(line), BRIDGE_LATE_MS);
    this.bridgeQueued++;
    void this.enqueueSentences([
      { sentence: text, bridge: line, onEnd: () => this.bridgeQueued-- },
    ]);
  }

  /** Drops a bridge line that hasn't started sounding. */
  private dropBridge(line = this.bridgeLine): void {
    if (!line || line.sounding || line.dropped) return;
    line.dropped = true;
    line.abort?.abort();
  }

  /** Claude said or showed the first thing of its reply: the bridge has nothing more to say. */
  private claudeStarts(): void {
    this.bridge?.hostStarted();
    this.dropBridge();
  }

  /** The meeting plan, for next, back and jumps. */
  /** A first meeting: its plan puts the loop charter on stage (ADR-105). */
  private get kickoff(): boolean {
    return this.plan.some((s) => s.stage.kind === 'charter');
  }

  setPlan(segments: PlanSegment[]): void {
    this.plan = segments;
  }

  /** Speaks one line on request (the play button), even with the voice off. */
  async playLine(text: string): Promise<void> {
    if (!this.tts || this.left) return;
    // Replaces whatever is being said, then goes through the same queue as the host's speech,
    // so Stop and later lines see it (Codex review, PR 27).
    this.cutSpeech();
    await this.enqueue(plainSpeech(text).slice(0, 1200));
  }

  // ── input from the window ──────────────────────────────────────────────────────────────

  /**
   * A typed or spoken turn. If a choice or confirmation is open, it answers that instead.
   * `requestId`: a typed message's id. Each is taken once; a retry of one that had in fact
   * arrived is echoed again (so the window can mark it sent) but not taken twice (Codex 06).
   */
  userTurn(text: string, target?: string, requestId?: string): void {
    const clean = text.trim();
    if (this.left) throw new Error('The meeting has ended.');
    if (!clean) return;
    const shown = parseAnchor(target);
    const echo: UiEvent = {
      type: 'you',
      text: clean,
      ...(requestId && { id: requestId }),
      ...(shown?.pinned && shown.selector && { target: shown.text || shown.selector }),
      ...(!shown &&
        target &&
        !target.trimStart().startsWith('{') && { target: target.slice(0, 200) }),
    };
    this.send(echo);
    if (requestId) {
      if (this.taken.includes(requestId)) return;
      this.taken = [...this.taken.slice(-49), requestId];
    }
    // A folder card is answered with its button: "sure" or "one sec" while they look for the
    // folder leaves it up. Anything else ("cancel", "what about pricing?") answers it as words
    // do, so the meeting never waits on a card nobody is going to click.
    if (this.pending?.ask.kind === 'folder' && clean.trim() && FOLDER_WAIT.test(clean.trim())) {
      this.personActed();
      return;
    }
    if (this.pending) {
      const p = this.pending;
      this.pending = undefined;
      // An answer continues the host's reply, so it's shown even after a Stop.
      this.replyCut = false;
      this.personActed();
      p.resolve({ said: clean });
      this.bridge?.turn(clean);
      return;
    }
    const anchor = parseAnchor(target);
    const plain = target && !target.trimStart().startsWith('{') ? target.slice(0, 200) : undefined;
    this.queue({
      text: clean,
      lineId: `L${++this.n}`,
      ...(anchor?.pinned && anchor.selector && { target: anchor.selector }),
      ...(plain && { target: plain }),
      ...(anchor && { anchor }),
    });
  }

  /**
   * A screenshot the person sent from their phone (ADR-081): on stage as "Your screen" at once
   * (the person's move), echoed as their line, and handed to the host with the picture. An open
   * choice stays open: a screenshot isn't an answer.
   */
  screen(s: {
    id: string;
    path: string;
    width?: number;
    height?: number;
    note?: string;
    from: ScreenPart['from'];
    why?: ScreenWhy;
    hold?: boolean;
    ask?: string;
  }): void {
    if (this.left) throw new Error('The meeting has ended.');
    const item: StageItem = { kind: 'screen', id: s.id, caption: 'Your screen' };
    const moved = this.position.move({ kind: 'show', item }, 'person');
    if (moved) void this.present(item, undefined, moved.gen);
    if (s.from === 'live') {
      this.liveFrame(s, now());
      return;
    }
    const text = s.note?.trim() || "Here's my screen.";
    this.send({ type: 'you', text, screen: s.id });
    this.queue({
      text,
      lineId: `L${++this.n}`,
      screen: {
        id: s.id,
        path: s.path,
        ...(s.width && { width: s.width }),
        ...(s.height && { height: s.height }),
      },
    });
  }

  /**
   * A frame from a live share of the phone's screen. It's on stage already; it isn't something
   * the person said, so there's no `you` line. A frame the host asked for answers its
   * `look_at_screen`; one that goes with the person's next line waits for it (at most three, for
   * two minutes); one sent alone (the screen changed while they were quiet) is a quiet turn of
   * its own, and a newer one replaces it while it waits for the host.
   */
  private liveFrame(
    s: {
      id: string;
      path: string;
      width?: number;
      height?: number;
      why?: ScreenWhy;
      hold?: boolean;
      ask?: string;
    },
    at: number,
  ): void {
    const frame: LiveFrame = {
      id: s.id,
      path: s.path,
      ...(s.width && { width: s.width }),
      ...(s.height && { height: s.height }),
      ...(s.why && { why: s.why }),
    };
    if (s.why === 'asked' && s.ask && this.asked?.id === s.ask) {
      this.asked.resolve({ ok: true, screen: frame });
      return;
    }
    if (s.hold || s.why === 'asked') {
      this.held = [...this.freshHeld(at), { frame, at }].slice(-HELD_FRAMES);
      return;
    }
    const waiting =
      this.quietTurn && this.turns.includes(this.quietTurn) ? this.quietTurn : undefined;
    if (waiting) {
      waiting.screens = [...(waiting.screens ?? []).filter((f) => f.why !== 'changed'), frame];
      return;
    }
    const turn: UserTurn = { text: QUIET_SCREEN_TEXT, lineId: `L${++this.n}`, screens: [frame] };
    this.quietTurn = turn;
    this.queue(turn, { quiet: true });
  }

  /** Held frames not yet too old. */
  private freshHeld(at: number): { frame: LiveFrame; at: number }[] {
    return this.held.filter((h) => at - h.at <= HELD_FRAME_MS);
  }

  /**
   * The phone started (true) or stopped (false) sharing its screen live. The host hears it with
   * the next turn; stopping answers a waiting `look_at_screen`.
   */
  sharing(on: boolean): { ok: true } {
    if (this.left || on === this.sharingOn) return { ok: true };
    this.sharingOn = on;
    if (!on) {
      this.asked?.resolve({ ok: false, why: 'not-sharing' });
    }
    this.send({ type: 'note', text: on ? 'Sharing your screen' : 'Stopped sharing your screen' });
    return { ok: true };
  }

  /** The phone is sharing its screen live. */
  get isSharing(): boolean {
    return this.sharingOn;
  }

  /**
   * The host's `look_at_screen`: asks the phone for its latest live frame (`screen-wanted`) and
   * waits up to `timeoutMs` for it. Not sharing: says so at once.
   */
  lookAtScreen(timeoutMs = LOOK_TIMEOUT_MS): Promise<ScreenLook> {
    if (this.left || !this.sharingOn) return Promise.resolve({ ok: false, why: 'not-sharing' });
    // One request at a time: an older one still waiting gives up.
    this.asked?.resolve({ ok: false, why: 'timeout' });
    const id = `look_${randomBytes(6).toString('hex')}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.asked?.resolve({ ok: false, why: 'timeout' }), timeoutMs);
      timer.unref?.();
      this.asked = {
        id,
        resolve: (r) => {
          clearTimeout(timer);
          if (this.asked?.id === id) this.asked = undefined;
          resolve(r);
        },
      };
      this.send({ type: 'screen-wanted', id });
    });
  }

  /**
   * Next, back, a jump from the agenda, or a slide move (#36). Claude stops at once, the
   * section goes on stage now (not when the host gets round to it), and the host hears what
   * happened with the person's next turn. Several moves while the host is busy become one.
   */
  go(req: GoRequest): void {
    if (this.left) return;
    const to = req.to ? this.plan.find((s) => s.id === req.to) : undefined;
    if (req.how === 'slide' ? !req.slide : !to) return;
    this.lastMove = now();
    this.lastActivity = now();
    this.bridge?.cancel();
    const cutOff = this.inFlight();
    const heard = cutOff && this.lastSaid ? this.lastSaid : undefined;
    this.cutSpeech();
    this.cutLines();
    this.responseStopped = true;
    this.replyCut = 'go';
    const from = this.plan.find((s) => s.id === this.position.get().segment);
    let skippedAsk: string | undefined;
    const p = this.pending;
    if (p && p.ask.kind !== 'rate') {
      this.pending = undefined;
      skippedAsk =
        p.ask.kind === 'choice'
          ? p.ask.question
          : p.ask.kind === 'folder'
            ? p.ask.what
            : p.ask.summary;
      this.send({ type: 'answered', id: p.ask.id, text: '' });
      p.resolve({ skipped: true });
    }
    // Moves made while the host is still busy collapse into the latest turn (below), so the
    // beats this move starts belong after that turn's line in the transcript.
    const last = this.turns.at(-1);
    const lineId = last?.go ? last.lineId : `L${++this.n}`;
    let said: string | undefined;
    let slideTo: PlanSegment | undefined;
    if (to) {
      const at = this.position.move({ kind: 'show', item: to.stage, segment: to.id }, 'person');
      if (at) void this.present(to.stage, to.id, at.gen).catch(() => undefined);
      this.send({ type: 'note', text: `You went to ${to.title}` });
      // The orb presents a prepared section at once, word for word, as it goes up (#38). The
      // host hears they're being said; the transcript gets what was heard once they're over.
      if (this.presenter === 'orb' && to.beats?.length) {
        said = to.beats.map((b) => b.say).join(' ');
        void this.speakBeats(to.id, to.beats, lineId);
      }
    } else if (req.slide) {
      // A deck stepped to a slide the plan has a segment for: with the orb presenting, that
      // section is up now and the orb presents it (#38).
      const seg = this.presenter === 'orb' ? this.segmentForSlide(req.slide.n) : undefined;
      const own = seg?.beats?.length ? seg : undefined;
      // A slide move is a stage move like any other: the position changes and the window hears
      // it as a `stage` event, so every owner agrees which slide (and section) is up.
      const at = this.position.move(
        { kind: 'slide', ...req.slide, ...(own && { segment: own.id }) },
        'person',
      );
      if (at?.item) {
        this.send({
          type: 'stage',
          item: at.item,
          ...(at.segment && { segment: at.segment }),
          ...(at.page && { url: this.preview.url(at.page) }),
          gen: at.gen,
          slide: req.slide,
        });
      }
      if (own?.beats) {
        slideTo = own;
        // The window follows which section is up, so its Next goes past this one (it applies a
        // slide's stage event without reading its segment).
        this.send({ type: 'segment', segment: own.id });
        said = own.beats.map((b) => b.say).join(' ');
        void this.speakBeats(own.id, own.beats, lineId);
      }
    }
    const open = (req.open ?? [])
      .map((id) => this.plan.find((s) => s.id === id))
      .filter((s): s is PlanSegment => Boolean(s))
      .map((s) => ({ id: s.id, title: s.title }));
    const go: TurnGo = {
      how: req.how,
      ...(from && { from: { id: from.id, title: from.title } }),
      ...((to ?? slideTo) && {
        to: {
          id: (to ?? slideTo)!.id,
          title: (to ?? slideTo)!.title,
          kind: (to ?? slideTo)!.stage.kind,
        },
      }),
      ...(req.slide && { slide: req.slide }),
      ...(open.length && { open }),
      ...(skippedAsk && { skippedAsk }),
      cutOff,
      ...(heard && { heard }),
      ...(said && { said }),
    };
    // Moves made while the host is still busy collapse into the latest, from where they began.
    if (last?.go) {
      const merged: TurnGo = {
        ...go,
        ...(last.go.from && { from: last.go.from }),
        cutOff: last.go.cutOff || go.cutOff,
        ...((last.go.heard ?? go.heard) && { heard: last.go.heard ?? go.heard }),
        ...((last.go.skippedAsk ?? go.skippedAsk) && {
          skippedAsk: last.go.skippedAsk ?? go.skippedAsk,
        }),
      };
      last.go = merged;
      last.text = goText(merged);
      return;
    }
    this.queue({ text: goText(go), lineId, go });
  }

  // ── put it back (#29) ────────────────────────────────────────────────────────────────────

  get putBackOffer(): PutBackChange | null {
    return this.offer?.change ?? null;
  }

  offerPutBack(change: PutBackChange): void {
    if (this.left) return;
    this.offer = { change, kind: 'live' };
    this.sendOffer(change);
  }

  /** Tells the window what the chip offers, when that changed. */
  private sentOffer: PutBackChange | null = null;
  private sendOffer(change: PutBackChange | null): void {
    if (change === this.sentOffer) return;
    this.sentOffer = change;
    this.send({ type: 'put-back-offer', change });
  }

  onPutBack(handler: (change: PutBackChange, via: 'click' | 'host') => Promise<PutBackResult>) {
    this.putBackHandler = handler;
  }

  /** It was put back (by a click or the host): the chip offers to bring it back, and the page shows. */
  putBackDone(
    change: PutBackChange,
    r: Extract<PutBackResult, { ok: true }>,
    page: string,
    gen?: number,
  ): void {
    this.offer = { change: r.undo, kind: 'undo' };
    // The put-back event carries the new offer (`undo`) itself.
    this.sentOffer = r.undo;
    this.send({
      type: 'put-back',
      label: change.label,
      sha: r.sha,
      undo: r.undo,
      ...(change.bringBack && { bringBack: true }),
    });
    // The page it changed shows, at the position the meeting moved to (position.ts); on its own
    // the channel makes the move itself, as the app's (never refused, whoever asked).
    const item: StageItem = { kind: 'site', page };
    const g = gen ?? this.position.move({ kind: 'show', item }, 'app')?.gen;
    if (g !== undefined) void this.present(item, undefined, g).catch(() => undefined);
  }

  /**
   * The person clicked "Put it back" (or "Bring it back"). Only what's offered can be put back:
   * the window names it, and it must match. Claude stops, the change is undone as a new version,
   * and the host hears it with a turn of its own.
   */
  async putBack(change: Pick<PutBackChange, 'before' | 'after'>): Promise<PutBackResult> {
    const offer = this.offer?.change;
    if (this.left || !this.putBackHandler || !offer)
      return { ok: false, why: 'unknown', message: 'There is nothing to put back right now.' };
    if (offer.before !== change.before || offer.after !== change.after)
      return { ok: false, why: 'unknown', message: 'That change is no longer on stage.' };
    const r = await this.putBackHandler(offer, 'click');
    if (!r.ok) {
      this.send({ type: 'note', text: r.message });
      return r;
    }
    // Like a move: what Claude was saying about the change is over, and a question it had open
    // is skipped (the host is waiting on it, so the turn below couldn't reach it otherwise).
    this.cutSpeech();
    this.cutLines();
    this.responseStopped = true;
    this.replyCut = 'go';
    const p = this.pending;
    if (p && p.ask.kind !== 'rate') {
      this.pending = undefined;
      this.send({ type: 'answered', id: p.ask.id, text: '' });
      p.resolve({ skipped: true });
    }
    const putBack = {
      label: offer.label,
      sha: r.sha,
      ...(offer.bringBack && { bringBack: true }),
      ...(r.note && { note: r.note }),
    };
    this.queue({ text: putBackText(putBack), lineId: `L${++this.n}`, putBack });
    return r;
  }

  /** The plan segment showing slide `n` of the deck that `from` shows, if there is one. */
  /**
   * The plan segment showing slide `n` of the deck on stage now, if there is one. The deck is the
   * page the meeting's position says is showing, not the last segment's: a deck opened from the
   * Work menu or a link keeps the old segment, and its slides aren't that segment's.
   */
  private segmentForSlide(n: number): PlanSegment | undefined {
    const at = this.position.get();
    if (at.item?.kind !== 'site') return undefined;
    const deck = pageKey(at.page ?? at.item.page).split('#')[0];
    return this.plan.find(
      (s) => s.stage.kind === 'site' && pageKey(s.stage.page) === `${deck}#${n}`,
    );
  }

  /** Hands a turn to the host, or queues it while the host is busy. */
  private queue(turn: UserTurn, opts: { quiet?: boolean } = {}): void {
    if (this.turns.length >= 20) return; // someone is flooding input; the host can't keep up anyway
    this.lastActivity = now();
    if (!opts.quiet) this.personActed();
    if (this.pendingCut && !turn.go) turn.cutOff = this.pendingCut;
    this.pendingCut = undefined;
    if (this.pendingAway) turn.away = this.pendingAway;
    this.pendingAway = undefined;
    if (this.hostKnowsSharing !== this.sharingOn) {
      this.hostKnowsSharing = this.sharingOn;
      turn.sharing = this.sharingOn;
    }
    // Live frames held for this line go with it, oldest first.
    const held = this.freshHeld(now()).map((h) => h.frame);
    this.held = [];
    if (held.length) turn.screens = [...held, ...(turn.screens ?? [])];
    const reading = !this.speakingOn && !this.voicedOnPhone;
    if (this.hostKnowsReading !== reading) {
      this.hostKnowsReading = reading;
      turn.reading = reading;
    }
    this.presence('thinking');
    if (this.voicedOnPhone && !opts.quiet) this.phoneTurns++;
    // Not for a move (its own words are being said), a quiet screen update (nothing was said to
    // acknowledge), or while Claude is still talking.
    if (!turn.go && !turn.putBack && !opts.quiet && this.queued === 0)
      this.bridge?.turn(turn.text, { answering: this.kickoff });
    if (this.turnWaiter) {
      const w = this.turnWaiter;
      this.turnWaiter = undefined;
      w(this.deliver(turn));
    } else {
      this.turns.push(turn);
    }
  }

  /** A turn reaching the host starts its next reply, which is shown and said as usual. */
  private deliver(turn: UserTurn): UserTurn {
    this.replyCut = false;
    return turn;
  }

  /** Claude is speaking, or working on a reply. */
  private inFlight(): boolean {
    return this.queued > 0 || this.lastPresence === 'speaking' || this.lastPresence === 'thinking';
  }

  /**
   * "Next" from the phone (ADR-040): the same move as the window's Next, the plan's next
   * section goes up now (`go`). With no plan, or past its last section, Claude is cut off and
   * asked to move on, as if the person had said so; an open choice gets "Next, please." as its
   * reply so the host doesn't wait on it.
   */
  next(): { ok: true } {
    if (this.left) return { ok: true };
    const at = this.plan.findIndex((s) => s.id === this.position.get().segment);
    const to = this.plan[at + 1];
    if (to) {
      this.go({ how: 'next', to: to.id });
      return { ok: true };
    }
    this.stopSpeaking();
    // A choice or confirmation it moves past is closed on every screen (Codex review, #58).
    if (this.pending && this.pending.ask.kind !== 'rate') {
      this.closedAsk = this.pending.ask.id;
      this.send({ type: 'answered', id: this.pending.ask.id, text: 'Skipped' });
    }
    this.userTurn(NEXT_LINE);
    return { ok: true };
  }

  /** The card Next already closed as Skipped, so it isn't closed a second time. */
  private closedAsk: string | undefined;

  answer(a: Answer): void {
    if (this.pending?.ask.id !== a.id) {
      // A change to the rating already given (the After card stays up): it replaces it.
      if (a.kind === 'rate' && this.rated?.id === a.id) this.rated.onChange?.(rating(a));
      // A click on a card whose question has moved on: take the card down, so it isn't stuck.
      else if (a.kind !== 'rate') this.send({ type: 'answered', id: a.id, text: '' });
      return;
    }
    const p = this.pending;
    this.pending = undefined;
    this.replyCut = false;
    this.personActed();
    p.resolve(a);
    if (a.kind !== 'rate') this.bridge?.turn('ok');
  }

  /**
   * The person left the phone app (true) or came back and pressed Resume (false), ADR-083.
   * Leaving stops Claude mid-sentence, as Stop does, and holds the stage where it is: the rest
   * of the reply in flight isn't said, shown or allowed to move the agenda. After `limitMs` away
   * the meeting ends as Leave does, so a phone that never comes back doesn't hold it open.
   */
  away(on: boolean, limitMs = AWAY_LIMIT_MS, now = Date.now()): { away: boolean } {
    if (this.left) return { away: false };
    if (on) {
      if (this.awaySince !== undefined) return { away: true };
      this.awaySince = now;
      const cutOff = this.inFlight();
      this.cutSpeech();
      this.responseStopped = true;
      if (cutOff) {
        this.replyCut = 'stop';
        this.pendingCut = { ...(this.lastSaid && { heard: this.lastSaid }) };
      }
      this.send({ type: 'note', text: 'Paused: they left the app' });
      clearTimeout(this.awayTimer);
      this.awayTimer = setTimeout(() => {
        this.awayTimer = undefined;
        if (this.awaySince === undefined || this.left) return;
        this.send({ type: 'note', text: 'Ended: away for ten minutes' });
        this.leave();
      }, limitMs);
      this.awayTimer.unref?.();
      return { away: true };
    }
    if (this.awaySince === undefined) return { away: false };
    this.pendingAway = { seconds: Math.round((now - this.awaySince) / 1000) };
    this.awaySince = undefined;
    clearTimeout(this.awayTimer);
    this.awayTimer = undefined;
    this.send({ type: 'note', text: 'Back' });
    return { away: false };
  }

  /** The person left the phone app and hasn't come back yet (ADR-083). */
  get isAway(): boolean {
    return this.awaySince !== undefined;
  }

  leave(): void {
    clearTimeout(this.awayTimer);
    this.awayTimer = undefined;
    this.stopNudgeTimer();
    this.left = true;
    // The meeting is over, so the share is too.
    this.sharingOn = false;
    this.held = [];
    this.asked?.resolve({ ok: false, why: 'not-sharing' });
    this.bridge?.cancel();
    this.cutSpeech();
    this.turnWaiter?.(null);
    this.turnWaiter = undefined;
    this.pending?.resolve(null);
    this.pending = undefined;
  }

  /**
   * The person stopped Claude (Stop or Esc): the rest of this reply isn't said (with the voice
   * off, isn't shown either), and the host hears it was cut off with their next turn.
   */
  stopSpeaking(quiet = false): void {
    // Only a bridge line is playing (the person carried on talking over "One moment."): it
    // stops, and Claude's reply, still being written, isn't cut.
    if (this.bridgeQueued > 0 && this.queued === this.bridgeQueued) {
      this.cutSpeech();
      this.bridge?.cancel();
      return;
    }
    this.bridge?.cancel();
    const cutOff = this.inFlight();
    this.cutSpeech();
    const rest = this.cutLines();
    this.responseStopped = true;
    if (!cutOff || this.left) return;
    if (!this.speakingOn && !this.replyCut) this.replyCut = 'stop';
    // Prepared words cut part-way: the host hears which of them the person didn't hear.
    const beats = this.beatRun?.outcome();
    const unheard = beats && !beats.complete && beats.unheard ? beats.unheard : undefined;
    this.pendingCut = {
      ...(this.lastSaid && { heard: this.lastSaid }),
      ...(unheard && { unheard }),
      // Its own reply's words the person didn't hear (prepared words are told as `unheard`).
      ...(rest && !unheard && { rest }),
    };
    if (!quiet) this.send({ type: 'note', text: 'Stopped' });
  }

  /**
   * Tell me was tapped on a background answer: what Claude is saying stops for it, as with Stop
   * (the host hears it was cut off). In a phone meeting the phone does the talking, so the
   * answer follows what it's saying instead.
   */
  makeWay(): boolean {
    if (this.left || this.voicedOnPhone) return false;
    if (this.queued > 0 || this.inFlight()) this.stopSpeaking(true);
    return true;
  }

  /**
   * The phone cut Claude off (a tap on the orb, Next, or talking over it): the phone says Claude's
   * replies in a phone meeting, so only it knows where. The host hears it with the next turn, as
   * with Stop on the Mac, and every screen marks the line (`host-cut`).
   */
  cutOnPhone(cut: { said: string; unsaid: string; text?: string }): void {
    if (this.left) return;
    const said = plainSpeech(cut.said);
    const unsaid = plainSpeech(cut.unsaid);
    // A background answer cut off on the phone: what was heard of it is kept (ADR-095).
    if (this.phoneHeard && cut.text && plainSpeech(cut.text) === this.phoneHeard.line) {
      this.phoneHeard.resolve(false);
      this.phoneHeard = undefined;
    }
    const heard = speechSentences(said).at(-1);
    if (cut.text) this.send({ type: 'host-cut', text: plainSpeech(cut.text), said, unsaid });
    if (this.pendingCut) return;
    this.pendingCut = {
      ...(heard && { heard }),
      ...(unsaid && { rest: unsaid }),
    };
  }

  /**
   * Claude was cut off: each shown line whose speech wasn't over is marked on every screen with
   * what was said of it (`host-cut`), so the chat never shows words as said that weren't. A line
   * not shown yet (its first sentences said while the host was still writing it) is marked when
   * it is. Returns the words the person didn't hear, for the host.
   */
  private cutLines(): string {
    const unheard: string[] = [];
    if (this.speakingOn) {
      for (const l of this.voicing) {
        if (l.final && l.ended >= l.queued) continue;
        if (l.text === undefined) {
          l.cut = true;
          continue;
        }
        const u = this.markCut(l.text, l.started.length);
        if (u) unheard.push(u);
      }
    }
    // A line still being written stays, to be marked when it's shown.
    this.voicing = this.voicing.filter((l) => l.text === undefined && l.cut);
    return unheard.join(' ');
  }

  /** Tells every screen that only the first `said` sentences of a shown line were said. */
  private markCut(text: string, said: number): string {
    const all = speechSentences(text);
    const k = Math.min(said, all.length);
    const unsaid = all.slice(k).join(' ');
    this.send({ type: 'host-cut', text, said: all.slice(0, k).join(' '), unsaid });
    return unsaid;
  }

  private newLine(): VoicedLine {
    const l: VoicedLine = { started: [], queued: 0, ended: 0, final: false };
    this.voicing.push(l);
    return l;
  }

  /** Queues a line's sentences, keeping count of which have started and ended. */
  private voiceLine(line: VoicedLine, sentences: string[], continues: boolean): Promise<void> {
    line.queued += sentences.length;
    return this.enqueueSentences(
      sentences.map((sentence) => ({
        sentence,
        onStart: () => void line.started.push(sentence),
        onEnd: () => {
          line.ended++;
          this.lineDone(line);
        },
      })),
      continues,
    );
  }

  private lineDone(line: VoicedLine): void {
    if (line.final && line.ended >= line.queued)
      this.voicing = this.voicing.filter((l) => l !== line);
  }

  /** Stops what's being said and drops what's queued or made ahead. */
  private cutSpeech(): void {
    this.speechGen++;
    this.speech?.abort();
    this.tts?.discard?.();
    // Speech made ahead was dropped, the bridge's phrases with it: make them again.
    this.bridge?.prepareAhead();
  }

  /** The host started a new response (to a new message from the person or the app). */
  hostResponse(): void {
    this.responseStopped = false;
    if (this.replyCut === 'stop') this.replyCut = false;
    this.aheadInMessage = false;
    // A line from the last response that was never shown has nothing left to mark.
    this.voicing = this.voicing.filter((l) => l.text !== undefined);
    this.aheadLine = undefined;
  }

  presence(p: Presence): void {
    this.lastPresence = p;
    // With the floor open after a question, a short "yes" is an answer, not a blip: the Mac
    // shell takes shorter speech as a turn while `question` is set (ADR-102).
    const question = p === 'listening' && Boolean(this.hostAsked || this.pending);
    this.send({ type: 'presence', presence: p, ...(question && { question }) });
    if (p === 'listening') this.armNudge();
    else this.stopNudgeTimer();
  }

  // ── background jobs (ADR-093, ADR-094) ──────────────────────────────────────────────────

  /** The window or the phone says who has the floor (`meeting:floor`). */
  setFloor(floor: ReportedFloor, hold?: boolean): { ok: true } {
    if (this.left) return { ok: true };
    // Talking, and the moment it stops, count as activity: the quiet starts after them.
    if (floor === 'hearing' || this.reportedFloor?.floor === 'hearing') this.lastActivity = now();
    this.reportedFloor = { floor, at: now() };
    if (hold !== undefined) this.holdNudge = hold;
    return { ok: true };
  }

  // ── the one nudge (ADR-102) ─────────────────────────────────────────────────────────────

  /** How long a quiet floor waits before the nudge (0: never). Tests and the host lab set it. */
  setNudge(ms: number): void {
    this.nudgeMs = Math.max(0, ms);
    if (!this.nudgeMs) this.stopNudgeTimer();
  }

  onNudge(
    listener: (n: { quietMs: number; kind: 'choice' | 'confirm'; said: string }) => void,
  ): void {
    this.nudgeListeners.push(listener);
  }

  /** The floor opened: the nudge's clock starts, if there's a question waiting and none was made. */
  private armNudge(): void {
    this.stopNudgeTimer();
    // Not in a phone meeting: the phone says Claude's words itself and the floor opens here
    // before it has finished, so the clock would start mid-sentence (Codex review).
    if (!this.nudgeMs || this.nudged || this.left || this.voicedOnPhone) return;
    this.nudgeTimer = setTimeout(() => this.maybeNudge(), this.nudgeMs);
  }

  private stopNudgeTimer(): void {
    clearTimeout(this.nudgeTimer);
    this.nudgeTimer = undefined;
  }

  /** The person took a turn (spoke, typed, clicked, moved): the next quiet stretch may nudge. */
  private personActed(): void {
    this.hostAsked = undefined;
    this.nudged = false;
    this.stopNudgeTimer();
  }

  /**
   * Once, after the floor has been open and quiet for `nudgeMs` since a question: the host gets
   * a note to re-ask it gently, or, over a waiting card, the app says how to answer it. Not while
   * the person talks, is muted or typing, is away, or while anything is being said.
   */
  private maybeNudge(): void {
    this.nudgeTimer = undefined;
    if (this.left || this.nudged || !this.nudgeMs || this.lastPresence !== 'listening') return;
    // A folder card isn't nudged: picking a folder takes as long as it takes.
    const card =
      this.pending && this.pending.ask.kind !== 'rate' && this.pending.ask.kind !== 'folder'
        ? this.pending.ask
        : undefined;
    const asked = this.turnWaiter ? this.hostAsked : undefined;
    if (!card && !asked) return;
    const t = now();
    // The window reports the floor only when it changes, so a long answer's "hearing" goes stale
    // while they're still talking: here it holds until the next report (Codex review).
    const hearing = this.reportedFloor?.floor === 'hearing';
    if (
      this.holdNudge ||
      hearing ||
      this.awaySince !== undefined ||
      this.queued > 0 ||
      this.turns.length > 0
    ) {
      this.nudgeTimer = setTimeout(() => this.maybeNudge(), NUDGE_RECHECK_MS);
      return;
    }
    const quietMs = t - this.lastActivity;
    if (quietMs < this.nudgeMs) {
      this.nudgeTimer = setTimeout(() => this.maybeNudge(), this.nudgeMs - quietMs);
      return;
    }
    this.nudged = true;
    if (card) {
      const said = cardNudgeLine(
        card.kind === 'choice' ? { kind: 'choice', options: card.options } : { kind: 'confirm' },
      );
      this.lastActivity = t;
      this.send({ type: 'host', text: said });
      if (this.speakingOn) void this.enqueue(said);
      else this.lastSaid = said;
      for (const l of this.nudgeListeners)
        l({ quietMs, kind: card.kind === 'choice' ? 'choice' : 'confirm', said });
      return;
    }
    const w = this.turnWaiter!;
    this.turnWaiter = undefined;
    this.presence('thinking');
    w(this.deliver({ text: '', lineId: '', nudge: { quietMs, asked: asked! } }));
  }

  /** What's on the floor, for deciding whether an answer may be said now. */
  floor(): {
    speaking: boolean;
    personTalking: boolean;
    card: boolean;
    quietMs: number;
    movedMs: number;
    away: boolean;
  } {
    const t = now();
    const r = this.reportedFloor;
    const hearing = r?.floor === 'hearing' && t - r.at < FLOOR_STALE_MS;
    return {
      speaking: this.queued > 0 || Boolean(this.phoneHeard),
      // Talking now, or a turn of theirs that hasn't reached the host yet.
      personTalking: hearing || this.turns.length > 0,
      card: Boolean(this.pending && this.pending.ask.kind !== 'rate'),
      quietMs: t - this.lastActivity,
      movedMs: this.lastMove ? t - this.lastMove : Number.POSITIVE_INFINITY,
      away: this.awaySince !== undefined,
    };
  }

  /** The chip, on every screen (`job` events; the phone acknowledges each `rev`). */
  job(view: JobView): void {
    this.jobViews.set(view.id, view);
    this.send({ type: 'job', job: view });
  }

  /** Every job of this meeting as last shown, for a screen that reconnects. */
  jobs(): { jobs: JobView[] } {
    return { jobs: [...this.jobViews.values()] };
  }

  onJobAction(fn: (id: string, action: 'tell' | 'cancel') => void): void {
    this.jobAction = fn;
  }

  /**
   * The chip's buttons and the phone's acknowledgements (`meeting:job`): Tell me, Cancel, the
   * phone showed a revision (`seen`), the phone played an answer (`heard`).
   */
  jobCall(a: { id: string; action: 'tell' | 'cancel' | 'seen' | 'heard'; rev?: number }): {
    ok: true;
    job?: JobView;
  } {
    const view = this.jobViews.get(a.id);
    if (this.left) return { ok: true, ...(view && { job: view }) };
    if (a.action === 'tell' || a.action === 'cancel') this.jobAction?.(a.id, a.action);
    if (a.action === 'heard' && this.phoneHeard?.job === a.id) {
      const h = this.phoneHeard;
      this.phoneHeard = undefined;
      this.lastActivity = now();
      h.resolve(true);
    }
    return { ok: true, ...(view && { job: view }) };
  }

  /**
   * Says a background answer's lines (ADR-094). `guard` is asked again right before the first
   * sentence starts to sound: if the person started talking meanwhile, nothing is said (`held`).
   * A stop or an interruption part-way is reported with what was heard, so the answer isn't
   * lost. On a phone meeting, the phone says it, and its `heard` (or a cut) settles it.
   */
  async sayAnswer(
    lines: string[],
    guard: () => boolean,
    job: string,
  ): Promise<{ heard: string; complete: boolean; held?: boolean }> {
    const text = lines.join(' ').trim();
    if (this.left || !text) return { heard: '', complete: false, held: true };
    if (!guard()) return { heard: '', complete: false, held: true };
    const plain = plainSpeech(text);
    this.claudeStarts();
    if (this.voicedOnPhone) {
      // The phone says Claude's lines in a phone meeting: wait for it to say it played this one.
      this.send({ type: 'host', text: plain });
      const heard = await new Promise<boolean>((resolve) => {
        this.phoneHeard = { job, line: plain, resolve };
        setTimeout(() => {
          if (this.phoneHeard?.job === job) {
            this.phoneHeard = undefined;
            resolve(false);
          }
        }, phoneHeardMs(plain)).unref?.();
      });
      return heard ? { heard: plain, complete: true } : { heard: '', complete: false };
    }
    if (!this.speakingOn || !this.tts) {
      // Read, not heard: shown in the chat, which is where they're looking.
      this.send({ type: 'host', text: plain });
      this.lastActivity = now();
      return { heard: plain, complete: true };
    }
    const sentences = speechSentences(plain);
    // Heard only when its playback finished (as with the orb's beats, ADR-043): the sentence
    // playing when they cut in is said again on "go on", not skipped (ADR-100).
    const finished: string[] = [];
    let ended = 0;
    let finishedAll = true;
    let held = false;
    const line = this.newLine();
    line.text = plain;
    line.final = true;
    this.send({ type: 'host', text: plain });
    line.queued += sentences.length;
    await this.enqueueSentences(
      sentences.map((sentence, i) => ({
        sentence,
        // Checked again as its sound is about to start (Codex review, point 3).
        ...(i === 0 && {
          guard: () => {
            const ok = guard() && this.turns.length === 0;
            if (!ok) held = true;
            return ok;
          },
        }),
        onStart: () => {
          line.started.push(sentence);
        },
        onEnd: (done: boolean) => {
          line.ended++;
          if (done) {
            ended++;
            finished.push(sentence);
          } else finishedAll = false;
          this.lineDone(line);
        },
      })),
    );
    this.lastActivity = now();
    if (held) {
      // Never said: the chat line is taken back.
      this.voicing = this.voicing.filter((l) => l !== line);
      this.send({ type: 'host-cut', text: plain, said: '', unsaid: plain });
      return { heard: '', complete: false, held: true };
    }
    return {
      heard: finished.join(' '),
      complete: finishedAll && ended === sentences.length,
    };
  }

  // ── Channel ────────────────────────────────────────────────────────────────────────────

  async nextTurn(): Promise<UserTurn | null> {
    // Let the host finish speaking before the floor goes back to the person.
    await this.speaking;
    if (this.left) return null;
    this.presence('listening');
    // The bridge's next lines are made while the person talks (the voice may not have loaded
    // when the meeting began, and a stop drops speech made ahead).
    this.bridge?.prepareAhead();
    const queued = this.turns.shift();
    if (queued) return this.deliver(queued);
    return new Promise((resolve) => {
      this.turnWaiter = resolve;
    });
  }

  /**
   * A sentence of a reply the host is still writing: it starts being made and said now. The
   * whole reply follows through `say`, which shows it and says only what's left.
   */
  prepareSpeech(text: string): void {
    if (this.speakingOn && this.tts && !this.left) prepareLine(this.tts, text);
  }

  sayAhead(sentence: string): void {
    this.claudeStarts();
    const continues = this.aheadInMessage;
    this.aheadInMessage = true;
    if (!this.speakingOn || this.responseStopped || this.replyCut) return;
    const plain = plainSpeech(sentence);
    if (!plain) return;
    this.aheadLine ??= this.newLine();
    void this.voiceLine(this.aheadLine, speechSentences(plain), continues);
  }

  /**
   * `rest`: what's left to say when part of the message was already said through `sayAhead`.
   * What's shown and said is plain sentences (plain-speech.ts): no markdown in the captions, the
   * chat or the voice.
   */
  async say(text: string, opts?: { rest?: string }): Promise<void> {
    this.claudeStarts();
    const line = this.aheadLine;
    this.aheadLine = undefined;
    const plain = plainSpeech(text);
    if (this.replyCut || !plain) {
      if (line) this.voicing = this.voicing.filter((l) => l !== line);
      return;
    }
    this.send({ type: 'host', text: plain });
    this.hostAsked = lastQuestion(speechSentences(plain));
    if (!this.speakingOn) this.lastSaid = plain;
    const continues = this.aheadInMessage;
    this.aheadInMessage = false;
    if (!this.speakingOn) return;
    if (this.responseStopped) {
      // Shown, but the person stopped this response: it's marked as not said (or said only as
      // far as they let it go), never shown as if Claude had said it.
      if (line) this.voicing = this.voicing.filter((l) => l !== line);
      this.markCut(plain, line?.started.length ?? 0);
      return;
    }
    const l = line ?? this.newLine();
    l.text = plain;
    l.final = true;
    const rest = opts?.rest === undefined ? plain : plainSpeech(opts.rest);
    const done = this.voiceLine(l, speechSentences(rest), continues);
    this.lineDone(l);
    await done;
  }

  /**
   * Speaks after whatever is queued, a sentence at a time: each sentence starts being made as
   * soon as it's queued, and the window's caption shows it when its sound starts. Dropped if
   * stopped or left before its turn.
   */
  private enqueue(text: string, continues = false): Promise<void> {
    return this.enqueueSentences(
      speechSentences(text).map((sentence) => ({ sentence })),
      continues,
    );
  }

  /**
   * Says a prepared segment's beats, word for word (#38). Each sentence carries its beat, so the
   * orb moves when the sound starts, never by matching text. It goes through the same queue as
   * the host's speech: Stop, an interruption, Next and Back drop what's left. With the voice off,
   * the words are shown and the first beat that points at something lands at once.
   */
  sayBeats(segment: string, beats: Beat[]): Promise<BeatsHeard> {
    this.claudeStarts();
    // The host's reply was stopped or overtaken: what it was about to present isn't said.
    if (!this.presentsBeats) {
      const none = new BeatLedger(segment, beatSentences(beats, speechSentences)).settle();
      return this.speaking.then(() => none);
    }
    return this.speakBeats(segment, beats);
  }

  /** Called with how each run of beats went, once it's over (heard, cut, or never said). */
  onBeatsHeard(listener: (o: BeatsHeard) => void): void {
    this.beatListeners.push(listener);
  }

  /**
   * `sayBeats` for the person's own moves (Next, Back, a slide), which cut the reply first.
   * `afterLine`: the person's turn the words follow, for the transcript.
   */
  private speakBeats(segment: string, beats: Beat[], afterLine?: string): Promise<BeatsHeard> {
    const sentences = beatSentences(beats, speechSentences);
    const ledger = new BeatLedger(segment, sentences, afterLine);
    const report = (o: BeatsHeard): BeatsHeard => {
      if (this.beatRun === ledger) this.beatRun = undefined;
      for (const l of this.beatListeners) l(o);
      return o;
    };
    if (this.left || !beats.length) return this.speaking.then(() => report(ledger.settle()));
    const words = plainSpeech(beats.map((b) => b.say).join(' '));
    this.send({ type: 'host', text: words });
    this.hostAsked = lastQuestion(speechSentences(words));
    const byId = new Map(beats.map((b) => [b.id, b]));
    const tag = (id: string, first: boolean): SpokenBeat => {
      const b = byId.get(id) ?? beats[0]!;
      return {
        segment,
        id: b.id,
        ...(b.at && { at: b.at }),
        ...(b.move && { move: b.move }),
        first,
      };
    };
    if (!this.speakingOn) {
      // Shown, not spoken: the person reads it, so all of it counts as read.
      this.lastSaid = words;
      const b = beats.find((x) => x.at) ?? beats[0]!;
      this.send({ type: 'spoken', text: words, beat: tag(b.id, true) });
      sentences.forEach((_, i) => {
        ledger.start(i);
        ledger.end(i, true);
      });
      return Promise.resolve(report({ ...ledger.settle(), read: true }));
    }
    this.beatRun = ledger;
    // Tracked like a reply, so a cut marks how much of the words were said.
    const line = this.newLine();
    line.text = words;
    line.final = true;
    line.queued = sentences.length;
    const done = this.enqueueSentences(
      sentences.map((s, i) => ({
        sentence: plainSpeech(s.text),
        beat: tag(s.beat, i === 0 || sentences[i - 1]?.beat !== s.beat),
        onStart: (ms?: number) => {
          line.started.push(s.text);
          ledger.start(i, ms);
        },
        onEnd: (finished: boolean) => {
          line.ended++;
          this.lineDone(line);
          ledger.end(i, finished);
        },
      })),
    );
    return done.then(() => report(ledger.settle()));
  }

  private enqueueSentences(
    items: {
      sentence: string;
      beat?: SpokenBeat;
      /** Its sound started (and is shown); `ms`, how long it plays, when the voice knows. */
      onStart?: (ms?: number) => void;
      /** Its turn is over: `finished` when it played to the end; false if cut or dropped. */
      onEnd?: (finished: boolean) => void;
      /** A bridge line (ADR-078): not Claude's words, so not what the person last heard of it. */
      bridge?: BridgeLine;
      /**
       * Asked right before it starts: false drops it and everything after it in this call (a
       * background answer when the person has started talking, ADR-094).
       */
      guard?: () => boolean;
    }[],
    continues = false,
  ): Promise<void> {
    if (!this.tts || this.left) {
      for (const item of items) item.onEnd?.(false);
      return this.speaking;
    }
    const tts = this.tts;
    const gen = this.speechGen;
    let refused = false;
    items.forEach(({ sentence, beat, onStart, onEnd, bridge, guard }, i) => {
      const opts = { continues: continues || i > 0 };
      tts.prepare?.(sentence, opts);
      this.queued++;
      const prev = this.speaking;
      this.speaking = (async () => {
        await prev;
        let finished = false;
        try {
          // Interrupted or left while this was queued: drop it.
          if (this.left || gen !== this.speechGen || bridge?.dropped || refused) return;
          if (guard && !guard()) {
            refused = true;
            return;
          }
          const speech = new AbortController();
          this.speech = speech;
          if (bridge) bridge.abort = speech;
          this.presence('speaking');
          await tts.speak(sentence, speech.signal, {
            ...opts,
            onStart: (info) => {
              // A late start from speech that was stopped meanwhile is not shown.
              if (gen !== this.speechGen) return;
              if (bridge) bridge.sounding = true;
              else this.lastSaid = sentence;
              onStart?.(info?.ms);
              this.send({
                type: 'spoken',
                text: sentence,
                ...(beat && { beat }),
                ...(info?.ms && { ms: Math.round(info.ms) }),
              });
            },
          });
          // Heard to the end only if nothing stopped it while it played.
          finished = !speech.signal.aborted && gen === this.speechGen && !this.left;
        } finally {
          onEnd?.(finished);
          this.queued--;
          this.lastActivity = now();
          // The floor only opens when the meeting is actually waiting for the person.
          if (this.queued === 0 && !this.left)
            this.presence(this.turnWaiter || this.pending ? 'listening' : 'thinking');
        }
      })();
    });
    return this.speaking;
  }

  /**
   * Presents a move the caller made on the meeting position (`gen`). Without a gen (a caller
   * that doesn't use the position), this makes the host's move itself.
   */
  async show(item: StageItem, segment?: string, gen?: number): Promise<void> {
    // A reply the person cut off doesn't get to move the stage after they did; nor does one
    // while they're away from the app (ADR-083).
    if (this.replyCut || this.awaySince !== undefined) return;
    const g =
      gen ?? this.position.move({ kind: 'show', item, ...(segment && { segment }) }, 'host')?.gen;
    if (g === undefined) return;
    await this.present(item, segment, g);
  }

  /** Puts a move on screen, unless a newer one replaced it while it was being made. */
  private async present(item: StageItem, segment: string | undefined, gen: number): Promise<void> {
    const seg = { ...(segment && { segment }), gen };
    const stale = () => !this.position.current(gen);
    if (stale()) return;
    // What the chip offers follows the stage (a decision card sits over it and changes nothing).
    if (item.kind === 'before_after')
      this.offer = {
        kind: 'stage',
        change: {
          before: item.before,
          after: item.after ?? 'HEAD',
          page: item.page ?? 'index.html',
          label: item.caption ?? this.plan.find((s) => s.id === segment)?.title ?? 'this change',
        },
      };
    else if (item.kind === 'site' && item.change && /^[0-9a-f]{7,40}$/.test(item.change))
      // A change shown on its live page (ADR-044) can be put back like a before/after.
      this.offer = {
        kind: 'stage',
        change: {
          before: `${item.change}^`,
          after: item.change,
          page: item.page ?? 'index.html',
          label: item.caption ?? this.plan.find((s) => s.id === segment)?.title ?? 'this change',
        },
      };
    else if (item.kind !== 'decision' && !(item.kind === 'site' && this.offer?.kind !== 'stage'))
      this.offer = null;
    const offer = this.offer?.change ?? null;
    if (item.kind === 'site') {
      await this.preview.start();
      if (stale()) return;
      this.send({ type: 'stage', item, ...seg, url: this.preview.url(item.page) });
      this.sendOffer(offer);
    } else if (item.kind === 'before_after' || item.kind === 'changes' || item.kind === 'screen') {
      // A screenshot that can't be made (a bad sha from the model, a broken page) leaves the
      // caption on stage rather than failing the host's turn.
      const images = await (this.images?.(item) ?? Promise.resolve({})).catch((err) => {
        console.warn(`[stage] screenshots failed: ${(err as Error).message}`);
        return {};
      });
      if (stale()) return;
      this.send({ type: 'stage', item, ...seg, images });
      this.sendOffer(offer);
    } else {
      this.send({ type: 'stage', item, ...seg });
      if (item.kind !== 'decision') this.sendOffer(offer);
    }
  }

  private ask(ask: Ask): Promise<Answer | { said: string } | { skipped: true } | null> {
    // The person moved on before this reply got to its question: it's skipped, not shown, so the
    // move isn't stuck behind a card nobody asked for (Codex review).
    if (this.replyCut === 'go' && ask.kind !== 'rate') return Promise.resolve({ skipped: true });
    this.claudeStarts();
    this.send({ type: 'ask', ask });
    // The floor opens for the answer once Claude has finished saying what's queued (the speech
    // queue opens it when it drains, since this is pending): not while its voice still plays,
    // or the room shows it listening as it talks (ADR-071).
    if (this.queued === 0) this.presence('listening');
    return new Promise((resolve) => {
      this.pending = { ask, resolve };
    });
  }

  async choose(
    question: string,
    options: DecisionOptionT[],
  ): Promise<Captured<{ optionId: string }>> {
    const id = `ask_${Date.now()}`;
    const r = await this.ask({ id, kind: 'choice', question, options });
    if (!r) return { ok: false, error: 'the person left' };
    if ('skipped' in r) return { ok: false, error: SKIPPED };
    if ('said' in r) {
      const pick = matchOption(r.said, options);
      // Said something else: the card comes down, like one that was moved past. Left up it could
      // never be answered (its ask is gone), and a click on it locked every button on "Sending…".
      if (!pick && this.closedAsk !== id) this.send({ type: 'answered', id, text: '' });
      if (!pick)
        return {
          ok: false,
          error: `no option picked; the person said instead: "${r.said}"`,
          said: r.said,
        };
      this.send({ type: 'answered', id, text: decidedText(pick) });
      return { ok: true, via: 'voice', optionId: pick.id };
    }
    if (r.kind !== 'choice') return { ok: false, error: 'unexpected answer' };
    const pick = options.find((o) => o.id === r.optionId);
    this.send({
      type: 'answered',
      id,
      text: pick ? decidedText(pick) : `Decided: ${r.optionId}`,
    });
    return { ok: true, via: 'click', optionId: r.optionId };
  }

  async confirm(summary: string): Promise<Captured<{ confirmed: boolean }>> {
    const id = `ask_${Date.now()}`;
    const r = await this.ask({ id, kind: 'confirm', summary });
    if (!r) return { ok: false, error: 'the person left' };
    if ('skipped' in r) return { ok: false, error: SKIPPED };
    if ('said' in r) {
      const yes = readsAsAgreement(r.said);
      const no = /\b(no|nope|not yet|wait|change)\b/i.test(r.said);
      if (!yes && !no) {
        if (this.closedAsk !== id) this.send({ type: 'answered', id, text: '' });
        return { ok: false, error: `no clear yes or no; the person said: "${r.said}"` };
      }
      this.send({ type: 'answered', id, text: yes ? 'Confirmed' : 'Not confirmed' });
      return { ok: true, via: 'voice', confirmed: yes };
    }
    if (r.kind !== 'confirm') return { ok: false, error: 'unexpected answer' };
    this.send({ type: 'answered', id, text: r.yes ? 'Confirmed' : 'Not confirmed' });
    return { ok: true, via: 'click', confirmed: r.yes };
  }

  /**
   * Claude asks for a folder (ADR-110). Only where the Mac window is the meeting: on the phone
   * there's no folder picker, so the host is told to point them at the loop's page instead.
   */
  async askFolder(what: string): Promise<Captured<Record<never, never>>> {
    if (this.voicedOnPhone)
      return {
        ok: false,
        error:
          'they are in this meeting on their phone, where a folder can’t be picked. Tell them they can share it later on the Mac, from the loop’s page (Folders Claude can read).',
      };
    const id = `ask_${Date.now()}`;
    const r = await this.ask({ id, kind: 'folder', what });
    if (!r) return { ok: false, error: 'the person left' };
    if ('skipped' in r) return { ok: false, error: SKIPPED };
    if ('said' in r) {
      if (this.closedAsk !== id) this.send({ type: 'answered', id, text: '' });
      return {
        ok: false,
        error: `no folder shared; the person said instead: "${r.said}"`,
        said: r.said,
      };
    }
    if (r.kind !== 'folder') return { ok: false, error: 'unexpected answer' };
    this.send({ type: 'answered', id, text: r.given ? 'Folder shared' : 'No folder shared' });
    return r.given
      ? { ok: true, via: 'click' }
      : { ok: false, error: 'they chose not to share a folder now' };
  }

  async rate(
    onChange?: (rating: { score: number; note: string }) => void,
  ): Promise<{ score: number; note: string } | null> {
    const id = `ask_${Date.now()}`;
    // Don't hold the close-out hostage: no answer within 2 minutes means no rating.
    const r = await Promise.race([
      this.ask({ id, kind: 'rate' }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 120_000)),
    ]);
    this.pending = undefined;
    // Skip sends a score of 0: no rating.
    if (!(r && 'kind' in r && r.kind === 'rate') || r.score < 1) return null;
    this.rated = { id, ...(onChange && { onChange }) };
    return rating(r);
  }

  /**
   * The rating ask that was answered, so a later score for it (the person changed their mind on
   * the After card) replaces the first rather than being dropped as a stale answer.
   */
  rated?: { id: string; onChange?: (rating: { score: number; note: string }) => void };

  /** A later score for the rating already given: taken even after the meeting has ended. */
  takesRatingChange(a: unknown): boolean {
    const x = a as Partial<Answer> | null;
    return !!x && x.kind === 'rate' && typeof x.id === 'string' && x.id === this.rated?.id;
  }

  note(text: string, opts?: { show?: boolean }): void {
    this.send({ type: 'note', text, ...(opts?.show && { show: true }) });
  }
}

/** One of Claude's lines while it's being said. */
interface VoicedLine {
  /** As shown; undefined while its first sentences are said ahead of the finished message. */
  text?: string;
  /** Sentences that started to sound (the one cut mid-way counts: it was heard in part). */
  started: string[];
  queued: number;
  ended: number;
  /** All its sentences are queued (the finished message arrived). */
  final: boolean;
  /** Cut off before it was shown: marked when it is. */
  cut?: boolean;
}

const now = () => Date.now();

const rating = (a: Answer & { kind: 'rate' }) => ({ score: a.score, note: a.note });

/** What "Next" says on the person's behalf when there's no next section (and what the transcript shows). */
export const NEXT_LINE = 'Next, please.';

/** A plan segment as the channel needs it to put one on stage. */
export interface PlanSegment {
  id: string;
  title: string;
  stage: StageItem;
  /** Its prepared beats, said by the app when the orb presents (#38). */
  beats?: Beat[];
}

const SKIPPED =
  'the person moved on without answering (they clicked Next, Back or a section); it is still open, so bring it back before next steps';

export { speechSentences };

/**
 * Makes a line's speech ahead of time, split the way the meeting will ask for it, so it plays
 * the moment it's said (the prepared opening, made on the pre-join screen).
 */
export function prepareLine(tts: TextToSpeech, text: string): void {
  speechSentences(text).forEach((s, i) => {
    tts.prepare?.(s, { continues: i > 0 });
  });
}

/**
 * What the card says once it's decided: "Decided: B, the drawn emblem" for a lettered option,
 * and just the label when the id is a word ("Decided: A coworker", not "collaborator, A coworker").
 */
export const decidedText = (o: Pick<DecisionOptionT, 'id' | 'label'>): string =>
  o.id.length <= 2 ? `Decided: ${o.id}, ${o.label}` : `Decided: ${o.label}`;

/** "B", "option b", "b please", or the option's label ("the illustrated one"). */
export function matchOption(said: string, options: DecisionOptionT[]): DecisionOptionT | undefined {
  const s = said.toLowerCase();
  // The label said as shown ("a day's work"), whatever its words' lengths: short words alone
  // are too common to count, but the whole phrase is the person reading the card (Codex review).
  const phrase = (t: string) =>
    ` ${t
      .toLowerCase()
      .replace(/[’']/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/^ *(a|an|the|your) /, '')
      .trim()} `;
  const words = (o: DecisionOptionT) => [o.label, ...(o.say ?? [])].map(phrase);
  const byId = options.find(
    (o) =>
      new RegExp(`(^|\\b(option|choice|go with|pick|letter)\\s+)${o.id.toLowerCase()}\\b`).test(
        s,
      ) || s.trim().replace(/[.!]/g, '') === o.id.toLowerCase(),
  );
  if (byId) {
    // A stored id that's now another card's word ("board" is the person's card, not the panel's
    // id; Nov 7) goes to the card that shows or says it.
    const owner = options.filter((o) => o !== byId && words(o).includes(phrase(byId.id)));
    return owner.length === 1 ? owner[0] : byId;
  }
  const heard = phrase(said);
  // An option's other words count as its label ("collaborator" picks "A partner").
  const matched = (o: DecisionOptionT) =>
    words(o).filter((t) => t.trim().length >= 3 && heard.includes(t));
  const byPhrase = options.filter((o) => matched(o).length > 0);
  if (byPhrase.length === 1) return byPhrase[0];
  // Two match only because one's phrase sits inside the other's ("board" in "board of
  // directors"): the longer one is what was said. Two separate options named stay unresolved.
  if (byPhrase.length > 1) {
    const inside = byPhrase.filter((o) =>
      byPhrase.every(
        (other) =>
          other === o ||
          matched(other).every((t) => matched(o).some((mine) => mine !== t && mine.includes(t))),
      ),
    );
    if (inside.length === 1) return inside[0];
  }
  const byLabel = options.filter((o) =>
    o.label
      .toLowerCase()
      .split(/\W+/)
      .some((w) => w.length > 4 && s.includes(w)),
  );
  return byLabel.length === 1 ? byLabel[0] : undefined;
}
