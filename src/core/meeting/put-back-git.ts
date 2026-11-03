import { enqueue, ProjectBusy } from '../builder/queue.js';
import { commit, hasChanges, resolveRev, reverseChange } from '../project/git.js';
import {
  cleanLabel,
  PUT_BACK_TRAILER,
  type PutBackChange,
  type PutBackResult,
} from './put-back.js';

/** Only the work moves; the plan, feedback and records stay as they are. */
const WORK = ['site'];

/**
 * Puts a change back as a new commit. Refuses, touching nothing, while the work has unsaved
 * changes (a live edit is still writing), when the change can't be found, and when the same lines
 * changed again since (a later change built on it).
 */
export async function putBack(
  dir: string,
  change: PutBackChange,
  trailers: Record<string, string> = {},
): Promise<PutBackResult> {
  // One writer at a time: the builder's own project lock, which other processes (a build in the
  // CLI) hold too, so a put-back can't land between a builder's writes (Codex review).
  try {
    return await enqueue(dir, () => putBackNow(dir, change, trailers));
  } catch (err) {
    if (!(err instanceof ProjectBusy)) throw err;
    return {
      ok: false,
      why: 'busy',
      message: 'Claude is building this loop right now. Try again once that has finished.',
    };
  }
}

async function putBackNow(
  dir: string,
  change: PutBackChange,
  trailers: Record<string, string>,
): Promise<PutBackResult> {
  const label = cleanLabel(change.label);
  let before: string | undefined;
  let after: string | undefined;
  try {
    before = await resolveRev(dir, change.before);
    after = await resolveRev(dir, change.after);
  } catch {
    // Not a revision at all (resolveRev refuses anything git could read as an option).
  }
  if (!before || !after)
    return { ok: false, why: 'unknown', message: `I can't find that version of "${label}".` };
  if (await hasChanges(dir, WORK))
    return {
      ok: false,
      why: 'busy',
      message: 'The work is being changed right now. Try again once that edit has finished.',
    };
  const r = await reverseChange(dir, before, after, WORK);
  if ('empty' in r)
    return { ok: false, why: 'nothing', message: `"${label}" didn't change the work itself.` };
  if ('undone' in r)
    return { ok: false, why: 'nothing', message: `"${label}" is already put back.` };
  if ('conflict' in r)
    return {
      ok: false,
      why: 'changed',
      message: `"${label}" has been built on since, so it can't be put back on its own.`,
    };
  const subject = change.bringBack ? `Bring back: ${label}` : `Put back: ${label}`;
  const sha = await commit(dir, subject, { ...trailers, [PUT_BACK_TRAILER]: after }, WORK);
  if (!sha) return { ok: false, why: 'nothing', message: `"${label}" is already as it was.` };
  return {
    ok: true,
    sha,
    files: r.files,
    undo: {
      before: `${sha}^`,
      after: sha,
      ...(change.page && { page: change.page }),
      label,
      ...(!change.bringBack && { bringBack: true }),
    },
  };
}
