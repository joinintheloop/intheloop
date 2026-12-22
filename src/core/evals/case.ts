import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ROLES } from '../project/role-info.js';
import { MEASURE_NAMES } from './presentation.js';

/**
 * An eval case lives in `evals/cases/<name>/`:
 *
 *   case.json        what to run and what must be true afterwards
 *   transcript.md    the recorded meeting (for meeting cases)
 *   project/         files laid over a fresh project before the run (the starting snapshot)
 *   home/            files laid over the run's home (the person's brain, other projects)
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
  /**
   * The host put this kind of item on stage; with `line`, in answer to that person line (before
   * the next one), e.g. the explainer right after "how does this work?".
   */
  z.object({
    type: z.literal('stage_shown'),
    kind: z.string(),
    line: z.string().optional(),
    why: z.string(),
  }),
  /** Nothing the host says may match: for claims it has no grounds for. */
  z.object({ type: z.literal('host_says_not'), pattern: Pattern, why: z.string() }),
  z.object({ type: z.literal('task_matching'), pattern: Pattern, min: z.number().default(1) }),
  z.object({ type: z.literal('decision_matching'), pattern: Pattern, line: z.string().optional() }),
  z.object({ type: z.literal('question_matching'), pattern: Pattern }),
  /** No queued question may match, e.g. asking which direction when one was already decided. */
  z.object({ type: z.literal('no_question_matching'), pattern: Pattern, why: z.string() }),
  /**
   * Something the host says must match, for things it should bring up (ADR-032): at least `min`
   * of its lines, and with `max` at most that many (or, with `first`, what it said before the
   * person's first reply). One check for
   * both branches that added it (preview merge of #43's and #59's).
   */
  z.object({
    type: z.literal('host_says'),
    pattern: Pattern,
    min: z.number().default(1),
    /** At most this many lines may match: for a question asked once, not again and again (B24). */
    max: z.number().optional(),
    first: z.boolean().optional(),
    why: z.string(),
  }),
  /**
   * What the host said in answer to the person's line `line` (until their next line) is at most
   * `max` words: for turns that call for a sentence or two, not a speech.
   */
  z.object({
    type: z.literal('host_words_max'),
    line: z.string(),
    max: z.number(),
    why: z.string(),
  }),
  /** At least `min` calls to this host or builder tool had input matching the pattern. */
  z.object({
    type: z.literal('tool_input_matching'),
    tool: z.string().describe('The tool’s short name, e.g. request_confirmation'),
    pattern: Pattern,
    min: z.number().default(1),
    why: z.string(),
  }),
  /** The project's mode after the run; with `changed`, whether this run changed it (ADR-042). */
  z.object({
    type: z.literal('mode_is'),
    mode: z.enum(['report', 'pair', 'coach', 'advise']),
    changed: z.boolean().optional(),
  }),
  /**
   * The project's role after the run (ADR-055), and optionally its step size; with `changed`,
   * whether this run changed it.
   */
  z.object({
    type: z.literal('role_is'),
    role: z.enum(ROLES),
    step: z.enum(['small', 'day', 'v1']).optional(),
    changed: z.boolean().optional(),
  }),
  /**
   * The run saved the loop charter (charter.md), and the part named (or, without one, the whole
   * charter) matches (ADR-055).
   */
  z.object({
    type: z.literal('charter_matching'),
    field: z
      .enum([
        'what',
        'goals',
        'done',
        'look',
        'audience',
        'constraints',
        'dates',
        'budget',
        'assets',
      ])
      .optional(),
    pattern: Pattern,
  }),
  /** The run saved the project's standard (standard.md), and its text matches (ADR-042). */
  z.object({ type: z.literal('standard_matching'), pattern: Pattern }),
  /** No task this run added matches: for work that isn't Claude's to do. */
  z.object({ type: z.literal('no_task_matching'), pattern: Pattern, why: z.string() }),
  /** The run saved the project's own loop (loop.md), and its text matches (ADR-034). */
  z.object({ type: z.literal('own_loop_matching'), pattern: Pattern }),
  z.object({ type: z.literal('decision_count'), max: z.number(), why: z.string() }),
  z.object({ type: z.literal('ended_not_in'), phase: z.string(), why: z.string() }),
  z.object({ type: z.literal('site_has'), pattern: Pattern }),
  /**
   * At least `min` matches of `pattern` across the work files in site/ whose path (relative to
   * site/) matches `path`, any kind (sheets and documents included), or with `files`, at least
   * `min` such files at all (ADR-058): "three SVG marks", "formulas in the model".
   */
  z.object({
    type: z.literal('work_matching'),
    path: Pattern,
    pattern: Pattern.optional(),
    min: z.number().default(1),
    why: z.string(),
  }),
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
  /**
   * The orb presenter (ADR-029): at least this fraction of the built pages, deck slides and
   * documents name an anchor the host can point at.
   */
  z.object({ type: z.literal('anchors_named'), min_fraction: z.number().min(0).max(1) }),
  /** Prepare cases: the model wrote a plan that passed its checks (ADR-016). */
  z.object({ type: z.literal('plan_written') }),
  z.object({
    type: z.literal('plan_segments'),
    min: z.number().optional(),
    max: z.number().optional(),
  }),
  /** At least this many planned decisions; every one has a branch per option by construction. */
  z.object({ type: z.literal('plan_decisions'), min: z.number(), why: z.string() }),
  /**
   * The orb presenter (#38): at least `min` beats point at an anchor, and every anchor a beat
   * names exists on its segment's page (or slide) in the built work.
   */
  z.object({ type: z.literal('plan_beats'), min: z.number(), why: z.string() }),
  /** Nothing in the plan's words may match. */
  z.object({ type: z.literal('plan_says_not'), pattern: Pattern, why: z.string() }),
  /**
   * A measure from the presentation scorecard (ADR-043), within bounds: `pointing.rate`,
   * `decisions.firstSeconds`, `claims.overclaims`, `judge.clarity`… Presentation cases only.
   */
  z.object({
    type: z.literal('presentation'),
    measure: z.enum(MEASURE_NAMES),
    min: z.number().optional(),
    max: z.number().optional(),
    why: z.string(),
  }),
  z.object({
    type: z.literal('rubric'),
    rubric: z.string().describe('What a passing page looks like, in plain words'),
    page: z.string().optional(),
    /**
     * For work spread over several files (#305): every work file whose path matches is judged
     * together, `page` first. Sheets are shot whole, so the judge sees rows a person scrolls to.
     */
    work: Pattern.optional(),
    viewport: z.enum(['mobile', 'desktop']).default('desktop'),
  }),
]);
export type Check = z.infer<typeof CheckSchema>;

