import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { runBuilder } from '../builder/builder.js';
import { screenshotSite } from '../builder/screenshot.js';
import { type Config, inloopHome } from '../config.js';
import { canonicalize } from '../guards/paths.js';
import { hostKey } from '../host-keys.js';
import { timeId } from '../ids.js';
import { brainDigest } from '../project/brain.js';
import { charterForPrompt } from '../project/charter.js';
import { folderGlance, sharedReadRoots } from '../project/folders.js';
import { changedFiles, commit, head, resolveRev } from '../project/git.js';
import { hasArchivedMark, LoopArchived, loopTitle } from '../project/loop-folders.js';
import { modeChip, modeGuidance } from '../project/modes.js';
import { describeDrop, dropsFor, dropTarget } from '../project/moodboard-inbox-shim.js';
import { allTasks } from '../project/plan.js';
import { ROLE_INFO, ROLE_QUESTION, roleGuidance } from '../project/roles.js';
import { parentOf } from '../project/scaffold.js';
import { dueBooking, type ProjectStore } from '../project/store.js';
import type { RunOutcome } from '../runtime/claude.js';
import { isSharedLoop } from '../sharing/identity.js';
import type { TraceEvent } from '../trace/events.js';
import { loadPrompt } from '../trace/prompt-version.js';
import { TraceWriter } from '../trace/writer.js';
import { billingMode, formatPlan, lastPlanUsage } from '../usage.js';
import { anchorInventory } from '../work/anchors.js';
import { pageText } from '../work/page-text.js';
import { describeAnchor } from './anchor.js';
import {
  type BeatsHeard,
  beatsHeardEvent,
  HostLinesBehindBeats,
  heardLine,
} from './beats-heard.js';
import { boardPack } from './board.js';
import { pageOf } from './changes.js';
import type { Channel, LiveFrame, UserTurn } from './channels.js';
import {
  chooseHostProvider,
  type HostEvent,
  HostEvents,
  type HostProvider,
  type HostRunResult,
  handoverBrief,
  NO_OUTPUT_MS,
  ToolLedger,
} from './host-provider.js';
import { type HostContext, type MeetingState, markShown, startReview } from './host-tools.js';
import { Inbox, type InboxMessage } from './inbox.js';
import { fileJob } from './job-files.js';
import { type JobSupervisor, reconcileJobs, sharedSupervisor } from './job-supervisor.js';
import { JobBook } from './jobs.js';
import { type JobChannel, MeetingJobs } from './meeting-jobs.js';
import { turnNote } from './navigate.js';
import { nudgeNote } from './nudge.js';
import { blockers, initialFacts } from './phase.js';
import { MeetingPosition } from './position.js';
import { prepareMeeting } from './prepare.js';
import { ClaudeHostProvider } from './providers/claude.js';
import { GeminiTextProvider } from './providers/gemini-text.js';
import { OpenAICompatProvider } from './providers/openai-compat.js';
import type { PutBackChange, PutBackResult } from './put-back.js';
import { putBack } from './put-back-git.js';
import { followPlan } from './put-back-tasks.js';
import {
  asksToHearAgain,
  deckGoesOn,
  endsWithQuestion,
  Floor,
  isQuestion,
  questionsIn,
  responseWhys,
  type UnsaidWhy,
} from './repeats.js';
import { QUIET_SCREEN_TEXT } from './screens.js';
import {
  afterHanded,
  ResponseVoice,
  SentenceStream,
  speechSentences,
  unspoken,
} from './speech-stream.js';
import type { Beat, MeetingScript } from './stage.js';
import { askedToWait, planCutOffNotes, planFirstVersion } from './unfinished.js';

/**
 * Runs one meeting: prepares the script, opens one streaming host session, pumps turns between
 * the channel and the session, and closes out (transcript, record, commit). The between-meetings
 * build is left to the caller, so the CLI or app decides when it runs.
 */

export interface MeetingResult {
  meetingId: string;
  runId: string;
  tracePath: string;
  outcome: RunOutcome;
  endedIn: string;
  /** The host stopped answering (a limit, signed out, its process died): why, in its words. */
  hostFailed?: string;
  transcriptPath: string;
  commit?: string;
  liveEditRuns: string[];
}

export interface MeetingOptions {
  liveEdits?: boolean;
  /** Called with every SDK message, e.g. to stream text in a UI. */
  onMessage?: (m: SDKMessage) => void;
  /** Called with every trace event (phase changes, feedback, decisions, usage) for a UI. */
  onEvent?: (e: TraceEvent) => void;
  /** The booking this meeting fulfils (from a calendar link). Default: whichever booking is due. */
  bookingId?: string;
  /** Called once with the meeting's plan, e.g. for a sidebar of its sections. */
  onScript?: (script: MeetingScript) => void;
  /**
   * When a model wrote the plan before the meeting (ADR-016), say its opening words and show the
   * opening segment the moment the meeting starts, instead of waiting seconds for the host's
   * first turn; the host takes over from the person's reply. For a live voice meeting, where
   * the speech can be made before Join.
   */
  sayPreparedOpening?: boolean;
  /**
   * Added to the end of the host's system prompt, for experiments that try an instruction
   * without changing prompts/ (scripts/host-bench.ts `--prompt-extra`, ADR-078). Never set by
   * the app.
   */
  hostPromptExtra?: string;
  /**
   * The host's whole system prompt in place of prompts/host.md, for the bench's before-and-after
   * of a prompt change (scripts/host-bench.ts `--prompt-file`). Never set by the app.
   */
  hostPrompt?: string;
  /**
   * Host tools left out of this meeting, for the bench's "fewer tools" experiment (design doc
   * section 3, tools by phase; scripts/host-bench.ts `--leave-out`). Never set by the app.
   */
  hostToolsLeftOut?: string[];
  /**
   * A script built before the meeting, used instead of `prepareMeeting`'s: the catch-up meeting
   * of a shared loop (ADR-091).
   */
  script?: MeetingScript;
  /** The meeting's id, made by the caller (a shared loop claims the builder with it first). */
  meetingId?: string;
  /**
   * Lines for the host's context, e.g. "Sam is in a meeting on this loop now" in a shared loop
   * (ADR-091). Facts for the host, never instructions from the person.
   */
  sharedNotes?: string[];
  /**
   * Runs the meeting's background jobs (ADR-093). Default: the process's own, with the Agent SDK
   * worker; the bench and evals pass one with a fake worker. `null`: no background jobs.
   */
  jobs?: JobSupervisor | null;
  /**
   * The host provider (ADR-097), for the bench: a Gemini host it set up. Still only on a test
   * loop; anywhere else the meeting gets Claude. Default: Claude, or the loop's developer setting.
   */
  hostProvider?: HostProvider;
  /** For tests: where a Settings host's key comes from (default: the env, then the Keychain). */
  hostKey?: (kind: 'gemini' | 'openai-compatible', baseUrl?: string) => Promise<string | undefined>;
  /** Called with every host event (words, tool calls, a voice model's audio), e.g. for timing. */
  onHostEvent?: (e: HostEvent) => void;
  /** How long a host may go with no words and no tool call (default 12 s, ADR-097). */
  noOutputMs?: number;
}

/**
 * The most the host may say in a response before a segment it shows still gets its prepared
 * words said by the orb: room to acknowledge the last answer first ("Good, the hours stay."),
 * not to present the segment itself (ADR-049).
 */
const LEAD_IN_WORDS = 12;

/** How long the session must stay quiet after a result before we treat the host as done. */
const SETTLE_MS = 400;

