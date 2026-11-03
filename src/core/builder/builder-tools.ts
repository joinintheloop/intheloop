import { join } from 'node:path';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { changedFiles, commit } from '../project/git.js';
import { splitList } from '../project/items.js';
import { findTask } from '../project/plan.js';
import type { ProjectStore } from '../project/store.js';
import type { TraceWriter } from '../trace/writer.js';
import { checkFit, type FitReport, fitCounts, fitSummary, pagesToCheck } from '../work/fit.js';
import { kindOf } from '../work/render.js';
import { screenshotSite, type ViewportName } from './screenshot.js';

/**
 * The builder's custom tools. Every tool takes a required `reason`, which lands in the trace's
 * "why" view. Tools are thin: they validate, call ProjectStore or git, trace, and report back.
 */

export interface BuilderRunState {
  commits: { sha: string; taskId: string }[];
  statusChanges: { taskId: string; to: string }[];
  questions: string[];
  /** Commits still running. A paused (aborted) run can return while one is mid-flight. */
  inFlight?: Set<Promise<unknown>>;
  /** Standing feedback this run checked its work against, by id (ADR-058). */
  checked?: Map<string, FeedbackCheck>;
}

export const CHECK_STATUSES = ['kept', 'waiting', 'replaced'] as const;
export interface FeedbackCheck {
  status: (typeof CHECK_STATUSES)[number];
  how: string;
  by?: string;
}

/**
 * Records the builder's check of its work against standing feedback (ADR-058). `kept`: the work
 * honours it now (and `how` says where). `waiting`: its task isn't done yet. `replaced`: later
 * feedback (`by`) changes it, so it stops standing. Returns what it recorded, or what's wrong.
 */
export function checkFeedback(
  store: ProjectStore,
  checked: Map<string, FeedbackCheck>,
  results: { id: string; status: FeedbackCheck['status']; how: string; by?: string | undefined }[],
): { ok: string[]; errors: string[] } {
  const standing = new Set(store.standingFeedback().map((f) => f.id));
  const ok: string[] = [];
  const errors: string[] = [];
  for (const r of results) {
    if (!standing.has(r.id)) {
      errors.push(`${r.id} isn't standing feedback (unknown, dropped or already replaced)`);
      continue;
    }
    if (r.status === 'replaced') {
      if (!r.by) {
        errors.push(`${r.id}: "replaced" needs \`by\`, the later feedback that changes it`);
        continue;
      }
      try {
        store.replaceFeedback(r.id, r.by);
      } catch (e) {
        errors.push(`${r.id}: ${(e as Error).message}`);
        continue;
      }
    }
    checked.set(r.id, { status: r.status, how: r.how, ...(r.by && { by: r.by }) });
    ok.push(`${r.id} ${r.status}`);
  }
  return { ok, errors };
}

/**
 * Standing feedback a run that made a new version must check (ADR-058): what's about the whole
 * work (no page), and what's about a page this run changed. A page-less note can be about
 * anything, so it's always checked.
 */
export function feedbackToCheck(store: ProjectStore, changedSiteFiles: string[]): string[] {
  const site = changedSiteFiles.filter((f) => f.startsWith('site/')).map((f) => f.slice(5));
  const changed = new Set(site);
  // A stylesheet, script or image can change any page that uses it, so a change to one means
  // every page's feedback; a sheet can change the sheets whose formulas read it (Codex review).
  const shared = site.some((f) => !['page', 'slides', 'doc', 'sheet'].includes(kindOf(f) ?? ''));
  const sheets = site.some((f) => kindOf(f) === 'sheet');
  return store
    .standingFeedback()
    .filter((f) => {
      if (!f.attrs.page || shared) return true;
      const page = f.attrs.page.split('#')[0]!.replace(/^\//, '');
      return changed.has(page) || (sheets && kindOf(page) === 'sheet');
    })
    .map((f) => f.id);
}

const reason = z
  .string()
  .min(3)
  .describe('One line: why you are doing this, citing task/feedback ids');
const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true });

export const RECEIPT_KINDS = ['screenshot', 'test', 'number'] as const;

/**
 * Checks the proof a builder gives for "done" (ADR-042). Returns `ok:<receipt line>` for the
 * plan, or what's missing. A screenshot receipt needs a screenshot taken after the task was
 * marked doing in this run (or any in this run, when it was started in an earlier one); a number
 * receipt has to name a number. A test receipt is the builder's word, so it says what it checked.
 */
