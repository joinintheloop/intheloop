import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ABOUT_ME_FILE_MAX,
  ABOUT_ME_HINT,
  ABOUT_ME_MAX,
  aboutMeBody,
  aboutMeFile,
  agendaLine,
  FIRST_MEETING_AGENDA,
  FIRST_MEETING_NOTE,
  firstMeeting,
  focusProject,
  heroFor,
  SOON_MS,
} from '../src/app/renderer/src/home-logic.js';
import { pinOnMessage } from '../src/app/renderer/src/preview-pin.js';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { formatSpan } from '../src/app/shared/when.js';
import { onboardingScript } from '../src/core/meeting/prepare.js';
import { getLoop } from '../src/core/project/loops.js';

const NOW = Date.parse('2026-10-30T09:00:00');
const project = (p: Partial<ProjectSummary> & { name: string }): ProjectSummary =>
  ({
    title: p.name,
    goal: '',
    openTasks: 0,
    doneTasks: 0,
    status: 'idle',
    changes: 0,
    openQuestions: 0,
    workCount: 0,
    ...p,
  }) as ProjectSummary;
const inHours = (h: number) => new Date(NOW + h * 3_600_000).toISOString();

describe('the hero on Home (Codex 39, the owner’s “hero” call)', () => {
  const ready = project({ name: 'crumb', status: 'ready', nextMeeting: inHours(48) });
  const soon = project({ name: 'wedding', status: 'idle', nextMeeting: inHours(1) });

  it('shows what’s ready when nothing is booked soon', () => {
    const later = project({ name: 'wedding', status: 'idle', nextMeeting: inHours(5) });
    expect(focusProject([later, ready], NOW)?.name).toBe('crumb');
  });

  it('shows a booking within three hours ahead of anything ready', () => {
    expect(focusProject([ready, soon], NOW)?.name).toBe('wedding');
    expect(SOON_MS).toBe(3 * 3_600_000);
  });

  it('takes the soonest of two near bookings, and one that has only just started', () => {
    const sooner = project({ name: 'garden', nextMeeting: inHours(0.5) });
    expect(focusProject([soon, sooner], NOW)?.name).toBe('garden');
    const started = project({ name: 'late', nextMeeting: inHours(-0.2) });
    expect(focusProject([soon, started], NOW)?.name).toBe('late');
    const long = project({ name: 'old', nextMeeting: inHours(-2) });
    expect(focusProject([long, ready], NOW)?.name).toBe('crumb');
  });

  it('puts a meeting already going first, and says Return to meeting', () => {
    const live = project({ name: 'live', status: 'in-meeting' });
    expect(focusProject([soon, ready, live], NOW)?.name).toBe('live');
    expect(heroFor(live, NOW).join).toBe('Return to meeting');
  });

  it('has no primary while Claude is busy: Join anyway is the quiet action (H9)', () => {
    const building = project({
      name: 'b',
      status: 'building',
      progress: { done: 2, total: 4, current: 'The schedule' },
    });
    const hero = heroFor(building, NOW);
    expect(hero.join).toBeUndefined();
    expect(hero.chip).toEqual({ text: 'Building, 2 of 4 done', tone: 'busy' });
    expect(hero.story).toBe('Working on: The schedule');
  });

  it('says ready early only when the booking is more than 15 minutes off', () => {
    expect(heroFor(ready, NOW).chip.text).toBe('Ready early');
    expect(heroFor(ready, NOW).join).toBe('Join early');
    const due = { ...ready, nextMeeting: inHours(0.1) };
    expect(heroFor(due, NOW).join).toBe('Join now');
  });

  it('lists what a meeting covers as plain words (H2)', () => {
    expect(agendaLine(['What changed', ' Your call ', '', 'Next'])).toBe(
      'What changed · Your call · Next',
    );
  });
});

describe('About me without markdown (S3)', () => {
  it('shows their words without the heading, and the starter text as nothing', () => {
    expect(aboutMeBody('# About me\n\nI run a bakery.\n')).toBe('I run a bakery.');
    expect(
      aboutMeBody(
        "# About me\n\nAnything Claude should know in every loop: who you are, how you like to work, what you're\ngood at, what to avoid. Edit freely.\n",
      ),
    ).toBe('');
    expect(ABOUT_ME_HINT).toMatch(/^Anything Claude should know/);
    // A heading of their own stays.
    expect(aboutMeBody('# My notes\nHi')).toBe('# My notes\nHi');
  });

  it('writes the heading back, so the file keeps its shape', () => {
    expect(aboutMeFile('  I run a bakery.  ')).toBe('# About me\n\nI run a bakery.\n');
    expect(aboutMeBody(aboutMeFile('Line one\n\nLine two'))).toBe('Line one\n\nLine two');
  });

  it('a box filled to its limit still saves once the heading is added (Codex review)', () => {
    expect(aboutMeFile('x'.repeat(ABOUT_ME_MAX)).length).toBe(ABOUT_ME_FILE_MAX);
    // The service's own limit (brain:set) is the same number.
    expect(readFileSync('src/service/service.ts', 'utf8')).toContain(
      `a.length > ${ABOUT_ME_FILE_MAX.toLocaleString('en-US').replace(',', '_')}`,
    );
  });
});

