import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { writeInvite } from '../calendar/invite.js';
import { addSharedMemory, forgetSharedMemory } from '../project/brain.js';
import { CHARTER_CAPS, CHARTER_PARTS, type Charter, filledParts } from '../project/charter.js';
import { folderGlance, sharedFolders } from '../project/folders.js';
import { choiceQuestion, saveLoopAnswer } from '../project/loop-answers.js';
import { isMode, MODE_INFO, MODES, modeChip, modeGuidance } from '../project/modes.js';
import {
  INVOLVE_INFO,
  INVOLVES,
  isRole,
  isStep,
  ROLE_INFO,
  ROLES,
  type RoleSetting,
  roleGuidance,
  STEP_INFO,
  STEPS,
} from '../project/roles.js';
import { OWN_LOOP_CAPS, type ProjectStore, STANDARD_CAPS } from '../project/store.js';
import type { TraceWriter } from '../trace/writer.js';
import { askForVisual } from '../visual/keeper.js';
import { setSayAs } from '../voice/say-as.js';
import { isBareAgreement } from './agreement.js';
import type { Channel, ScreenLook } from './channels.js';
import { EXPLAINER_SCRIPT } from './explainer.js';
import {
  completes,
  holdsForQuestion,
  type KickoffAnswer,
  nextPart,
  roleHeard,
  walkNote,
} from './kickoff-walk.js';
import type { MeetingJobs } from './meeting-jobs.js';
import {
  canTransition,
  confirmationBlocker,
  type MeetingFacts,
  PHASES,
  type Phase,
  pathTo,
} from './phase.js';
import { type MeetingPosition, pageOfItem } from './position.js';
import type { PutBackChange, PutBackResult } from './put-back.js';
import {
  beatsWithPrompt,
  type CutOff,
  contentWords,
  deckGoesOn,
  endsWithQuestion,
  isQuestion,
  type Presented,
} from './repeats.js';
import { speechSentences } from './speech-stream.js';
import { type Beat, type MeetingScript, type StageItem, StageItemSchema } from './stage.js';
import { onTheirClock } from './their-clock.js';

/**
 * The host's tools. It has no file or shell access: everything it does goes through these, and
 * each one requires a `reason` that lands in the trace.
 *
 * Tools that record what the *person* decided (ask_decision, request_confirmation) don't take the
 * model's word for it: the channel captures the answer from real input, or, for a recorded
 * transcript, checks the cited line was said by the person.
 */

export interface MeetingState {
  phase: Phase;
  facts: MeetingFacts;
  /** What's on stage: the one owner of meeting position (position.ts). */
  position: MeetingPosition;
  liveEdits: Map<string, { instruction: string; status: 'queued' | 'done' | 'failed' }>;
  /** Pins the person dropped, by transcript line: what they clicked and its screenshot. */
  pins: Map<string, { page: string; selector: string; text?: string; shot?: string }>;
  /** Screenshots the person sent from their phone in this meeting, by id (ADR-081). */
  screens?: Set<string>;
  /** The latest line's pin, if it had one: feedback captured now is about that. */
  lastTurnPin?: string;
  /** What the person said, by line id, so a tool that acts on their words can check them. */
  heard: Map<string, string>;
  /** The host's current response (reset as it starts one): the segment the app presented in it. */
  turn: {
    presented?: Presented;
    /** What the host itself has said in this response, so it isn't said twice. */
    said?: string;
    /** The person cut prepared words off: this reply answers them and doesn't carry on. */
    cut?: CutOff;
    /** A stage move was refused because the person moved on: the rest of the reply isn't said. */
    movedOn?: boolean;
  };
  /** The segment whose stage is up, when a segment put it there. */
  stageSegment?: string;
  /** Segments shown so far, in order, each once: the host is told where the meeting has been. */
  shown: string[];
  /** Segments whose prepared words were heard to the end: shown again, they aren't said again. */
  presented: Set<string>;
  /** Decisions asked in this meeting, by segment id (or question): how often, and the answer. */
  asks: Map<string, { question: string; asked: number; choice?: string }>;
  /** Kickoff parts answered in this meeting (ADR-102): the app walks on past them. */
  kickoffDone?: Set<string>;
}

/** Lowercase words only, so a quote matches its line despite punctuation and spacing. */
const words = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The role in a few words, for a tool result: "an intern, a small step, approve each piece". */
function roleLine(r: RoleSetting): string {
  return `${ROLE_INFO[r.role].label.toLowerCase()}, ${STEP_INFO[r.step].label.toLowerCase()}, they decide: ${INVOLVE_INFO[r.involve].label.toLowerCase()}`;
}

/** One part of the charter, for `save_charter`. */
const part = (what: string) => z.string().max(CHARTER_CAPS.field).optional().describe(what);

/**
 * The line where the person said `quote`: the cited one if it holds the quote, otherwise any
 * line of theirs that does. Undefined when they never said it.
 */
export function findQuote(
  heard: Map<string, string>,
  quote: string,
  lineId?: string,
): string | undefined {
  const q = words(quote);
  if (q.length < 2) return undefined;
  const says = (id: string) => words(heard.get(id) ?? '').includes(q);
  if (lineId && says(lineId)) return lineId;
  return [...heard.keys()].find(says);
}

/** Records that a segment is on stage. */
export function markShown(state: MeetingState, segment: string | undefined): void {
  state.stageSegment = segment;
  if (segment && !state.shown.includes(segment)) state.shown.push(segment);
}

/**
 * The work going up moves the meeting from its opening to review (ADR-050). The app owns the
 * phases, and this move it can see for itself: a change, a page or a slide on stage after the
 * opening is the review. Left to the host, it was a bookkeeping call that a host presenting with
 * the orb (one segment per reply, then the person's turn) kept leaving out, so a whole deck
 * walkthrough ended "in the opening". True when it moved.
 */
export function startReview(
  state: MeetingState,
  trace: TraceWriter,
  item: StageItem,
  segment: string | undefined,
  why: string,
): boolean {
  if (state.phase !== 'opening' || segment === 'opening') return false;
  if (item.kind !== 'site' && item.kind !== 'before_after') return false;
  if (!canTransition('opening', 'review', state.facts).ok) return false;
  state.phase = 'review';
  trace.emit('phase.transition', {
    from: 'opening',
    to: 'review',
    accepted: true,
    missing: [],
    reason: `The work went on stage (${why})`,
    forced: true,
  });
  return true;
}

/**
 * A decision as said aloud: its question, then its options, so someone listening hears what they
 * can pick, not only the card (ADR-049). Long options are left to the card.
 */
export function withOptions(question: string, options: { label: string }[]): string {
  const labels = options.map((o) => o.label.trim().replace(/[.?!]+$/, ''));
  if (labels.length < 2 || labels.join(' ').split(/\s+/).length > 24) return question;
  const list = `${labels.slice(0, -1).join(', ')}${labels.length > 2 ? ',' : ''} or ${labels.at(-1)}`;
  return `${question.trim()} ${list.charAt(0).toUpperCase()}${list.slice(1)}.`;
}

/**
 * Two wordings of one question: at least two meaning words shared, and most of the shorter one's.
 * One shared word ("keep") isn't enough: "Keep the photo?" isn't "Keep the hours?" (Codex review).
 */
function sameAsk(a: string, b: string): boolean {
  const x = new Set(contentWords(a));
  const y = new Set(contentWords(b));
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared >= 2 && shared / Math.min(x.size, y.size) >= 0.6;
}

/**
 * With the orb, one thing at a time (ADR-049): once the app presented a segment in this response,
 * its words are still being said and it's the person's turn next. Putting something else up now
 * would pull the stage out from under those words, or stack a second ask on the first.
 */
function busyWith(state: MeetingState, segment?: string): string | undefined {
  const p = state.turn.presented;
  if (!p || p.segment === segment) return undefined;
  return `Not shown: "${p.title}" was just presented in this reply, its words are still being said, and it's the person's turn next. Put this up after they answer.`;
}

/**
 * The kickoff walks itself (ADR-102): `answer` was just recorded. When it completes the part on
 * stage, the next part nobody has seen goes up and the host is told to bridge to it; the text
 * returned goes on the end of the tool's result ('' when nothing moved). Live kickoffs only.
 */
/** How many words of the host's own may come before the app asks a kickoff part (ADR-105). */
const KICKOFF_LEAD_IN = 30;