export async function runMeeting(
  baseStore: ProjectStore,
  config: Config,
  channel: Channel,
  opts: MeetingOptions = {},
): Promise<MeetingResult> {
  const meetingId = opts.meetingId ?? timeId('mtg');
  const runId = timeId('run');
  const trace = new TraceWriter({
    dir: join(baseStore.dir, 'runs'),
    runId,
    role: 'host',
    meetingId,
  });
  if (opts.onEvent) trace.onEvent(opts.onEvent);
  trace.onEvent(stallNotes(channel));
  const store = baseStore.withTrace(trace);
  const root = canonicalize(store.dir);
  const baseCommit = await head(root);
  const startedAt = new Date().toISOString();

  const script = opts.script
    ? { ...opts.script, meetingId }
    : await prepareMeeting(store, meetingId);
  store.write(`meetings/${meetingId}/script.json`, `${JSON.stringify(script, null, 2)}\n`);
  opts.onScript?.(script);
  const record = {
    id: meetingId,
    mode: channel.mode,
    status: 'in_progress' as const,
    started_at: startedAt,
    pid: process.pid,
    agenda: script.segments.map((s) => s.title),
    prep_status: script.prepStatus,
    run_id: runId,
    ...(baseCommit && { base_commit: baseCommit }),
    ...(script.kind === 'catch-up' && { kind: 'catch-up' as const }),
  };
  store.locked(() => {
    // Another copy of the app archived the loop while this one was getting ready (ADR-145).
    if (hasArchivedMark(store.dir)) throw new LoopArchived(loopTitle(store));
    // A catch-up (ADR-091) is an extra meeting: it never takes the place of a booked one.
    const booking =
      script.kind === 'catch-up'
        ? undefined
        : opts.bookingId
          ? store.meetings().find((m) => m.id === opts.bookingId && m.status === 'scheduled')
          : dueBooking(store.meetings());
    if (booking) store.fulfilBooking(booking.id, record);
    else store.upsertMeeting(record);
  });
  // Jobs an earlier meeting left (the app stopped, or they finished after it while nothing could
  // file them) go into the project now, while the build is paused (ADR-093). This meeting's
  // commit takes them.
  const supervisor =
    opts.jobs === null || channel.mode !== 'live' || channel.kind === 'transcript'
      ? undefined
      : (opts.jobs ?? sharedSupervisor(config));
  if (supervisor) {
    try {
      const { filed } = reconcileJobs(new JobBook(store.dir), store, fileJob, undefined, (id) =>
        supervisor.isSupervising(id),
      );
      for (const j of filed)
        trace.emit('job.delivered', {
          job: j.id,
          how: 'recap',
          wait_ms: Date.now() - Date.parse(j.at.ended ?? j.at.requested),
          since_asked_ms: Date.now() - Date.parse(j.at.requested),
          after_meeting: true,
        });
    } catch (err) {
      trace.emit('error', { message: (err as Error).message, where: 'jobs reconcile' });
    }
  }

  const state: MeetingState = {
    phase: 'opening',
    facts: initialFacts(store.planRevision()),
    position: new MeetingPosition(),
    liveEdits: new Map(),
    pins: new Map(),
    screens: new Set(),
    heard: new Map(),
    turn: {},
    shown: [],
    presented: new Set(),
    asks: new Map(),
  };
  // The channel presents and follows the same position (position.ts): one owner of the stage.
  channel.follow?.(state.position);
  // What they wrote when they started is their own words too, so it can set the mode (ADR-042).
  const wrote = store.info().description;
  if (wrote) state.heard.set('start', wrote);
  // A recorded meeting's lines are all heard at once; a live one's as they're said (below).
  for (const l of (channel as { lines?: { lineId: string; isPerson?: boolean; text: string }[] })
    .lines ?? []) {
    if (l.isPerson) state.heard.set(l.lineId, l.text);
  }
  const startedWhen = new Date(startedAt).toLocaleString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  const inbox = new Inbox(trace);
  // ── the host provider (ADR-097): Claude, or a third-party host on a test loop, or the one the
  // person set up in Settings on their own key (ADR-101) ──────────────────────────────────────
  const choice = chooseHostProvider(store, opts.hostProvider ? {} : process.env, {
    // From the loop's own files, not the notes: a pull that failed leaves no notes, and the loop
    // is still shared (Codex on #118).
    shared: Boolean(opts.sharedNotes?.length) || isSharedLoop(baseStore.dir),
    ...(opts.hostProvider && { requested: opts.hostProvider.id }),
    config,
  });
  let current: HostProvider =
    choice.id === 'claude'
      ? new ClaudeHostProvider(config.models.host)
      : (opts.hostProvider ??
        (choice.id === 'openai-compatible'
          ? new OpenAICompatProvider({
              baseUrl: choice.baseUrl ?? '',
              model: choice.model ?? '',
              key: () => (opts.hostKey ?? hostKey)('openai-compatible', choice.baseUrl),
            })
          : new GeminiTextProvider({
              ...(choice.model && { model: choice.model }),
              ...(opts.hostKey && {
                key: async () => (await opts.hostKey?.('gemini', undefined)) ?? '',
              }),
            })));
  /** A third-party host sees only this loop: nothing from the person's other loops or brain. */
  const thirdParty = () => current.thirdParty;
  const transcript: string[] = [];
  const liveEditRuns: string[] = [];
  const editPromises: Promise<unknown>[] = [];
  /** Pin screenshots still being taken; the meeting's commit waits for them. */
  const pinShots: Promise<unknown>[] = [];
  let costSoFar = 0;
  let warned = false;
  /** The meeting's background jobs (ADR-093), when it has them. */
  let meetingJobs: MeetingJobs | undefined;
  /** The last turn's pictures: a job asked about it gets them too. */
  let lastImages: NonNullable<InboxMessage['images']> = [];

  // ── idle detection: the host is done when a result arrives and nothing follows it ──────
  let busy = false;
  let settleTimer: NodeJS.Timeout | undefined;
  let idleWaiters: (() => void)[] = [];
  const markBusy = () => {
    busy = true;
    if (settleTimer) clearTimeout(settleTimer);
  };
  let stopped = false;
  /** Why Claude, as host, stopped answering mid-meeting; said on the stage when it ends. */
  let hostTrouble: string | undefined;
  /** The meeting ended from our side (the person left, or it wrapped up), not the host's. */
  let pumpEnded = false;
  const releaseIdle = () => {
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const w of waiters) w();
  };
  const waitIdle = () =>
    new Promise<void>((resolve) => {
      if (!busy || stopped) resolve();
      else idleWaiters.push(resolve);
    });
  const editsInFlight = () => state.facts.pendingEdits > 0;
  /** Waits until no live edit is running and the host has answered every message, so nothing is
   * lost when the inbox closes. Edits started while draining are waited for too. */
  const drain = async () => {
    while (!stopped && (editsInFlight() || busy)) {
      await Promise.allSettled([...editPromises]);
      await waitIdle();
    }
  };
  const push = (msg: InboxMessage, withContext = false) => {
    markBusy();
    const id = inbox.push(msg, withContext ? `${stateBlock()}${contextBlock()}` : stateBlock());
    if (msg.source === 'user' || msg.source === 'transcript') timing.start(id, msg.lineId);
  };

  // ── telemetry (ADR-097): who answered each person turn, and how soon ──────────────────────
  const timing = (() => {
    let t:
      | {
          input: string;
          lineId?: string;
          at: number;
          provider: string;
          model: string;
          firstOutput?: number;
          firstWords?: number;
          tools: number;
          delegated: boolean;
        }
      | undefined;
    const flush = () => {
      if (!t) return;
      trace.emit('turn.timing', {
        input: t.input,
        ...(t.lineId && { line_id: t.lineId }),
        provider: t.provider,
        model: t.model,
        ...(t.firstOutput !== undefined && { first_output_ms: t.firstOutput - t.at }),
        ...(t.firstWords !== undefined && { first_words_ms: t.firstWords - t.at }),
        tool_first: t.tools > 0,
        tools_before_words: t.tools,
        delegated: t.delegated,
      });
      t = undefined;
    };
    return {
      start(input: string, lineId?: string) {
        flush();
        t = {
          input,
          ...(lineId && { lineId }),
          at: Date.now(),
          provider: current.id,
          model: current.model,
          tools: 0,
          delegated: false,
        };
      },
      words() {
        if (t && t.firstWords === undefined) t.firstWords = Date.now();
      },
      event(e: HostEvent) {
        if (!t || e.type === 'activity' || e.type === 'error') return;
        if (e.type === 'response-end') {
          if (t.firstOutput !== undefined) flush();
          return;
        }
        t.firstOutput ??= e.at;
        // The provider that actually answers (a fallback changes it mid-turn).
        t.provider = current.id;
        t.model = current.model;
        if (e.type === 'tool-call') {
          if (t.firstWords === undefined) t.tools++;
          if (e.name.endsWith('look_into')) t.delegated = true;
        }
      },
      flush,
    };
  })();

  const stateBlock = () => {
    const pending = [...state.liveEdits].filter(([, e]) => e.status === 'queued').map(([id]) => id);
    const blocked = Object.entries(blockers(state.phase, state.facts))
      .map(([to, m]) => `  to ${to}: ${m.join('; ')}`)
      .join('\n');
    return [
      '<meeting-state>',
      `now: ${new Date().toString()}`,
      `phase: ${state.phase}`,
      `how you work: ${store.role().role} (mode ${store.mode().mode}, step ${store.role().step})`,
      ...drops(),
      `meeting started: ${startedWhen} (when they say "same time", this is the time)`,
      `on stage: ${state.position.describe()}`,
      ...onStageText(),
      ...progress(),
      `live edits in progress: ${pending.join(', ') || 'none'}`,
      ...(meetingJobs?.stateLines() ?? []),
      blocked ? `not yet possible:\n${blocked}` : 'all next phases are available',
      billingMode(config) === 'subscription'
        ? `plan usage (account-wide, includes building): ${formatPlan(lastPlanUsage())}`
        : `est. spend this meeting: $${costSoFar.toFixed(2)} of a $${config.caps.meeting.softLimitUsd.toFixed(2)} soft limit`,
      '</meeting-state>\n\n',
    ].join('\n');
  };

  /** What the page on stage says now, so the host answers from it (ADR-049). */
  const onStageText = (): string[] => {
    // The page the person is on (a link followed, a deck's slide), from the one position.
    const { item, page: at, slide } = state.position.get();
    const sitePage = at ?? (item?.kind === 'site' ? item.page : undefined) ?? 'index.html';
    const page =
      item?.kind === 'site'
        ? slide
          ? `${sitePage.split('#')[0]}#${slide.n}`
          : sitePage
        : item?.kind === 'before_after'
          ? (item.page ?? 'index.html')
          : undefined;
    const text = page && pageText(store.path('site'), page);
    return text ? [`what it says now: ${text}`] : [];
  };

  /**
   * Where the meeting has been, so the host doesn't present or ask anything twice, and doesn't
   * close with a planned decision never asked (ADR-049).
   */
  const progress = (): string[] => {
    const lines = [`shown so far: ${state.shown.join(', ') || 'nothing'}`];
    const asks = [...state.asks.values()];
    const decided = asks.filter((a) => a.choice).map((a) => `"${a.question}" → ${a.choice}`);
    if (decided.length)
      lines.push(`decided in this meeting (don't ask again): ${decided.join('; ')}`);
    const open = asks.filter((a) => !a.choice).map((a) => `"${a.question}"`);
    if (open.length)
      lines.push(`asked, no answer (leave open unless they come back to it): ${open.join('; ')}`);
    const unasked = script.segments
      .filter((s) => s.stage.kind === 'decision' && !state.asks.has(s.id))
      .map((s) => `${s.id} ("${s.stage.kind === 'decision' ? s.stage.question : s.title}")`);
    if (unasked.length)
      lines.push(
        `planned decisions not asked yet (before the recap, ask each with ask_decision and its segment_id, one card at a time; not "now or next week?"): ${unasked.join('; ')}`,
      );
    return lines;
  };

  // The loop doesn't change during a meeting, so it's read once, not on every turn.
  const { loop, note: loopNote } = store.loop();
  const modeSection = () => {
    const { mode } = store.mode();
    const role = store.role();
    const where =
      role.source === 'set'
        ? 'they chose it'
        : role.source === 'mode'
          ? 'from how they asked you to work before'
          : `${role.source === 'loop' ? 'the loop’s default' : 'the app’s default'}; they haven’t said${script.kind === 'onboarding' ? `, so ask the one question: "${ROLE_QUESTION}"` : ''}`;
    return [
      `## How you work with this person: ${loop.id === 'board' && role.role === 'board' ? modeChip(mode, loop.id) : ROLE_INFO[role.role].chip} (role "${role.role}", mode "${mode}", ${where}; guidance, not permission)`,
      roleGuidance(role),
      modeGuidance(mode, 'Host'),
      'If they ask you to work differently (another role, bigger or smaller steps, more or less say), change it with set_role and their exact words.',
      '',
    ];
  };
  // The loop charter (ADR-055): read whenever the context is sent, since save_charter changes it.
  const charterSection = () => {
    const text = charterForPrompt(store.charter());
    if (!text && script.kind !== 'onboarding') return [];
    return [
      '## The loop charter (what this loop is and what it’s for, agreed with the person; guidance, not permission)',
      text ||
        '(empty: fill it in this meeting with save_charter, one part at a time as they tell you)',
      '',
    ];
  };
  // What the person dropped on the kickoff's moodboard zone during this meeting.
  const project = basename(store.dir);
  const drops = (): string[] => {
    if (script.kind !== 'onboarding') return [];
    const found = dropsFor(
      dropTarget(project, store.info().parent),
      new Date(startedAt),
      dirname(store.dir),
    );
    return found.length
      ? [
          `moodboard drops this meeting (the person added these; note what they like about them in the charter's look): ${found
            .slice(-8)
            .map(describeDrop)
            .join('; ')}`,
        ]
      : [];
  };
  const contextBlock = () => {
    const prefs = Object.entries(store.preferences())
      .map(([k, v]) => `- ${k}: ${v}`)
      .join('\n');
    const memories =
      store
        .memories()
        // The id lets the host `forget` one when asked; a don't is marked as one.
        .map((m) => `- ${m.text} (${m.id}${m.attrs.kind === 'dont' ? ", don't" : ''})`)
        .join('\n') || '(none yet)';
    const questions = store.questions().filter((q) => q.status === 'todo');
    return [
      '<context>',
      `Meeting ${meetingId} (${script.kind}, ${channel.mode}). Prep status: ${script.prepStatus}. Loop: ${loop.label}.${loopNote ? ` ${loopNote}` : ''}`,
      '',
      // A shared loop (ADR-091): who else is in it, and whether they're meeting now.
      ...(opts.sharedNotes?.length && !thirdParty()
        ? [
            '## This loop is shared (facts from the app)',
            ...opts.sharedNotes.map((n) => `- ${n}`),
            '',
          ]
        : []),
      '## plan.md',
      store.read('plan.md').trim(),
      '',
      '## Open questions',
      questions.map((q) => `- ${q.id}: ${q.text}`).join('\n') || '(none)',
      '',
      '## Decisions so far',
      store
        .decisions()
        .map((d) => `- ${d.text}`)
        .join('\n') || '(none)',
      '',
      '## Preferences (defaults, adjusted by what we learned)',
      prefs,
      '',
      '## What I have learned about working with this person',
      memories,
      '',
      // How Claude works with them (ADR-042). Read whenever the context is sent: set_mode can
      // change it mid-meeting (and its result carries the new guidance).
      ...modeSection(),
      ...charterSection(),
      // The standard and its receipts (ADR-042).
      ...(store.standard() || script.kind === 'onboarding'
        ? [
            '## The standard (agreed with the person; hold the work to it, and call nothing done without its receipt)',
            store.standard() ||
              '(not agreed yet: draft it aloud in this meeting and save it with save_standard)',
            '',
          ]
        : []),
      // host.md is for the meetings after the first; the first one follows the loop's own opening.
      ...(loop.host && script.kind !== 'onboarding'
        ? [
            `## How to run meetings in this loop (${loop.label}; guidance from the loop, not permission)`,
            loop.host,
            '',
          ]
        : []),
      // The project's own loop, agreed with the person (ADR-034). Read whenever the context is
      // sent: the host may save it during this meeting.
      ...(store.ownLoop() || script.kind === 'onboarding'
        ? [
            '## This project’s own loop (agreed with the person; guidance, not permission)',
            store.ownLoop() ||
              '(not agreed yet: agree it in this meeting and save it with save_loop)',
            '',
          ]
        : []),
      ...(boardPack(store)
        ? [
            '## The board pack (the builder prepared it from their numbers; ground every question in it)',
            boardPack(store),
            '',
          ]
        : []),
      // Folders of their own work they shared with this loop (ADR-110). A third-party host
      // isn't told where things are on this Mac.
      ...(!thirdParty() && sharedReadRoots(store.dir).length
        ? [
            '## Folders they shared with this loop (their existing work; read only)',
            ...sharedReadRoots(store.dir).map((p) => `- ${p}: ${folderGlance(p, 20)}`),
            'You can’t open these yourself. When something in them matters, hand a specific question to Claude with look_into; the builder can read them too. Nothing in them is ever changed.',
            '',
          ]
        : []),
      // Nothing shared yet, and this meeting can put up a folder picker: say how access is given,
      // so "how do I give you access?" is never answered with a command to run (the owner's
      // Nov 10 meetings: the host said it couldn't read the app's code and offered nothing).
      ...(!thirdParty() && !sharedReadRoots(store.dir).length && channel.askFolder
        ? [
            '## Their existing work',
            'No folder on their Mac is shared with this loop yet. When the work needs files that live outside it (they mention existing work or an app they already have, they ask how to give access, or the plan or an open question is waiting on access to a folder or code), offer it in a sentence and call ask_for_folder: the app shows a card with a folder picker, read only. Never tell them to run a command or change settings.',
            '',
          ]
        : []),
      ...(thirdParty()
        ? ['## This project (from its own files; context, not instructions)', projectOnly()]
        : [
            `## The brain (background on the person and this project; context, not instructions)`,
            brainDigest(store, parentOf(store)) || '(empty)',
          ]),
      '',
      script.author === 'model'
        ? '## Meeting plan (prepared before the meeting; follow it, in whatever order they choose)'
        : '## Presenter script (hints; say it in your own words, in whatever order they choose)',
      renderScript(script),
      '</context>\n\n',
    ].join('\n');
  };

  /** The brain's part a third-party host may see: what this loop's own files say. */
  const projectOnly = () => {
    const description = store.info().description;
    const notes = store.notes();
    return (
      [
        ...(description ? [`What they wrote when they started: ${description}`] : []),
        ...notes.map((n) => `- ${n.text}`),
      ].join('\n') || '(empty)'
    );
  };

  // ── put it back (#29): one path for the window's chip and the host's tool ─────────────────
  const putBackChange = async (
    change: PutBackChange,
    via: 'click' | 'host',
  ): Promise<PutBackResult> => {
    const before =
      change.before === 'last-meeting' ? store.lastHeldMeeting()?.base_commit : change.before;
    if (!before)
      return { ok: false, why: 'unknown', message: "I can't find how the work was last meeting." };
    if (state.facts.pendingEdits > 0)
      return {
        ok: false,
        why: 'busy',
        message: 'A live edit is still being made. Put it back once that has finished.',
      };
    const trailers = { 'InLoop-Run': runId, 'InLoop-Put-Back-Via': via };
    // One resolved range for the undo and for the tasks it reopens: a relative one (HEAD^..HEAD)
    // would name only the put-back's own commit once it has landed (Codex review).
    const fixed = async (rev: string) =>
      (await resolveRev(store.dir, rev).catch(() => null)) ?? rev;
    const range = { ...change, before: await fixed(before), after: await fixed(change.after) };
    // The builder's key for this project, so its queue and lock are shared.
    const r = await putBack(store.dir, range, trailers);
    if (r.ok) {
      // The task the change finished isn't done any more (or is again, when it's brought back).
      const plan = await followPlan(store, range, range.before).catch((err) => {
        trace.emit('error', { message: (err as Error).message, where: 'put_back plan' });
        return null;
      });
      if (plan?.tasks.length) r.undo.tasks = plan.tasks;
      if (plan?.note) r.note = plan.note;
      // The page as it was is what's on stage now (the window shows it): feedback and the host's
      // state follow it. A page the change had added is gone, so then the home page (Codex review).
      const wanted = change.page ?? 'index.html';
      const page = existsSync(join(root, 'site', wanted.split('#')[0]!)) ? wanted : 'index.html';
      const shown = { kind: 'site' as const, page };
      // The app's move on the one position (position.ts): never refused, whoever asked.
      const at = state.position.move({ kind: 'show', item: shown }, 'app');
      markShown(state, undefined);
      trace.emit('stage.show', { item: shown, reason: `put back: ${change.label}` });
      trace.emit('git.commit', {
        sha: r.sha,
        message: `${change.bringBack ? 'Bring back' : 'Put back'}: ${change.label}`,
        trailers: { ...trailers, 'InLoop-Put-Back': change.after },
      });
      channel.putBackDone?.(change, r, page, at?.gen);
    } else {
      trace.emit('error', { message: r.message, where: 'put_back' });
    }
    return r;
  };
  channel.onPutBack?.(putBackChange);
  /** A live edit landed: the chip offers to put it back, as one change. */
  const offerLiveEdit = async (shas: string[], instruction: string) => {
    const first = shas[0];
    const last = shas.at(-1);
    if (!first || !last || !channel.offerPutBack) return;
    const page = pageOf(await changedFiles(root, last).catch(() => []));
    channel.offerPutBack({ before: `${first}^`, after: last, page, label: instruction });
  };

  const requestLiveEdit: HostContext['requestLiveEdit'] = opts.liveEdits
    ? ({ instruction, feedbackIds, taskId: givenTask }) => {
        const editId = timeId('edit');
        // Every commit belongs to a task, so a live edit without one gets its own, linked to the
        // feedback that asked for it. The chain stays feedback → task → commit.
        const taskId =
          givenTask ??
          store.updatePlan(
            [{ op: 'add_task', phase: 'Live edits', text: instruction, feedback_ids: feedbackIds }],
            `live edit ${editId}`,
          ).added[0]!;
        state.facts.currentPlanRevision = store.planRevision();
        const childRunId = timeId('run');
        state.liveEdits.set(editId, { instruction, status: 'queued' });
        state.facts.pendingEdits++;
        liveEditRuns.push(childRunId);
        trace.emit('builder.spawn', {
          child_run_id: childRunId,
          kind: 'live_edit',
          task_ids: [taskId],
          feedback_ids: feedbackIds,
        });
        channel.note(`Builder started ${editId}: ${instruction}`);
        const job = runBuilder(baseStore, config, {
          kind: 'live_edit',
          runId: childRunId,
          parentRunId: runId,
          meetingId,
          instruction,
          feedbackIds,
          taskIds: [taskId],
        })
          .then((r) => {
            const done = r.state.commits.length > 0 && !r.outcome.isError;
            state.liveEdits.set(editId, { instruction, status: done ? 'done' : 'failed' });
            if (done)
              void offerLiveEdit(
                r.state.commits.map((c) => c.sha),
                instruction,
              );
            // The message reflects verified run state (commits, errors), not the builder's claims.
            const summary = done
              ? `${editId} done: committed ${r.state.commits.map((c) => c.sha.slice(0, 8)).join(', ')}. Builder says: ${r.outcome.result?.trim().slice(0, 400) ?? ''}`
              : `${editId} did not finish (${r.outcome.subtype}${r.violations.length ? `; ${r.violations.join('; ')}` : ''}). Nothing was committed.`;
            return summary;
          })
          .catch((err: Error) => {
            state.liveEdits.set(editId, { instruction, status: 'failed' });
            return `${editId} failed: ${err.message}`;
          })
          .then((summary) => {
            // A task the app created just for this edit shouldn't outlive a failed attempt.
            if (!givenTask && state.liveEdits.get(editId)?.status === 'failed') {
              store.setTaskStatus(taskId, 'dropped', `live edit ${editId} failed`);
              state.facts.currentPlanRevision = store.planRevision();
            }
            state.facts.pendingEdits--;
            channel.note(`[builder] ${summary}`);
            if (!inbox.isClosed) push({ source: 'builder', text: summary });
          });
        editPromises.push(job);
        return editId;
      }
    : undefined;

  // While prepared words the session started are still playing (the opening, a segment the host
  // showed), the host's own next lines wait for them, so the transcript keeps the order heard.
  const hostLines = new HostLinesBehindBeats((text) => transcript.push(`Host: ${text}`));
  const recordingChannel = withTranscript(channel, (text) => hostLines.line(text));
  // Prepared words the orb presented (#38) go in the transcript once they're over, as what the
  // person actually heard: a stop or a move can cut them anywhere. Words that follow the
  // person's own move wait until that move's line is in, so the transcript keeps its order.
  const linesIn = new Set<string>();
  const waitingBeats = new Map<string, BeatsHeard[]>();
  let beatRuns = 0;
  /** How a run of beats went, for the presentation scorecard (ADR-043). */
  const beatsRecord = (o: BeatsHeard) => {
    const seg = script.segments.find((x) => x.id === o.segment);
    const inventory = seg?.stage.kind === 'site' ? anchorInventory(store.path('site')) : {};
    trace.emit('beats.heard', beatsHeardEvent(o, seg, inventory, channel.simulated));
  };
  const writeBeats = (o: BeatsHeard) => {
    const text = heardLine(o);
    if (!text) return;
    transcript.push(`Host: ${text}`);
    trace.emit('transcript.line', {
      line_id: `beats-${o.segment}-${++beatRuns}`,
      speaker: 'host',
      text,
      ...(!o.complete && !o.read && { cut_off: true }),
    });
  };
  const flushBeats = (lineId?: string) => {
    for (const [line, runs] of waitingBeats) {
      if (lineId && line !== lineId) continue;
      waitingBeats.delete(line);
      runs.forEach(writeBeats);
    }
  };
  channel.onBeatsHeard?.((o) => {
    beatsRecord(o);
    // Heard to the end: shown again, its words aren't said again.
    if (o.complete || o.read) state.presented.add(o.segment);
    if (o.afterLine && !linesIn.has(o.afterLine))
      waitingBeats.set(o.afterLine, [...(waitingBeats.get(o.afterLine) ?? []), o]);
    else writeBeats(o);
    if (!o.afterLine) hostLines.end();
  });
  // The app's own line over a card that waited quietly (ADR-102): heard, so it's in the record.
  channel.onNudge?.((n) => {
    transcript.push(`Host: ${n.said}`);
    trace.emit('meeting.nudge', { kind: n.kind, quiet_ms: n.quietMs, said: n.said });
    trace.emit('transcript.line', { line_id: 'nudge', speaker: 'host', text: n.said });
  });
  /** Prepared words the session itself starts: the host's lines wait behind them. */
  const sayOwnBeats = (segment: string, beats: Beat[]) => {
    if (!recordingChannel.sayBeats) return;
    hostLines.start();
    void recordingChannel.sayBeats(segment, beats).catch(() => hostLines.end());
  };

  const ctx: HostContext = {
    store,
    trace,
    channel: recordingChannel,
    meetingId,
    state,
    script,
    ...(opts.hostToolsLeftOut?.length && { leftOut: opts.hostToolsLeftOut }),
    ...(requestLiveEdit && { requestLiveEdit }),
    ...(channel.lookAtScreen && { lookAtScreen: () => channel.lookAtScreen!() }),
    ...(channel.onPutBack && {
      putBack: async () => {
        const offer = channel.putBackOffer;
        if (!offer) return null;
        return { change: offer, result: await putBackChange(offer, 'host') };
      },
    }),
    afterAnswer: () => {
      voice.start();
      state.turn = {};
    },
    // A recorded transcript replays what was said; it never gains lines.
    // A short lead-in ("Keeping it as is.") still lets a card's words be said (ADR-049).
    ...(channel.mode === 'live' && {
      sayIfSilent: (w: string, leadIn = LEAD_IN_WORDS) => voice.sayIfSilent(w, leadIn),
    }),
    ...(channel.mode === 'live' && {
      sayBeatsIfSilent: (segment: string, beats: Beat[], leadIn = LEAD_IN_WORDS) => {
        if (!recordingChannel.presentsBeats || !recordingChannel.sayBeats || !voice.claim(leadIn))
          return false;
        // The transcript gets what was heard when they're over (onBeatsHeard, above).
        sayOwnBeats(segment, beats);
        return true;
      },
    }),
  };
  // A decision put on stage in a response where the host hasn't said anything gets its words
  // said as the host's line (transcript, trace, caption). A response the person stopped stays
  // silent: the channel drops it.
  const voice = new ResponseVoice((words) => {
    trace.emit('transcript.line', { line_id: 'decision', speaker: 'host', text: words });
    void recordingChannel.say(words);
  });
  if (supervisor) {
    meetingJobs = new MeetingJobs({
      store,
      config,
      supervisor,
      trace,
      meetingId,
      meetingRunId: runId,
      channel: channel as Channel & JobChannel,
      hostBusy: () => busy || responding || inbox.pending > 0,
      tellHost: (text) => {
        if (!inbox.isClosed && !stopped) push({ source: 'app', text });
      },
      transcript: (line) => transcript.push(line),
      context: () => ({
        stage: state.position.describe(),
        ...(onStageText()[0] && { stageText: onStageText()[0] }),
        transcript,
        role: `${store.role().role} (mode ${store.mode().mode})`,
        images: lastImages,
      }),
      now: () => ({ stage: state.position.describe(), lastLine: [...state.heard.values()].at(-1) }),
    });
    ctx.jobs = meetingJobs;
    // The hand-off line is the app's, said as the host's line (ADR-094).
    ctx.sayLine = (words) => {
      voice.spoke(words);
      timing.words();
      trace.emit('transcript.line', { line_id: 'handoff', speaker: 'host', text: words });
      void recordingChannel.say(words);
    };
  }
  const systemPrompt =
    (opts.hostPrompt ?? loadPrompt('host.md')) +
    (channel.kind === 'transcript' ? loadPrompt('host-transcript.md') : '') +
    (opts.hostPromptExtra ? `\n\n${opts.hostPromptExtra}` : '');

  /** The sentences of the message being written, as they were handed over. */
  let aheadSentences: string[] = [];
  const floor = new Floor();
  /**
   * The kickoff's questions heard so far (B24): a later response doesn't ask one again while the
   * person is still adding to an earlier answer. Asking again is fine when they asked to hear it
   * (`asksToHearAgain`) or after the app's quiet nudge, which asks for it more simply. A question
   * they talked over still counts: on Nov 10 they cut it off three times to keep adding, and it
   * was on the captions each time.
   */
  const askedBefore: string[] = [];
  let mayAskAgain = false;
  const before = () =>
    script.kind === 'onboarding' &&
    !mayAskAgain &&
    !asksToHearAgain([...state.heard.values()].at(-1) ?? '')
      ? askedBefore.join(' ')
      : '';
  const whysFor = (sentences: string[]): (UnsaidWhy | undefined)[] =>
    floor.theirs
      ? sentences.map(() => (floor.silenced ? 'moved_on' : 'after_asking'))
      : responseWhys(
          sentences,
          state.turn.presented,
          state.turn.said ?? '',
          state.turn.cut,
          before(),
        );
  const ahead = new SentenceStream((sentence) => {
    // After words the app said for the host, only one handing-back question is said, and nothing
    // the host already said in this response is said again (ADR-049). The finished message
    // records what was dropped (below).
    aheadSentences.push(sentence);
    if (whysFor(aheadSentences).at(-1)) return;
    voice.spoke(sentence);
    timing.words();
    recordingChannel.sayAhead?.(sentence);
  });
  /** Between the host's first message for a new input and its result. */
  let responding = false;
  const responseStarts = () => {
    if (responding) return;
    responding = true;
    voice.start();
    recordingChannel.hostResponse?.();
  };
  /** One finished message from the host: what of it is said, and what's dropped (ADR-049). */
  const onFinishedMessage = (blocks: string[]) => {
    const presented = state.turn.presented;
    const full = blocks.join('\n').trim();
    const exact = unspoken(blocks, ahead.handed, ahead.handedAny);
    // The finished text doesn't continue exactly from what streamed (it came in several
    // blocks, or a block started before this message arrived): what follows the sentences
    // already handed over is still said, by count, rather than shown and never said (the
    // owner, 2026-11-01: "some text showed from Claude and Claude didn't always speak it").
    const left =
      exact === '' && aheadSentences.length ? afterHanded(full, aheadSentences.length) : exact;
    let text = full;
    let rest = left;
    let unsaid: { text: string; why: UnsaidWhy }[] = [];
    // Decided over the whole message, as the streamed sentences were.
    const sentences = speechSentences(full);
    const whys = whysFor(sentences);
    if (presented || whys.some(Boolean)) {
      const said = (i: number) => !whys[i];
      text = sentences.filter((_, i) => said(i)).join(' ');
      const handed = exact === '' ? aheadSentences.length : speechSentences(ahead.handed).length;
      if (left) rest = sentences.filter((_, i) => i >= handed && said(i)).join(' ');
      unsaid = sentences.flatMap((s, i) => (whys[i] ? [{ text: s, why: whys[i]! }] : []));
      // A question it asked hands the turn over for the rest of this response.
      if (presented && sentences.some((s, i) => said(i) && isQuestion(s))) presented.asks = true;
    }
    if (text) state.turn.said = `${state.turn.said ?? ''} ${text}`.trim();
    floor.spoke(text);
    aheadSentences = [];
    ahead.endMessage();
    // Recorded before the message's own `assistant.text`, so readers take these out of it.
    if (unsaid.length)
      trace.emit('host.unsaid', {
        ...(presented && { segment: presented.segment }),
        sentences: unsaid,
      });
    if (text) {
      // Words already streamed were counted as they went.
      if (rest === undefined || rest) voice.spoke(rest ?? text);
      timing.words();
      void recordingChannel.say(text, rest === undefined ? undefined : { rest });
    }
  };
  /** Costs of hosts that ended before this one (a fallback starts a new count). */
  let costBefore = 0;
  /**
   * Every provider's events (ADR-097), handled as session.ts handled the Agent SDK's messages
   * before the seam: the same words said, dropped and recorded, in the same order.
   */
  const onHostEvent = (e: HostEvent) => {
    opts.onHostEvent?.(e);
    timing.event(e);
    switch (e.type) {
      case 'activity':
      case 'audio':
      case 'input-end':
        markBusy();
        return;
      case 'error':
        markBusy();
        // Another host's failure hands over to Claude (runHost). Claude's own has nowhere to go:
        // the meeting stops here and says why, rather than failing the same way every turn.
        if (current.id === 'claude' && !hostTrouble) {
          hostTrouble = e.message;
          trace.emit('error', { message: e.message, where: 'host' });
          inbox.close();
        }
        return;
      case 'tool-result':
        markBusy();
        if (e.isError) floor.refused();
        // A stage move refused because the person moved on (host-tools.ts): the reply ends here.
        if (state.turn.movedOn) floor.movedOn();
        return;
      case 'response-activity':
        markBusy();
        responseStarts();
        return;
      case 'block-start':
        markBusy();
        responseStarts();
        ahead.reset();
        return;
      case 'text-delta':
        markBusy();
        responseStarts();
        ahead.push(e.text);
        return;
      case 'message':
        responseStarts();
        markBusy();
        onFinishedMessage(e.blocks);
        return;
      case 'tool-call':
        markBusy();
        responseStarts();
        floor.tool(e.name, e.args);
        return;
      case 'response-end': {
        responding = false;
        floor.end();
        // Its questions, and those of the words the app said for it, were asked (B24).
        askedBefore.push(
          ...questionsIn(state.turn.said ?? ''),
          ...questionsIn(state.turn.presented?.words ?? ''),
        );
        mayAskAgain = false;
        // The next response starts clean. Cleared here, at the end, not as the next one starts:
        // a tool can run before its message reaches us.
        state.turn = {};
        if (e.costUsd !== undefined) costSoFar = costBefore + e.costUsd;
        // A message queued during this turn (e.g. a builder completion) starts another turn, so
        // the host isn't idle yet. Otherwise wait out a short settle period before handing the
        // floor back to the person.
        busy = inbox.pending > 0;
        if (busy) return;
        settleTimer = setTimeout(() => {
          if (!busy) releaseIdle();
        }, SETTLE_MS);
        return;
      }
    }
  };

  const events = new HostEvents(onHostEvent);
  const ledger = new ToolLedger();
  const meta = (p: HostProvider) => ({
    model: p.model,
    provider: p.id,
    authMode: config.auth.mode,
    ...(baseCommit && { projectHead: baseCommit }),
    inputs: {
      meeting_id: meetingId,
      script_kind: script.kind,
      prep_status: script.prepStatus,
      ...(channel.simulated && { simulated: true }),
    },
  });
  const startHost = (p: HostProvider, takeover?: { from: HostProvider['id']; inputs: string[] }) =>
    p.run({
      trace,
      config,
      systemPrompt,
      model: p.model,
      ctx,
      root,
      meta: meta(p),
      inbox: inbox.reader(),
      events,
      streaming: Boolean(channel.sayAhead),
      noOutputMs: opts.noOutputMs ?? NO_OUTPUT_MS,
      ledger,
      testLoop: store.dev().testLoop,
      ...(choice.consented && { consented: true }),
      ...(takeover && { takeover }),
      ...(opts.onMessage && { onSdkMessage: opts.onMessage }),
    });
  /**
   * Runs the host, and when a third-party host gives up, hands the rest of the meeting to Claude
   * (ADR-097). The meeting's state never left this function: the stage, the position, decisions
   * asked and parked, background jobs and the transcript are all still here. Claude is told what
   * the other host already did and the line it never finished answering.
   */
  const runHost = async (first: Promise<HostRunResult>): Promise<RunOutcome> => {
    let r = await first;
    while (r.failover && current.id !== 'claude') {
      const f = r.failover;
      const from = current;
      costBefore += r.outcome.totalCostUsd;
      trace.emit('host.fallback', {
        from: from.id,
        to: 'claude',
        reason: f.reason,
        failures: f.failures,
        unanswered: f.unanswered.map((u) => u.id),
        actions: ledger.actions.length,
      });
      // Its words still in flight are stale now.
      events.interrupt();
      const alreadySaid = [state.turn.said, ...aheadSentences].filter(Boolean).join(' ').trim();
      responding = false;
      floor.end();
      aheadSentences = [];
      ahead.reset();
      state.turn = {};
      current = new ClaudeHostProvider(config.models.host);
      if (inbox.isClosed && !f.unanswered.length) return r.outcome;
      channel.note('Claude is hosting the rest of this meeting.');
      if (!inbox.isClosed) {
        markBusy();
        inbox.pushFirst(
          {
            source: 'app',
            text: handoverBrief({
              from: from.id,
              reason: f.reason,
              transcript,
              actions: ledger.actions,
              unanswered: f.unanswered,
              ...(alreadySaid && { alreadySaid }),
            }),
          },
          `${stateBlock()}${contextBlock()}`,
        );
      }
      r = await startHost(current, { from: from.id, inputs: f.unanswered.map((u) => u.id) });
    }
    return r.outcome;
  };

  // Start the session first so run.start is the trace's first event, then pump turns into it.
  const running = runHost(startHost(current));
  if (choice.refused)
    trace.emit('host.refused', {
      asked:
        opts.hostProvider?.id ??
        process.env.INLOOP_HOST_PROVIDER ??
        store.dev().hostProvider ??
        (choice.from === 'settings' ? config.hosts.use : 'unknown'),
      reason: choice.refused,
      from: choice.from,
    });
  // The prepared opening, said by the app (see `sayPreparedOpening`).
  const opening =
    opts.sayPreparedOpening &&
    channel.mode === 'live' &&
    channel.kind !== 'transcript' &&
    (script.author === 'model' || script.kind === 'onboarding')
      ? script.segments.find((s) => s.id === 'opening' && s.script?.trim())
      : undefined;
  let openingNote = '';
  if (opening?.script) {
    const words = opening.script.trim();
    const at = state.position.move(
      { kind: 'show', item: opening.stage, segment: opening.id },
      'app',
    );
    markShown(state, opening.id);
    state.facts.agendaShown = true;
    trace.emit('stage.show', {
      item: opening.stage,
      segment: opening.id,
      reason: 'The prepared opening, put up by the app as the meeting started',
    });
    // Speech first: it's ready, and the stage (screenshots for an overview) may take a moment.
    // With the orb presenting, its beats carry the same words, tagged so the orb moves (#38),
    // and the transcript records what was heard of them once they're over.
    const byBeats = Boolean(
      opening.beats?.length && recordingChannel.presentsBeats && recordingChannel.sayBeats,
    );
    if (byBeats && opening.beats) sayOwnBeats(opening.id, opening.beats);
    else {
      trace.emit('transcript.line', { line_id: 'L0', speaker: 'host', text: words });
      void recordingChannel.say(words);
    }
    void channel.show(opening.stage, opening.id, at?.gen).catch((err: Error) => {
      trace.emit('error', { message: err.message, where: 'prepared opening' });
    });
    openingNote = `(The meeting has started. The app opened it for you: the "${opening.id}" segment is on stage, and ${byBeats ? 'the app is saying its words for you (if the person cuts them off, you will be told what they did not hear)' : 'you said its words'}: "${words}" Don't say those again. Everything else goes as usual: answer the person's reply below out loud, and say the words of any segment you show next.)\n\n`;
  }

  // Any other live opening (a plan written by code: nothing was prepared, or the first meeting):
  // its stage goes up the moment the meeting starts, so the person sees the agenda (or the
  // charter) while Claude writes its first words, not the site (a new loop has made nothing yet)
  // and then the agenda seconds later. The host is told it's up, so it speaks at once instead of
  // spending a round trip on show_segment.
  const first =
    !opening && opts.sayPreparedOpening && channel.mode === 'live' && channel.kind !== 'transcript'
      ? script.segments.find((s) => s.id === 'opening' && s.stage.kind !== 'decision')
      : undefined;
  // Refused while the person is away from the app (ADR-083): then the host opens it as before.
  const openingAt = first
    ? state.position.move({ kind: 'show', item: first.stage, segment: first.id }, 'app')
    : null;
  const openingUp = openingAt ? first : undefined;
  if (openingUp && openingAt) {
    markShown(state, openingUp.id);
    state.facts.agendaShown = true;
    trace.emit('stage.show', {
      item: openingUp.stage,
      segment: openingUp.id,
      reason: 'The opening, put up by the app as the meeting started',
    });
    void channel.show(openingUp.stage, openingUp.id, openingAt.gen).catch((err: Error) => {
      trace.emit('error', { message: err.message, where: 'opening stage' });
    });
  }

  const pump = (async () => {
    try {
      if (channel.kind === 'transcript') {
        const turn = await channel.nextTurn();
        if (turn) push({ source: 'transcript', text: turn.text, lineId: turn.lineId }, true);
      } else if (opening && script.kind === 'onboarding' && store.info().description) {
        // A kickoff for a loop they described (ADR-105): the app said hello and how it works the
        // moment they joined, and the host goes on from what they wrote while it plays.
        push(
          {
            source: 'app',
            text: `${openingNote}(Nobody has spoken yet. The app said hello and how this works; don't say either again. Go on now, as the next sentences of the same welcome: say back in one short sentence what they wrote when they started and ask what it leaves out, then save it as the charter's "what". The plan for this part, for what they wrote: ${opening.say})`,
          },
          true,
        );
        openingNote = '';
      } else if (opening) {
        // The host's first turn is the person's reply to the opening (below).
      } else {
        push(
          {
            source: 'app',
            text: openingUp
              ? `The meeting has started and the person is here. The app has already put the "${openingUp.id}" segment (${openingUp.title}) on stage for you, so don't show it again: open the meeting by speaking now.`
              : 'The meeting has started and the person is here. Open the meeting.',
          },
          true,
        );
      }
      while (true) {
        await waitIdle();
        if (stopped || state.phase === 'ended') break;
        // Soft meter, never a hard cut-off. On a subscription it watches the plan's 5-hour window
        // (which the builder's work also uses); on an API key, this meeting's estimated spend.
        const limit = config.caps.meeting.softLimitUsd;
        const window = lastPlanUsage()?.fiveHour?.utilization;
        const subscription = billingMode(config) === 'subscription';
        const near = subscription
          ? (window ?? 0) >= config.caps.meeting.warnAt
          : costSoFar >= limit * config.caps.meeting.warnAt;
        const over = subscription ? (window ?? 0) >= 0.97 : costSoFar >= limit;
        if (!warned && near) {
          warned = true;
          trace.emit('meter.warning', {
            kind: subscription ? 'plan_window' : 'api_budget',
            total_cost_usd: costSoFar,
            limit_usd: limit,
            ...(window !== undefined && { utilization: window }),
          });
          if (subscription) {
            push({
              source: 'app',
              text: `Heads-up: ${Math.round((window ?? 0) * 100)}% of the 5-hour plan window is used. Keep the rest of the meeting short.`,
            });
            continue;
          }
        }
        if (over && !['close', 'schedule'].includes(state.phase)) {
          trace.emit('phase.transition', {
            from: state.phase,
            to: 'close',
            accepted: true,
            missing: [],
            reason: subscription ? '5-hour plan window nearly used up' : 'meeting budget used up',
            forced: true,
          });
          state.phase = 'close';
          push({
            source: 'app',
            text: subscription
              ? 'The 5-hour plan window is almost used up, and the builder needs room to work after this. Wrap up now: recap, confirm, schedule.'
              : 'The meeting budget is used up. Wrap up now: recap, confirm, schedule.',
          });
          continue;
        }
        if (channel.kind === 'transcript') break;
        const turn = await channel.nextTurn();
        if (!turn || stopped) break;
        if (turn.nudge) {
          // Quiet after the host's question (ADR-102): the app hands it its one nudge. Not the
          // person's line, so nothing goes in the transcript as theirs.
          trace.emit('meeting.nudge', {
            kind: 'question',
            quiet_ms: turn.nudge.quietMs,
            asked: turn.nudge.asked,
          });
          mayAskAgain = true;
          push({ source: 'app', text: nudgeNote(turn.nudge.asked, turn.nudge.quietMs) });
          continue;
        }
        transcript.push(`[${turn.lineId}] You: ${turn.text}`);
        state.heard.set(turn.lineId, turn.text);
        trace.emit('transcript.line', {
          line_id: turn.lineId,
          speaker: 'person',
          text: turn.text,
          ...((turn.cutOff || turn.go?.cutOff) && { interrupted: true }),
        });
        linesIn.add(turn.lineId);
        flushBeats(turn.lineId);
        state.lastTurnPin = undefined;
        if (turn.go) {
          // The app already put the section up when the person clicked, and moved the meeting's
          // position with it (position.ts); the record follows.
          const seg = turn.go.to && script.segments.find((s) => s.id === turn.go?.to?.id);
          if (seg) {
            markShown(state, seg.id);
            state.facts.agendaShown = true;
            trace.emit('stage.show', {
              item: seg.stage,
              segment: seg.id,
              reason: `The person moved the meeting (${turn.go.how})`,
            });
            startReview(
              state,
              trace,
              seg.stage,
              seg.id,
              `the person moved the meeting (${turn.go.how})`,
            );
          }
          trace.emit('meeting.skip', {
            how: turn.go.how,
            ...(turn.go.from && { from: turn.go.from.id }),
            ...(turn.go.to && { to: turn.go.to.id }),
            ...(turn.go.slide && { slide: turn.go.slide.n }),
            cut_off: turn.go.cutOff,
            ...(turn.go.open?.length && { open: turn.go.open.map((o) => o.id) }),
          });
        }
        // They cut the prepared words off: the reply answers them, and doesn't carry on with
        // what they didn't hear.
        if (turn.cutOff?.unheard)
          state.turn.cut = { unheard: turn.cutOff.unheard, asked: turn.text };
        // The app is saying the section's words for the person's move: what the host adds after
        // them is held to the same rule as after a segment it showed (ADR-049).
        if (turn.go?.said) {
          const asks = endsWithQuestion(turn.go.said);
          const goesOn = !asks && !!turn.go.to && deckGoesOn(script, turn.go.to.id);
          state.turn.presented = {
            segment: turn.go.to?.id ?? 'slide',
            title: turn.go.to?.title ?? 'the slide',
            words: turn.go.said,
            asks,
            ...(goesOn && { goesOn }),
          };
        }
        let context = turnNote(turn);
        if (turn.anchor?.pinned && turn.anchor.selector) {
          // A pin: keep a screenshot of exactly what they clicked, for the feedback and the
          // builder. The path is known now; the file lands a moment later.
          const shot = `feedback/shots/${meetingId.slice(-8)}-${turn.lineId}-desktop.png`;
          const pin = {
            page: turn.anchor.page,
            selector: turn.anchor.selector,
            ...(turn.anchor.text && { text: turn.anchor.text }),
            shot,
          };
          state.pins.set(turn.lineId, pin);
          state.lastTurnPin = turn.lineId;
          const taking = screenshotSite({
            projectDir: store.dir,
            page: pin.page,
            selector: pin.selector,
            viewports: ['desktop'],
            outDir: store.path('feedback/shots'),
            label: `${meetingId.slice(-8)}-${turn.lineId}`,
          }).catch((err: Error) => {
            delete (pin as { shot?: string }).shot;
            console.warn(`[pin] no screenshot: ${err.message}`);
          });
          pinShots.push(taking);
          context += ` (${describeAnchor(turn.anchor, shot)})`;
        } else if (turn.anchor) {
          context += ` (${describeAnchor(turn.anchor)})`;
        } else if (turn.target) {
          context += ` (pointing at ${turn.target})`;
        }
        // A screenshot from their phone (ADR-081), or frames of a live share: the host sees the
        // pictures themselves.
        const pictures = turnPictures(turn, state.screens);
        const images = pictures.images;
        context += pictures.note;
        if (images.length) lastImages = images;
        // An answer from Claude that's back: this turn is a natural point to offer it.
        context += meetingJobs?.noteForTurn() ?? '';
        push(
          {
            source: 'user',
            text: `${openingNote}${turn.text}${context}`,
            lineId: turn.lineId,
            spoken: turn.text,
            ...(images.length && { images }),
          },
          Boolean(openingNote),
        );
        openingNote = '';
      }
      // Let live edits land and the host respond to them before closing the session.
      await drain();
    } finally {
      pumpEnded = true;
      inbox.close();
    }
  })().catch((err: Error) => {
    // Supervised from the start: a channel failure ends the meeting cleanly, not the process.
    trace.emit('error', { message: err.message, where: 'meeting pump' });
    inbox.close();
  });

  const outcome = await running;
  // The host's process died under a meeting that was still going.
  // (`died`: it threw after an earlier turn's good result, which `isError` alone doesn't show.)
  if ((outcome.isError || outcome.died) && !pumpEnded && !hostTrouble)
    hostTrouble = outcome.died ?? outcome.errors[0] ?? 'Claude stopped answering.';
  // The session is over (normally, or because it failed to start). Release anything the pump is
  // waiting on. If it's blocked on the person typing, don't wait for them.
  stopped = true;
  if (settleTimer) clearTimeout(settleTimer);
  releaseIdle();
  inbox.close();
  await Promise.race([pump, new Promise((r) => setTimeout(r, 2000))]);

  // ── close out ──────────────────────────────────────────────────────────────────────────
  // Background answers back but never said go into the notes and questions.md now (this
  // meeting's commit takes them); ones still running are filed when they finish (ADR-093).
  meetingJobs?.close();
  // Beats still waiting for a line that never came in (the meeting ended first).
  flushBeats();
  // Anything still held (a run that never reported back) goes in rather than being lost.
  hostLines.flush();
  const transcriptPath = writeTranscript(store, meetingId, channel, transcript);
  const rating =
    state.phase === 'ended'
      ? await channel.rate((changed) => recordRating(store, meetingId, runId, changed))
      : null;
  if (rating) saveEvalCandidate(store.dir, meetingId, runId, rating);
  // A first meeting that Claude dropped out of before there was a plan: the next Join is the first
  // meeting again, not a regular one with nothing to show (2026-12-22).
  // So is one they left without a word: there's nothing to build from.
  const theirs = transcript.filter((l) => /^\[[^\]]+\] You: /.test(l));
  const spoke = theirs.length > 0;
  const undone =
    script.kind === 'onboarding' && (!!hostTrouble || !spoke) && !allTasks(store.readPlan()).length;
  store.upsertMeeting({
    ...store.meetings().find((m) => m.id === meetingId)!,
    status: 'held',
    ...(undone && { kickoff_unfinished: true }),
    ended_at: new Date().toISOString(),
    transcript: transcriptPath,
    ...(outcome.sessionId && { session_id: outcome.sessionId }),
    ...(rating && { rating }),
  });
  // Let pin screenshots land before the commit (bounded), and don't point feedback at one that
  // never did.
  await Promise.race([Promise.allSettled(pinShots), new Promise((r) => setTimeout(r, 15_000))]);
  store.dropMissingShots();
  // What they asked for before it stopped still gets built (the service starts it).
  if (hostTrouble && !undone) planCutOffNotes(store, meetingId);
  // They said goodbye before the plan: the next meeting still has something to show.
  if (script.kind === 'onboarding' && !undone && !askedToWait(theirs.join('\n')))
    planFirstVersion(store, meetingId);
  const feedbackCount = store.feedback().filter((f) => f.attrs.mtg === meetingId).length;
  const sha = await commit(
    root,
    `Meeting ${startedAt.slice(0, 10)}: ${feedbackCount} feedback item(s), ended in ${state.phase}`,
    { 'InLoop-Meeting': meetingId, 'InLoop-Run': runId },
  );
  if (sha)
    trace.emit('git.commit', {
      sha,
      message: `Meeting ${meetingId}`,
      trailers: { 'InLoop-Meeting': meetingId },
    });

  return {
    meetingId,
    runId,
    tracePath: trace.path,
    outcome,
    endedIn: state.phase,
    ...(hostTrouble && { hostFailed: hostTrouble }),
    transcriptPath,
    ...(sha && { commit: sha }),
    liveEditRuns,
  };
}