export function checkReceipt(
  receipt: { kind: (typeof RECEIPT_KINDS)[number]; detail: string } | undefined,
  shots: number,
  shotsAtDoing: number | undefined,
): string {
  if (!receipt)
    return 'Not marked done: "done" needs a receipt (a screenshot you checked, a test, or a number). Check the work against the task and the standard, then mark it done with the receipt.';
  const detail = receipt.detail.replace(/\s+/g, ' ').trim();
  if (receipt.kind === 'screenshot' && shots <= (shotsAtDoing ?? 0))
    return 'Not marked done: a screenshot receipt needs a screenshot_site call after you started this task. Take one, compare it to the task, then mark it done.';
  if (receipt.kind === 'number' && !/\d/.test(detail))
    return 'Not marked done: a number receipt has to name the number (and where it is).';
  return `ok:${receipt.kind}: ${detail}`;
}

/** Files a builder commit may include: the site, plus plan/feedback/questions updated by tools. */
export const COMMIT_PATHS = ['site', 'plan.md', 'feedback.md', 'questions.md'];

export function builderServer(opts: {
  store: ProjectStore;
  trace: TraceWriter;
  state: BuilderRunState;
  /** Set when the build is paused: no new commits after that. */
  signal?: AbortSignal;
  /** The phone check on a commit's pages (ADR-061); tests swap it. */
  fitCheck?: (projectDir: string, sha: string) => Promise<FitReport[]>;
}) {
  const { store, trace, state } = opts;
  const runId = trace.runId;
  let shotCount = 0;
  /** Screenshots that were really captured: a failed attempt is no receipt (Codex review). */
  let shotsTaken = 0;
  /** How many screenshots there were when each task was marked doing in this run. */
  const shotsAtDoing = new Map<string, number>();

  return createSdkMcpServer({
    name: 'builder',
    version: '1.0.0',
    // Tool search defers MCP tools by default; these are core to every run, so load them upfront.
    alwaysLoad: true,
    tools: [
      tool(
        'screenshot_site',
        'Screenshot a page of the site (mobile and desktop by default) and return the images. Use after every visible change, and compare the result to the task and the feedback that caused it.',
        {
          page: z.string().optional().describe('Path under site/, default index.html'),
          selector: z.string().optional().describe('CSS selector to capture just one element'),
          viewport: z.enum(['mobile', 'desktop', 'both']).optional(),
          reason,
        },
        async (args) => {
          try {
            const viewports: ViewportName[] =
              !args.viewport || args.viewport === 'both' ? ['mobile', 'desktop'] : [args.viewport];
            const shots = await screenshotSite({
              projectDir: store.dir,
              ...(args.page && { page: args.page }),
              ...(args.selector && { selector: args.selector }),
              viewports,
              outDir: join(store.dir, 'runs', runId, 'shots'),
              label: String(++shotCount).padStart(2, '0'),
            });
            if (shots.length) shotsTaken++;
            return {
              content: [
                ...shots.map((s) => ({
                  type: 'image' as const,
                  data: s.base64,
                  mimeType: 'image/png',
                })),
                {
                  type: 'text' as const,
                  text: `Captured ${shots.map((s) => s.viewport).join(' and ')}.`,
                },
              ],
            };
          } catch (err) {
            return fail(`Screenshot failed: ${(err as Error).message}`);
          }
        },
      ),

      tool(
        'read_feedback',
        'Read feedback items from meetings and notes: the acceptance criteria for the tasks that link to them, and, once done, standing rules for the work.',
        {
          ids: z.array(z.string()).optional().describe('Feedback ids; omit for all open feedback'),
          standing: z
            .boolean()
            .optional()
            .describe('All standing feedback, done or not: every rule later versions must keep'),
          reason,
        },
        async (args) => {
          const items = (args.standing ? store.standingFeedback() : store.feedback()).filter((f) =>
            args.ids?.length ? args.ids.includes(f.id) : args.standing || f.status === 'todo',
          );
          if (!items.length) return text('No matching feedback.');
          return text(
            items
              .map(
                (f) =>
                  `${f.id} [${f.status}] ${f.text}${f.attrs.target ? ` (pointing at: ${f.attrs.target}${f.attrs.page ? ` on ${f.attrs.page}` : ''})` : ''}${f.attrs.shot ? ` [screenshot of what they pointed at: ${f.attrs.shot}]` : ''}`,
              )
              .join('\n'),
          );
        },
      ),

      tool(
        'check_feedback',
        'Report your check of the work against standing feedback: everything the person said that still holds, done or not (ADR-058). Check each piece the change could touch, against what you see in your latest screenshot or file. "kept": the work honours it now; say where. "waiting": its task isn’t done yet. "replaced": later feedback from the person changes it; give that feedback’s id in `by`, and the earlier one stops standing. If a task would break a piece of feedback and nothing later changes it, don’t break it: queue a question instead.',
        {
          results: z
            .array(
              z.object({
                id: z.string(),
                status: z.enum(CHECK_STATUSES),
                how: z
                  .string()
                  .min(3)
                  .max(240)
                  .describe('Where the work shows it, e.g. "footer still signs off Maya & Tom"'),
                by: z.string().optional().describe('For replaced: the later feedback id'),
              }),
            )
            .min(1),
          reason,
        },
        async (args) => {
          state.checked ??= new Map();
          const r = checkFeedback(store, state.checked, args.results);
          trace.emit('feedback.checked', {
            results: args.results.filter((x) => r.ok.some((o) => o.startsWith(`${x.id} `))),
          });
          const lines = [
            r.ok.length ? `Recorded: ${r.ok.join(', ')}.` : '',
            r.errors.length ? `Not recorded: ${r.errors.join('; ')}.` : '',
          ].filter(Boolean);
          return r.ok.length ? text(lines.join(' ')) : fail(lines.join(' '));
        },
      ),

      tool(
        'mark_task',
        'Set a task’s status in plan.md. Mark it "doing" when you start. "done" needs a receipt: what proves it, checked against the task, its feedback and the standard. A screenshot receipt needs a screenshot_site call after you marked the task doing; a number receipt names the number and where it is; a test receipt says what you checked and what it showed. Use "blocked" with a note if you queued a question.',
        {
          task_id: z.string(),
          status: z.enum(['doing', 'done', 'blocked']),
          note: z.string().optional(),
          receipt: z
            .object({
              kind: z.enum(RECEIPT_KINDS),
              detail: z
                .string()
                .min(8)
                .max(240)
                .describe(
                  'What it shows, e.g. "mobile hero shows the new headline on one line", "budget.csv total is $4,180, under the $4,500 cap", "all 6 links on index.html point to pages that exist"',
                ),
            })
            .optional()
            .describe('Required for done: the proof (ADR-042)'),
          reason,
        },
        async (args) => {
          try {
            if (args.status === 'doing') shotsAtDoing.set(args.task_id, shotsTaken);
            let receipt: string | undefined;
            if (args.status === 'done') {
              const r = checkReceipt(args.receipt, shotsTaken, shotsAtDoing.get(args.task_id));
              if (!r.startsWith('ok:')) return fail(r);
              receipt = r.slice(3);
            }
            const task = store.setTaskStatus(args.task_id, args.status, args.note);
            if (receipt) {
              store.setTaskAttr(args.task_id, 'receipt', receipt);
              trace.emit('task.receipt', { task_id: args.task_id, receipt });
            }
            state.statusChanges.push({ taskId: args.task_id, to: args.status });
            if (args.status === 'done') {
              for (const fb of splitList(task.attrs.fb)) {
                try {
                  store.setFeedbackStatus(fb, 'done', args.task_id);
                } catch {
                  // Feedback ids in a task can be stale after a hand edit; the task still counts.
                }
              }
            }
            return text(`${args.task_id} is now ${args.status}.`);
          } catch (err) {
            return fail((err as Error).message);
          }
        },
      ),

      tool(
        'queue_question',
        'Ask the person something you can’t decide yourself. It goes on the next meeting’s agenda. Then move on to the next task instead of guessing.',
        { text: z.string().min(5), task_id: z.string().optional(), reason },
        async (args) => {
          const q = store.addQuestion(args.text, runId);
          state.questions.push(q.id);
          if (args.task_id) {
            try {
              store.setTaskStatus(args.task_id, 'blocked', `waiting on ${q.id}`);
              state.statusChanges.push({ taskId: args.task_id, to: 'blocked' });
            } catch {
              // An unknown task id shouldn't lose the question.
            }
          }
          return text(`Queued ${q.id} for the next meeting.`);
        },
      ),

      tool(
        'commit_task',
        'Commit your work on one task. This is the only way to commit: you have no shell or git. One commit per task. The app adds trailers linking the commit to the task, its feedback and this run. The result includes the phone check: the pages you changed rendered at 390×844, with anything that scrolls sideways, is cut off, has text under 14px, or a slide taller than the screen. Fix its problems and commit again before you finish.',
        {
          task_id: z.string(),
          message: z.string().min(5).describe('What changed and why, in one or two sentences'),
          reason,
        },
        async (args) => {
          if (opts.signal?.aborted) return fail('The build was paused; nothing was committed.');
          const job = commitTask(args);
          state.inFlight ??= new Set();
          state.inFlight.add(job);
          let done: Awaited<typeof job>;
          try {
            done = await job;
          } finally {
            state.inFlight.delete(job);
          }
          // After the commit, outside `inFlight`: pausing the build never waits on the check.
          if (!done.sha || opts.signal?.aborted) return done.result;
          const fit = await phoneCheckText({
            dir: store.dir,
            sha: done.sha,
            trace,
            ...(opts.fitCheck && { check: opts.fitCheck }),
            ...(opts.signal && { signal: opts.signal }),
          });
          return fit ? text(`${done.result.content[0]!.text}\n\n${fit}`) : done.result;
        },
      ),
    ],
  });

  function kept(): string[] {
    return [...(state.checked ?? [])].filter(([, c]) => c.status === 'kept').map(([id]) => id);
  }

  async function commitTask(args: {
    task_id: string;
    message: string;
  }): Promise<{ result: ReturnType<typeof text>; sha?: string }> {
    const task = findTask(store.readPlan(), args.task_id);
    if (!task) return { result: fail(`No task ${args.task_id} in plan.md.`) };
    const trailers = {
      'InLoop-Run': runId,
      'InLoop-Task': args.task_id,
      'InLoop-Feedback': splitList(task.attrs.fb).join(', '),
      ...(task.attrs.receipt && { 'InLoop-Receipt': task.attrs.receipt.slice(0, 200) }),
      // Standing feedback checked and kept so far this run (ADR-058).
      ...(kept().length && { 'InLoop-Kept': kept().join(', ') }),
    };
    try {
      const sha = await commit(store.dir, args.message, trailers, COMMIT_PATHS);
      if (!sha)
        return { result: fail('Nothing to commit: no changes under site/ since the last commit.') };
      state.commits.push({ sha, taskId: args.task_id });
      trace.emit('git.commit', { sha, message: args.message, trailers });
      return { result: text(`Committed ${sha.slice(0, 8)} for ${args.task_id}.`), sha };
    } catch (err) {
      return { result: fail(`Commit failed: ${(err as Error).message}`) };
    }
  }
}