export async function walkOn(ctx: HostContext, answer: KickoffAnswer): Promise<string> {
  const { state, script, channel, trace } = ctx;
  if (script?.kind !== 'onboarding' || channel.mode !== 'live') return '';
  const current = state.position.get().segment ?? state.stageSegment;
  state.kickoffDone ??= new Set();
  const done = state.kickoffDone;
  for (const seg of script.segments) if (completes(seg, answer, current)) done.add(seg.id);
  if (!current || !done.has(current)) return '';
  const next = nextPart(script, current, done, state.shown);
  if (!next || busyWith(state, next.id)) return '';
  const said = state.turn.said ?? '';
  const asked = speechSentences(said).some(isQuestion);
  // A question of its own on stage (a card, a question) would clash with the one just asked; the
  // charter card is the same card with another part lit, so it may follow the question.
  if (asked && next.stage.kind !== 'charter') return holdsForQuestion(next);
  const at = state.position.move({ kind: 'show', item: next.stage, segment: next.id }, 'host');
  if (!at) return '';
  markShown(state, next.id);
  state.facts.agendaShown = true;
  const from = script.segments.find((s) => s.id === current)?.title ?? current;
  trace.emit('stage.show', {
    item: next.stage,
    segment: next.id,
    reason: `The app moved the kickoff on: "${from}" was answered`,
  });
  await channel.show(next.stage, next.id, at.gen);
  if (asked) return walkNote(next, { asked });
  // Its prepared words (ADR-105): the app asks the next part's question itself, at once, so the
  // host only acknowledges the answer. The orb presents them as beats; otherwise they're said as
  // the host's line. A decision without words of its own says its question and options.
  // A role just picked on its card is said back first, in a line the app knows.
  const heard =
    answer.kind === 'role'
      ? roleHeard(ctx.store.role().role)
      : answer.kind === 'step'
        ? `${STEP_INFO[ctx.store.role().step].label}, then.`
        : '';
  const prepared = beatsWithPrompt(next);
  const beats =
    heard && prepared.length ? [{ id: 'heard', say: heard.trim() }, ...prepared] : prepared;
  const words =
    beats.map((b) => b.say).join(' ') ||
    (next.stage.kind === 'decision'
      ? next.script?.trim() || withOptions(next.stage.question, next.stage.options)
      : '');
  // The host's acknowledgement of their answer comes first, in their words, so it may run longer
  // than the usual short lead-in (a 15-word read-back of their goals left the host asking).
  const spoken = words
    ? beats.length && ctx.sayBeatsIfSilent?.(next.id, beats, KICKOFF_LEAD_IN)
      ? true
      : Boolean(ctx.sayIfSilent?.(words, KICKOFF_LEAD_IN))
    : false;
  // Either way the app's words are this reply's last: what the host writes after them is held
  // to the rules for prepared words (ADR-049), and nothing else goes up until they answer.
  // Said as the host's line (no orb), its words were heard as they were said: showing the part
  // again mustn't ask them twice (the orb's beats are marked heard when they finish).
  if (spoken && !(beats.length && channel.presentsBeats)) state.presented.add(next.id);
  if (spoken) {
    state.turn.presented = {
      segment: next.id,
      title: next.title,
      words,
      // Every prepared kickoff part hands the turn over.
      asks: true,
    };
  }
  // The part after it is made into speech now, while they answer this one.
  const after = nextPart(script, next.id, done, [...state.shown, next.id]);
  const afterWords =
    after &&
    beatsWithPrompt(after)
      .map((b) => b.say)
      .join(' ');
  if (afterWords) channel.prepareSpeech?.(afterWords);
  return walkNote(next, { asked, ...(spoken && { saying: words }) });
}

export interface HostContext {
  store: ProjectStore;
  trace: TraceWriter;
  channel: Channel;
  meetingId: string;
  state: MeetingState;
  /** The prepared script; `show_segment` puts a segment's stage up by id. */
  script?: MeetingScript;
  /**
   * Live meetings: says `words` as the host's line if the host has said no more than a short
   * lead-in in this response (and didn't ask a question itself), so a decision or a recap never
   * appears in silence. True when it spoke.
   */
  sayIfSilent?: (words: string, leadIn?: number) => boolean;
  /**
   * The orb presenter (#38): says a segment's prepared beats, word for word, if the host has said
   * nothing yet in this response. True when it did.
   */
  sayBeatsIfSilent?: (segment: string, beats: Beat[], leadIn?: number) => boolean;
  /**
   * Put it back (#29): undoes what's offered on stage now (the before/after up, the live edit just
   * made, or a put-back to bring back), as a new version. Null when nothing is offered. Absent
   * when the channel can't show it.
   */
  putBack?: () => Promise<{ change: PutBackChange; result: PutBackResult } | null>;
  /**
   * The person just answered a card (a decision or a confirmation): what follows is a new exchange,
   * so the app may say the next card's words, and the host's next lines aren't held against the
   * words said before the answer (ADR-049).
   */
  afterAnswer?: () => void;
  /**
   * The person's phone shares its screen live: asks it for its latest frame and waits a few
   * seconds (`look_at_screen`). Absent when the channel can't.
   */
  lookAtScreen?: () => Promise<ScreenLook>;
  /**
   * Background jobs (ADR-093): the host hands questions to a Claude worker. Absent for a
   * recorded transcript.
   */
  jobs?: MeetingJobs;
  /** Tools not offered in this meeting (the bench's fewer-tools experiment; never the app). */
  leftOut?: string[];
  /** Says a line the app wrote for the host (the hand-off), now, as the host's line. */
  sayLine?: (words: string) => void;
  /** Starts a live edit in the background. Absent when live edits aren't available. */
  requestLiveEdit?: (req: {
    instruction: string;
    feedbackIds: string[];
    taskId?: string;
  }) => string;
}

const reason = z
  .string()
  .min(3)
  .describe('One line: why, tied to what is on stage or what the person said');
const lineId = z
  .string()
  .optional()
  .describe('Transcript line id (e.g. "L12") where the person said this');
/** What the host hears back after putting up the explainer: the words, and the way back. */
export const EXPLAINER_RESULT = `On stage: how In the Loop works. Say this, lightly in your own words: "${EXPLAINER_SCRIPT}" Then ask if they're ready to carry on, and put back what was on stage before.`;

/** `show_on_stage`, apart from its MCP wrapper. Returns what the host hears back. */
export async function showOnStage(
  ctx: Pick<HostContext, 'state' | 'trace' | 'channel'>,
  item: StageItem,
  why: string,
): Promise<string> {
  // Only a screenshot they really sent: the host can't make one up.
  if (item.kind === 'screen' && !ctx.state.screens?.has(item.id)) return NO_SCREEN;
  // The person outranks the host: while they have the floor, it stays as they left it.
  const at = ctx.state.position.move({ kind: 'show', item }, 'host');
  if (!at) {
    ctx.state.turn.movedOn = true;
    return MOVED_ON;
  }
  // The explainer is a detour, not the meeting's opening: it doesn't count as the agenda.
  if (item.kind !== 'explainer') ctx.state.facts.agendaShown = true;
  ctx.trace.emit('stage.show', { item, reason: why });
  await ctx.channel.show(item, undefined, at.gen);
  startReview(ctx.state, ctx.trace, item, undefined, why);
  return item.kind === 'explainer' ? EXPLAINER_RESULT : 'On stage.';
}

/** `look_at_screen` when the phone isn't sharing its screen. */
export const NOT_SHARING = "They aren't sharing their screen right now.";
/** `look_at_screen` when the phone's frame didn't come. */
export const SCREEN_LATE = "Their phone didn't send the screen in time.";

type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

/** `look_at_screen`, apart from its MCP wrapper: the picture and a line on it, or why not. */
export async function lookAtScreen(
  ctx: Pick<HostContext, 'state' | 'lookAtScreen'>,
): Promise<{ content: ToolContent[] }> {
  const r = ctx.lookAtScreen
    ? await ctx.lookAtScreen()
    : ({ ok: false, why: 'not-sharing' } as const);
  if (!r.ok) return ok(r.why === 'timeout' ? SCREEN_LATE : NOT_SHARING);
  let data: string;
  try {
    data = readFileSync(r.screen.path).toString('base64');
  } catch {
    return ok(SCREEN_LATE);
  }
  // Only a frame that really came can be pointed at (show_on_stage checks).
  ctx.state.screens?.add(r.screen.id);
  const id = r.screen.id;
  return {
    content: [
      { type: 'image', data, mimeType: 'image/jpeg' },
      {
        type: 'text',
        text: `Their screen now, id ${id}, on stage. To point: show_on_stage {"kind":"screen","id":"${id}","box":{"x":…,"y":…,"w":…,"h":…}}, fractions from its top left.`,
      },
    ],
  };
}

