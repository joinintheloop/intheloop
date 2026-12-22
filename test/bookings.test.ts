import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fromFields,
  suggestTimes,
  timeProblem,
  toFields,
} from '../src/app/renderer/src/booking-logic.js';
import type { BookingChange, Notice, SessionLinkInfo } from '../src/app/shared/ipc.js';
import { cancelBooking, moveBooking } from '../src/core/calendar/bookings.js';
import { writeInvite } from '../src/core/calendar/invite.js';
import { createProject } from '../src/core/project/scaffold.js';
import { type Meeting, ProjectStore } from '../src/core/project/store.js';
import { InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

/** ADR-145: moving and cancelling a booked meeting outside a meeting. */
const NOW = new Date('2026-11-02T12:00:00Z');
const ID = 'mtg_next_abc123';
let store: ProjectStore;

/** Books a meeting the way `schedule_meeting` does: an invite at SEQUENCE 0. */
function book(when: string, over: Partial<Meeting> = {}): Meeting {
  const m: Meeting = {
    id: ID,
    mode: 'live',
    status: 'scheduled',
    scheduled_for: when,
    agenda: ['The logo'],
    ...over,
  };
  const i = writeInvite(store, m);
  const full = { ...m, invite: i.path, sequence: i.sequence };
  store.upsertMeeting(full);
  return full;
}
const ics = (id = ID) =>
  readFileSync(store.path(`meetings/${id}/invite.ics`), 'utf8').replace(/\r\n /g, '');
const find = (id = ID) => store.meetings().find((m) => m.id === id);

beforeEach(async () => {
  store = await createProject('crumb', tmp('inloop-bookings-'), { title: 'Crumb' });
});

describe('moving a booking', () => {
  it('keeps the event and raises its sequence, so the calendar moves it', () => {
    book('2026-11-04T09:00:00Z');
    const m = moveBooking(store, ID, '2026-11-05T16:30:00Z', NOW);
    expect(m).toMatchObject({
      id: ID,
      status: 'scheduled',
      scheduled_for: '2026-11-05T16:30:00.000Z',
      agenda: ['The logo'],
      sequence: 1,
    });
    expect(ics()).toContain('METHOD:PUBLISH');
    expect(ics()).toContain(`UID:${ID}@intheloop.local`);
    expect(ics()).toContain('SEQUENCE:1');
    expect(ics()).toContain('DTSTART:20261105T163000Z');
    expect(moveBooking(store, ID, '2026-11-06T16:30:00Z', NOW).sequence).toBe(2);
  });

  it('books a missed or a cancelled one again', () => {
    book('2026-11-01T09:00:00Z', { status: 'missed' });
    expect(moveBooking(store, ID, '2026-11-05T09:00:00Z', NOW).status).toBe('scheduled');
    cancelBooking(store, ID);
    const back = moveBooking(store, ID, '2026-11-05T09:00:00Z', NOW);
    expect(back).toMatchObject({ status: 'scheduled', sequence: 3 });
    expect(ics()).not.toContain('CANCEL');
    expect(ics()).toContain('BEGIN:VALARM');
  });

  it('keeps one next meeting: another one standing is cancelled, a catch-up is not', () => {
    book('2026-11-01T09:00:00Z');
    book('2026-11-08T09:00:00Z', { id: 'mtg_next_other1' });
    book('2026-11-09T09:00:00Z', { id: 'mtg_next_other2', kind: 'catch-up' });
    moveBooking(store, ID, '2026-11-05T09:00:00Z', NOW);
    expect(find('mtg_next_other1')?.status).toBe('cancelled');
    expect(ics('mtg_next_other1')).toContain('METHOD:CANCEL');
    expect(find('mtg_next_other2')?.status).toBe('scheduled');
  });

  it('refuses a time that is past, not a time, or far off, and changes nothing', () => {
    const was = book('2026-11-04T09:00:00Z');
    for (const [when, why] of [
      ['2026-11-02T11:59:00Z', /has passed/],
      ['', /Pick a day/],
      ['soon', /Pick a day/],
      ['2062-11-04T09:00:00Z', /within a year/],
    ] as const)
      expect(() => moveBooking(store, ID, when, NOW), when).toThrow(why);
    expect(find()).toEqual(was);
    expect(ics()).toContain('SEQUENCE:0');
  });

  it('refuses one that was held, is going on, or never was', () => {
    book('2026-11-04T09:00:00Z', { status: 'held' });
    expect(() => moveBooking(store, ID, '2026-11-05T09:00:00Z', NOW)).toThrow(/no longer booked/);
    book('2026-11-04T09:00:00Z', { status: 'in_progress' });
    expect(() => cancelBooking(store, ID)).toThrow(/no longer booked/);
    expect(() => cancelBooking(store, 'mtg_next_never1')).toThrow(/no longer booked/);
  });

  it('refuses an Undo once something else is booked, and leaves that one alone', () => {
    book('2026-11-04T09:00:00Z');
    cancelBooking(store, ID);
    const newer = book('2026-11-08T09:00:00Z', { id: 'mtg_next_other1' });
    const off = find();
    expect(() => moveBooking(store, ID, '2026-11-04T09:00:00Z', NOW)).toThrow(
      /Another meeting is booked now/,
    );
    expect(find('mtg_next_other1')).toEqual(newer);
    expect(find()).toEqual(off);
    expect(ics()).toContain('METHOD:CANCEL');
    // A catch-up isn't the next meeting, so it's no reason to refuse.
    cancelBooking(store, 'mtg_next_other1');
    book('2026-11-08T09:00:00Z', { id: 'mtg_next_other2', kind: 'catch-up' });
    expect(moveBooking(store, ID, '2026-11-04T09:00:00Z', NOW).status).toBe('scheduled');
  });

  it.each([
    ['move', (s: ProjectStore) => moveBooking(s, ID, '2026-11-05T09:00:00Z', NOW)],
    ['cancel', (s: ProjectStore) => cancelBooking(s, ID)],
  ])('%s decides inside the lock: a booking a meeting just fulfilled stays gone', (_n, change) => {
    book('2026-11-04T09:00:00Z');
    const live: Meeting = { id: 'mtg_live', mode: 'live', status: 'in_progress', agenda: [] };
    const locked = store.locked.bind(store);
    // Another process gets the lock first, and starts the meeting.
    vi.spyOn(store, 'locked').mockImplementationOnce(((fn: () => unknown) => {
      new ProjectStore(store.dir).fulfilBooking(ID, live, NOW);
      return locked(fn);
    }) as typeof store.locked);
    expect(() => change(store)).toThrow(/no longer booked/);
    expect(store.meetings().map((m) => [m.id, m.status])).toEqual([['mtg_live', 'in_progress']]);
  });

  it('refuses while another copy of the app is in the loop’s meeting', () => {
    const was = book('2026-11-04T09:00:00Z');
    const live: Meeting = { id: 'mtg_live', mode: 'live', status: 'in_progress', agenda: [] };
    store.upsertMeeting({ ...live, pid: process.ppid });
    expect(() => moveBooking(store, ID, '2026-11-05T09:00:00Z', NOW)).toThrow(/in a meeting/);
    expect(() => cancelBooking(store, ID)).toThrow(/in a meeting/);
    expect(find()).toEqual(was);
    // One left by a crash holds nothing up.
    store.upsertMeeting({ ...live, pid: 999999999 });
    expect(cancelBooking(store, ID).status).toBe('cancelled');
  });

  it('works on a booking from before bookings had invites', () => {
    store.upsertMeeting({
      id: ID,
      mode: 'live',
      status: 'scheduled',
      scheduled_for: '2026-11-04T09:00:00Z',
      agenda: [],
    });
    const m = moveBooking(store, ID, '2026-11-05T09:00:00Z', NOW);
    expect(m).toMatchObject({ sequence: 0, invite: `meetings/${ID}/invite.ics` });
  });
});

describe('cancelling a booking', () => {
  it('writes the invite that takes the event out, once', () => {
    book('2026-11-04T09:00:00Z');
    const m = cancelBooking(store, ID);
    expect(m).toMatchObject({ status: 'cancelled', sequence: 1 });
    expect(ics()).toContain('METHOD:CANCEL');
    expect(ics()).toContain('STATUS:CANCELLED');
    expect(ics()).toContain(`UID:${ID}@intheloop.local`);
    expect(ics()).toContain('SEQUENCE:1');
    // No alarm for a meeting that's off.
    expect(ics()).not.toContain('VALARM');
    expect(cancelBooking(store, ID).sequence).toBe(1);
  });
});

describe('the service', () => {
  const saved = process.env.INLOOP_HOME;
  afterAll(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  it('moves and cancels, with the reminder and the link following', async () => {
    process.env.INLOOP_HOME = store.dir.slice(0, -basename(store.dir).length - 1);
    const events: string[] = [];
    const svc = new InLoopService({
      emit: (e) => events.push(e.type),
      allowPromote: false,
      noSpeech: true,
    });
    try {
      const day = 86_400_000;
      book(new Date(Date.now() - day).toISOString());
      const reminders = async () =>
        ((await svc.call('notices:plan', [])) as { reminders: Notice[] }).reminders;
      expect(await reminders()).toEqual([]);

      const when = new Date(Date.now() + 2 * day).toISOString();
      const r = (await svc.call('booking:move', ['crumb', ID, when])) as BookingChange;
      expect(r).toEqual({ id: ID, when });
      expect(events).toContain('projects-changed');
      const [n] = await reminders();
      expect(Date.parse(when) - Date.parse(n!.at!)).toBe(5 * 60_000);
      const link = { kind: 'session', project: 'crumb', meetingId: ID } as const;
      expect(await svc.resolveLink(link)).toMatchObject({ status: 'booked', when });
      const t = (await svc.call('calendar:target', ['crumb', ID, 'ics'])) as { value: string };
      expect(readFileSync(t.value, 'utf8')).toContain('SEQUENCE:1');
      await expect(svc.call('calendar:target', ['crumb', ID, 'cancelled'])).rejects.toThrow();

      const onHome = async () =>
        (
          (await svc.call('projects:calendar', [new Date(Date.now() - day).toISOString(), 7])) as {
            meetingId?: string;
            start: string;
          }[]
        ).filter((e) => e.meetingId === ID);
      expect(await onHome()).toMatchObject([{ start: when }]);
      await svc.call('booking:cancel', ['crumb', ID]);
      expect(await onHome()).toEqual([]);
      expect(await reminders()).toEqual([]);
      expect(((await svc.resolveLink(link)) as SessionLinkInfo).status).toBe('missing');
      await expect(svc.call('calendar:target', ['crumb', ID, 'ics'])).rejects.toThrow();
      const off = (await svc.call('calendar:target', ['crumb', ID, 'cancelled'])) as {
        value: string;
      };
      expect(readFileSync(off.value, 'utf8')).toContain('METHOD:CANCEL');

      await expect(svc.call('booking:move', ['crumb', '../x', when])).rejects.toThrow(
        /not a meeting id/,
      );
      Object.assign(svc, { busy: true, busyLoop: 'crumb' });
      await expect(svc.call('booking:move', ['crumb', ID, when])).rejects.toThrow(
        /Ask Claude to change the next one/,
      );
      Object.assign(svc, { busy: false });
    } finally {
      svc.shutdown();
    }
  });
});

describe('the times offered', () => {
  const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m);

  it('are later today, then the meeting’s own hour on the days after', () => {
    expect(suggestTimes(at(1, 10, 30), at(2, 13, 20))).toEqual([
      at(2, 15),
      at(3, 10, 30),
      at(4, 10, 30),
      at(9, 10, 30),
    ]);
    // Nothing late in the evening, or past midnight.
    expect(suggestTimes(at(1, 10), at(2, 19, 5))[0]).toEqual(at(3, 10));
    expect(suggestTimes(at(1, 10), at(2, 23, 30))[0]).toEqual(at(3, 10));
    // The time it already has isn't an offer.
    expect(suggestTimes(at(3, 10), at(2, 22))).toEqual([at(4, 10), at(9, 10)]);
  });

  it('go into the day and time fields and back', () => {
    const d = at(4, 9, 5);
    expect(toFields(d)).toEqual({ day: '2026-11-04', time: '09:05' });
    expect(fromFields('2026-11-04', '09:05')).toEqual(d);
    for (const [day, time] of [
      ['', '09:00'],
      ['2026-11-04', ''],
      ['2026-02-30', '09:00'],
      ['4 Nov', '9'],
    ])
      expect(fromFields(day!, time!)).toBeUndefined();
  });

  it('say what is wrong with one', () => {
    const now = at(2, 12);
    expect(timeProblem(undefined, now)).toMatch(/Pick a day/);
    expect(timeProblem(at(2, 11), now)).toMatch(/passed/);
    expect(timeProblem(new Date(2030, 1, 1), now)).toMatch(/within a year/);
    expect(timeProblem(at(3, 9), now)).toBe('');
  });
});