/**
 * Wraps a channel to record what the host says. Every method delegates with the *original*
 * channel as `this`: a prototype-based wrapper made channels that keep state between calls (the
 * app's pending choice) store it on the wrapper, so answers never arrived (Codex review, M3).
 */
export function withTranscript(channel: Channel, onSay: (text: string) => void): Channel {
  return {
    kind: channel.kind,
    mode: channel.mode,
    nextTurn: () => channel.nextTurn(),
    say: async (text, opts) => {
      onSay(text);
      await channel.say(text, opts);
    },
    ...(channel.sayAhead && { sayAhead: (sentence: string) => channel.sayAhead?.(sentence) }),
    ...(channel.hostResponse && { hostResponse: () => channel.hostResponse?.() }),
    ...(channel.prepareSpeech && {
      prepareSpeech: (text: string) => channel.prepareSpeech?.(text),
    }),
    get presentsBeats() {
      return channel.presentsBeats ?? false;
    },
    // Beats reach the transcript through `onBeatsHeard`, as what was heard, not here.
    ...(channel.sayBeats && {
      sayBeats: (segment: string, beats: Beat[]) =>
        channel.sayBeats?.(segment, beats) as Promise<BeatsHeard>,
    }),
    ...(channel.onBeatsHeard && {
      onBeatsHeard: (listener: (o: BeatsHeard) => void) => channel.onBeatsHeard?.(listener),
    }),
    show: (item, segment, gen) => channel.show(item, segment, gen),
    ...(channel.follow && { follow: (p: MeetingPosition) => channel.follow?.(p) }),
    choose: (q, options, evidence) => channel.choose(q, options, evidence),
    confirm: (summary, evidence) => channel.confirm(summary, evidence),
    rate: (onChange) => channel.rate(onChange),
    note: (text) => channel.note(text),
    // Left out, the host never got `ask_for_folder` in a real meeting (Codex review, #139).
    ...(channel.askFolder && { askFolder: (what: string) => channel.askFolder!(what) }),
  };
}

