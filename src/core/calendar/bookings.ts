import { inMeetingElsewhere } from '../meeting/repair.js';
import type { Meeting, ProjectStore } from '../project/store.js';
import { inviteFor, writeInvite } from './invite.js';

/**
 * Moving and cancelling a booked meeting outside a meeting (ADR-145). A booking keeps its id
 * through both, so its calendar event, its link and its reminder follow it: the invite is written
 * again with the same UID and a higher SEQUENCE, and a cancelled one says METHOD:CANCEL.
 *
 * Nothing is committed: the plan prepared for the next meeting is kept for the commit it was made
 * at, and a new time doesn't change what there is to show.
 */

/** Further out than this is a typo in the year, not a plan. */
const MAX_AHEAD_MS = 366 * 24 * 60 * 60_000;

/** The loop's bookings that still stand, soonest first. */
export function standingBookings(store: ProjectStore): Meeting[] {
  return store
    .meetings()
    .filter((m) => m.status === 'scheduled' && m.scheduled_for)
    .sort((a, b) => Date.parse(a.scheduled_for!) - Date.parse(b.scheduled_for!));
}

/**
 * The booking as it is now. Called inside the store's lock, with the write after it, so a meeting
 * that starts and fulfils it can't be undone by a change decided a moment before.
 */
function booking(store: ProjectStore, id: string): Meeting {
  if (inMeetingElsewhere(store))
    throw new Error(
      'This loop is in a meeting right now. Ask Claude there to change the next one.',
    );
  const m = store.meetings().find((x) => x.id === id);
  if (!m?.scheduled_for || m.status === 'held' || m.status === 'in_progress')
    throw new Error('That meeting is no longer booked.');
  return m;
}

/** The SEQUENCE the last invite carried; undefined when none was ever written. */
const lastSequence = (m: Meeting) => m.sequence ?? (m.invite ? 0 : undefined);

/**
 * Gives a booking a new time: one still ahead, one that was missed, or one that was cancelled (so
 * Undo is this too). A loop has one next meeting. Moving the one that stands cancels any other;
 * bringing back a missed or cancelled one is refused when something else was booked since.
 */
export function moveBooking(
  store: ProjectStore,
  id: string,
  when: string,
  now = new Date(),
): Meeting {
  const at = Date.parse(when);
  if (Number.isNaN(at)) throw new Error('Pick a day and a time.');
  if (at <= now.getTime()) throw new Error('That time has passed. Pick a later one.');
  if (at - now.getTime() > MAX_AHEAD_MS) throw new Error('Pick a time within a year from now.');
  return store.locked(() => {
    const m = booking(store, id);
    const others =
      m.kind === 'catch-up'
        ? []
        : standingBookings(store).filter((o) => o.id !== id && o.kind !== 'catch-up');
    if (m.status !== 'scheduled' && others.length)
      throw new Error(
        'Another meeting is booked now, so this one wasn’t. Change that one instead.',
      );
    const next: Meeting = {
      ...m,
      status: 'scheduled',
      scheduled_for: new Date(at).toISOString(),
    };
    const invite = writeInvite(store, next, lastSequence(m));
    const moved = { ...next, invite: invite.path, sequence: invite.sequence };
    store.upsertMeeting(moved);
    for (const o of others) cancelBooking(store, o.id);
    return moved;
  });
}

/** Takes a booking off. Its invite becomes the one that takes the event out of a calendar. */
export function cancelBooking(store: ProjectStore, id: string): Meeting {
  return store.locked(() => {
    const m = booking(store, id);
    if (m.status === 'cancelled') return m;
    const off: Meeting = { ...m, status: 'cancelled' };
    const invite = writeInvite(store, off, lastSequence(m) ?? 0);
    const cancelled = { ...off, invite: invite.path, sequence: invite.sequence };
    store.upsertMeeting(cancelled);
    return cancelled;
  });
}

/** The invite that cancels a booking, without changing the loop (it's about to be deleted). */
export function cancellationFor(store: ProjectStore, m: Meeting): string {
  return inviteFor(store, m, (lastSequence(m) ?? 0) + 1, true).ics;
}