const FIT_TIMEOUT_MS = 45_000;

/**
 * The phone check's findings for a builder commit, as text for commit_task's result, traced as
 * `work.fit`. It never fails the commit: a check that can't run (no browser, a timeout) says so
 * in one line.
 */
export async function phoneCheckText(opts: {
  dir: string;
  sha: string;
  trace: TraceWriter;
  check?: (projectDir: string, sha: string) => Promise<FitReport[]>;
  timeoutMs?: number;
  /** The build was paused: stop waiting and say nothing. */
  signal?: AbortSignal;
}): Promise<string> {
  const { sha, trace } = opts;
  let timer: NodeJS.Timeout | undefined;
  try {
    const reports = await Promise.race([
      (opts.check ?? phoneCheck)(opts.dir, sha),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('it took too long')),
          opts.timeoutMs ?? FIT_TIMEOUT_MS,
        );
        opts.signal?.addEventListener('abort', () => reject(new Error('paused')), { once: true });
      }),
    ]);
    if (!reports.length) return '';
    const { problems, warnings } = fitCounts(reports);
    trace.emit('work.fit', {
      sha,
      pages: reports.map((r) => r.page),
      problems,
      warnings,
      issues: reports.flatMap((r) =>
        r.issues.map((i) => ({
          page: r.page,
          kind: i.kind,
          severity: i.severity,
          message: i.message,
          ...(i.selector && { selector: i.selector }),
        })),
      ),
    });
    return fitSummary(reports);
  } catch (err) {
    if (opts.signal?.aborted) return '';
    return `Phone check: couldn't run (${(err as Error).message}).`;
  } finally {
    clearTimeout(timer);
  }
}

/** The pages a commit touched under site/, checked at phone size. */
async function phoneCheck(projectDir: string, sha: string): Promise<FitReport[]> {
  const siteDir = join(projectDir, 'site');
  const pages = pagesToCheck(siteDir, await changedFiles(projectDir, sha));
  return pages.length ? checkFit({ siteDir, pages }) : [];
}
