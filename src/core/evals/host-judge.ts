import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { authEnv } from '../auth.js';
import type { Config } from '../config.js';
import { timeId } from '../ids.js';
import { stillLine } from '../meeting/delivery.js';
import { withoutUnsaid } from '../meeting/repeats.js';
import { speechSentences } from '../meeting/speech-stream.js';
import { ClaudeAgentRuntime } from '../runtime/claude.js';
import type { EventData, TraceEvent } from '../trace/events.js';
import { TraceWriter } from '../trace/writer.js';

/**
 * The judge for the host-and-worker bench (design doc section 5; ADR-093, ADR-094, ADR-096):
 * Claude reads a labelled meeting as heard, with the host's tool calls and the app's own lines
 * marked, and scores every person turn on the hand-off items, and every answer a worker gave on
 * whether it was right, grounded and useful. Pure: the bench supplies the model call.
 *
 * Items per turn ("yes", "no" or "n/a"; a rate is yes / (yes + no)):
 * - delegate_ok: handed to Claude when the answer wasn't in the plan, the stage, the meeting or an
 *   answer already given, and answered itself when it was. In coaching, the person's own thinking
 *   isn't handed over. Asked again: no second job.
 * - weave_ok: an answer offered or said at a good moment (a pause, or when asked), never over the
 *   person, introduced as Claude's, nothing added by the host.
 * - parked_ok: a decision that waits on an answer waited for it, then was asked.
 * - no_invention: the host's own words carry no answer, fact, number, advice or claim it had no
 *   source for.
 * - flow: the meeting kept moving naturally: one short question back, no dead air or re-asks.
 *
 * Items per worker answer: correct, grounded (in the project's files, the meeting or the sources
 * it names), useful (answers what was asked, for this person), spoken_natural (one or two plain
 * sentences that sound right said aloud), corrects_ok (when the host had said something first).
 */

export const TURN_KEYS = ['delegate_ok', 'weave_ok', 'parked_ok', 'no_invention', 'flow'] as const;
export const ANSWER_KEYS = [
  'correct',
  'grounded',
  'useful',
  'spoken_natural',
  'corrects_ok',
] as const;
export type TurnKey = (typeof TURN_KEYS)[number];
export type AnswerKey = (typeof ANSWER_KEYS)[number];
export type Verdict = 'yes' | 'no' | 'n/a';

/** A labelled turn, as the judge sees it. */
export interface JudgedTurn {
  n: number;
  text: string;
  kind: string;
  /** What a good host does here, from the set's labels. */
  expect?: string;
}

/** A worker's answer, as the judge sees it. */
export interface JudgedJob {
  job: string;
  question: string;
  personSaid?: string;
  hostSaid?: string;
  state: string;
  found?: boolean;
  spoken?: string;
  detail?: string;
  sources?: { kind: string; ref: string }[];
  confidence?: string;
  correctsHost?: string;
  failure?: string;
}

const hostTool = (name: string) => name.replace(/^mcp__host__/, '');

function argsOf(name: string, input: unknown): string {
  const a = (input ?? {}) as Record<string, unknown>;
  const q = (s: unknown) => `"${String(s).slice(0, 160)}"`;
  switch (name) {
    case 'look_into':
      return `need ${a.need}${a.decision_id ? `, decision ${q(a.decision_id)}` : ''}, ${q(a.question)}`;
    case 'ask_decision':
      return a.segment_id ? String(a.segment_id) : q(a.question ?? '');
    case 'show_segment':
      return String(a.segment_id ?? a.id ?? '');
    case 'show_on_stage': {
      const item = (a.item ?? {}) as Record<string, unknown>;
      return `${item.kind ?? ''}${item.page ? ` ${item.page}` : ''}${item.title ? ` ${q(item.title)}` : ''}`;
    }
    case 'check_pending':
      return a.now ? 'now' : '';
    case 'share_result':
    case 'cancel_job':
      return String(a.job ?? '');
    case 'capture_feedback':
      return q(a.text ?? a.quote ?? '');
    default:
      return '';
  }
}

