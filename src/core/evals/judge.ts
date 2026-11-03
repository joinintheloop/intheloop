import { createHash } from 'node:crypto';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { authEnv } from '../auth.js';
import type { Config } from '../config.js';
import { timeId } from '../ids.js';
import { withoutUnsaid } from '../meeting/repeats.js';
import type { MeetingScript } from '../meeting/stage.js';
import { ClaudeAgentRuntime } from '../runtime/claude.js';
import type { EventData, TraceEvent } from '../trace/events.js';
import { loadPrompt } from '../trace/prompt-version.js';
import { TraceWriter } from '../trace/writer.js';
import type { JudgeVerdict, PresentationInputs } from './presentation.js';

/**
 * The model-judged half of the presentation scorecard (ADR-043): clarity, and whether what was
 * said matched what was built. The rubric is a versioned prompt (`prompts/judge.md`), so a change
 * to it shows up in every trace and eval like any other prompt. The judge reads the meeting as
 * text, blind to the person's rating; the two are compared afterwards, never blended.
 */

// Reasoning first, scores last: the grader showed a verdict written first gets explained away.
const SCHEMA = {
  type: 'object',
  properties: {
    rationale: { type: 'string', description: 'The rubric point by point, quoting lines' },
    clarity: { type: 'number', description: '0 to 10' },
    matched: { type: 'number', description: '0 to 10' },
  },
  required: ['rationale', 'clarity', 'matched'],
} as const;

/** The meeting as the person heard it, with what was on stage. */
export function meetingText(events: TraceEvent[]): string {
  const lines: string[] = [];
  // When it happened, so "same time next week" at 3 AM reads as the meeting's own time, not an
  // invented one: evals often run at night (ADR-049).
  const start = Date.parse(events[0]?.ts ?? '');
  if (start)
    lines.push(
      `[meeting started ${new Date(start).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}]`,
    );
  // As heard: the host's sentences the app didn't say are left out (ADR-049).
  for (const e of withoutUnsaid(events)) {
    if (e.type === 'stage.show') {
      const d = e.data as EventData<'stage.show'>;
      const item = d.item as { kind: string; title?: string; page?: string; question?: string };
      const what = item.title ?? item.question ?? item.page ?? '';
      lines.push(
        `[on stage: ${item.kind}${what ? ` "${what}"` : ''}${d.segment ? ` (${d.segment})` : ''}]`,
      );
    } else if (e.type === 'assistant.text' && e.role === 'host') {
      lines.push(`Host: ${(e.data as EventData<'assistant.text'>).text.replace(/\s+/g, ' ')}`);
    } else if (e.type === 'transcript.line') {
      const d = e.data as EventData<'transcript.line'>;
      if (d.speaker === 'person')
        lines.push(`Person${d.interrupted ? ' (interrupting)' : ''}: ${d.text}`);
      else if (d.line_id.startsWith('beats-')) lines.push(`Host (prepared words): ${d.text}`);
      else lines.push(`Host: ${d.text}`);
    } else if (e.type === 'decision.recorded') {
      const d = e.data as EventData<'decision.recorded'>;
      lines.push(`[decided: "${d.question}" → ${d.choice}]`);
    }
  }
  return lines.join('\n');
}

