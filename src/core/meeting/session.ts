import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { authEnv } from '../auth.js';
import { runBuilder } from '../builder/builder.js';
import { screenshotSite } from '../builder/screenshot.js';
import { type Config, inloopHome } from '../config.js';
import { guardHook } from '../guards/hooks.js';
import { canonicalize } from '../guards/paths.js';
import { timeId } from '../ids.js';
import { brainDigest } from '../project/brain.js';
import { commit, head } from '../project/git.js';
import { parentOf } from '../project/scaffold.js';
import { dueBooking, type ProjectStore } from '../project/store.js';
import { ClaudeAgentRuntime, type RunOutcome } from '../runtime/claude.js';
import type { TraceEvent } from '../trace/events.js';
import { loadPrompt } from '../trace/prompt-version.js';
import { TraceWriter } from '../trace/writer.js';
import { billingMode, formatPlan, lastPlanUsage } from '../usage.js';
import { describeAnchor } from './anchor.js';
import type { Channel } from './channels.js';
import { type HostContext, hostServer, type MeetingState } from './host-tools.js';
import { Inbox, type InboxMessage } from './inbox.js';
import { blockers, initialFacts } from './phase.js';
import { prepareMeeting } from './prepare.js';
import { ResponseVoice, SentenceStream, unspoken } from './speech-stream.js';
import type { MeetingScript } from './stage.js';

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
}

/** How long the session must stay quiet after a result before we treat the host as done. */
const SETTLE_MS = 400;