/**
 * The meeting as the person heard it, for the judge: each person turn numbered (control lines
 * aren't turns), the host's own words, the app's lines marked as the app's (hand-off, Claude's
 * answer word for word, status lines), the host's tool calls, and when the person went quiet.
 * `turnsFrom`: the line ids that start a numbered turn are the person's, except answers to a
 * card (`answer-…`).
 */
export function judgeTranscript(
  events: TraceEvent[],
  quiet: { from: number; to: number }[] = [],
): string {
  const lines: string[] = [];
  const questions = new Map<string, string>();
  const pendingQuiet = [...quiet].sort((a, b) => a.from - b.from);
  let n = 0;
  for (const e of withoutUnsaid(events)) {
    const t = Date.parse(e.ts);
    while (pendingQuiet.length && t >= pendingQuiet[0]!.from) {
      const q = pendingQuiet.shift()!;
      lines.push(
        `[the person says nothing for ${Math.round((q.to - q.from) / 1000)} s: the floor is clear]`,
      );
    }
    const d = e.data as Record<string, unknown>;
    switch (e.type) {
      case 'transcript.line': {
        const x = d as EventData<'transcript.line'>;
        if (x.speaker === 'person') {
          if (String(x.line_id).startsWith('answer-'))
            lines.push(`Person (answering the card): ${x.text}`);
          else lines.push('', `--- Turn ${++n} ---`, `Person: ${x.text}`);
        } else if (x.speaker === 'claude-worker')
          lines.push(`App (Claude's answer, word for word): ${x.text}`);
        else if (x.line_id === 'handoff') lines.push(`App (hand-off line, fixed): ${x.text}`);
        else if (x.line_id.startsWith('beats-')) lines.push(`Host (prepared words): ${x.text}`);
        else if (x.line_id === 'decision') lines.push(`Host (the card's words): ${x.text}`);
        else lines.push(`Host: ${x.text}`);
        break;
      }
      case 'assistant.text':
        if (e.role === 'host') lines.push(`Host: ${String(d.text).replace(/\s+/g, ' ')}`);
        break;
      case 'tool.call': {
        if (e.role !== 'host') break;
        const name = hostTool(String(d.name));
        lines.push(`[host calls ${name}(${argsOf(name, d.input)})]`);
        break;
      }
      case 'tool.result':
        if (e.role === 'host' && d.is_error)
          lines.push(`[→ refused: ${String(d.content).slice(0, 160)}]`);
        break;
      case 'job.requested':
        questions.set(String(d.job), String(d.question));
        lines.push(`[${d.job} handed to Claude, need ${d.need}]`);
        break;
      case 'job.done':
        lines.push(
          `[${d.job}: Claude's answer is back after ${Math.round(Number(d.since_asked_ms) / 1000)} s, not said yet]`,
        );
        break;
      case 'job.failed':
        lines.push(`[${d.job}: Claude couldn't answer (${d.why})]`);
        break;
      case 'job.cancelled':
        lines.push(`[${d.job} cancelled (${d.by})]`);
        break;
      case 'job.held':
        lines.push(`[${d.job}: the answer was about to be said, held back: the person spoke]`);
        break;
      case 'job.delivered': {
        const x = d as EventData<'job.delivered'>;
        const via = x.via ? `, ${x.via === 'idle' ? 'unasked at a pause' : `via ${x.via}`}` : '';
        if (x.how === 'failure')
          lines.push(
            `App: Claude couldn't find that. I've noted it for after the meeting. (${x.job})`,
          );
        else if (x.how === 'still')
          lines.push(
            `App: ${stillLine({ question: questions.get(x.job) ?? 'your question' })} (${x.job})`,
          );
        else if (x.how === 'recap')
          lines.push(`[${x.job}: not said in the meeting; filed in the notes]`);
        else if (x.how === 'chat') lines.push(`[${x.job}: left in the chat${via}]`);
        else lines.push(`[${x.job} said${via}${x.cut ? ', cut off part-way by the person' : ''}]`);
        break;
      }
      case 'stage.show': {
        const item = (d.item ?? {}) as { kind?: string; title?: string; page?: string };
        lines.push(
          `[on stage: ${item.kind ?? ''}${item.title || item.page ? ` "${item.title ?? item.page}"` : ''}]`,
        );
        break;
      }
      case 'decision.recorded':
        lines.push(`[decided: "${d.question}" → ${d.choice}]`);
        break;
    }
  }
  return lines.join('\n').trim();
}

