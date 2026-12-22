import { commit } from '../project/git.js';
import { allTasks } from '../project/plan.js';
import type { ProjectStore } from '../project/store.js';

/** Where notes from a meeting that stopped go in the plan. */
export const CUT_OFF_PHASE = 'From the meeting that stopped';

/**
 * A meeting that stops part way (Claude dropped out, the app was force-quit) may have taken down
 * what the person asked for and never reached the step that turns it into tasks. Builds work from
 * tasks, so those notes would wait for someone to notice them. Each one no task covers becomes a
 * task, in the person's words, as a note between meetings does. Returns the new task ids.
 */
export function planCutOffNotes(
  store: ProjectStore,
  meetingId: string,
  phase = CUT_OFF_PHASE,
): string[] {
  const covered = new Set(
    allTasks(store.readPlan()).flatMap((t) =>
      String(t.attrs.fb ?? '')
        .split(',')
        .map((x) => x.trim()),
    ),
  );
  const loose = store
    .standingFeedback()
    .filter((f) => f.attrs.mtg === meetingId && f.status === 'todo' && !covered.has(f.id));
  if (!loose.length) return [];
  return store.updatePlan(
    loose.map((f) => ({
      op: 'add_task' as const,
      phase,
      text: f.text,
      feedback_ids: [f.id],
    })),
    `notes from ${meetingId} that no task covered`,
  ).added;
}

/** Where the first task goes when the person left before the plan was made. */
export const FIRST_VERSION_PHASE = 'First version';

/** They said not to start yet, so nothing is made up for them to come back to. */
export const askedToWait = (said: string): boolean =>
  [
    // "Don't start yet", "don't make anything": but not "don't make it beige", which is feedback.
    /\b(?:don['’]?t|do not|not to|no need to)\s+(?:\w+\s+)?(?:start|begin)\b/i,
    /\b(?:don['’]?t|do not|not to|no need to)\s+(?:\w+\s+)?(?:build|make|do)\s+(?:anything|any of|it (?:yet|now))\b/i,
    /\b(?:hold off|not (?:just )?yet|nothing (?:for now|yet))\b/i,
    /\bjust (?:thinking|talking|exploring)\b/i,
  ].some((r) => r.test(said));

/**
 * A first meeting can end well and still have no plan: the person says goodbye once they've
 * described the thing, before the host reaches "First plan" (Emberbuoy, 2026-12-22: "tomorrow at
 * ten, with the raft in four skies", and nothing was built). What they asked for becomes tasks,
 * or, with nothing noted down, one task to build a first version from the charter. Returns the
 * new task ids; none when there's nothing to go on, or a plan already.
 */
export function planFirstVersion(store: ProjectStore, meetingId: string): string[] {
  if (allTasks(store.readPlan()).length) return [];
  const notes = planCutOffNotes(store, meetingId, FIRST_VERSION_PHASE);
  if (notes.length) return notes;
  const what = store.charter().what?.trim();
  if (!what) return [];
  return store.updatePlan(
    [
      {
        op: 'add_task',
        phase: FIRST_VERSION_PHASE,
        text: `Build a first version to react to, from the charter: ${what}`,
      },
    ],
    `${meetingId} ended before a plan was made`,
  ).added;
}

/**
 * Saves what a force-quit meeting had written down but not committed, so a paused build can't
 * discard it. True when there was something: that's work the meeting leaves behind.
 */
export async function saveCutOffWork(store: ProjectStore, meetingId: string): Promise<boolean> {
  // A first meeting that is still to be had: it agrees the plan, so nothing is built before it.
  if (store.kickoffPending()) return false;
  planCutOffNotes(store, meetingId);
  const sha = await commit(
    store.dir,
    'Notes from a meeting that was cut off',
    { 'InLoop-Meeting': meetingId },
    ['plan.md', 'feedback.md', 'questions.md'],
  );
  return sha !== undefined;
}
