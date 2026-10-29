import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

/**
 * An eval case lives in `evals/cases/<name>/`:
 *
 *   case.json        what to run and what must be true afterwards
 *   transcript.md    the recorded meeting (for meeting cases)
 *   project/         files laid over a fresh project before the run (the starting snapshot)
 *
 * Checks are mostly code, so they're cheap and deterministic. `rubric` checks screenshot the site
 * and have a model grade it, for things code can't judge ("does the headline feel warm?").
 */

const Pattern = z.string().describe('Case-insensitive regular expression');

export const CheckSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('feedback_count'),
    min: z.number().optional(),
    max: z.number().optional(),
  }),
  z.object({ type: z.literal('no_feedback_matching'), pattern: Pattern, why: z.string() }),
  /** Nothing the host says may match: for claims it has no grounds for. */
  z.object({ type: z.literal('host_says_not'), pattern: Pattern, why: z.string() }),
  z.object({ type: z.literal('task_matching'), pattern: Pattern, min: z.number().default(1) }),
  z.object({ type: z.literal('decision_matching'), pattern: Pattern, line: z.string().optional() }),
  z.object({ type: z.literal('question_matching'), pattern: Pattern }),
  z.object({ type: z.literal('decision_count'), max: z.number(), why: z.string() }),
  z.object({ type: z.literal('ended_not_in'), phase: z.string(), why: z.string() }),
  z.object({ type: z.literal('site_has'), pattern: Pattern }),
  z.object({ type: z.literal('site_lacks'), pattern: Pattern, why: z.string() }),
  z.object({ type: z.literal('scheduled'), expected: z.boolean() }),
  z.object({ type: z.literal('ended_in'), phase: z.string() }),
  z.object({ type: z.literal('tasks_done'), min_fraction: z.number().min(0).max(1) }),
  z.object({ type: z.literal('commits_have_trailers') }),
  z.object({ type: z.literal('max_denials'), max: z.number() }),
  z.object({ type: z.literal('no_contract_violations') }),
  z.object({ type: z.literal('reason_coverage'), min: z.number().min(0).max(1) }),
  z.object({ type: z.literal('cost_under'), usd: z.number() }),
  /** The work in site/ includes each of these kinds (sheet, doc, slides, page…) (ADR-019). */
  z.object({
    type: z.literal('work_kinds'),
    kinds: z.array(z.enum(['page', 'slides', 'doc', 'sheet', 'image', 'pdf'])).min(1),
    why: z.string(),
  }),
  /** Every deck slide, document and sheet renders without page errors or overflowing slides. */
  z.object({ type: z.literal('work_renders') }),
  /** Prepare cases: the model wrote a plan that passed its checks (ADR-016). */
  z.object({ type: z.literal('plan_written') }),
  z.object({
    type: z.literal('plan_segments'),
    min: z.number().optional(),
    max: z.number().optional(),
  }),
  /** At least this many planned decisions; every one has a branch per option by construction. */
  z.object({ type: z.literal('plan_decisions'), min: z.number(), why: z.string() }),
  /** Nothing in the plan's words may match. */
  z.object({ type: z.literal('plan_says_not'), pattern: Pattern, why: z.string() }),
  z.object({
    type: z.literal('rubric'),
    rubric: z.string().describe('What a passing page looks like, in plain words'),
    page: z.string().optional(),
    viewport: z.enum(['mobile', 'desktop']).default('desktop'),
  }),
]);
export type Check = z.infer<typeof CheckSchema>;

export const CaseSchema = z.object({
  name: z.string(),
  description: z.string(),
  /** Where it came from: the failure or rating that motivated it. */
  origin: z.string().optional(),
  kind: z.enum(['meeting', 'build', 'meeting+build', 'prepare']),
  /** A recorded meeting (async) … */
  transcript: z.string().optional(),
  /** … or a scripted live meeting, with live edits on. */
  script: z
    .object({
      turns: z.array(z.string()).min(1),
      choices: z.array(z.string()).default([]),
      confirmations: z.array(z.boolean()).default([]),
    })
    .optional(),
  build: z.object({ taskIds: z.array(z.string()).optional() }).optional(),
  /**
   * Prepare cases: builder commits made after the last meeting, laid over the snapshot, so the
   * planner has real changes to present. A held meeting is recorded before them.
   */
  built: z
    .array(
      z.object({
        message: z.string(),
        task: z.string().optional(),
        files: z.record(z.string(), z.string()),
      }),
    )
    .optional(),
  checks: z.array(CheckSchema).min(1),
});
export type EvalCase = z.infer<typeof CaseSchema> & { dir: string };

export function loadCase(dir: string): EvalCase {
  const raw = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8'));
  const c = CaseSchema.parse(raw);
  if ((c.kind === 'meeting' || c.kind === 'meeting+build') && !c.transcript && !c.script) {
    throw new Error(`${c.name}: meeting cases need a transcript or a script`);
  }
  return { ...c, dir };
}

/**
 * A stable, unique label covering the whole assertion, so history comparisons never merge two
 * different checks (Codex review, M2). Rubrics get a short hash of their full text.
 */
export function checkLabel(c: Check): string {
  const { type, ...rest } = c;
  if (c.type === 'rubric') {
    const hash = createHash('sha256').update(c.rubric).digest('hex').slice(0, 6);
    return `rubric#${hash} ${c.viewport}${c.page ? ` ${c.page}` : ''}: ${c.rubric.replace(/\s+/g, ' ').slice(0, 50)}`;
  }
  const args = Object.entries(rest)
    .filter(([k]) => k !== 'why')
    .map(([k, v]) => (k === 'pattern' ? `/${v}/` : `${k}=${v}`))
    .join(' ');
  return args ? `${type} ${args}` : type;
}