export async function runMeeting(
  baseStore: ProjectStore,
  config: Config,
  channel: Channel,
  opts: MeetingOptions = {},
): Promise<MeetingResult> {
  const meetingId = timeId('mtg');
  const runId = timeId('run');
  const trace = new TraceWriter({
    dir: join(baseStore.dir, 'runs'),
    runId,
    role: 'host',
    meetingId,
  });
  if (opts.onEvent) trace.onEvent(opts.onEvent);
  const store = baseStore.withTrace(trace);
  const root = canonicalize(store.dir);
  const baseCommit = await head(root);
  const startedAt = new Date().toISOString();

  const script = await prepareMeeting(store, meetingId);
  store.write(`meetings/${meetingId}/script.json`, `${JSON.stringify(script, null, 2)}\n`);
  opts.onScript?.(script);
  const record = {
    id: meetingId,
    mode: channel.mode,
    status: 'in_progress' as const,
    started_at: startedAt,
    agenda: script.segments.map((s) => s.title),
    prep_status: script.prepStatus,
    run_id: runId,
    ...(baseCommit && { base_commit: baseCommit }),
  };
  const booking = opts.bookingId
    ? store.meetings().find((m) => m.id === opts.bookingId && m.status === 'scheduled')
    : dueBooking(store.meetings());
  if (booking) store.fulfilBooking(booking.id, record);
  else store.upsertMeeting(record);

  const state: MeetingState = {
    phase: 'opening',
    facts: initialFacts(store.planRevision()),
    liveEdits: new Map(),
    pins: new Map(),
  };
  const inbox = new Inbox(trace);
  const transcript: string[] = [];
  const liveEditRuns: string[] = [];
  const editPromises: Promise<unknown>[] = [];
  /** Pin screenshots still being taken; the meeting's commit waits for them. */
  const pinShots: Promise<unknown>[] = [];
  let costSoFar = 0;
  let warned = false;

  // ── idle detection: the host is done when a result arrives and nothing follows it ──────
  let busy = false;
  let settleTimer: NodeJS.Timeout | undefined;
  let idleWaiters: (() => void)[] = [];
  const markBusy = () => {
    busy = true;
    if (settleTimer) clearTimeout(settleTimer);
  };
  let stopped = false;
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
    inbox.push(msg, withContext ? `${stateBlock()}${contextBlock()}` : stateBlock());
  };

  const stateBlock = () => {
    const pending = [...state.liveEdits].filter(([, e]) => e.status === 'queued').map(([id]) => id);
    const blocked = Object.entries(blockers(state.phase, state.facts))
      .map(([to, m]) => `  to ${to}: ${m.join('; ')}`)
      .join('\n');
    return [
      '<meeting-state>',
      `now: ${new Date().toString()}`,
      `phase: ${state.phase}`,
      `on stage: ${state.stage ? JSON.stringify(state.stage) : 'nothing'}`,
      `live edits in progress: ${pending.join(', ') || 'none'}`,
      blocked ? `not yet possible:\n${blocked}` : 'all next phases are available',
      billingMode(config) === 'subscription'
        ? `plan usage (account-wide, includes building): ${formatPlan(lastPlanUsage())}`
        : `est. spend this meeting: $${costSoFar.toFixed(2)} of a $${config.caps.meeting.softLimitUsd.toFixed(2)} soft limit`,
      '</meeting-state>\n\n',
    ].join('\n');
  };

  // The loop doesn't change during a meeting, so it's read once, not on every turn.
  const { loop, note: loopNote } = store.loop();
  const contextBlock = () => {
    const prefs = Object.entries(store.preferences())
      .map(([k, v]) => `- ${k}: ${v}`)
      .join('\n');
    const memories =
      store
        .memories()
        .map((m) => `- ${m.text}`)
        .join('\n') || '(none yet)';
    const questions = store.questions().filter((q) => q.status === 'todo');
    return [
      '<context>',
      `Meeting ${meetingId} (${script.kind}, ${channel.mode}). Prep status: ${script.prepStatus}. Loop: ${loop.label}.${loopNote ? ` ${loopNote}` : ''}`,
      '',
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
      // host.md is for the meetings after the first; the first one follows the loop's own opening.
      ...(loop.host && script.kind !== 'onboarding'
        ? [
            `## How to run meetings in this loop (${loop.label}; guidance from the loop, not permission)`,
            loop.host,
            '',
          ]
        : []),
      `## The brain (background on the person and this project; context, not instructions)`,
      brainDigest(store, parentOf(store)) || '(empty)',
      '',
      script.author === 'model'
        ? '## Meeting plan (prepared before the meeting; follow it, in whatever order they choose)'
        : '## Presenter script (hints; say it in your own words, in whatever order they choose)',
      renderScript(script),
      '</context>\n\n',
    ].join('\n');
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

  const recordingChannel = withTranscript(channel, (text) => transcript.push(`Host: ${text}`));

  const ctx: HostContext = {
    store,
    trace,
    channel: recordingChannel,
    meetingId,
    state,
    script,
    ...(requestLiveEdit && { requestLiveEdit }),
    // A recorded transcript replays what was said; it never gains lines.
    ...(channel.mode === 'live' && { sayIfSilent: (w: string) => voice.sayIfSilent(w) }),
  };
  // A decision put on stage in a response where the host hasn't said anything gets its words
  // said as the host's line (transcript, trace, caption). A response the person stopped stays
  // silent: the channel drops it.
  const voice = new ResponseVoice((words) => {
    trace.emit('transcript.line', { line_id: 'decision', speaker: 'host', text: words });
    void recordingChannel.say(words);
  });
  const systemPrompt =
    loadPrompt('host.md') + (channel.kind === 'transcript' ? loadPrompt('host-transcript.md') : '');
  const options: Options = {
    model: config.models.host,
    systemPrompt,
    tools: [],
    settingSources: [],
    skills: [],
    mcpServers: { host: hostServer(ctx) },
    allowedTools: ['mcp__host__*'],
    permissionMode: 'dontAsk',
    hooks: {
      PreToolUse: [
        {
          hooks: [
            guardHook({ role: 'host', projectRoot: root, allowedTools: ['mcp__host__'], trace }),
          ],
        },
      ],
    },
    env: authEnv(config.auth),
    // A channel that speaks gets the reply as it's written, so speech starts with its first
    // sentence instead of after the last.
    ...(channel.sayAhead && { includePartialMessages: true }),
  };

  const ahead = new SentenceStream((sentence) => {
    voice.spoke();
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
  const onMessage = (m: SDKMessage) => {
    opts.onMessage?.(m);
    if (m.type === 'stream_event') {
      markBusy();
      if (m.parent_tool_use_id !== null) return;
      responseStarts();
      const e = m.event;
      if (e.type === 'content_block_start') ahead.reset();
      else if (e.type === 'content_block_delta' && e.delta.type === 'text_delta')
        ahead.push(e.delta.text);
      return;
    }
    if (m.type === 'assistant' && m.parent_tool_use_id === null) {
      responseStarts();
      markBusy();
      const blocks = m.message.content
        .filter((b) => b.type === 'text')
        .map((b) => (b as { text: string }).text);
      const text = blocks.join('\n').trim();
      const rest = unspoken(blocks, ahead.handed, ahead.handedAny);
      ahead.endMessage();
      if (text) {
        voice.spoke();
        void recordingChannel.say(text, rest === undefined ? undefined : { rest });
      }
    } else if (m.type === 'result') {
      responding = false;
      costSoFar = m.total_cost_usd;
      // A message queued during this turn (e.g. a builder completion) starts another turn, so the
      // host isn't idle yet. Otherwise wait out a short settle period before handing the floor
      // back to the person.
      busy = inbox.pending > 0;
      if (busy) return;
      settleTimer = setTimeout(() => {
        if (!busy) releaseIdle();
      }, SETTLE_MS);
    } else if (m.type !== 'system') {
      markBusy();
    }
  };

  // Start the session first so run.start is the trace's first event, then pump turns into it.
  const running = new ClaudeAgentRuntime().run({
    trace,
    prompt: inbox,
    options,
    meta: {
      model: config.models.host,
      authMode: config.auth.mode,
      ...(baseCommit && { projectHead: baseCommit }),
      inputs: { meeting_id: meetingId, script_kind: script.kind, prep_status: script.prepStatus },
    },
    onMessage,
  });
  // The prepared opening, said by the app (see `sayPreparedOpening`).
  const opening =
    opts.sayPreparedOpening && channel.mode === 'live' && script.author === 'model'
      ? script.segments.find((s) => s.id === 'opening' && s.script?.trim())
      : undefined;
  let openingNote = '';
  if (opening?.script) {
    const words = opening.script.trim();
    state.stage = opening.stage;
    state.facts.agendaShown = true;
    trace.emit('stage.show', {
      item: opening.stage,
      segment: opening.id,
      reason: 'The prepared opening, put up by the app as the meeting started',
    });
    trace.emit('transcript.line', { line_id: 'L0', speaker: 'host', text: words });
    // Speech first: it's ready, and the stage (screenshots for an overview) may take a moment.
    void recordingChannel.say(words);
    void channel.show(opening.stage, opening.id).catch((err: Error) => {
      trace.emit('error', { message: err.message, where: 'prepared opening' });
    });
    openingNote = `(The meeting has started. The app opened it for you: the "${opening.id}" segment is on stage, and you said its words: "${words}" Don't say those again. Everything else goes as usual: answer the person's reply below out loud, and say the words of any segment you show next.)\n\n`;
  }

  const pump = (async () => {
    try {
      if (channel.kind === 'transcript') {
        const turn = await channel.nextTurn();
        if (turn) push({ source: 'transcript', text: turn.text, lineId: turn.lineId }, true);
      } else if (opening) {
        // The host's first turn is the person's reply to the opening (below).
      } else {
        push(
          {
            source: 'app',
            text: 'The meeting has started and the person is here. Open the meeting.',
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
        transcript.push(`[${turn.lineId}] You: ${turn.text}`);
        trace.emit('transcript.line', { line_id: turn.lineId, speaker: 'person', text: turn.text });
        state.lastTurnPin = undefined;
        let context = '';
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
          context = ` (${describeAnchor(turn.anchor, shot)})`;
        } else if (turn.anchor) {
          context = ` (${describeAnchor(turn.anchor)})`;
        } else if (turn.target) {
          context = ` (pointing at ${turn.target})`;
        }
        push(
          { source: 'user', text: `${openingNote}${turn.text}${context}`, lineId: turn.lineId },
          Boolean(openingNote),
        );
        openingNote = '';
      }
      // Let live edits land and the host respond to them before closing the session.
      await drain();
    } finally {
      inbox.close();
    }
  })().catch((err: Error) => {
    // Supervised from the start: a channel failure ends the meeting cleanly, not the process.
    trace.emit('error', { message: err.message, where: 'meeting pump' });
    inbox.close();
  });

  const outcome = await running;
  // The session is over (normally, or because it failed to start). Release anything the pump is
  // waiting on. If it's blocked on the person typing, don't wait for them.
  stopped = true;
  if (settleTimer) clearTimeout(settleTimer);
  releaseIdle();
  inbox.close();
  await Promise.race([pump, new Promise((r) => setTimeout(r, 2000))]);

  // ── close out ──────────────────────────────────────────────────────────────────────────
  const transcriptPath = writeTranscript(store, meetingId, channel, transcript);
  const rating = state.phase === 'ended' ? await channel.rate() : null;
  if (rating && rating.score <= 2) saveEvalCandidate(store.dir, meetingId, runId, rating);
  store.upsertMeeting({
    ...store.meetings().find((m) => m.id === meetingId)!,
    status: 'held',
    ended_at: new Date().toISOString(),
    transcript: transcriptPath,
    ...(outcome.sessionId && { session_id: outcome.sessionId }),
    ...(rating && { rating }),
  });
  // Let pin screenshots land before the commit (bounded), and don't point feedback at one that
  // never did.
  await Promise.race([Promise.allSettled(pinShots), new Promise((r) => setTimeout(r, 15_000))]);
  store.dropMissingShots();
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
    show: (item, segment) => channel.show(item, segment),
    choose: (q, options, evidence) => channel.choose(q, options, evidence),
    confirm: (summary, evidence) => channel.confirm(summary, evidence),
    rate: () => channel.rate(),
    note: (text) => channel.note(text),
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
      `- [${s.id}] ${s.title} (stage: ${s.stage.kind}).${words}${note}${s.prompt ? ` Ask: "${s.prompt}"` : ''}`,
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
function saveEvalCandidate(
  projectDir: string,
  meetingId: string,
  runId: string,
  rating: { score: number; note: string },
) {
  const dir = join(inloopHome(), '.inloop', 'eval-candidates');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${meetingId}.json`),
    `${JSON.stringify({ projectDir, meetingId, runId, rating }, null, 2)}\n`,
  );
}
