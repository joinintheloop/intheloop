import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildInvite, writeInvite } from '../src/core/calendar/invite.js';
import { linkFromArgv, parseLink, sessionLink } from '../src/core/links.js';
import { createProject } from '../src/core/project/scaffold.js';
import { dueBooking, type Meeting } from '../src/core/project/store.js';
import { tmp } from './helpers.js';

const invite = (over: Partial<Parameters<typeof buildInvite>[0]> = {}) =>
  buildInvite({
    project: 'crumb',
    title: 'Crumb and Co, the bakery; Alberta St',
    meetingId: 'mtg_next_01m61qg39djwmzr7jhp187yvwz',
    start: '2026-10-30T10:00:00-07:00',
    minutes: 25,
    agenda: [
      'Menu, prices',
      'A much longer agenda item that pushes the description well past the fold limit',
    ],
    now: new Date('2026-10-28T12:00:00Z'),
    ...over,
  });

describe('calendar invite', () => {
  it('is valid iCalendar: CRLF lines, UTC times, escaped text, folded at 75 octets', () => {
    const { ics } = invite();
    const lines = ics.split('\r\n');
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toContain('\n');
    for (const l of lines) expect(Buffer.byteLength(l, 'utf8')).toBeLessThanOrEqual(75);
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain('DTSTART:20261030T170000Z');
    expect(unfolded).toContain('DTEND:20261030T172500Z');
    expect(unfolded).toContain('UID:mtg_next_01m61qg39djwmzr7jhp187yvwz@intheloop.local');
    expect(unfolded).toContain('SUMMARY:In the Loop: Crumb and Co\\, the bakery\\; Alberta St');
    expect(unfolded).toContain('- Menu\\, prices\\n');
    expect(unfolded).toContain('URL:inloop://session/crumb/mtg_next_01m61qg39djwmzr7jhp187yvwz');
  });

  it('folds multi-byte text without splitting a character', () => {
    const { ics } = invite({ title: 'Café ☕ '.repeat(20) });
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain(`In the Loop: ${'Café ☕ '.repeat(20).trim()}`);
  });

  it('offers a prefilled Google Calendar event with the same times', () => {
    const url = new URL(invite().googleUrl);
    expect(url.origin).toBe('https://calendar.google.com');
    expect(url.searchParams.get('action')).toBe('TEMPLATE');
    expect(url.searchParams.get('dates')).toBe('20261030T170000Z/20261030T172500Z');
    expect(url.searchParams.get('details')).toContain('inloop://session/crumb/');
  });

  it('rebooking bumps the sequence so the calendar moves the event', async () => {
    const store = await createProject('cal1', tmp());
    const booking: Meeting = {
      id: 'mtg_next_abc123',
      mode: 'live',
      status: 'scheduled',
      scheduled_for: '2026-11-02T09:00:00Z',
      agenda: [],
    };
    const first = writeInvite(store, booking);
    expect(first.sequence).toBe(0);
    const again = writeInvite(store, booking, first.sequence);
    expect(again.sequence).toBe(1);
    expect(existsSync(join(store.dir, again.path))).toBe(true);
    expect(readFileSync(join(store.dir, again.path), 'utf8')).toContain('SEQUENCE:1');
  });
});

describe('inloop:// links', () => {
  it('round-trips a session link', () => {
    const link = sessionLink('crumb', 'mtg_next_abc123');
    expect(parseLink(link)).toEqual({
      kind: 'session',
      project: 'crumb',
      meetingId: 'mtg_next_abc123',
    });
  });

  it('rejects anything unexpected, since any page or calendar entry can hold a link', () => {
    for (const bad of [
      'https://session/crumb/mtg_next_abc123',
      'inloop://other/crumb/mtg_next_abc123',
      'inloop://session/crumb',
      'inloop://session/crumb/mtg_next_abc123/extra',
      'inloop://session/../etc/mtg_next_abc123',
      'inloop://session/%2e%2e/mtg_next_abc123',
      'inloop://session/Crumb/mtg_next_abc123',
      'inloop://session/crumb/run_abc123',
      'inloop://session/crumb/mtg_next_abc123?auto=1',
      'inloop://session/crumb/mtg_next_abc123#x',
      'inloop://user:pw@session/crumb/mtg_next_abc123',
      `inloop://session/crumb/mtg_${'a'.repeat(300)}`,
      'not a url',
    ]) {
      expect(parseLink(bad), bad).toBeUndefined();
    }
  });

  it('finds a link in argv (a cold start off macOS, or a second instance)', () => {
    expect(
      linkFromArgv([
        '/Applications/In the Loop.app',
        '--flag',
        'inloop://session/crumb/mtg_next_abc123',
      ]),
    ).toMatchObject({ project: 'crumb' });
    expect(linkFromArgv(['electron', '.'])).toBeUndefined();
  });
});

describe('bookings', () => {
  const at = (iso: string): Meeting => ({
    id: `mtg_next_${iso.replace(/\D/g, '')}`,
    mode: 'live',
    status: 'scheduled',
    scheduled_for: iso,
    agenda: [],
  });
  const now = new Date('2026-10-30T10:00:00Z');

  it('a meeting started now fulfils the booking that is due, not one days away', () => {
    expect(dueBooking([at('2026-11-05T10:00:00Z')], now)).toBeUndefined();
    expect(dueBooking([at('2026-10-30T11:30:00Z')], now)?.scheduled_for).toBe(
      '2026-10-30T11:30:00Z',
    );
    expect(
      dueBooking([at('2026-10-28T10:00:00Z'), at('2026-10-30T09:55:00Z')], now)?.scheduled_for,
    ).toBe('2026-10-30T09:55:00Z');
  });

  it('starting a booked meeting replaces the booking and marks older ones missed', async () => {
    const store = await createProject('cal2', tmp());
    const old = at('2026-10-28T10:00:00Z');
    const due = at('2026-10-30T09:55:00Z');
    const later = at('2026-11-05T10:00:00Z');
    for (const m of [old, due, later]) store.upsertMeeting(m);
    store.fulfilBooking(
      due.id,
      { id: 'mtg_01live', mode: 'live', status: 'in_progress', agenda: [] },
      now,
    );
    const byId = Object.fromEntries(store.meetings().map((m) => [m.id, m]));
    expect(byId[due.id]).toBeUndefined();
    expect(byId.mtg_01live).toMatchObject({
      status: 'in_progress',
      scheduled_id: due.id,
      scheduled_for: due.scheduled_for,
    });
    expect(byId[old.id]?.status).toBe('missed');
    expect(byId[later.id]?.status).toBe('scheduled');
  });
});
