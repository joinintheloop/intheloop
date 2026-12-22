import { basename } from 'node:path';
import { sessionLink } from '../links.js';
import type { Meeting, ProjectStore } from '../project/store.js';

/**
 * Calendar invites without calendar access (ADR-010). A booked meeting becomes a standard
 * iCalendar file that any calendar app imports, and a prefilled Google Calendar link. Either way
 * the person adds it with one click, so the app never holds a Google token or needs a verified
 * OAuth client.
 */

export interface InviteInput {
  project: string;
  title: string;
  meetingId: string;
  /** ISO 8601 with a timezone. */
  start: string;
  minutes: number;
  agenda: string[];
  /** Bumped when the same meeting is rebooked, so calendars update the event instead of adding one. */
  sequence?: number;
  /** The meeting is off: opening the file takes the event out of the calendar (ADR-145). */
  cancelled?: boolean;
  now?: Date;
}

export interface Invite {
  ics: string;
  googleUrl: string;
  link: string;
}

export function buildInvite(input: InviteInput): Invite {
  const start = new Date(input.start);
  if (Number.isNaN(start.getTime())) throw new Error(`not a date: ${input.start}`);
  const end = new Date(start.getTime() + input.minutes * 60_000);
  const link = sessionLink(input.project, input.meetingId);
  const summary = `In the Loop: ${input.title}`;
  const details = [
    'A working meeting with Claude about what it built since last time.',
    ...(input.agenda.length ? ['', 'Agenda:', ...input.agenda.map((a) => `- ${a}`)] : []),
    '',
    `Join from your Mac: ${link}`,
    'In the Loop needs to be open on your Mac for work to happen between meetings.',
  ].join('\n');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//In the Loop//Meeting invite//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${input.cancelled ? 'CANCEL' : 'PUBLISH'}`,
    'BEGIN:VEVENT',
    `UID:${input.meetingId}@intheloop.local`,
    `DTSTAMP:${icsTime(input.now ?? new Date())}`,
    `SEQUENCE:${input.sequence ?? 0}`,
    `DTSTART:${icsTime(start)}`,
    `DTEND:${icsTime(end)}`,
    ...(input.cancelled ? ['STATUS:CANCELLED'] : []),
    `SUMMARY:${icsText(summary)}`,
    `DESCRIPTION:${icsText(details)}`,
    `LOCATION:${icsText('In the Loop on your Mac')}`,
    `URL:${link}`,
    ...(input.cancelled
      ? []
      : [
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          'TRIGGER:-PT10M',
          `DESCRIPTION:${icsText(summary)}`,
          'END:VALARM',
        ]),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  const ics = `${lines.map(fold).join('\r\n')}\r\n`;

  const google = new URL('https://calendar.google.com/calendar/render');
  google.searchParams.set('action', 'TEMPLATE');
  google.searchParams.set('text', summary);
  google.searchParams.set('dates', `${icsTime(start)}/${icsTime(end)}`);
  google.searchParams.set('details', details);
  google.searchParams.set('location', 'In the Loop on your Mac');
  return { ics, googleUrl: google.toString(), link };
}

/** UTC basic format, e.g. 20261030T170000Z. */
function icsTime(d: Date): string {
  return d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/** RFC 5545 §3.3.11 text escaping. */
function icsText(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/** RFC 5545 §3.1: lines longer than 75 octets continue on the next line after a space. */
function fold(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let chunk = '';
  let size = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8');
    // The first line holds 75 octets; continuations hold 74 after their leading space.
    if (size + n > (out.length ? 74 : 75)) {
      out.push(chunk);
      chunk = '';
      size = 0;
    }
    chunk += ch;
    size += n;
  }
  out.push(chunk);
  return out.join('\r\n ');
}

/** The invite for a booking, from the project's title and preferred meeting length. */
export function inviteFor(
  store: ProjectStore,
  meeting: Meeting,
  sequence = meeting.sequence ?? 0,
  cancelled = meeting.status === 'cancelled',
) {
  if (!meeting.scheduled_for) throw new Error(`${meeting.id} has no time`);
  const project = basename(store.dir);
  return buildInvite({
    project,
    title: store.readPlan().title || project,
    meetingId: meeting.id,
    start: meeting.scheduled_for,
    minutes: Number(store.preferences()['meeting.lengthMinutes']) || 25,
    agenda: meeting.agenda,
    sequence,
    cancelled,
  });
}

/**
 * Writes a booking's invite to `meetings/<id>/invite.ics`. Rebooking the same meeting bumps the
 * sequence, so the event moves in the person's calendar instead of appearing twice. A cancelled
 * meeting's invite takes the event out again.
 */
export function writeInvite(
  store: ProjectStore,
  meeting: Meeting,
  previousSequence?: number,
): Invite & { path: string; sequence: number } {
  const sequence = previousSequence === undefined ? 0 : previousSequence + 1;
  const invite = inviteFor(store, meeting, sequence);
  const path = `meetings/${meeting.id}/invite.ics`;
  store.write(path, invite.ics);
  return { ...invite, path, sequence };
}