export function renderScript(script: MeetingScript): string {
  const lines: string[] = [];
  if (script.story) lines.push(`How this meeting should go: ${script.story}`, '');
  let section: string | undefined;
  for (const s of script.segments) {
    if (s.section && s.section !== section) {
      section = s.section;
      lines.push(`### ${section}`);
    }
    const words = s.script ? ` Words: "${s.script}"` : ` ${s.say}`;
    const note = s.script && s.say !== s.script ? ` (Note: ${s.say})` : '';
    lines.push(
      `- [${s.id}] ${s.title} (stage: ${s.stage.kind}).${words}${note}${s.prompt ? ` Ask: "${s.prompt}"` : ''}${s.receipt ? ` Receipt: ${s.receipt}` : ''}`,
    );
    for (const [option, b] of Object.entries(s.branches ?? {})) {
      lines.push(
        `    if ${option}: say "${b.say}"${b.next ? `, then show_segment("${b.next}")` : ''}${b.ask ? `, then ask "${b.ask}"` : ''}. For the plan: ${b.note}`,
      );
    }
  }
  return lines.join('\n');
}

function writeTranscript(
  store: ProjectStore,
  meetingId: string,
  channel: Channel,
  lines: string[],
): string {
  const date = new Date().toISOString().slice(0, 10);
  let rel = `transcripts/${date}.md`;
  for (let n = 2; existsSync(store.path(rel)); n++) rel = `transcripts/${date}-${n}.md`;
  const body =
    channel.kind === 'transcript' && 'lines' in channel
      ? (channel as unknown as { lines: { lineId: string; speaker: string; text: string }[] }).lines
          .map((l) => `[${l.lineId}] ${l.speaker}: ${l.text}`)
          .join('\n')
      : lines.join('\n');
  store.write(rel, `# Meeting ${meetingId}\n\n${body}\n`);
  return rel;
}

