import { commitsSince, resolveRev, trailersOf } from '../project/git.js';
import type { Item } from '../project/items.js';
import { allTasks } from '../project/plan.js';
import type { ProjectStore } from '../project/store.js';
import type { PutBackChange } from './put-back.js';

/**
 * Put it back and the plan (#29): a change that was put back no longer counts as done. The task
 * its commits finished is marked `blocked`, with a note, rather than `todo`: the person just said
 * they don't want it as it was built, so the builder (which skips blocked tasks) mustn't build it
 * again the same way, and the next meeting lists it among what waits on the person. Bringing the
 * change back marks it done again. Only tasks this put-back reopened are touched.
 */

/** The note a reopened task carries in plan.md, so bringing it back knows which to restore. */
export const PUT_BACK_NOTE = 'put back in a meeting: ask how they want it before building it again';

/** The tasks the commits in `before..after` finished (their `InLoop-Task` trailers). */
export async function tasksOfChange(dir: string, before: string, after: string): Promise<string[]> {
  const ids: string[] = [];
  // Both ends must be real versions: a range git can't read would fall back to recent history.
  const ends = await Promise.all([resolveRev(dir, before), resolveRev(dir, after)]).catch(() => []);
  if (!ends[0] || !ends[1]) return ids;
  for (const line of await commitsSince(dir, before, after).catch(() => [])) {
    const sha = line.split(' ')[0];
    if (!sha) continue;
    const id = (await trailersOf(dir, sha).catch(() => ({}) as Record<string, string>))[
      'InLoop-Task'
    ];
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * After a put-back (or a bring-back) landed: reopens the done tasks it undid, or marks done again
 * the ones an earlier put-back reopened. Returns the tasks it changed and one line for the host.
 */
export async function followPlan(
  store: ProjectStore,
  change: PutBackChange,
  before: string,
): Promise<{ tasks: string[]; changed: Item[]; note?: string }> {
  // A put-back's own commit names no task: what it reopened travels on the change.
  const tasks = change.tasks?.length
    ? change.tasks
    : await tasksOfChange(store.dir, before, change.after);
  const plan = allTasks(store.readPlan());
  const changed: Item[] = [];
  for (const id of tasks) {
    const t = plan.find((x) => x.id === id);
    if (!t) continue;
    if (!change.bringBack && t.status === 'done')
      changed.push(store.setTaskStatus(id, 'blocked', PUT_BACK_NOTE));
    else if (change.bringBack && t.status === 'blocked' && t.attrs.note === PUT_BACK_NOTE)
      changed.push(store.setTaskStatus(id, 'done', ''));
  }
  const names = changed.map((t) => `"${t.text}" (${t.id})`).join(', ');
  const note = !changed.length
    ? undefined
    : change.bringBack
      ? `The plan has ${names} done again.`
      : `The plan has ${names} open again, waiting on the person: ask how they'd like it before it's built again.`;
  return { tasks, changed, ...(note && { note }) };
}