/** A screen item whose id the person never sent. */
export const NO_SCREEN = 'No screenshot with that id in this meeting.';
const ok = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
/** A host move refused because the person has the floor (position.ts). */
const MOVED_ON =
  'Not shown: the person moved the meeting on themselves, or stopped you. That is fine and nothing is wrong. Say nothing about it (never mention a tool, or that something could not be shown): end your reply here, and answer their next turn when it comes.';
const fail = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true });

const PlanOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_title'), title: z.string() }),
  z.object({
    op: z.literal('set_goal'),
    text: z.string().describe('The brief: who it’s for, what it must do, what done looks like'),
  }),
  z.object({ op: z.literal('add_phase'), title: z.string() }),
  z.object({
    op: z.literal('add_task'),
    phase: z.string(),
    text: z.string().describe('One concrete, checkable change'),
    feedback_ids: z.array(z.string()).optional(),
  }),
  z.object({ op: z.literal('edit_task'), task_id: z.string(), text: z.string() }),
  z.object({ op: z.literal('drop_task'), task_id: z.string() }),
]);

export function hostServer(ctx: HostContext) {
  return createSdkMcpServer({
    name: 'host',
    version: '1.0.0',
    alwaysLoad: true,
    tools: hostTools(ctx).filter((t) => !ctx.leftOut?.includes(t.name)),
  });
}

/**
 * Each host tool's bare name → its MCP name (ADR-100). The prompts and the app's own messages
 * name tools bare ("call share_result"), and Haiku and Sonnet hosts sometimes call them that way:
 * the SDK answered "No such tool available: advance_phase", and the host spent a round trip of
 * dead air retrying (host lab, 2026-11-02: 25 of 959 calls in 60 meetings, across 15 tools). The
 * SDK routes an aliased name to the real tool, so the bare call simply works.
 */
export function hostToolAliases(ctx: HostContext): Record<string, string> {
  return Object.fromEntries(
    hostTools(ctx)
      .filter((t) => !ctx.leftOut?.includes(t.name))
      .map((t) => [t.name, `mcp__host__${t.name}`]),
  );
}