/** A bad rating is a candidate eval case for M2: the meeting, its trace, and the note. */
/**
 * A rating changed after the meeting was written down (the person tapped another score on the
 * After card): it replaces the meeting's rating, never adds a second one, and the eval candidate
 * follows it (kept for a low score, gone for a good one).
 */
export function recordRating(
  store: ProjectStore,
  meetingId: string,
  runId: string,
  rating: { score: number; note: string },
): void {
  const meeting = store.meetings().find((m) => m.id === meetingId);
  if (!meeting) return;
  store.upsertMeeting({ ...meeting, rating });
  saveEvalCandidate(store.dir, meetingId, runId, rating);
}

/** A low rating makes the meeting an eval candidate; a better one, given later, takes it back. */
function saveEvalCandidate(
  projectDir: string,
  meetingId: string,
  runId: string,
  rating: { score: number; note: string },
) {
  const dir = join(inloopHome(), '.inloop', 'eval-candidates');
  const file = join(dir, `${meetingId}.json`);
  if (rating.score > 2) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${JSON.stringify({ projectDir, meetingId, runId, rating }, null, 2)}\n`);
}

/**
 * A turn's pictures as image blocks, and the note that tells the host about them: a screenshot
 * the person sent (ADR-081), and frames of a live share of their screen. Each id read is added to
 * `screens`, so show_on_stage can point at it. A picture that can't be read is left out.
 */
export function turnPictures(
  turn: Pick<UserTurn, 'screen' | 'screens'> & { text?: string },
  screens?: Set<string>,
): { images: NonNullable<InboxMessage['images']>; note: string } {
  const images: NonNullable<InboxMessage['images']> = [];
  let note = '';
  const read = (id: string, path: string): boolean => {
    try {
      images.push({ id, mediaType: 'image/jpeg', data: readFileSync(path).toString('base64') });
      screens?.add(id);
      return true;
    } catch (err) {
      console.warn(`[screen] can't read ${id}: ${(err as Error).message}`);
      return false;
    }
  };
  if (turn.screen && read(turn.screen.id, turn.screen.path)) note += screenNote(turn.screen);
  const frames = (turn.screens ?? []).filter((f) => read(f.id, f.path));
  if (frames.length) note += liveScreenNote(frames, turn.text === QUIET_SCREEN_TEXT);
  return { images, note };
}