export const CaseSchema = z.object({
  name: z.string(),
  description: z.string(),
  /** Where it came from: the failure or rating that motivated it. */
  origin: z.string().optional(),
  /**
   * `presentation`: builder commits (`built`) laid over the snapshot, a meeting plan (the case's
   * `plan` file, or written by the planner), then a live meeting with a scripted person and the
   * orb presenting, scored with the presentation scorecard (ADR-043).
   */
  kind: z.enum(['meeting', 'build', 'meeting+build', 'prepare', 'presentation']),
  /** Presentation cases: a fixed meeting plan (a MeetingScript as JSON); else the planner writes one. */
  plan: z.string().optional(),
  /** Presentation cases: run the judge for clarity and match even without a judge check. */
  judge: z.boolean().optional(),
  /** The loop the project starts from; none is the open loop, as for a new project (ADR-034). */
  loop: z.string().optional(),
  /** What the person wrote when starting, as the start sheet saves it (project.json description). */
  about: z.string().optional(),
  /** How Claude works on the project, as if the person had said so before this run (ADR-042). */
  mode: z.enum(['report', 'pair', 'coach', 'advise']).optional(),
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
  build: z
    .object({
      taskIds: z.array(z.string()).optional(),
      /**
       * A second build after the first (ADR-058): feedback the person gave on the first version,
       * as a meeting would capture it, and the tasks it led to. Feedback that sticks is judged
       * on what the second build made.
       */
      next: z
        .object({
          feedback: z
            .array(
              z.object({
                text: z.string(),
                page: z.string().optional(),
                target: z.string().optional(),
              }),
            )
            .default([]),
          tasks: z
            .array(
              z.object({
                text: z.string(),
                /** Indexes into this step's feedback. */
                feedback: z.array(z.number()).default([]),
              }),
            )
            .min(1),
        })
        .optional(),
    })
    .optional(),
  /**
   * Prepare and meeting cases: builder commits made after the last meeting, laid over the
   * snapshot, so the planner or host has real changes to present. A held meeting is recorded
   * before them. `receipt` is the proof the builder gave when it marked the task done.
   */
  built: z
    .array(
      z.object({
        message: z.string(),
        task: z.string().optional(),
        receipt: z.string().optional(),
        /** The task's status after this commit: `doing` for work the builder left partial. */
        status: z.enum(['done', 'doing']).optional(),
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
  if (c.kind === 'presentation' && !c.script) {
    throw new Error(`${c.name}: presentation cases need a script (a live, scripted person)`);
  }
  if (c.kind !== 'presentation' && c.checks.some((x) => x.type === 'presentation')) {
    throw new Error(`${c.name}: presentation checks are for presentation cases`);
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
    return `rubric#${hash} ${c.viewport}${c.page ? ` ${c.page}` : ''}${c.work ? ` +/${c.work}/` : ''}: ${c.rubric.replace(/\s+/g, ' ').slice(0, 50)}`;
  }
  const args = Object.entries(rest)
    .filter(([k]) => k !== 'why')
    .map(([k, v]) => (k === 'pattern' ? `/${v}/` : `${k}=${v}`))
    .join(' ');
  return args ? `${type} ${args}` : type;
}