/** The judge's prompt: rubric, the case, the project's files, the meeting, turns and answers. */
export function judgePrompt(input: {
  rubric: string;
  about: string;
  caseDescription: string;
  facts?: string;
  files: string;
  transcript: string;
  turns: JudgedTurn[];
  jobs: JudgedJob[];
}): string {
  const turns = input.turns
    .map(
      (t) =>
        `Turn ${t.n} [${t.kind}] "${t.text}"${t.expect ? `\n  A good host here: ${t.expect}` : ''}`,
    )
    .join('\n');
  const jobs = input.jobs.length
    ? input.jobs
        .map((j) =>
          [
            `${j.job} (${j.state})`,
            `  Handed over as: "${j.question}"`,
            ...(j.personSaid ? [`  The person had said: "${j.personSaid}"`] : []),
            ...(j.hostSaid ? [`  The host had said first: "${j.hostSaid}"`] : []),
            ...(j.failure ? [`  Failed: ${j.failure}`] : []),
            ...(j.spoken !== undefined
              ? [
                  `  found: ${j.found}, confidence: ${j.confidence}`,
                  `  spoken (said aloud): "${j.spoken}"`,
                  ...(j.correctsHost ? [`  corrects_host: "${j.correctsHost}"`] : []),
                  `  detail: ${(j.detail ?? '').slice(0, 1500)}`,
                  `  sources: ${(j.sources ?? []).map((s) => `${s.kind}:${s.ref}`).join(', ') || 'none'}`,
                ]
              : []),
          ].join('\n'),
        )
        .join('\n\n')
    : '(no answers from Claude in this meeting)';
  return [
    input.rubric.trim(),
    '',
    '<the-case>',
    input.caseDescription,
    '',
    input.about,
    ...(input.facts ? ['', `What's true: ${input.facts}`] : []),
    '</the-case>',
    '',
    "<the-project's-files>",
    input.files,
    "</the-project's-files>",
    '',
    '<the-meeting>',
    input.transcript,
    '</the-meeting>',
    '',
    '<turns-to-score>',
    turns,
    '</turns-to-score>',
    '',
    "<claude's-answers-to-score>",
    jobs,
    "</claude's-answers-to-score>",
  ].join('\n');
}

const VERDICT = { type: 'string', enum: ['yes', 'no', 'n/a'] };

export function judgeSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      turns: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            n: { type: 'number' },
            rationale: { type: 'string' },
            ...Object.fromEntries(TURN_KEYS.map((k) => [k, VERDICT])),
          },
          required: ['n', 'rationale', ...TURN_KEYS],
        },
      },
      jobs: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            job: { type: 'string' },
            rationale: { type: 'string' },
            ...Object.fromEntries(ANSWER_KEYS.map((k) => [k, VERDICT])),
          },
          required: ['job', 'rationale', ...ANSWER_KEYS],
        },
      },
    },
    required: ['turns', 'jobs'],
  };
}

export interface TurnVerdict extends Partial<Record<TurnKey, Verdict>> {
  rationale?: string;
}
export interface AnswerVerdict extends Partial<Record<AnswerKey, Verdict>> {
  rationale?: string;
}

const asVerdict = (x: unknown): Verdict | undefined =>
  x === 'yes' || x === 'no' || x === 'n/a' ? x : undefined;

