import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  cancelBooking,
  cancellationFor,
  moveBooking,
  standingBookings,
} from '../calendar/bookings.js';
import { inMeetingElsewhere, processAlive } from '../meeting/repair.js';
import { writeAtomic } from '../moodboard/store.js';
import { isSharedLoop } from '../sharing/identity.js';
import { homeBrainDir, loopIndex, refreshLoopIndex, setLoopLeftOut } from './brain.js';
import {
  ARCHIVED,
  type ArchivedMark,
  archivedMark,
  isArchived,
  loopNames,
  loopTitle,
  ownLoopDir,
} from './loop-folders.js';
import { type Meeting, ProjectStore } from './store.js';
import type { Trash } from './trash.js';

/**
 * Archiving, restoring and deleting a loop (ADR-145). These change files only; stopping the
 * loop's build, refusing during this app's own meeting and holding the builder's lock around these
 * is the caller's job (service.ts). Another copy's meeting is looked for again here, at the last
 * moment before anything changes.
 */

/**
 * Another copy of the app (the CLI, say) is in this loop's meeting or building it right now.
 * This process's own work is known to the service, so it isn't counted here.
 */
export function busyElsewhere(dir: string): 'meeting' | 'building' | undefined {
  // Unreadable meetings: nothing is running from them.
  if (attempt(() => inMeetingElsewhere(new ProjectStore(dir)))) return 'meeting';
  try {
    const pid = Number(readFileSync(join(dir, '.inloop', 'builder.lock'), 'utf8'));
    if (pid > 0 && pid !== process.pid && processAlive(pid)) return 'building';
  } catch {
    // No lock: nobody is building.
  }
  return undefined;
}

/** Runs `fn`; a loop with unreadable files can still be archived, restored and deleted. */
function attempt<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

function upcoming(store: ProjectStore, now: Date): Meeting | undefined {
  return attempt(() =>
    standingBookings(store).find(
      (m) => m.kind !== 'catch-up' && Date.parse(m.scheduled_for!) > now.getTime(),
    ),
  );
}

function refuseInMeeting(store: ProjectStore, doing: 'archive' | 'delete'): void {
  if (attempt(() => inMeetingElsewhere(store)))
    throw new Error(`“${loopTitle(store)}” is in a meeting. End the meeting, then ${doing} it.`);
}

const refreshIndex = (home: string) => {
  if (existsSync(homeBrainDir(home))) attempt(() => refreshLoopIndex(home));
};

/**
 * Takes a loop off Home. Every file stays. Its upcoming meeting is cancelled, except in a shared
 * loop: archiving is for this Mac, and the meeting may be someone else's.
 */
export function archiveLoop(
  name: string,
  home: string,
  now = new Date(),
): { booking?: { id: string; when: string } } {
  const dir = ownLoopDir(name, home);
  if (isArchived(name, home)) return {};
  const store = new ProjectStore(dir);
  const leftOut = attempt(() => loopIndex(home).find((l) => l.name === name)?.leftOut);
  const mark: ArchivedMark = { at: now.toISOString(), ...(leftOut && { leftOut: true }) };
  const save = () => writeAtomic(join(dir, ARCHIVED), `${JSON.stringify(mark, null, 2)}\n`);
  // A meeting records itself under this lock too, so one can't start between the look and the mark.
  const booking = store.locked(() => {
    refuseInMeeting(store, 'archive');
    save();
    const next = isSharedLoop(dir) ? undefined : upcoming(store, now);
    // Said, and written down for restoring, only if it was really cancelled.
    if (!next || !attempt(() => cancelBooking(store, next.id))) return undefined;
    mark.booking = next.id;
    attempt(save);
    return next;
  });
  refreshIndex(home);
  return booking ? { booking: { id: booking.id, when: booking.scheduled_for! } } : {};
}

/**
 * Puts an archived loop back on Home as it was, with the meeting archiving cancelled when its time
 * is still ahead and nothing else was booked.
 */
