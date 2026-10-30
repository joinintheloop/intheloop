import { createHash } from 'node:crypto';
import { head } from '../project/git.js';
import { type Loop, loopFingerprint } from '../project/loops.js';
import { allTasks, findTask } from '../project/plan.js';
import type { ProjectStore } from '../project/store.js';
import { kindOf } from '../work/render.js';
import { changesSince } from './changes.js';
import type { MeetingScript, ScriptSegment } from './stage.js';

/** Where the model-written plan for the next meeting is kept (ADR-016). */
export const PREPARED_FILE = '.inloop/prepared.json';

export interface PreparedPlan {
  head: string;
  planRevision: string;
  /** What else the plan was written from (open questions), so answering one makes it stale. */
  inputs: string;
  preparedAt: string;
  runId: string;
  script: MeetingScript;
}

/** The prepared plan, if it was written for the project as it is now. */
export async function loadPrepared(store: ProjectStore): Promise<PreparedPlan | undefined> {
  let p: PreparedPlan;
  try {
    p = JSON.parse(store.read(PREPARED_FILE)) as PreparedPlan;
  } catch {
    return undefined;
  }
  // Anything built, any plan change, or a question asked or answered makes it stale.
  if (
    p.head !== (await head(store.dir)) ||
    p.planRevision !== store.planRevision() ||
    p.inputs !== inputsKey(store)
  )
    return undefined;
  return p;
}

/**
 * What else a plan is written from besides HEAD and plan.md: the open questions, and the loop's
 * guidance (editing a personal loop's host.md or builder.md makes a plan stale, ADR-024).
 */
export function inputsKey(store: ProjectStore): string {
  return createHash('sha256')
    .update(store.read('questions.md'))
    .update(loopFingerprint(store.loop().loop))
    .digest('hex')
    .slice(0, 16);
}

/**
 * Builds the presenter script before the host goes live. It's deterministic code, not a model
 * call: it costs nothing, it's instant, and "why did the meeting open with X?" always has a
 * plain answer. The host turns each `say` hint into its own short words, and the person picks
 * where to dive in.
 *
 * It also decides `prepStatus`: if nothing was built since the last meeting (the Mac was off,
 * or the budget ran out), the host offers to reschedule instead of presenting nothing.
 *
 * When a model already wrote a plan for the project as it is now (`presenter.ts`), that plan is
 * used instead; `fresh` skips it, for the planner itself, which starts from this script.
 */
export async function prepareMeeting(
  store: ProjectStore,
  meetingId: string,
  opts: { fresh?: boolean } = {},
): Promise<MeetingScript> {
  const last = store.lastHeldMeeting();
  if (!last) return onboardingScript(meetingId, store.loop().loop);
  if (!opts.fresh) {
    const prepared = await loadPrepared(store);
    if (prepared) return { ...prepared.script, meetingId };
  }

  const plan = store.readPlan();
  const built = await changesSince(store.dir, last);
  const open = allTasks(plan).filter((t) => t.status === 'todo' || t.status === 'doing');
  const blocked = allTasks(plan).filter((t) => t.status === 'blocked');
  const questions = store.questions().filter((q) => q.status === 'todo');
  const prepStatus = built.length === 0 ? 'nothing_new' : open.length ? 'partial' : 'ready';

  const changeSegments = built.map((b) => ({
    ...b,
    id: `change-${b.sha.slice(0, 7)}`,
    title: (b.taskId && findTask(plan, b.taskId)?.text) || b.subject,
  }));
  const segments: ScriptSegment[] = [];
  const agenda = [
    built.length
      ? `What changed (${built.length} update${built.length > 1 ? 's' : ''})`
      : 'Status: nothing new was built',
    ...(questions.length
      ? [`${questions.length} question${questions.length > 1 ? 's' : ''} for you`]
      : []),
    'Your feedback',
    'Next steps and the next meeting',
  ];
  segments.push({
    id: 'opening',
    title: 'Opening',
    say:
      prepStatus === 'nothing_new'
        ? 'Nothing new was built since last time, probably because the app wasn’t running. Offer to reschedule, or switch to a quick check-in.'
        : `Since last time: ${built.length} change${built.length > 1 ? 's' : ''}. List them in one breath and ask where they want to start.`,
    stage: built.length
      ? {
          kind: 'changes',
          items: changeSegments.slice(0, 8).map((c) => ({
            segment: c.id,
            title: c.title,
            sha: c.sha,
          })),
          agenda,
        }
      : { kind: 'agenda', items: agenda },
    prompt: 'Where do you want to start?',
  });
  for (const c of changeSegments) {
    segments.push({
      id: c.id,
      title: c.title,
      // A deck, document or sheet is shown live (step through it); a page as a before/after.
      ...(['slides', 'doc', 'sheet'].includes(kindOf(c.page) ?? '')
        ? {
            say: `Open it on stage and walk through it briefly (for a deck, slide by slide with show_on_stage page "${c.page}#N"): ${c.subject}`,
            stage: { kind: 'site' as const, page: c.page, caption: c.title },
          }
        : {
            say: `Show the before and after, and say what changed in one sentence: ${c.subject}`,
            stage: {
              kind: 'before_after' as const,
              page: c.page,
              before: `${c.sha}^`,
              after: c.sha,
              caption: c.title,
            },
          }),
      prompt: 'Does this work for you?',
      ...(c.taskId && { taskId: c.taskId }),
      built: c.subject,
    });
  }
  for (const q of questions) {
    segments.push({
      id: q.id,
      title: 'Question',
      say: `Ask: ${q.text}`,
      stage: { kind: 'question', question_id: q.id, text: q.text },
    });
  }
  if (blocked.length) {
    segments.push({
      id: 'blocked',
      title: 'Blocked',
      say: `${blocked.length} task(s) are blocked on your answers.`,
      stage: {
        kind: 'text',
        title: 'Blocked tasks',
        body: blocked.map((t) => `${t.id}: ${t.text}`).join('\n'),
      },
    });
  }
  segments.push({
    id: 'next',
    title: 'Next steps',
    say: `Next up: ${
      open
        .slice(0, 3)
        .map((t) => t.text)
        .join('; ') || 'nothing planned; ask what’s next'
    }.`,
    stage: { kind: 'slide', title: 'Next up', bullets: open.slice(0, 3).map((t) => t.text) },
  });
  return { meetingId, kind: 'regular', prepStatus, segments, author: 'code' };
}

/** The first meeting: what the project is, then the loop's own questions, then a first plan. */
function onboardingScript(meetingId: string, loop: Loop): MeetingScript {
  const first = loop.id === 'website' ? 'What are we building?' : `${loop.label}: what is it?`;
  const questions = loop.firstMeeting.questions;
  return {
    meetingId,
    kind: 'onboarding',
    prepStatus: 'ready',
    author: 'code',
    segments: [
      {
        id: 'opening',
        title: 'Welcome',
        say: loop.firstMeeting.opening,
        stage: {
          kind: 'agenda',
          items: [first, ...questions.map((q) => q.ask), 'First plan', 'Next meeting'].slice(0, 7),
        },
        prompt: first,
      },
      ...questions.map((q) => ({
        id: q.id,
        title: q.title,
        say: `Ask: ${q.ask}`,
        stage: { kind: 'text' as const, title: q.ask, body: '' },
      })),
      {
        id: 'plan',
        title: 'First plan',
        say: 'Propose a short first phase (3–5 tasks) and write it with update_plan.',
        stage: { kind: 'text', title: 'First plan', body: '' },
      },
    ],
  };
}
