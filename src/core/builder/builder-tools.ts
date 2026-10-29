import { join } from 'node:path';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { commit } from '../project/git.js';
import { splitList } from '../project/items.js';
import { findTask } from '../project/plan.js';
import type { ProjectStore } from '../project/store.js';
import type { TraceWriter } from '../trace/writer.js';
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
}

const reason = z
  .string()
  .min(3)
  .describe('One line: why you are doing this, citing task/feedback ids');
const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true });

/** Files a builder commit may include: the site, plus plan/feedback/questions updated by tools. */
export const COMMIT_PATHS = ['site', 'plan.md', 'feedback.md', 'questions.md'];

export function builderServer(opts: {
  store: ProjectStore;
  trace: TraceWriter;
  state: BuilderRunState;
  /** Set when the build is paused: no new commits after that. */
  signal?: AbortSignal;
}) {
  const { store, trace, state } = opts;
  const runId = trace.runId;
  let shotCount = 0;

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
        'Read feedback items from meetings: the acceptance criteria for the tasks that link to them.',
        {
          ids: z.array(z.string()).optional().describe('Feedback ids; omit for all open feedback'),
          reason,
        },
        async (args) => {
          const items = store
            .feedback()
            .filter((f) => (args.ids?.length ? args.ids.includes(f.id) : f.status === 'todo'));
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
        'mark_task',
        'Set a task’s status in plan.md. Mark it "doing" when you start, and "done" only after you’ve checked a screenshot. Use "blocked" with a note if you queued a question.',
        {
          task_id: z.string(),
          status: z.enum(['doing', 'done', 'blocked']),
          note: z.string().optional(),
          reason,
        },
        async (args) => {
          try {
            const task = store.setTaskStatus(args.task_id, args.status, args.note);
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
        'Commit your work on one task. This is the only way to commit: you have no shell or git. One commit per task. The app adds trailers linking the commit to the task, its feedback and this run.',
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
          try {
            return await job;
          } finally {
            state.inFlight.delete(job);
          }
        },
      ),
    ],
  });

  async function commitTask(args: { task_id: string; message: string }) {
    const task = findTask(store.readPlan(), args.task_id);
    if (!task) return fail(`No task ${args.task_id} in plan.md.`);
    const trailers = {
      'InLoop-Run': runId,
      'InLoop-Task': args.task_id,
      'InLoop-Feedback': splitList(task.attrs.fb).join(', '),
    };
    try {
      const sha = await commit(store.dir, args.message, trailers, COMMIT_PATHS);
      if (!sha) return fail('Nothing to commit: no changes under site/ since the last commit.');
      state.commits.push({ sha, taskId: args.task_id });
      trace.emit('git.commit', { sha, message: args.message, trailers });
      return text(`Committed ${sha.slice(0, 8)} for ${args.task_id}.`);
    } catch (err) {
      return fail(`Commit failed: ${(err as Error).message}`);
    }
  }
}