describe('calendar events name their whole time (Codex 37)', () => {
  it('says the weekday, the date and the span', () => {
    const s = formatSpan(new Date(2026, 9, 31, 10), new Date(2026, 9, 31, 10, 25), 'en-US');
    expect(s).toMatch(/^Saturday, October 31, 10:00\s?–\s?10:25\sAM$/);
  });
  it('says the start alone when the end is missing or not after it', () => {
    expect(formatSpan(new Date(2026, 9, 31, 10), 'nope', 'en-US')).toMatch(/October 31/);
    expect(formatSpan('nope', new Date(), 'en-US')).toBe('');
  });
});

describe('the Work view’s pin follows the stage’s lifecycle (Codex 21)', () => {
  const opts = { color: '#4a9a86', pinOnce: true };
  const pinned = { page: 'index.html', text: 'Order', selector: 'a.order' };

  it('tells the page whether clicks point each time it loads, and restores the pin there', () => {
    const r = pinOnMessage(
      { pointing: false, pinned },
      { type: 'inloop:ready', page: 'index.html' },
      opts,
    );
    expect(r.state.pinned).toEqual(pinned);
    expect(r.send).toEqual([
      { type: 'inloop:point-mode', on: false, color: '#4a9a86' },
      { type: 'inloop:pin', selector: 'a.order' },
    ]);
  });

  it('drops the pin when a different page loads', () => {
    const r = pinOnMessage(
      { pointing: true, pinned },
      { type: 'inloop:ready', page: 'about.html' },
      opts,
    );
    expect(r.state.pinned).toBeNull();
    expect(r.send).toEqual([{ type: 'inloop:point-mode', on: true, color: '#4a9a86' }]);
  });

  it('pins once, then stops pointing, and only while pointing', () => {
    const point = { type: 'inloop:pointed', page: 'index.html', selector: 'h1', text: 'Crumb' };
    expect(pinOnMessage({ pointing: false, pinned: null }, point, opts).state.pinned).toBeNull();
    const r = pinOnMessage({ pointing: true, pinned: null }, point, opts);
    expect(r.state).toEqual({
      pointing: false,
      pinned: { page: 'index.html', selector: 'h1', text: 'Crumb' },
    });
    expect(r.send).toEqual([{ type: 'inloop:point-mode', on: false, color: '#4a9a86' }]);
  });

  it('hears the page’s unpoint and Esc: Esc stops pointing first, then lets go', () => {
    expect(
      pinOnMessage({ pointing: false, pinned }, { type: 'inloop:unpointed' }, opts).state.pinned,
    ).toBeNull();
    const first = pinOnMessage({ pointing: true, pinned }, { type: 'inloop:escape' }, opts);
    expect(first.state).toEqual({ pointing: false, pinned });
    const second = pinOnMessage(first.state, { type: 'inloop:escape' }, opts);
    expect(second.state.pinned).toBeNull();
    expect(second.send).toEqual([{ type: 'inloop:clear-pin' }]);
  });

  it('ignores a malformed point from the page', () => {
    const r = pinOnMessage(
      { pointing: true, pinned: null },
      { type: 'inloop:pointed', page: 'index.html?x=<script>', selector: 'x' },
      opts,
    );
    expect(r.state.pinned).toBeNull();
  });
});

describe('a loop’s first meeting, said before it starts (ADR-107)', () => {
  const fresh = project({ name: 'party', status: 'new' });

  it('says how long it is and what it’s for, on the hero and the pre-join', () => {
    const first = firstMeeting(fresh);
    expect(first?.when).toMatch(/about ten minutes/);
    expect(first?.story).toMatch(/charter/);
    expect(heroFor(fresh, NOW).when).toBe(first?.when);
    expect(heroFor(fresh, NOW).story).toBe(first?.story);
    expect(FIRST_MEETING_NOTE).toMatch(/about ten minutes/);
  });

  it('names the starting point for a loop copied from one', () => {
    const copied = project({
      name: 'groceries',
      status: 'new',
      startedFrom: { name: 'Household groceries', repo: 'a/b' },
    });
    expect(firstMeeting(copied)?.story).toMatch(/“Household groceries”/);
  });

  it('says what Claude read for a loop started from a folder, and lists the agenda they kept', () => {
    const from = (read: boolean, agenda: string[]) =>
      firstMeeting(
        project({
          name: 'crumb',
          status: 'new',
          startedFolder: { name: 'Bakery plan', read, agenda },
        }),
      );
    const drafted = from(true, ['Six prices are blank']);
    expect(drafted?.story).toMatch(/has read some of “Bakery plan”.*do with it next/);
    expect(drafted?.agenda[0]).toBe('Six prices are blank');
    const undrafted = from(false, []);
    expect(undrafted?.story).toMatch(/Claude asks what it is/);
    expect(undrafted?.story).not.toMatch(/has read/);
    expect(undrafted?.agenda[0]).toBe(FIRST_MEETING_AGENDA[0]);
  });

  it('is nothing once the loop has met, or for a loop that isn’t new', () => {
    expect(firstMeeting(project({ name: 'p', status: 'new', lastMeeting: inHours(-24) }))).toBe(
      undefined,
    );
    expect(firstMeeting(project({ name: 'p', status: 'ready' }))).toBe(undefined);
    expect(heroFor(project({ name: 'p', status: 'ready' }), NOW).when).toBe(undefined);
  });

  it('lists the kickoff’s own parts, so the pre-join matches the meeting’s agenda', () => {
    const titles = onboardingScript('mtg_1', getLoop('open')).segments.map((s) => s.title);
    for (const part of FIRST_MEETING_AGENDA) expect(titles).toContain(part);
  });
});
