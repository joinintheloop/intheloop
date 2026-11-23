import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { loopLink, parseLink, projectLink } from '../src/core/links.js';
import {
  buildNotice,
  buildNoticeId,
  localDay,
  NudgeLedger,
  REMINDER_LEAD_MS,
  reminderId,
  reminderPlan,
} from '../src/service/notices.js';

const project = (over: Partial<ProjectSummary> = {}): ProjectSummary => ({
  name: 'crumb',
  title: 'Crumb and Co website',
  goal: '',
  openTasks: 2,
  doneTasks: 3,
  status: 'waiting',
  loop: 'website',
  workCount: 1,
  changes: 0,
  openQuestions: 0,
  ...over,
});

// Local times, so "today" means the same thing wherever the tests run.
const at = (h: number, m = 0, day = 30) => new Date(2026, 9, day, h, m);

describe('meeting reminders', () => {
  it('has one per project and booking, so projects never replace each other', () => {
    const plan = reminderPlan(
      [
        project({ nextMeeting: at(15).toISOString(), nextMeetingId: 'mtg_next_aaa111' }),
        project({
          name: 'garden',
          title: 'Garden plan',
          nextMeeting: at(16).toISOString(),
          nextMeetingId: 'mtg_next_aaa111',
        }),
      ],
      at(9),
    );
    expect(plan.map((n) => n.id)).toEqual([
      'meeting:crumb:mtg_next_aaa111',
      'meeting:garden:mtg_next_aaa111',
    ]);
    expect(new Set(plan.map((n) => n.id)).size).toBe(2);
    expect(reminderId('crumb', 'mtg_next_aaa111')).toBe(plan[0]!.id);
  });

  it('is due five minutes before, and links to that meeting', () => {
    const [n] = reminderPlan(
      [project({ nextMeeting: at(15).toISOString(), nextMeetingId: 'mtg_next_aaa111' })],
      at(9),
    );
    expect(Date.parse(n!.at!)).toBe(at(15).getTime() - REMINDER_LEAD_MS);
    expect(n!.link).toBe('inloop://session/crumb/mtg_next_aaa111');
    expect(n!.title).toBe('Crumb and Co website');
  });

  it('only says Claude is ready when the project is', () => {
    const booked = { nextMeeting: at(15).toISOString(), nextMeetingId: 'mtg_next_aaa111' };
    const [building] = reminderPlan([project({ ...booked, status: 'building' })], at(9));
    expect(building!.body).toBe('Your meeting with Claude starts in 5 minutes.');
    const [waiting] = reminderPlan([project({ ...booked, status: 'waiting' })], at(9));
    expect(waiting!.body).not.toContain('ready');
    const [ready] = reminderPlan(
      [project({ ...booked, status: 'ready', changes: 3, openQuestions: 1 })],
      at(9),
    );
    expect(ready!.body).toBe(
      'Your meeting with Claude starts in 5 minutes. Claude is ready: 3 changes to show, 1 question for you.',
    );
  });

  it('drops reminders that are stale: past, too close, or the meeting is already open', () => {
    const plan = reminderPlan(
      [
        project({
          name: 'past',
          nextMeeting: at(8).toISOString(),
          nextMeetingId: 'mtg_next_p1p1p1',
        }),
        project({
          name: 'soon',
          nextMeeting: at(9, 3).toISOString(),
          nextMeetingId: 'mtg_next_s1s1s1',
        }),
        project({
          name: 'open',
          status: 'in-meeting',
          nextMeeting: at(15).toISOString(),
          nextMeetingId: 'mtg_next_o1o1o1',
        }),
        project({ name: 'unbooked' }),
      ],
      at(9),
    );
    expect(plan).toEqual([]);
  });

  it('follows a rebooking: the same id, the new time', () => {
    const first = reminderPlan(
      [project({ nextMeeting: at(15).toISOString(), nextMeetingId: 'mtg_next_aaa111' })],
      at(9),
    );
    const moved = reminderPlan(
      [project({ nextMeeting: at(17).toISOString(), nextMeetingId: 'mtg_next_aaa111' })],
      at(9),
    );
    expect(moved[0]!.id).toBe(first[0]!.id);
    expect(moved[0]!.at).not.toBe(first[0]!.at);
  });
});