/** The host's tools, as a list (tests call their handlers directly). */
export function hostTools(ctx: HostContext) {
  const { store, trace, channel, state, meetingId } = ctx;
  const syncRevision = () => {
    state.facts.currentPlanRevision = store.planRevision();
  };

  return [
    tool(
      'show_on_stage',
      'Put something on the stage: the site (optionally pointing at one element), a before/after, an agenda, a decision with options, a question, a short slide, text, or the explainer of how In the Loop works. Show before you talk about it.',
      { item: StageItemSchema, reason },
      async (args) => {
        const busy = busyWith(state);
        if (busy) return fail(busy);
        const said = await showOnStage(ctx, args.item, args.reason);
        if (said === NO_SCREEN) return fail(said);
        if (said !== MOVED_ON) markShown(state, undefined);
        return ok(said);
      },
    ),

    tool(
      'show_segment',
      'Put a segment from the meeting script on stage by its id (e.g. "opening" for the overview of what changed, or a "change-…" id for that change’s before and after). Prefer this over building the same item with show_on_stage.',
      { segment_id: z.string(), reason },
      async (args) => {
        const seg = ctx.script?.segments.find((s) => s.id === args.segment_id);
        if (!seg) {
          const ids = ctx.script?.segments.map((s) => s.id).join(', ') || 'none';
          return fail(`No segment "${args.segment_id}". Segments: ${ids}.`);
        }
        const busy = busyWith(state, seg.id);
        if (busy) return fail(busy);
        // Already up as it is (the app put the opening up as the meeting started): drawing it
        // again would only flash the same stage on the Mac and the phone.
        const now = state.position.get();
        if (
          now.segment === seg.id &&
          JSON.stringify(now.item) === JSON.stringify(seg.stage) &&
          !now.slide &&
          (!now.page || now.page === pageOfItem(seg.stage)) &&
          !beatsWithPrompt(seg).length
        )
          return ok(`Already on stage: ${seg.title}.`);
        const at = state.position.move({ kind: 'show', item: seg.stage, segment: seg.id }, 'host');
        if (!at) {
          state.turn.movedOn = true;
          return ok(MOVED_ON);
        }
        markShown(state, seg.id);
        state.facts.agendaShown = true;
        trace.emit('stage.show', { item: seg.stage, segment: seg.id, reason: args.reason });
        await channel.show(seg.stage, seg.id, at.gen);
        startReview(state, trace, seg.stage, seg.id, args.reason);
        const beats = beatsWithPrompt(seg);
        const words = beats.map((b) => b.say).join(' ');
        // Heard already (presented earlier, or the person stepped to it): not said twice.
        if (beats.length && state.presented.has(seg.id))
          return ok(
            `On stage again: ${seg.title}. They heard its words earlier ("${words}"), so don't present it again: say only what answers them, in a sentence or two.`,
          );
        // The orb presents a prepared segment itself, word for word, pointing as it goes.
        // In a kickoff the host's read-back of their answer may come first (ADR-105).
        const leadIn = ctx.script?.kind === 'onboarding' ? KICKOFF_LEAD_IN : undefined;
        const presented = beats.length && ctx.sayBeatsIfSilent?.(seg.id, beats, leadIn);
        if (presented) {
          const asks = endsWithQuestion(words);
          const goesOn = !asks && deckGoesOn(ctx.script, seg.id);
          state.turn.presented = {
            segment: seg.id,
            title: seg.title,
            words,
            asks,
            ...(goesOn && { goesOn }),
          };
          const next =
            seg.stage.kind === 'decision'
              ? `Now call ask_decision with segment_id "${seg.id}".`
              : goesOn
                ? 'The deck goes on with the next slide when they say so: say nothing more in this reply, not even a question (tools that record things, like capture_feedback, are fine).'
                : asks
                  ? "They end with the question, so it's the person's turn: say nothing more in this reply (tools that record things, like advance_phase or capture_feedback, are fine)."
                  : "Don't repeat or sum them up. If it needs handing back, one short question that isn't in them, then stop: show nothing else until they answer.";
          return ok(
            `On stage: ${seg.title}. Its words are being said for you, word for word (if the person cuts them off, you'll be told what they didn't hear): "${words}" ${next}`,
          );
        }
        // Without the orb, a kickoff part's prepared question is still the app's to say.
        if (seg.stage.kind !== 'decision' && words && leadIn && ctx.sayIfSilent?.(words, leadIn)) {
          state.presented.add(seg.id);
          state.turn.presented = { segment: seg.id, title: seg.title, words, asks: true };
          return ok(
            `On stage: ${seg.title}. The app is asking its question for you: "${words}" It's their turn now: say nothing more in this reply (tools that record things are fine).`,
          );
        }
        if (seg.stage.kind !== 'decision')
          return ok(
            words
              ? `On stage: ${seg.title}. Its prepared words weren't said for you: present it with them, lightly adapted, not an account of your own: "${words}"`
              : `On stage: ${seg.title}.`,
          );
        const said = seg.script?.trim() || withOptions(seg.stage.question, seg.stage.options);
        const spoke = Boolean(ctx.sayIfSilent?.(said, leadIn));
        // Its words were the reply's question: nothing of the host's own may follow them.
        if (spoke)
          state.turn.presented = { segment: seg.id, title: seg.title, words: said, asks: true };
        return ok(
          spoke
            ? `On stage: ${seg.title}. It's a decision, and its words are being said for you: "${said}" Now call ask_decision with segment_id "${seg.id}".`
            : `On stage: ${seg.title}. It's a decision: say the words, then call ask_decision with segment_id "${seg.id}".`,
        );
      },
    ),

    tool(
      'capture_feedback',
      'Record one piece of feedback from the person, in their words, tied to what was on stage. One call per distinct point.',
      {
        text: z.string().min(3),
        target: z
          .string()
          .optional()
          .describe('What it’s about: a CSS selector, page, or segment id'),
        replaces: z
          .array(z.string())
          .optional()
          .describe(
            'Earlier feedback ids this changes, when the person changed their mind. Feedback otherwise stands for every later version (ADR-058).',
          ),
        line_id: lineId,
        reason,
      },
      async (args) => {
        if (isBareAgreement(args.text)) {
          return fail(
            'That is agreement, not feedback about the work. Use request_confirmation for a yes.',
          );
        }
        // A pin the person dropped makes the feedback precise: its element, page and screenshot.
        // A cited line uses its own pin or none; only uncited feedback takes the latest pin.
        const pinLine = args.line_id
          ? state.pins.has(args.line_id)
            ? args.line_id
            : undefined
          : state.lastTurnPin;
        const pin = pinLine ? state.pins.get(pinLine) : undefined;
        const onStage = state.position.get().item;
        const target =
          args.target ??
          pin?.selector ??
          (onStage?.kind === 'site'
            ? (onStage.selector ?? state.position.get().page ?? onStage.page ?? 'site')
            : undefined);
        const fb = store.addFeedback({
          text: args.text,
          meetingId,
          ...(target && { target }),
          ...(pin && { page: pin.page }),
          ...(pin?.shot && { shot: pin.shot }),
          ...((args.line_id ?? pinLine) && { lineId: args.line_id ?? pinLine }),
          ...(args.replaces?.length && { replaces: args.replaces }),
        });
        return ok(`Captured ${fb.id}${pin ? ', with the pinned element and its screenshot' : ''}.`);
      },
    ),

    tool(
      'update_plan',
      'Change plan.md: set the title or goal, add phases, or add, edit or drop tasks. Link tasks to the feedback that caused them. Returns new task ids.',
      {
        ops: z.array(PlanOpSchema).min(1),
        summary: z.string().describe('What changed, in one line'),
        reason,
      },
      async (args) => {
        try {
          const { added, revision } = store.updatePlan(args.ops, args.summary);
          state.facts.planUpdated = true;
          syncRevision();
          return ok(
            `Plan updated (revision ${revision}).${added.length ? ` New tasks: ${added.join(', ')}.` : ''}`,
          );
        } catch (err) {
          return fail((err as Error).message);
        }
      },
    ),

    tool(
      'queue_question',
      'Save a question for later, when it can’t be answered now. It goes on the next agenda.',
      { text: z.string().min(5), reason },
      async (args) => ok(`Queued ${store.addQuestion(args.text, meetingId).id}.`),
    ),

    ...(ctx.jobs ? jobTools(ctx, ctx.jobs) : []),

    tool(
      'answer_question',
      'Record the person’s answer to an open question (from questions.md).',
      { question_id: z.string(), answer: z.string(), line_id: lineId, reason },
      async (args) => {
        try {
          store.answerQuestion(args.question_id, args.answer);
          return ok(`Recorded the answer to ${args.question_id}.`);
        } catch (err) {
          return fail((err as Error).message);
        }
      },
    ),

    tool(
      'ask_decision',
      'Offer the person a choice (2–4 options, labeled A, B, …) and record what they pick. They can click or say it. Live, this waits for their answer. For a decision in the meeting plan, pass its segment_id instead of question and options; you get back what was planned for their answer. For a transcript, give line_id and option_id for where they chose.',
      {
        segment_id: z
          .string()
          .optional()
          .describe(
            'A decision segment from the meeting plan; then question and options come from it',
          ),
        question: z.string().optional(),
        options: z
          .array(
            z.object({
              id: z.string(),
              label: z.string(),
              detail: z.string().optional(),
              page: z.string().optional(),
            }),
          )
          .min(2)
          .max(5)
          .optional(),
        line_id: lineId,
        option_id: z
          .string()
          .optional()
          .describe('Transcript mode only: the option the person chose'),
        decide_anyway: z
          .boolean()
          .optional()
          .describe(
            'Only for a decision parked while Claude looks something up: the person wants to decide now anyway',
          ),
        reason,
      },
      async (args) => {
        // The person already moved the meeting on in this reply (a refused stage move): the
        // reply has ended, so no card is asked and nothing said for it.
        if (state.turn.movedOn) return ok(MOVED_ON);
        // A planned decision on stage, still open, is asked as planned when the host words it
        // again its own way: two cards for one question read as two asks (ADR-049).
        const onStage = state.position.get().item;
        const segmentId =
          args.segment_id ??
          (onStage?.kind === 'decision' &&
          state.stageSegment &&
          !args.option_id &&
          !state.asks.get(state.stageSegment)?.choice &&
          sameAsk(args.question ?? '', onStage.question)
            ? state.stageSegment
            : undefined);
        const seg = segmentId ? ctx.script?.segments.find((s) => s.id === segmentId) : undefined;
        if (args.segment_id && seg?.stage.kind !== 'decision')
          return fail(
            `"${args.segment_id}" is not a decision in the meeting plan. For a decision of your own, call ask_decision with the question and 2–4 options instead.`,
          );
        const planned = seg?.stage.kind === 'decision' ? seg.stage : undefined;
        const question = planned?.question ?? args.question;
        const options = planned?.options ?? args.options;
        if (!question || !options) return fail('Give a segment_id, or a question and options.');
        const busy = busyWith(state, seg?.id);
        if (busy) return fail(busy);
        const key = seg?.id ?? question;
        // Parked while Claude looks up what it depends on (ADR-094): not asked until that's
        // back, unless the person wants to decide now anyway.
        const parked = ctx.jobs?.parkedFor(key, args.decide_anyway === true, question);
        if (parked) return fail(parked);
        const before = state.asks.get(key);
        // Decided before Claude's answer came back, and the answer may change it: once more.
        const reopened = before?.choice ? ctx.jobs?.takeReopen(key, question) : false;
        if (before?.choice && !reopened)
          return fail(
            `Already decided in this meeting: "${before.question}" → ${before.choice}. Don't ask it again; go on from their answer.`,
          );
        if (before && before.asked >= 2)
          return fail(
            `Asked twice already with no answer. Leave it open (say so once in the recap) and go on with what they want.`,
          );
        const item: StageItem = { kind: 'decision', question, options };
        // Already up (show_segment put it there): it isn't put up a second time.
        const up =
          onStage?.kind === 'decision' &&
          onStage.question === question &&
          state.stageSegment === seg?.id;
        if (!up) {
          // Refused while the person has the floor; the choice below is then skipped too.
          const at = state.position.move(
            { kind: 'show', item, ...(seg && { segment: seg.id }) },
            'host',
          );
          if (at) markShown(state, seg?.id);
          trace.emit('stage.show', {
            item,
            ...(seg && { segment: seg.id }),
            reason: args.reason,
          });
          if (at) await channel.show(item, seg?.id, at.gen);
        }
        ctx.sayIfSilent?.(withOptions(question, options));
        const r = await channel.choose(question, options, {
          ...(args.line_id && { lineId: args.line_id }),
          ...(args.option_id && { optionId: args.option_id }),
        });
        ctx.afterAnswer?.();
        if (!r.ok) {
          // Words said in answer to a card are the person's own, like any line: `set_mode` and
          // other tools that act on their words can cite them (Codex review).
          // And they're part of the meeting as heard: without the line, a re-ask after "the warm
          // one, I guess" read to the judge as the same question asked twice for nothing.
          if (r.said) {
            const id = `answer-${state.heard.size + 1}`;
            state.heard.set(id, r.said);
            trace.emit('transcript.line', { line_id: id, speaker: 'person', text: r.said });
          }
          state.asks.set(key, { question, asked: (before?.asked ?? 0) + 1 });
          return fail(
            `No decision recorded: ${r.error}. If that was an unclear answer to this question, call ask_decision for it once more now: only the card records an answer. If they moved on, answer them and leave it open (say so once in the recap); don't ask it again unless they come back to it.`,
          );
        }
        const option = options.find((o) => o.id === r.optionId)!;
        state.asks.set(key, {
          question,
          asked: (before?.asked ?? 0) + 1,
          choice: `${option.id}: ${option.label}`,
        });
        const dec = store.addDecision({
          question,
          choice: `${option.id}: ${option.label}`,
          via: r.via,
          meetingId,
          ...(r.quote && { quote: r.quote }),
          ...(args.line_id && { lineId: args.line_id }),
        });
        // An open question asked as a card is answered by the pick, so it isn't asked next time.
        // Asked once more after Claude's answer came back: the later pick is the answer.
        const openQuestion = store
          .questions()
          .find(
            (q) => q.id === seg?.id && (q.status === 'todo' || (reopened && q.status === 'done')),
          );
        if (openQuestion) store.answerQuestion(openQuestion.id, option.label);
        // The kickoff's role and step cards: the person's own pick sets them (ADR-055).
        if (
          ctx.script?.kind === 'onboarding' &&
          ((seg?.id === 'role' && isRole(option.id)) || (seg?.id === 'step' && isStep(option.id)))
        ) {
          const { to } = store.setRole({
            ...(seg.id === 'role' && isRole(option.id) && { role: option.id }),
            ...(seg.id === 'step' && isStep(option.id) && { step: option.id }),
            quote: r.quote ?? `chose “${option.label}”`,
            ...(args.line_id && { lineId: args.line_id }),
            meetingId,
          });
          const walked = await walkOn(ctx, seg.id === 'role' ? { kind: 'role' } : { kind: 'step' });
          // The app said what it means for them, with the next question (ADR-105).
          const saidForYou = / for you: /.test(walked);
          return ok(
            `The person chose ${option.id} (${option.label}). Recorded as ${dec.id}. Now: ${roleLine(to)}.${saidForYou ? '' : ' Say in one line what that means for the next meetings.'}${walked} How to work from here:\n${roleGuidance(to)}\n${modeGuidance(ROLE_INFO[to.role].mode, 'Host')}`,
          );
        }
        // An older first meeting's mode question: the person's own pick sets the mode (ADR-042).
        if (seg?.id === 'mode' && isMode(option.id)) {
          const { from, to } = store.setMode({
            mode: option.id,
            quote: r.quote ?? `chose “${option.label}”`,
            ...(args.line_id && { lineId: args.line_id }),
            meetingId,
          });
          const chip = modeChip(to, store.info().loop);
          return ok(
            `The person chose ${option.id} (${option.label}). Recorded as ${dec.id}, and the mode is now "${to}"${from === to ? '' : ` (was ${from})`}: ${chip.toLowerCase()}. Say in one line what that means for the next meetings. How to work from here:\n${modeGuidance(to, 'Host')}`,
          );
        }
        // A loop question's card (ADR-103): the pick is kept for the builder and later meetings,
        // and a check-in frequency sets the cadence.
        const asked =
          ctx.script?.kind === 'onboarding'
            ? choiceQuestion(store.loop().loop, seg?.id)
            : undefined;
        const picked = asked?.options?.find((o) => o.id === option.id);
        if (asked && picked) {
          const saved = saveLoopAnswer(store, asked, picked, {
            meetingId,
            ...(r.quote && { quote: r.quote }),
          });
          const walked = seg ? await walkOn(ctx, { kind: 'card', segment: seg.id }) : '';
          return ok(
            `The person chose ${option.id} (${option.label}). Recorded as ${dec.id}. ${saved}${walked}`,
          );
        }
        const branch = seg?.branches?.[option.id];
        const next = branch
          ? ` Planned next: say "${branch.say}"${branch.next ? `, then show_segment("${branch.next}")` : ''}${branch.ask ? `, then ask "${branch.ask}" (unless they're wrapping up: then it's an open point for the recap, not a new question)` : ''}. For the plan: ${branch.note}`
          : '';
        return ok(`The person chose ${option.id} (${option.label}). Recorded as ${dec.id}.${next}`);
      },
    ),

    ...(ctx.putBack
      ? [
          tool(
            'put_back',
            'Put a change back when the person asks ("put it back", "undo that", "go back to how it was"): the app undoes the change on stage now (a before/after, or a live edit just made) as a new version, and shows the page as it was. Called again right after, it brings the change back. Never claim it was put back unless this says so.',
            { reason },
            async () => {
              const r = await ctx.putBack!();
              if (!r)
                return fail(
                  'Nothing on stage can be put back. Show the change first (its before/after), then call this.',
                );
              if (!r.result.ok) return fail(r.result.message);
              const said = r.change.bringBack
                ? `Brought back "${r.change.label}" as a new version (${r.result.sha.slice(0, 7)}); the page is on stage. Say so briefly.`
                : `Put back "${r.change.label}": the work is as it was, saved as a new version (${r.result.sha.slice(0, 7)}), and the page is on stage. Say so briefly; call put_back again to bring it back.`;
              return ok(r.result.note ? `${said} ${r.result.note}` : said);
            },
          ),
        ]
      : []),

    // Only while the phone can share its screen live.
    ...(ctx.lookAtScreen
      ? [
          tool(
            'look_at_screen',
            "See the person's phone screen right now, while they share it live. Use it when what they say depends on what's on screen and the frames you have don't show it. Returns the picture.",
            { reason },
            async () => lookAtScreen(ctx),
          ),
        ]
      : []),

    // Live edits are off by default: meetings are for presenting and listening (ADR-016).
    ...(ctx.requestLiveEdit
      ? [
          tool(
            'request_live_edit',
            'Ask the builder to make a small change now, while you keep talking. Returns immediately with an edit id; you’ll get a "[builder]" message when it’s done. Never say it’s done before that message arrives.',
            {
              instruction: z.string().min(5).describe('Exactly what to change, and where'),
              feedback_ids: z
                .array(z.string())
                .min(1)
                .describe('Capture the feedback first, then pass its id'),
              task_id: z.string().optional(),
              reason,
            },
            async (args) => {
              if (!ctx.requestLiveEdit) {
                return fail(
                  'Live edits aren’t available in this mode. Add a task with update_plan instead.',
                );
              }
              const editId = ctx.requestLiveEdit({
                instruction: args.instruction,
                feedbackIds: args.feedback_ids,
                ...(args.task_id && { taskId: args.task_id }),
              });
              return ok(
                `Queued ${editId}. Tell the person it's underway; I'll message you when it's done.`,
              );
            },
          ),
        ]
      : []),

    tool(
      'say_it_like',
      'The person corrected how you SAY a word or name: "it\'s pronounced…", "say it like…", "you\'re saying that wrong". Saves it, so the voice says it that way from now on, in every loop and every meeting. Only the sound changes: the word stays written as it is, in the transcript and everywhere else. `like` is how it should sound, in plain words or syllables the voice will read aloud ("Julian", "Julie-Ann", "KROH-ger"); use their own words for the sound when they gave them. If they are correcting the spelling or the name itself, not the sound, this is the wrong tool: use remember. Afterwards say the word once in your reply so they hear it, and ask if that\'s right.',
      {
        word: z.string().min(1).max(60).describe('The word or name exactly as it is written'),
        like: z
          .string()
          .min(1)
          .max(80)
          .describe('How it should sound, in plain letters: "Julie-Ann", "KROH-ger"'),
        reason,
      },
      async (args) => {
        const v = setSayAs(dirname(store.dir), args.word, args.like);
        trace.emit('voice.corrected', { ok: v.ok, chars: args.word.length });
        if (!v.ok) return fail(`Not saved: ${v.reason}`);
        return ok(
          `Saved. From your next sentence the voice says "${v.entry.word}" like "${v.entry.like}"; it stays written "${v.entry.word}". Say it once now so they can hear it.`,
        );
      },
    ),

    // Only where there's a folder picker (the Mac window): absent, the host can't offer it.
    ...(channel?.askFolder
      ? [
          tool(
            'ask_for_folder',
            'Ask the person to share a folder of their existing work on this Mac (documents, a site, notes, a past project), so Claude can read it and build on it. Use it when they mention work that already exists somewhere ("I have a draft in Documents", "it’s all in my old site folder"), or ask you to use or bring in their files. Say in a sentence why first; the app shows a card with a button that opens the folder picker, and they choose. Read only: nothing in their folder is ever changed. You cannot read the folder yourself: once shared, hand what to look for to Claude with look_into, and the next build can read it too.',
            {
              what: z
                .string()
                .min(8)
                .max(200)
                .describe(
                  'Which folder and what for, one plain sentence shown on the card: "The folder with your bakery menu drafts, so Claude can start from them."',
                ),
              reason,
            },
            async (args) => {
              const before = new Set(sharedFolders(store.dir).map((f) => f.path));
              ctx.sayIfSilent?.(args.what);
              const r = await channel.askFolder!(args.what);
              ctx.afterAnswer?.();
              const now = sharedFolders(store.dir);
              const added = now.filter((f) => !before.has(f.path));
              trace.emit('folder.asked', {
                shared: added.length,
                total: now.length,
                ...(r.ok ? { via: r.via } : { why: r.error.slice(0, 120) }),
              });
              if (!added.length)
                return fail(
                  r.ok
                    ? 'No new folder was shared (the one they picked may already be shared). Carry on.'
                    : `No folder shared: ${r.error}. Carry on without it; don't ask again unless they bring it up.`,
                );
              return ok(
                [
                  ...added.map(
                    (f) =>
                      `They shared the folder "${basename(f.path)}" (${f.path}), read only. At its top level: ${folderGlance(f.path)}.`,
                  ),
                  'You can’t open it yourself. To use it now, hand a specific question to Claude with look_into (it can read the folder); the next build can read it too. Tell them in a few words that Claude can see it now.',
                ].join('\n'),
              );
            },
          ),
        ]
      : []),

    tool(
      'request_confirmation',
      'Read the next steps back and ask the person to confirm. Only in close, after the plan holds what was agreed. The app captures their yes or no. Required before scheduling; any plan change after this invalidates it. For a transcript, give the line_id where they agreed.',
      {
        summary: z.string().describe('Decisions and next steps, exactly as you read them back'),
        line_id: lineId,
        reason,
      },
      async (args) => {
        const notYet = confirmationBlocker(state.phase);
        if (notYet) return fail(notYet);
        // An answer from Claude that's back and not said is offered before the read-back.
        const waiting = ctx.jobs?.readyBeforeReadBack();
        if (waiting) return fail(waiting);
        syncRevision();
        // The recap is heard, not just shown: a "Confirmed." with no recap before it reads as
        // agreeing to nothing (ADR-049).
        ctx.sayIfSilent?.(args.summary);
        const r = await channel.confirm(
          args.summary,
          args.line_id ? { lineId: args.line_id } : undefined,
        );
        ctx.afterAnswer?.();
        if (!r.ok) return fail(`Not confirmed: ${r.error}`);
        state.facts.confirmation = {
          confirmed: r.confirmed,
          planRevision: state.facts.currentPlanRevision,
        };
        trace.emit('confirmation.captured', {
          purpose: 'next_steps',
          confirmed: r.confirmed,
          plan_revision: state.facts.currentPlanRevision,
          via: r.via,
          ...(r.quote && { quote: r.quote }),
        });
        return ok(
          r.confirmed ? 'The person confirmed.' : 'The person did not confirm. Ask what to change.',
        );
      },
    ),

    tool(
      'remember',
      'Save something about how this person likes to work, so future meetings adapt (for example "keep meetings to 15 minutes"), or, with kind "dont", something they don\'t want you to do (for example "don\'t email anyone without asking"; write it as a "Don\'t …" sentence). Use key and value only for a known preference (e.g. meeting.lengthMinutes). With scope "everywhere", it applies to all their projects (for example "prefers mornings"); most don\'ts do. Tell the person what you saved.',
      {
        text: z.string().min(3).max(300),
        evidence: z.string().describe('What they said that shows this'),
        kind: z
          .enum(['do', 'dont'])
          .optional()
          .describe('"dont": something not to do. Default: how they like to work'),
        key: z.string().optional(),
        value: z.string().optional(),
        scope: z.enum(['project', 'everywhere']).optional().describe('Default: this project only'),
        reason,
      },
      async (args) => {
        if (args.scope === 'everywhere') {
          const m = addSharedMemory(
            {
              text: args.text,
              evidence: args.evidence,
              project: basename(store.dir),
              ...(args.kind && { kind: args.kind }),
              ...(args.key && { key: args.key }),
              ...(args.value && { value: args.value }),
            },
            dirname(store.dir),
          );
          trace.emit('memory.saved', { memory_id: m.id, text: m.text, evidence: args.evidence });
          return ok(`Saved ${m.id} for all their projects.`);
        }
        const m = store.addMemory({
          text: args.text,
          evidence: args.evidence,
          meetingId,
          ...(args.kind && { kind: args.kind }),
          ...(args.key && { key: args.key }),
          ...(args.value && { value: args.value }),
        });
        return ok(`Saved ${m.id}.`);
      },
    ),

    tool(
      'forget',
      'Forget something you remembered, when the person asks ("forget that", "that no longer applies"). Pass its id: the mem_… shown beside it under the brain\'s "Don\'t do this" or "How they like to work", or in "What I have learned". Tell them it\'s forgotten.',
      { memory_id: z.string().regex(/^mem_[0-9a-z]+$/), reason },
      async (args) => {
        const shared = forgetSharedMemory(args.memory_id, dirname(store.dir));
        const gone = shared ?? store.forgetMemory(args.memory_id);
        if (!gone) return fail(`No memory ${args.memory_id}. Check the id in your context.`);
        trace.emit('memory.forgotten', {
          memory_id: args.memory_id,
          text: gone.text,
          scope: shared ? 'everywhere' : 'project',
        });
        return ok(`Forgot ${args.memory_id}: "${gone.text}".`);
      },
    ),

    tool(
      'save_note',
      'Keep a fact or reference about the project in its brain, so the builder and later meetings know it (for example "the venue holds 80", "the logo is on their Instagram"). Not for feedback on the work (capture_feedback) or preferences (remember).',
      { text: z.string().min(3).max(500), line_id: lineId, reason },
      async (args) => {
        const n = store.addNote({
          text: args.text,
          meetingId,
          ...(args.line_id && { source: args.line_id }),
        });
        return ok(`Noted as ${n.id}.`);
      },
    ),

    tool(
      'save_loop',
      'Save how this project runs, as agreed with the person: what Claude makes between meetings and what a good meeting looks like, plus meeting length and frequency if they said. It replaces what was saved before, so include everything that still holds. The builder, the meeting planner and later meetings follow it. Agree it in the first meeting; change it whenever they want to work differently. Tell the person what you saved.',
      {
        between: z
          .string()
          .max(OWN_LOOP_CAPS.between)
          .describe(
            'What Claude makes between meetings: which pieces, in which formats (page, deck, document, spreadsheet), and anything it should leave alone',
          ),
        meetings: z
          .string()
          .max(OWN_LOOP_CAPS.meetings)
          .describe(
            'What a good meeting looks like for them: what to open with, what to show, how to close',
          ),
        length_minutes: z.number().int().min(5).max(180).optional(),
        frequency: z
          .string()
          .min(1)
          .max(40)
          .optional()
          .describe('In plain words, e.g. "weekly", "every 2 days"'),
        line_id: lineId,
        reason,
      },
      async (args) => {
        try {
          store.saveOwnLoop({ between: args.between, meetings: args.meetings, meetingId });
        } catch (e) {
          return fail((e as Error).message);
        }
        // Length and frequency are preferences like any other, so `remember` can change them.
        const evidence = args.line_id ? `agreed at ${args.line_id}` : 'agreed in the meeting';
        if (args.length_minutes)
          store.addMemory({
            text: `Meetings of ${args.length_minutes} minutes`,
            evidence,
            key: 'meeting.lengthMinutes',
            value: String(args.length_minutes),
            meetingId,
          });
        if (args.frequency)
          store.addMemory({
            text: `Meet ${args.frequency}`,
            evidence,
            key: 'meeting.frequency',
            value: args.frequency,
            meetingId,
          });
        const walked = await walkOn(ctx, { kind: 'loop' });
        return ok(`Saved this project’s loop. Builds and later meetings follow it.${walked}`);
      },
    ),

    tool(
      'set_role',
      `Change how you're involved in this loop, because the person asked to, in their own words: the role you play (${ROLES.map((r) => `"${r}" (${ROLE_INFO[r].label.toLowerCase()}: ${ROLE_INFO[r].line})`).join('; ')}), the step size, meaning how far you go before checking in (${STEPS.map((x) => `"${x}" (${STEP_INFO[x].label.toLowerCase()})`).join(', ')}), and what they decide (${INVOLVES.map((x) => `"${x}" (${INVOLVE_INFO[x].label.toLowerCase()})`).join(', ')}). Give only what they changed. A role brings its own step size and what they decide, unless they said those too. Quote their words exactly; the app checks they said them. Tell them in one line what changes.`,
      {
        role: z.enum(ROLES).optional(),
        step: z.enum(STEPS).optional(),
        involve: z.enum(INVOLVES).optional(),
        quote: z
          .string()
          .min(2)
          .max(300)
          .describe('The person’s exact words asking for this, from one of their lines'),
        line_id: lineId,
        reason,
      },
      async (args) => {
        if (!args.role && !args.step && !args.involve)
          return fail('Give the role, the step size or what they decide: whichever they changed.');
        const line = findQuote(state.heard, args.quote, args.line_id);
        if (!line)
          return fail(
            `The person didn't say "${args.quote}"${args.line_id ? ` at ${args.line_id}` : ''}. Only their own words change how you're involved: ask them.`,
          );
        try {
          const { from, to } = store.setRole({
            ...(args.role && { role: args.role }),
            ...(args.step && { step: args.step }),
            ...(args.involve && { involve: args.involve }),
            quote: args.quote,
            lineId: line,
            meetingId,
          });
          const same =
            from.role === to.role && from.step === to.step && from.involve === to.involve;
          // Said in words on the kickoff's role or step card: that part is answered too.
          const walked =
            args.role || args.step
              ? await walkOn(
                  ctx,
                  args.role ? { kind: 'role', step: Boolean(args.step) } : { kind: 'step' },
                )
              : '';
          return ok(
            same
              ? `Already: ${roleLine(to)}; nothing changed.${walked}`
              : `Now: ${roleLine(to)} (was ${roleLine(from)}).${walked} How to work from here:\n${roleGuidance(to)}\n${modeGuidance(ROLE_INFO[to.role].mode, 'Host')}`,
          );
        } catch (e) {
          return fail((e as Error).message);
        }
      },
    ),

    tool(
      'save_charter',
      'Fill in the loop charter, the card on stage in a first meeting, as the person tells you: what it is, their end goals, when it’s done, the look they like (the references they name or drop, and what they like about each), who it’s for, constraints, dates, budget, and what they already have. Save each part as soon as they’ve said it, in their words, so the card fills in while you talk; give only the parts they just told you (the rest stay). An empty string clears a part they took back. Never fill a part they haven’t spoken to. Claude reads the charter before every meeting and build; change it whenever they do.',
      {
        what: part('What this loop is, in a sentence'),
        goals: part('What they want to have at the end'),
        done: part('How they’ll know it’s done: a date, a number, a thing in their hands'),
        look: part(
          'What they like the look of: the references they named or dropped, and what they like about each',
        ),
        audience: part('Who it’s for'),
        constraints: part('What it must or mustn’t be'),
        dates: part('Deadlines and key dates'),
        budget: part('What they can spend'),
        assets: part('What they already have: files, photos, logos, accounts, drafts'),
        line_id: lineId,
        reason,
      },
      async (args) => {
        const patch: Charter = {};
        for (const f of Object.keys(CHARTER_PARTS) as (keyof Charter)[])
          if (typeof args[f] === 'string') patch[f] = args[f];
        if (!Object.keys(patch).length) return fail('Give at least one part of the charter.');
        const next = store.saveCharter(patch, {
          by: 'host',
          meetingId,
          ...(args.line_id && { lineId: args.line_id }),
        });
        const filled = filledParts(next).map((f) => CHARTER_PARTS[f].heading.toLowerCase());
        const open = (Object.keys(CHARTER_PARTS) as (keyof Charter)[])
          .filter((f) => !next[f])
          .map((f) => CHARTER_PARTS[f].heading.toLowerCase());
        // The goals and "done when" are what the standard is drafted from; the charter holding
        // them isn't the standard, which the builder works to and receipts prove (eval run:
        // the host saved the goals here and never saved a standard).
        const standardNext =
          (patch.goals || patch.done) && !store.standard()
            ? ' The charter doesn’t replace the standard: when you reach it (before the recap), draft the standard from these words (what good looks like, how you’ll know, what done means), read it back in one breath and save it with save_standard, without asking for the goals again.'
            : '';
        const walked = await walkOn(ctx, {
          kind: 'charter',
          parts: (Object.keys(patch) as (keyof Charter)[]).filter((f) => patch[f]),
        });
        return ok(
          `Saved; the card shows it. Filled: ${filled.join(', ') || 'nothing'}.${open.length ? ` Still open (ask only what matters for this loop): ${open.join(', ')}.` : ''}${standardNext}${walked}`,
        );
      },
    ),

    tool(
      'set_mode',
      `Change how you work on this project, because the person asked to, in their own words. The modes: ${MODES.map((m) => `"${m}" (${MODE_INFO[m].answer})`).join(', ')}. Use it in the first meeting once they've answered how they want you to work, and whenever they ask you to work differently ("just do it for me", "coach me instead", "push back harder"). Quote their words exactly; the app checks they said them. Tell them in one line what changes.`,
      {
        mode: z.enum(MODES),
        quote: z
          .string()
          .min(2)
          .max(300)
          .describe('The person’s exact words asking for this, from one of their lines'),
        line_id: lineId,
        reason,
      },
      async (args) => {
        const line = findQuote(state.heard, args.quote, args.line_id);
        if (!line)
          return fail(
            `The person didn't say "${args.quote}"${args.line_id ? ` at ${args.line_id}` : ''}. Only their own words change the mode: ask them how they want you to work.`,
          );
        try {
          const { from, to } = store.setMode({
            mode: args.mode,
            quote: args.quote,
            lineId: line,
            meetingId,
          });
          const chip = modeChip(to, store.info().loop);
          return ok(
            from === to
              ? `Already ${chip.toLowerCase()}; nothing changed.`
              : `Now ${chip.toLowerCase()} (was ${from}). How to work from here:\n${modeGuidance(to, 'Host')}`,
          );
        } catch (e) {
          return fail((e as Error).message);
        }
      },
    ),

    tool(
      'save_standard',
      'Save the project’s standard, drafted aloud with the person: what good looks like (in their words), how we’ll know (the receipt that proves it: a screenshot, a test, a number), and what done means for the work. Read it back first and let them correct it. It replaces what was saved before, so include everything that still holds. The builder works to it and nothing is called done without its receipt. Draft it in the first meeting; change it whenever they do.',
      {
        good: z
          .string()
          .max(STANDARD_CAPS.good)
          .describe('What good looks like, in their words: two to four short lines'),
        how_we_know: z
          .string()
          .max(STANDARD_CAPS.know)
          .describe('How we’ll know it’s good: the receipts that prove it'),
        done: z
          .string()
          .max(STANDARD_CAPS.done)
          .describe('What done means for a piece of work in this project'),
        line_id: lineId,
        reason,
      },
      async (args) => {
        try {
          store.saveStandard({
            good: args.good,
            know: args.how_we_know,
            done: args.done,
            meetingId,
          });
        } catch (e) {
          return fail((e as Error).message);
        }
        const walked = await walkOn(ctx, { kind: 'standard' });
        return ok(
          `Saved the standard. The builder works to it; later meetings hold to it.${walked}`,
        );
      },
    ),

    tool(
      'schedule_meeting',
      'Book the next meeting once the person has agreed a time, or record that they declined. Propose a time first; the app asks the person to confirm it before booking. For a transcript, give the line_id where they agreed the time.',
      {
        when: z
          .string()
          .optional()
          .describe(
            'The date and time as the person said it, e.g. 2026-10-30T10:00:00. It means their clock.',
          ),
        agenda: z.array(z.string()).max(6).optional(),
        declined: z.boolean().optional(),
        line_id: lineId,
        reason,
      },
      async (args) => {
        if (args.declined) {
          state.facts.scheduleDeclined = true;
          return ok('Recorded: no next meeting booked.');
        }
        if (!args.when || Number.isNaN(Date.parse(args.when))) {
          return fail('Give `when` as an ISO 8601 date-time, e.g. 2026-10-30T10:00:00.');
        }
        const at = onTheirClock(args.when);
        if (Date.parse(at) < Date.now()) return fail(`${at} is in the past.`);
        // Booking someone's time needs their yes, captured by the app like any confirmation.
        // (Eval: host-books-without-asking.)
        const when = new Date(at).toLocaleString('en-US', {
          weekday: 'long',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        });
        const consent = await channel.confirm(
          `Book the next meeting for ${when}?`,
          args.line_id ? { lineId: args.line_id } : undefined,
        );
        if (!consent.ok) {
          return fail(`Not booked: ${consent.error}. Ask the person when suits them.`);
        }
        trace.emit('confirmation.captured', {
          purpose: 'booking',
          confirmed: consent.confirmed,
          plan_revision: store.planRevision(),
          via: consent.via,
          ...(consent.quote && { quote: consent.quote }),
        });
        if (!consent.confirmed)
          return fail('The person said no to that time. Ask what suits them.');
        const id = `mtg_next_${meetingId.slice(4)}`;
        const previous = store.meetings().find((m) => m.id === id);
        const booking = {
          id,
          mode: 'live' as const,
          status: 'scheduled' as const,
          scheduled_for: at,
          agenda: args.agenda ?? [],
        };
        const invite = writeInvite(store, booking, previous?.sequence);
        store.upsertMeeting({ ...booking, invite: invite.path, sequence: invite.sequence });
        // A loop has one next meeting. An older booking still standing (this meeting was joined
        // days early, or the old time was missed) is replaced by this one; left alone it stayed
        // on Home as "next" and its reminder still fired.
        for (const m of store.meetings())
          if (m.id !== id && m.status === 'scheduled' && m.kind !== 'catch-up')
            store.upsertMeeting({ ...m, status: 'cancelled' });
        trace.emit('meeting.scheduled', {
          meeting_id: id,
          when: at,
          invite: invite.path,
          link: invite.link,
          google_url: invite.googleUrl,
        });
        state.facts.scheduled = true;
        return ok(`Booked for ${at}. A calendar invite is ready for them.`);
      },
    ),

    tool(
      'advance_phase',
      `Move the meeting to another phase (${PHASES.join(', ')}). Ask for where you're going: the app goes through the phases between when it can, checks the conditions and tells you what's missing.`,
      { to: z.enum(PHASES), reason },
      async (args) => {
        syncRevision();
        const from = state.phase;
        const r = pathTo(from, args.to, state.facts);
        if (!r.ok) {
          trace.emit('phase.transition', {
            from,
            to: args.to,
            accepted: false,
            missing: r.missing,
            reason: args.reason,
          });
          return fail(`Still in ${from}. Before ${args.to}: ${r.missing.join('; ')}.`);
        }
        // One event per step, so the trace reads as it always has.
        let at = from;
        for (const step of r.path) {
          trace.emit('phase.transition', {
            from: at,
            to: step,
            accepted: true,
            missing: [],
            reason: args.reason,
            ...(r.path.length > 1 && { via: true }),
          });
          at = step;
        }
        state.phase = args.to;
        const through = r.path.length > 1 ? ` (through ${r.path.slice(0, -1).join(', ')})` : '';
        return ok(
          args.to === 'ended'
            ? `Meeting ended${through}. Say a short goodbye.`
            : `Now in ${args.to}${through}.`,
        );
      },
    ),

    tool(
      'change_loop_picture',
      'The loop\'s picture (the small image on its cards, ADR-080): only when the person asks to change it or to keep it. `request` is what they want, in their words ("make it blue", "a whisk instead"); empty to just draw new ones. `keep: true` when they say to keep it as it is (you stop changing it); `keep: false` lets you update it again. It\'s redrawn after the meeting; say so in a few words.',
      {
        request: z.string().max(300).optional(),
        keep: z.boolean().optional(),
        line_id: lineId,
      },
      async (args) => {
        const s = askForVisual(store, {
          ...(args.request !== undefined && { note: args.request }),
          ...(args.keep !== undefined && { keep: args.keep }),
          from: 'meeting',
        });
        trace.emit('visual.asked', {
          ...(args.request && { request: args.request }),
          ...(args.keep !== undefined && { keep: args.keep }),
          ...(args.line_id && { line_id: args.line_id }),
          meeting_id: meetingId,
        });
        if (s.asked) return ok("Noted: Claude draws the loop's picture again after the meeting.");
        return ok(
          s.locked
            ? 'Kept: the picture stays as it is.'
            : 'Claude may update the picture as the work grows.',
        );
      },
    ),
  ];
}