/** What was built, as the judge's ground truth. */
export function builtText(
  script: MeetingScript | undefined,
  tasks: PresentationInputs['tasks'] = [],
  built?: PresentationInputs['built'],
  work: PresentationInputs['work'] = [],
): string {
  const status = new Map(tasks.map((t) => [t.id, t.status]));
  const task = (id?: string) => (id ? ` (task ${status.get(id) ?? 'unknown'})` : '');
  // The commits from git when known; a code-built plan's notes otherwise.
  const changes = built
    ? built.map((b) => `- "${b.text}"${task(b.taskId)}`)
    : (script?.segments ?? [])
        .filter((s) => s.built || s.taskId)
        .map((s) => `- ${s.title}: "${s.built ?? '(no note)'}"${task(s.taskId)}`);
  const nothing = built ? built.length === 0 : script?.prepStatus === 'nothing_new';
  const open = tasks
    .filter((t) => t.status === 'todo' || t.status === 'doing' || t.status === 'blocked')
    .map((t) => `- ${t.text} (${t.status})`);
  return [
    nothing ? 'Nothing was built since the last meeting.' : '',
    changes.length ? `Changes since the last meeting:\n${changes.join('\n')}` : 'No changes.',
    open.length ? `Open tasks:\n${open.join('\n')}` : '',
    work.length
      ? `What that work says (its own text when the meeting started):\n${work.map((w) => `- ${w.path}: ${w.text}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function judgePromptVersion(): string {
  return createHash('sha256').update(loadPrompt('judge.md')).digest('hex').slice(0, 16);
}

/** How many times the judge reads each meeting; the scores are the median (ADR-043, revised). */
export const JUDGE_SAMPLES = 3;

type Sample = Omit<JudgeVerdict, 'samples'>;

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Several readings of one meeting as one verdict: each score is the median of the readings that
 * came back, and the rationale is the reading closest to both medians. Re-judging the same
 * transcripts showed one reading moves by about a point (SD 0.4), enough to flip a pass at the
 * threshold; the median of three holds still. Errors only count when every reading failed.
 */
export function medianVerdict(samples: Sample[]): JudgeVerdict {
  const ok = samples.filter((v) => !v.error);
  const costUsd = samples.reduce((c, v) => c + v.costUsd, 0);
  const first = samples[0];
  if (!first) throw new Error('no judge readings');
  // Every reading failed: still every reading's trace, so usage counts all of them (Codex review).
  if (!ok.length)
    return {
      ...first,
      costUsd,
      ...(samples.length > 1 && { runIds: samples.map((v) => v.runId) }),
    };
  const clarity = median(ok.map((v) => v.clarity));
  const matched = median(ok.map((v) => v.matched));
  const closest = [...ok].sort(
    (a, b) =>
      Math.abs(a.clarity - clarity) +
      Math.abs(a.matched - matched) -
      (Math.abs(b.clarity - clarity) + Math.abs(b.matched - matched)),
  )[0]!;
  return {
    clarity,
    matched,
    rationale: closest.rationale,
    costUsd,
    runId: closest.runId,
    prompt: closest.prompt,
    ...(samples.length > 1 && {
      // Every reading's trace, so usage counts all of them (Codex review).
      runIds: samples.map((v) => v.runId),
      samples: samples.map((v) =>
        v.error ? { clarity: null, matched: null } : { clarity: v.clarity, matched: v.matched },
      ),
    }),
  };
}

export async function judgePresentation(opts: {
  config: Config;
  events: TraceEvent[];
  script?: MeetingScript | undefined;
  tasks?: PresentationInputs['tasks'];
  built?: PresentationInputs['built'];
  work?: PresentationInputs['work'];
  traceDir: string;
  /** Readings to take the median of (default `JUDGE_SAMPLES`). */
  samples?: number;
}): Promise<JudgeVerdict> {
  const n = Math.max(1, Math.min(5, opts.samples ?? JUDGE_SAMPLES));
  const readings = await Promise.all(Array.from({ length: n }, () => judgeOnce(opts)));
  return medianVerdict(readings);
}

/** One reading of the meeting against the rubric. */
async function judgeOnce(opts: {
  config: Config;
  events: TraceEvent[];
  script?: MeetingScript | undefined;
  tasks?: PresentationInputs['tasks'];
  built?: PresentationInputs['built'];
  work?: PresentationInputs['work'];
  traceDir: string;
}): Promise<Sample> {
  const runId = timeId('run');
  const prompt = judgePromptVersion();
  const trace = new TraceWriter({ dir: opts.traceDir, runId, role: 'grader' });
  const text = `${loadPrompt('judge.md')}\n\n<what-was-built>\n${builtText(opts.script, opts.tasks, opts.built, opts.work)}\n</what-was-built>\n\n<the-meeting>\n${meetingText(opts.events)}\n</the-meeting>`;
  const message: SDKUserMessage = {
    type: 'user',
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'text', text }] },
  };
  async function* once() {
    yield message;
  }
  let structured: unknown;
  const outcome = await new ClaudeAgentRuntime().run({
    trace,
    prompt: once(),
    options: {
      model: opts.config.models.grader,
      tools: [],
      settingSources: [],
      skills: [],
      persistSession: false,
      maxTurns: 3,
      outputFormat: { type: 'json_schema', schema: SCHEMA },
      env: authEnv(opts.config.auth),
    },
    meta: {
      model: opts.config.models.grader,
      authMode: opts.config.auth.mode,
      inputs: { judge: 'presentation', judge_prompt: prompt },
    },
    onMessage: (m) => {
      if (m.type === 'result' && m.subtype === 'success') structured = m.structured_output;
    },
  });
  const g = structured as { clarity?: number; matched?: number; rationale?: string } | undefined;
  if (!g || typeof g.clarity !== 'number' || typeof g.matched !== 'number') {
    return {
      clarity: 0,
      matched: 0,
      rationale: '',
      costUsd: outcome.totalCostUsd,
      runId,
      prompt,
      error: `no verdict: ${outcome.subtype}${outcome.errors.length ? ` (${outcome.errors.join('; ')})` : ''}`,
    };
  }
  return {
    clarity: g.clarity,
    matched: g.matched,
    rationale: g.rationale ?? '',
    costUsd: outcome.totalCostUsd,
    runId,
    prompt,
  };
}