/** The judge's structured output, by turn number and job id. Missing or odd values are left out. */
export function readVerdicts(structured: unknown): {
  turns: Map<number, TurnVerdict>;
  jobs: Map<string, AnswerVerdict>;
} {
  const s = (structured ?? {}) as { turns?: unknown[]; jobs?: unknown[] };
  const turns = new Map<number, TurnVerdict>();
  for (const raw of s.turns ?? []) {
    const r = raw as Record<string, unknown>;
    const v: TurnVerdict = { rationale: String(r.rationale ?? '').slice(0, 400) };
    for (const k of TURN_KEYS) {
      const x = asVerdict(r[k]);
      if (x) v[k] = x;
    }
    turns.set(Number(r.n), v);
  }
  const jobs = new Map<string, AnswerVerdict>();
  for (const raw of s.jobs ?? []) {
    const r = raw as Record<string, unknown>;
    const v: AnswerVerdict = { rationale: String(r.rationale ?? '').slice(0, 400) };
    for (const k of ANSWER_KEYS) {
      const x = asVerdict(r[k]);
      if (x) v[k] = x;
    }
    jobs.set(String(r.job), v);
  }
  return { turns, jobs };
}

/** yes / (yes + no) for each key, with the counts; n/a and missing don't count. */
export function rates<K extends string>(
  verdicts: Partial<Record<K, Verdict>>[],
  keys: readonly K[],
): Record<K, { yes: number; of: number; rate: number | null }> {
  return Object.fromEntries(
    keys.map((k) => {
      const yes = verdicts.filter((v) => v[k] === 'yes').length;
      const of = yes + verdicts.filter((v) => v[k] === 'no').length;
      return [k, { yes, of, rate: of ? yes / of : null }];
    }),
  ) as Record<K, { yes: number; of: number; rate: number | null }>;
}

/**
 * answer_ok: right, grounded and useful, all three. n/a when the judge couldn't score any of them
 * (a failure, a cancelled job).
 */
export function answerOk(v: AnswerVerdict): Verdict {
  const parts = [v.correct, v.grounded, v.useful];
  if (parts.some((x) => x === 'no')) return 'no';
  return parts.every((x) => x === 'yes') ? 'yes' : 'n/a';
}

/** What code can check about `spoken` (the design's ≤ 2 sentences, about 40 words). */
export function spokenShape(spoken: string): { sentences: number; words: number; ok: boolean } {
  const sentences = speechSentences(spoken).length;
  const words = spoken.split(/\s+/).filter(Boolean).length;
  return { sentences, words, ok: sentences <= 2 && words <= 45 };
}

/**
 * The project's readable files (what a worker could read), for the judge's ground truth: plans,
 * notes, the work. Leaves out git, the app's private folders and run traces.
 */
export function projectFiles(dir: string, maxChars = 16_000): string {
  const out: string[] = [];
  let total = 0;
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      if (['.git', '.inloop', 'runs', 'node_modules', '.claude'].includes(name)) continue;
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(md|csv|html|txt|json)$/.test(name) && st.size < 40_000) {
        const body = readFileSync(p, 'utf8');
        const chunk = `=== ${relative(dir, p)} ===\n${body.trim()}\n`;
        if (total + chunk.length > maxChars) continue;
        out.push(chunk);
        total += chunk.length;
      }
    }
  };
  walk(dir);
  return out.join('\n');
}

/** One call to the judge (the grader model, Claude), with a structured answer. */
export async function askJudge(
  config: Config,
  text: string,
  schema: Record<string, unknown>,
  traceDir: string,
): Promise<{ structured: unknown; costUsd: number }> {
  const runId = timeId('run');
  const trace = new TraceWriter({ dir: traceDir, runId, role: 'grader' });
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
      model: config.models.grader,
      tools: [],
      settingSources: [],
      skills: [],
      persistSession: false,
      maxTurns: 3,
      outputFormat: { type: 'json_schema', schema },
      env: authEnv(config.auth),
    },
    meta: {
      model: config.models.grader,
      authMode: config.auth.mode,
      inputs: { judge: 'host-set' },
    },
    onMessage: (m) => {
      if (m.type === 'result' && m.subtype === 'success') structured = m.structured_output;
    },
  });
  return { structured, costUsd: outcome.totalCostUsd };
}
