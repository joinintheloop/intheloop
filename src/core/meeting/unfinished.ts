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
export function planCutOffNotes(store: ProjectStore, meetingId: string): string[] {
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
      phase: CUT_OFF_PHASE,
      text: f.text,
      feedback_ids: [f.id],
    })),
    `notes from ${meetingId}, which stopped early`,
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