/**
 * The host's background-job tools (ADR-093): hand a question to Claude, see what's with it, have
 * an answer said, cancel one. The host never says an answer itself: the app does, word for word.
 */
function jobTools(ctx: HostContext, jobs: MeetingJobs) {
  const { state } = ctx;
  return [
    tool(
      'look_into',
      'Hand a question to Claude to look into in the background, while the meeting goes on. Use it for anything you can\'t answer from the meeting plan, what\'s on stage, what was said in this meeting, or an answer Claude already gave: facts, numbers not on stage, research, advice, "would X work?", drafting, what\'s in their files. The app says the hand-off line for you at once ("Let me check with Claude"), shows it on screen, and says the answer at a natural pause. Never answer it yourself, before or after. need: "decision" when a decision waits on the answer (it\'s parked until the answer is back; give decision_id), "parallel" for research while you carry on, "later" for work that belongs between meetings (it\'s noted for the builder, nothing runs now).',
      {
        question: z
          .string()
          .min(5)
          .max(400)
          .describe("What Claude should find out, in a sentence, close to the person's words"),
        need: z.enum(['decision', 'parallel', 'later']),
        decision_id: z
          .string()
          .max(300)
          .optional()
          .describe(
            'need "decision" only: the decision segment id from the plan, or the open question in a few words',
          ),
        line_id: lineId,
        reason,
      },
      async (args) => {
        if (args.need === 'later') {
          const q = ctx.store.addQuestion(args.question, ctx.meetingId, {
            by: 'host',
            kind: 'later',
          });
          return ok(`Noted for after the meeting as ${q.id}. Say so in a few words and carry on.`);
        }
        if (args.need === 'decision' && !args.decision_id)
          return fail('Give decision_id: the decision that waits on this.');
        const r = jobs.request({
          question: args.question,
          why: args.reason,
          need: args.need,
          ...(args.decision_id && { decision: args.decision_id }),
          ...(args.line_id && { lineId: args.line_id }),
          ...(args.line_id &&
            state.heard.get(args.line_id) && { personSaid: state.heard.get(args.line_id)! }),
          ...(state.turn.said && { hostSaid: state.turn.said }),
        });
        if (r.say) {
          ctx.sayLine?.(r.say);
          // After the hand-off, the host adds one question that hands it back and nothing else:
          // no answer of its own, no second hand-off (ADR-094, and ADR-049's rule after words
          // the app said for it).
          state.turn.presented = {
            segment: r.job?.id ?? 'handoff',
            title: 'the hand-off to Claude',
            words: `${r.say} ${args.question}`,
            asks: false,
          };
        }
        return r.job || r.say ? ok(r.tell) : fail(r.tell);
      },
    ),

    tool(
      'check_pending',
      'What Claude is looking into in the background, and what\'s back: when they ask "is it back yet?", or before you mention it. With now: true ("just tell me now"), an answer that\'s back is said at once, and one still being looked into is asked for what it has so far. Never guess an answer that isn\'t back.',
      { now: z.boolean().optional(), reason },
      async (args) => {
        if (args.now) {
          const ready = jobs.jobs().some((j) => j.state === 'ready');
          if (ready) return shareTool(ctx, jobs, undefined);
          return ok(await jobs.tellNow(undefined, 'asked'));
        }
        const lines = jobs.status();
        return ok(lines.length ? lines.join('\n') : 'Nothing is with Claude in this meeting.');
      },
    ),

    tool(
      'share_result',
      "Have the app say Claude's answer that's back, word for word, now (with a lead-in that says it's Claude's). Use it when they ask for it or say yes to your offer. Don't say the answer yourself, before or after.",
      {
        job: z.string().optional().describe('The job id; default the one most relevant now'),
        reason,
      },
      async (args) => shareTool(ctx, jobs, args.job),
    ),

    tool(
      'cancel_job',
      'Stop something Claude is looking into, when they say "never mind" or "cancel that". The newest one unless they named another. Nothing is said or filed for it.',
      { job: z.string().optional(), reason },
      async (args) => {
        const done = jobs.cancel(args.job, 'voice');
        return done
          ? ok(`Cancelled ${done.id} ("${done.question}"). Say so in a few words.`)
          : fail('Nothing to cancel: nothing is with Claude, or it was already said.');
      },
    ),
  ];
}

async function shareTool(ctx: HostContext, jobs: MeetingJobs, id: string | undefined) {
  const r = await jobs.share(id);
  if (!r.ok) return fail(r.text);
  ctx.state.turn.presented = {
    segment: id ?? 'answer',
    title: "Claude's answer",
    words: r.words ?? '',
    asks: Boolean(r.asks),
  };
  return ok(r.text);
}