describe('build notices', () => {
  it('says Claude is ready only for a finished build with something to show', () => {
    const d = buildNotice({ project: project(), status: 'done', changes: 3, questions: 0 }, at(11));
    expect(d.notice).toMatchObject({
      id: 'build:crumb',
      title: 'Crumb and Co website',
      body: 'Claude is ready: 3 changes to show. Meet whenever suits you.',
      link: 'inloop://project/crumb',
    });
    expect(buildNoticeId('crumb')).toBe('build:crumb');
  });

  it('never says Claude is ready when the build stopped', () => {
    const d = buildNotice(
      { project: project(), status: 'failed', changes: 2, questions: 1 },
      at(11),
    );
    expect(d.notice?.body).not.toContain('ready');
    expect(d.notice?.body).toBe('Claude stopped before finishing the plan. 2 changes made so far.');
    const none = buildNotice(
      { project: project(), status: 'failed', changes: 0, questions: 0 },
      at(11),
    );
    expect(none.notice?.body).toBe('Claude stopped before finishing the plan.');
    // B12: it opens the loop's page, where Try again is, not the pre-join.
    expect(d.notice?.link).toBe('inloop://loop/crumb');
    expect(parseLink(d.notice!.link)).toEqual({ kind: 'loop', project: 'crumb' });
  });

  it('a loop link parses only a clean loop name', () => {
    expect(parseLink(loopLink('crumb'))).toEqual({ kind: 'loop', project: 'crumb' });
    for (const bad of ['inloop://loop/Crumb', 'inloop://loop/../etc', 'inloop://loop/crumb/x'])
      expect(parseLink(bad)).toBeUndefined();
  });

  it('stays quiet when a build finished with nothing new', () => {
    const d = buildNotice({ project: project(), status: 'done', changes: 0, questions: 0 }, at(11));
    expect(d).toEqual({ reason: 'nothing-new' });
  });

  it('keeps to one nudge a day per project', () => {
    const o = { project: project(), status: 'done' as const, changes: 1, questions: 0 };
    const first = buildNotice(o, at(11));
    expect(first.notice).toBeDefined();
    expect(first.notice ? first.day : '').toBe(localDay(at(11)));
    expect(buildNotice(o, at(18), localDay(at(11)))).toEqual({ reason: 'already-today' });
    expect(buildNotice(o, at(9, 0, 31), localDay(at(11))).notice).toBeDefined();
  });

  it('leaves it to the reminder on the day of the meeting', () => {
    const booked = project({ nextMeeting: at(16).toISOString(), nextMeetingId: 'mtg_next_aaa111' });
    expect(
      buildNotice({ project: booked, status: 'done', changes: 2, questions: 0 }, at(11)),
    ).toEqual({ reason: 'meeting-today' });
    // Booked for tomorrow: today's notice may say you can meet early.
    const tomorrow = project({
      nextMeeting: at(16, 0, 31).toISOString(),
      nextMeetingId: 'mtg_next_aaa111',
    });
    expect(
      buildNotice({ project: tomorrow, status: 'done', changes: 2, questions: 0 }, at(11)).notice
        ?.body,
    ).toBe('Claude is ready: 2 changes to show. You can meet before the booked time.');
  });

  it('links to the project, which opens its pre-join', () => {
    expect(parseLink(projectLink('crumb'))).toEqual({ kind: 'project', project: 'crumb' });
    for (const bad of [
      'inloop://project/Crumb',
      'inloop://project/../etc',
      'inloop://project/crumb/extra',
      'inloop://project/',
      'inloop://project/crumb?x=1',
    ]) {
      expect(parseLink(bad), bad).toBeUndefined();
    }
  });
});

describe('nudge ledger', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const home = () => {
    const d = mkdtempSync(join(tmpdir(), 'inloop-notices-'));
    dirs.push(d);
    return d;
  };

  it('remembers the day across restarts', () => {
    const h = home();
    new NudgeLedger(h).record('crumb', '2026-10-30');
    expect(new NudgeLedger(h).last('crumb')).toBe('2026-10-30');
    expect(JSON.parse(readFileSync(join(h, '.notices.json'), 'utf8'))).toEqual({
      lastNudge: { crumb: '2026-10-30' },
    });
  });

  it('ignores a damaged file rather than failing a build', () => {
    const h = home();
    writeFileSync(join(h, '.notices.json'), '{not json');
    expect(new NudgeLedger(h).last('crumb')).toBeUndefined();
    writeFileSync(join(h, '.notices.json'), JSON.stringify({ lastNudge: { crumb: 42 } }));
    expect(new NudgeLedger(h).last('crumb')).toBeUndefined();
  });
});
