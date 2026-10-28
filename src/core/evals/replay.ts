import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { runBuilder } from '../builder/builder.js';
import { closeBrowser } from '../builder/screenshot.js';
import type { Config } from '../config.js';
import {
  type Captured,
  type Channel,
  RecordedTranscript,
  type UserTurn,
} from '../meeting/channels.js';
import { runMeeting } from '../meeting/session.js';
import type { DecisionOptionT } from '../meeting/stage.js';
import { cloneAt } from '../project/git.js';
import { ProjectStore } from '../project/store.js';
import { MessageMapper } from '../runtime/claude.js';
import type { EventData, TraceEvent } from '../trace/events.js';
import { eventsOf, lintTrace, readTrace } from '../trace/reader.js';
import { TraceWriter } from '../trace/writer.js';
import { type Tokens, tokensOf } from '../usage.js';
import { reasonCoverage, totalCost } from './runner.js';

/**
 * Two kinds of replay:
 *
 * - **rescore** (free, offline): feed a run's recorded SDK messages through the *current* trace
 *   mapper and lint. Use it after changing how traces are interpreted.
 * - **replay** (live): restore the project to the commit the run started from, and run the same
 *   inputs against the *current* prompts and tools. Use it after changing a prompt or tool, to see
 *   what the agent would do now.
 */

export interface RunSummary {
  runId: string;
  role: string;
  costUsd: number;
  tokens: Tokens;
  tools: Record<string, number>;
  feedback: number;
  decisions: number;
  questions: number;
  tasksDone: number;
  commits: number;
  denials: number;
  lintIssues: number;
  reasons: { covered: number; total: number };
  endedIn?: string;
}

export function summarizeRun(events: TraceEvent[]): RunSummary {
  const tools: Record<string, number> = {};
  for (const c of eventsOf(events, 'tool.call')) tools[c.name] = (tools[c.name] ?? 0) + 1;
  const phases = eventsOf(events, 'phase.transition').filter((p) => p.accepted);
  return {
    runId: events[0]?.run_id ?? '?',
    role: events[0]?.role ?? '?',
    costUsd: totalCost(events),
    tokens: tokensOf(events),
    tools,
    feedback: eventsOf(events, 'feedback.captured').length,
    decisions: eventsOf(events, 'decision.recorded').length,
    questions: eventsOf(events, 'question.queued').length,
    tasksDone: eventsOf(events, 'task.status').filter((t) => t.to === 'done').length,
    commits: eventsOf(events, 'git.commit').length,
    denials: eventsOf(events, 'permission').filter((p) => p.decision === 'deny').length,
    lintIssues: lintTrace(events).length,
    reasons: reasonCoverage(events),
    ...(phases.length && { endedIn: phases.at(-1)!.to }),
  };
}

export function rescore(tracePath: string): {
  before: RunSummary;
  after: RunSummary;
  path: string;
} {
  const original = readTrace(tracePath);
  const start = original[0];
  if (start?.type !== 'run.start') throw new Error(`${tracePath} doesn't start with run.start`);
  const dir = mkdtempSync(join(tmpdir(), 'inloop-rescore-'));
  const trace = new TraceWriter({ dir, runId: start.run_id, role: start.role });
  // Re-emit the app's own events (run.start, guard decisions, inputs) and re-map the SDK messages.
  const mapper = new MessageMapper(trace);
  const DERIVED = new Set([
    'session.init',
    'assistant.text',
    'tool.call',
    'tool.result',
    'turn.end',
  ]);
  for (const e of original) {
    if (e.type === 'sdk.message') mapper.map((e.data as { message: SDKMessage }).message);
    else if (
      !DERIVED.has(e.type) &&
      !(e.type === 'permission' && (e.data as { mechanism: string }).mechanism === 'sdk')
    ) {
      trace.emit(e.type as never, e.data as never);
    }
  }
  return {
    before: summarizeRun(original),
    after: summarizeRun(readTrace(trace.path)),
    path: trace.path,
  };
}