export function restoreLoop(
  name: string,
  home: string,
  now = new Date(),
): { booking?: { id: string; when: string } } {
  const dir = ownLoopDir(name, home);
  const mark = archivedMark(name, home);
  if (!mark) return {};
  rmSync(join(dir, ARCHIVED), { force: true });
  if (mark.leftOut) attempt(() => setLoopLeftOut(name, true, home));
  else refreshIndex(home);
  const store = new ProjectStore(dir);
  if (!mark.booking || upcoming(store, now)) return {};
  const back = attempt(() => {
    const m = store.meetings().find((x) => x.id === mark.booking && x.status === 'cancelled');
    return m?.scheduled_for ? moveBooking(store, m.id, m.scheduled_for, now) : undefined;
  });
  return back ? { booking: { id: back.id, when: back.scheduled_for! } } : {};
}

/** What deleting a loop would take and leave, for the question before it. */
export interface DeletePreview {
  name: string;
  title: string;
  archived: boolean;
  /** Other people are in it: they keep their copies, and GitHub keeps its own. */
  shared: boolean;
  /** Titles of the loops inside this one. They stay. */
  inside: string[];
  /** The upcoming meeting that goes with it. */
  booking?: { id: string; when: string };
}

/** The loops that name this one as their parent, archived ones too. */
function loopsInside(name: string, home: string): ProjectStore[] {
  return loopNames(home, 'include')
    .filter((n) => n !== name)
    .map((n) => new ProjectStore(join(home, n)))
    .filter((s) => attempt(() => s.info().parent) === name);
}

export function deletePreview(name: string, home: string, now = new Date()): DeletePreview {
  const dir = ownLoopDir(name, home);
  const store = new ProjectStore(dir);
  // Archiving already cancelled its meeting, which may still be in the person's calendar.
  const put = archivedMark(name, home)?.booking;
  const next =
    upcoming(store, now) ??
    attempt(() =>
      store
        .meetings()
        .find((m) => m.id === put && Date.parse(m.scheduled_for ?? '') > now.getTime()),
    );
  return {
    name,
    title: loopTitle(store),
    archived: isArchived(name, home),
    shared: isSharedLoop(dir),
    inside: loopsInside(name, home).map(loopTitle),
    ...(next && { booking: { id: next.id, when: next.scheduled_for! } }),
  };
}

/** The invite that takes a deleted loop's meeting out of a calendar, kept beside the loops. */
export function goneInvite(meetingId: string, home: string): string {
  if (!/^mtg_[0-9a-z_]{1,60}$/.test(meetingId)) throw new Error('not a meeting id');
  return join(home, '.calendar', `${meetingId}.ics`);
}

/**
 * Moves a loop's own folder to the Trash. Folders of the person's own that it was shown are only
 * paths written down inside it, so they aren't touched. If the Trash can't take it, nothing
 * changes and this throws.
 */
export async function deleteLoop(
  name: string,
  home: string,
  trash: Trash,
  now = new Date(),
): Promise<DeletePreview> {
  const dir = ownLoopDir(name, home);
  const gone = deletePreview(name, home, now);
  const store = new ProjectStore(dir);
  const inside = loopsInside(name, home);
  const booking = gone.booking && store.meetings().find((m) => m.id === gone.booking!.id);
  const cancelled = booking && attempt(() => cancellationFor(store, booking));
  refuseInMeeting(store, 'delete');
  try {
    await trash(dir);
    if (existsSync(dir)) throw new Error('it is still there');
  } catch (err) {
    throw new Error(
      `“${gone.title}” couldn’t be moved to the Trash, so nothing was deleted. ${(err as Error).message}`,
    );
  }
  // The rest is tidying: the loop is gone whether or not it works.
  if (booking && cancelled)
    attempt(() => {
      const file = goneInvite(booking.id, home);
      mkdirSync(dirname(file), { recursive: true });
      writeAtomic(file, cancelled);
    });
  // A loop made later with the same name must not adopt them. A shared one's parent is a name on
  // each person's own Mac, so it isn't changed for everyone.
  for (const s of inside) if (!isSharedLoop(s.dir)) attempt(() => s.clearParent(basename(dir)));
  refreshIndex(home);
  return gone;
}