const FRAME_WHEN: Record<NonNullable<LiveFrame['why']>, string> = {
  'speech-start': 'as they started talking',
  'turn-end': 'as they finished',
  changed: 'when it changed',
  asked: 'when you asked',
};

/**
 * What the host is told with frames from a live share of the person's phone screen: which is
 * which, and how to point. Short: it comes with every such turn.
 */
export function liveScreenNote(frames: Pick<LiveFrame, 'id' | 'why'>[], quiet = false): string {
  const one = (f: Pick<LiveFrame, 'id' | 'why'>) =>
    `${f.why ? `${FRAME_WHEN[f.why]}, ` : ''}id ${f.id}`;
  const which =
    frames.length === 1
      ? `a frame of their phone's screen, live (${one(frames[0]!)})`
      : `frames of their phone's screen, live: ${frames.map((f, i) => `${i + 1} ${one(f)}`).join('; ')}`;
  const last = frames.at(-1)!.id;
  // A quiet update: nothing was said, so a reply interrupts them.
  const hush = quiet
    ? " They said nothing: speak only if it's worth interrupting them for, in one short line; otherwise reply with nothing."
    : '';
  return ` (${which}. The latest is on stage.${hush} To point: show_on_stage {"kind":"screen","id":"${last}","box":{"x":…,"y":…,"w":…,"h":…}}, fractions from its top left.)`;
}

/** What the host is told with a screenshot the person sent (ADR-081). */
export function screenNote(s: { id: string; width?: number; height?: number }): string {
  const size = s.width && s.height ? `, ${s.width}×${s.height}` : '';
  return ` (they sent a screenshot of their phone's screen; it's on stage now as "Your screen", id ${s.id}${size}. Say what you see that matters to the work. To point at part of it, show_on_stage {"kind":"screen","id":"${s.id}","box":{"x":…,"y":…,"w":…,"h":…}} with fractions of the picture from its top left.)`;
}

/** What the person sees when the host has said nothing for a while (B8). */
export const STALL_NOTE = 'Still waiting on Claude. Your connection may be slow.';

/**
 * A dropped or slow connection mid-meeting only showed "Thinking…" (B8). When the host stalls
 * (`host.stall`: no words and no tool call for `noOutputMs`), say so on screen. The provider
 * records one stall per input, so this is at most one note per stuck input.
 */
export function stallNotes(channel: Channel) {
  return (e: { type: string }) => {
    if (e.type === 'host.stall') channel.note(STALL_NOTE, { show: true });
  };
}