/** Plays back a live meeting: the person's recorded turns, choices and confirmations, in order. */
class ReplayChannel implements Channel {
  readonly kind = 'terminal' as const;
  readonly mode = 'live' as const;
  constructor(
    private turns: EventData<'input'>[],
    private choices: string[],
    private confirmations: boolean[],
  ) {}
  async nextTurn(): Promise<UserTurn | null> {
    const t = this.turns.shift();
    return t ? { text: t.text, lineId: t.line_id ?? 'L?' } : null;
  }
  async say(): Promise<void> {}
  async show(): Promise<void> {}
  async choose(_q: string, options: DecisionOptionT[]): Promise<Captured<{ optionId: string }>> {
    // Match the person's choice by meaning (its label), never by letter alone: if today's options
    // are ordered differently, "B" could mean the opposite design (Codex review, M2).
    const wanted = this.choices.shift();
    const label = wanted?.split(':').slice(1).join(':').trim().toLowerCase();
    const o = label ? options.find((x) => x.label.trim().toLowerCase() === label) : undefined;
    return o
      ? { ok: true, via: 'terminal', optionId: o.id }
      : {
          ok: false,
          error: `the person's recorded choice "${wanted ?? 'none'}" isn't among today's options`,
        };
  }
  async confirm(): Promise<Captured<{ confirmed: boolean }>> {
    const c = this.confirmations.shift();
    return c === undefined
      ? { ok: false, error: 'no recorded confirmation left' }
      : { ok: true, via: 'terminal', confirmed: c };
  }
  async rate(): Promise<null> {
    return null;
  }
  note(): void {}
}

export async function replayRun(
  tracePath: string,
  config: Config,
): Promise<{ before: RunSummary; after: RunSummary; projectDir: string; newRunIds: string[] }> {
  const events = readTrace(tracePath);
  const start = events.find((e) => e.type === 'run.start');
  if (!start) throw new Error(`${tracePath} has no run.start`);
  const data = start.data as EventData<'run.start'>;
  if (!data.project_head)
    throw new Error('this run recorded no project_head, so its starting state is unknown');

  const projectDir = dirname(dirname(tracePath));
  const home = mkdtempSync(join(tmpdir(), 'inloop-replay-'));
  const dest = join(home, basename(projectDir));
  await cloneAt(projectDir, dest, data.project_head);
  const store = new ProjectStore(dest);
  const newRunIds: string[] = [];

  if (start.role === 'host') {
    const inputs = eventsOf(events, 'input');
    const transcript = inputs.find((i) => i.source === 'transcript');
    const channel: Channel = transcript
      ? new RecordedTranscript(transcript.text)
      : new ReplayChannel(
          inputs.filter((i) => i.source === 'user'),
          eventsOf(events, 'decision.recorded').map((d) => d.choice),
          eventsOf(events, 'confirmation.captured').map((c) => c.confirmed),
        );
    const m = await runMeeting(store, config, channel, {
      liveEdits: eventsOf(events, 'builder.spawn').length > 0,
    });
    newRunIds.push(m.runId, ...m.liveEditRuns);
  } else if (start.role === 'live_edit') {
    // A live edit starts from records the meeting made but hadn't committed yet, so its starting
    // state can't be restored on its own (Codex review, M2).
    throw new Error(
      `live edits can't be replayed alone; replay the meeting that started it: ${start.parent_run_id ?? '(unknown)'}`,
    );
  } else if (start.role === 'builder') {
    const inputs = (data.inputs ?? {}) as {
      kind?: 'build' | 'live_edit';
      task_ids?: string[];
      feedback_ids?: string[];
      instruction?: string;
    };
    const r = await runBuilder(store, config, {
      kind: inputs.kind ?? 'build',
      ...(inputs.task_ids?.length && { taskIds: inputs.task_ids }),
      ...(inputs.feedback_ids?.length && { feedbackIds: inputs.feedback_ids }),
      ...(inputs.instruction && { instruction: inputs.instruction }),
    });
    newRunIds.push(r.runId);
    await closeBrowser();
  } else {
    throw new Error(`can't replay a ${start.role} run`);
  }

  const replayed = readTrace(join(dest, 'runs', `${newRunIds[0]}.jsonl`));
  return {
    before: summarizeRun(events),
    after: summarizeRun(replayed),
    projectDir: dest,
    newRunIds,
  };
}
