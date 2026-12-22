import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteLines } from '../src/app/renderer/src/put-away-logic.js';
import type {
  ArchivedLoop,
  ArchiveResult,
  DeleteFacts,
  Notice,
  ProjectSummary,
  UiEvent,
} from '../src/app/shared/ipc.js';
import { runBuilder } from '../src/core/builder/builder.js';
import { enqueue } from '../src/core/builder/queue.js';
import { ConfigSchema } from '../src/core/config.js';
import { hostReport } from '../src/core/meeting/host-report.js';
import { JobSupervisor } from '../src/core/meeting/job-supervisor.js';
import { JobBook } from '../src/core/meeting/jobs.js';
import { runMeeting } from '../src/core/meeting/session.js';
import { boardChain, changeBoard, listBoards, loopExists } from '../src/core/moodboard/store.js';
import { ensureHomeBrain, loopIndex, setLoopLeftOut } from '../src/core/project/brain.js';
import { archivedMark, loopNames } from '../src/core/project/loop-folders.js';
import { createProject, openProject, parentOf } from '../src/core/project/scaffold.js';
import { macTrash, type Trash } from '../src/core/project/trash.js';
import { SharedLoops } from '../src/core/sharing/manager.js';
import { findRun } from '../src/core/trace/reader.js';
import { meetingWindow } from '../src/phone/phone-log.js';
import { BuildLedger } from '../src/service/build-ledger.js';
import { NudgeLedger } from '../src/service/notices.js';
import { InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

/** ADR-145: archiving, restoring and deleting a loop. */
const saved = process.env.INLOOP_HOME;
let home: string;
let bin: string;
let trash: Trash;
let svc: InLoopService;
let events: UiEvent[];

const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const names = async () =>
  ((await svc.call('projects:list', [])) as ProjectSummary[]).map((p) => p.name);
const book = (name: string, when = inDays(2), id = 'mtg_next_abc123') =>
  openProject(name).upsertMeeting({
    id,
    mode: 'live',
    status: 'scheduled',
    scheduled_for: when,
    agenda: [],
  });
const booking = (name: string, id = 'mtg_next_abc123') =>
  openProject(name, undefined, { archived: true })
    .meetings()
    .find((m) => m.id === id);
/** What the service keeps to itself, for putting it in a state a real meeting or build would. */
const inside = () =>
  svc as unknown as {
    busy: boolean;
    busyLoop?: string;
    jobs: Map<string, unknown>;
    limitTimers: Map<string, unknown>;
    buildInBackground: (...a: unknown[]) => void;
  };

beforeEach(async () => {
  home = tmp('inloop-archive-');
  bin = tmp('inloop-trash-');
  process.env.INLOOP_HOME = home;
  trash = vi.fn(async (p: string) => renameSync(p, join(bin, basename(p))));
  events = [];
  svc = new InLoopService({
    emit: (e) => events.push(e),
    allowPromote: false,
    noSpeech: true,
    trash: (p) => trash(p),
  });
  await createProject('crumb', home, { title: 'Crumb and Co' });
  await createProject('garden', home, { title: 'Garden club' });
});
afterEach(() => {
  svc.shutdown();
  vi.restoreAllMocks();
});
afterAll(() => {
  if (saved === undefined) delete process.env.INLOOP_HOME;
  else process.env.INLOOP_HOME = saved;
});

describe('archiving a loop', () => {
  it('takes it off Home, keeps every file, and restoring puts it back', async () => {
    writeFileSync(join(home, 'crumb', 'site-notes.txt'), 'mine');
    await svc.call('projects:archive', ['crumb']);
    expect(await names()).toEqual(['garden']);
    expect(events.some((e) => e.type === 'projects-changed')).toBe(true);
    const list = (await svc.call('projects:archived', [])) as ArchivedLoop[];
    expect(list).toMatchObject([{ name: 'crumb', title: 'Crumb and Co' }]);
    expect(Date.parse(list[0]!.at!)).toBeGreaterThan(Date.now() - 60_000);
    expect(readFileSync(join(home, 'crumb', 'site-notes.txt'), 'utf8')).toBe('mine');

    await svc.call('projects:restore', ['crumb']);
    expect((await names()).sort()).toEqual(['crumb', 'garden']);
    expect(await svc.call('projects:archived', [])).toEqual([]);
  });

  it('is left out everywhere loops are listed', async () => {
    for (const n of ['crumb', 'garden']) {
      mkdirSync(join(home, n, 'runs'), { recursive: true });
      mkdirSync(join(home, n, '.inloop-shared'), { recursive: true });
      writeFileSync(join(home, n, '.inloop-shared', 'members.json'), '{}');
      writeFileSync(
        join(home, n, 'runs', `run_${n}.jsonl`),
        `${JSON.stringify({ seq: 0, ts: '2026-12-01T10:00:00Z', run_id: `run_${n}`, role: 'host', type: 'run.start', data: {} })}\n`,
      );
    }
    const shared = new SharedLoops({
      home,
      onChange: () => {},
      startBuild: () => {},
      isBuilding: () => false,
      inMeeting: () => false,
    });
    const listed = () => ({
      names: loopNames(home),
      brain: loopIndex(home).map((l) => l.name),
      boards: listBoards(home).flatMap((b) => b.key ?? []),
      sharing: shared.sharedNames().sort(),
      trace: ['crumb', 'garden'].filter((n) => findRun(home, `run_${n}`)),
      report: hostReport(home, { sinceMs: 0 }).map((r) => r.project),
      phoneLog: ['crumb', 'garden'].filter((n) => meetingWindow(home, `run_${n}`)),
    });
    for (const v of Object.values(listed())) expect(v).toEqual(['crumb', 'garden']);
    await svc.call('projects:archive', ['crumb']);
    for (const v of Object.values(listed())) expect(v).toEqual(['garden']);
    // Joining offers skip a loop that's here but archived: it's restored, not joined twice.
    expect(shared.sharedNames('include').sort()).toEqual(['crumb', 'garden']);
    const lib = (await svc.call('work:library', [{}])) as unknown;
    expect(JSON.stringify(lib)).not.toContain('crumb');
  });

  it('refuses work in it, in words that say how to get it back', async () => {
    await svc.call('projects:archive', ['crumb']);
    const said = /“Crumb and Co” is archived\. Restore it from Archived on Home/;
    for (const [m, ...a] of [
      ['meeting:start', 'crumb'],
      ['join:info', 'crumb'],
      ['work:note', 'crumb', 'make it blue'],
      ['build:retry', 'crumb'],
      ['charter:set', 'crumb', {}],
      ['booking:move', 'crumb', 'mtg_next_abc123', inDays(1)],
    ] as const)
      await expect(svc.call(m, [...a]), m).rejects.toThrow(said);
    await expect(svc.call('moodboard:view', ['crumb'])).rejects.toThrow(/isn’t here/);
    // A meeting that couldn't start doesn't leave the app thinking one is on.
    expect(inside().busy).toBe(false);
  });

  it('answers an old calendar link or notification instead of failing', async () => {
    await svc.call('projects:archive', ['crumb']);
    for (const link of [
      { kind: 'session', project: 'crumb', meetingId: 'mtg_next_abc123' },
      { kind: 'project', project: 'crumb' },
      { kind: 'loop', project: 'crumb' },
    ] as const)
      expect(await svc.resolveLink(link)).toEqual({
        away: expect.stringContaining('“Crumb and Co” is archived'),
      });
    expect(await svc.resolveLink({ kind: 'loop', project: 'never-was' })).toEqual({
      away: expect.stringContaining('isn’t on this Mac'),
    });
  });

  it('cancels its meeting and the reminder, and restoring books it again', async () => {
    const when = inDays(2);
    book('crumb', when);
    const plan = async () =>
      ((await svc.call('notices:plan', [])) as { reminders: Notice[] }).reminders.length;
    expect(await plan()).toBe(1);
    const r = (await svc.call('projects:archive', ['crumb'])) as ArchiveResult;
    expect(r.booking).toEqual({ id: 'mtg_next_abc123', when });
    expect(await plan()).toBe(0);
    expect(booking('crumb')?.status).toBe('cancelled');
    // The calendar can follow while it's archived.
    const t = (await svc.call('calendar:target', ['crumb', 'mtg_next_abc123', 'cancelled'])) as {
      value: string;
    };
    expect(readFileSync(t.value, 'utf8')).toContain('METHOD:CANCEL');

    const back = (await svc.call('projects:restore', ['crumb'])) as ArchiveResult;
    expect(back.booking).toEqual({ id: 'mtg_next_abc123', when });
    expect(await plan()).toBe(1);
    const ics = readFileSync(
      openProject('crumb').path('meetings/mtg_next_abc123/invite.ics'),
      'utf8',
    );
    expect(ics).toContain('METHOD:PUBLISH');
    expect(ics).toContain('SEQUENCE:2');
  });

  it('says a meeting is cancelled only when it was', async () => {
    book('crumb');
    // Its invite can't be written: a folder is in the way.
    mkdirSync(join(home, 'crumb', 'meetings', 'mtg_next_abc123', 'invite.ics'), {
      recursive: true,
    });
    const r = (await svc.call('projects:archive', ['crumb'])) as ArchiveResult;
    expect(r.booking).toBeUndefined();
    expect(archivedMark('crumb', home)).toEqual({ at: expect.any(String) });
    expect(booking('crumb')?.status).toBe('scheduled');
    // It was never off, so it's simply there again.
    await svc.call('projects:restore', ['crumb']);
    expect(booking('crumb')?.status).toBe('scheduled');
  });

  it('leaves a meeting whose time went by cancelled', async () => {
    book('crumb', new Date(Date.now() + 80).toISOString());
    await svc.call('projects:archive', ['crumb']);
    await new Promise((r) => setTimeout(r, 120));
    const back = (await svc.call('projects:restore', ['crumb'])) as ArchiveResult;
    expect(back.booking).toBeUndefined();
    expect(booking('crumb')?.status).toBe('cancelled');
  });

  it('keeps being left out of what Claude knows, through archive and restore', async () => {
    ensureHomeBrain(home);
    setLoopLeftOut('crumb', true, home);
    await svc.call('projects:archive', ['crumb']);
    expect(readFileSync(join(home, 'brain', 'loops.md'), 'utf8')).not.toContain('crumb');
    await svc.call('projects:restore', ['crumb']);
    expect(loopIndex(home).find((l) => l.name === 'crumb')?.leftOut).toBe(true);
  });

  it('can be done twice, and with an unreadable plan of meetings', async () => {
    writeFileSync(join(home, 'crumb', 'sessions.json'), '{ not json');
    await svc.call('projects:archive', ['crumb']);
    const at = archivedMark('crumb', home)?.at;
    await svc.call('projects:archive', ['crumb']);
    expect(archivedMark('crumb', home)?.at).toBe(at);
    // A mark that can't be read still means archived.
    writeFileSync(join(home, 'crumb', '.inloop', 'archived.json'), '{ nope');
    expect(await names()).toEqual(['garden']);
    await svc.call('projects:restore', ['crumb']);
    expect((await names()).length).toBe(2);
  });

  it('commits nothing, since the plan prepared for the next meeting goes with the last commit', async () => {
    const head = readFileSync(join(home, 'crumb', '.git', 'logs', 'HEAD'), 'utf8');
    await svc.call('projects:archive', ['crumb']);
    await svc.call('projects:restore', ['crumb']);
    expect(readFileSync(join(home, 'crumb', '.git', 'logs', 'HEAD'), 'utf8')).toBe(head);
  });

  it('gives a new loop with the same name its own folder', async () => {
    await svc.call('projects:archive', ['crumb']);
    const made = (await svc.call('projects:create', [
      'crumb',
      { title: 'Crumb again' },
    ])) as ProjectSummary;
    expect(made).toMatchObject({ name: 'crumb-2', title: 'Crumb again' });
    // A loop on Home still keeps its name to itself.
    await expect(svc.call('projects:create', ['garden', {}])).rejects.toThrow(/already exists/);
  });
});

describe('while something is going on in the loop', () => {
  it.each(['projects:archive', 'projects:delete'])(
    '%s refuses during its meeting, from its first moment',
    async (method) => {
      Object.assign(inside(), { busy: true, busyLoop: 'crumb' });
      await expect(svc.call(method, ['crumb'])).rejects.toThrow(
        /“Crumb and Co” is in a meeting\. End the meeting, then (archive|delete) it\./,
      );
      expect(existsSync(join(home, 'crumb', 'plan.md'))).toBe(true);
      expect(trash).not.toHaveBeenCalled();
      // Another loop's meeting is no reason to refuse.
      await svc.call(method, ['garden']);
      expect(await names()).toEqual(['crumb']);
    },
  );

  it('refuses while another copy of the app is in its meeting or building it', async () => {
    const other = process.ppid;
    const store = openProject('crumb');
    store.upsertMeeting({
      id: 'mtg_live',
      mode: 'live',
      status: 'in_progress',
      agenda: [],
      pid: other,
    });
    await expect(svc.call('projects:delete', ['crumb'])).rejects.toThrow(/in a meeting/);
    store.upsertMeeting({ id: 'mtg_live', mode: 'live', status: 'held', agenda: [] });
    writeFileSync(store.path('.inloop/builder.lock'), String(other));
    await expect(svc.call('projects:delete', ['crumb'])).rejects.toThrow(
      /worked on by another copy of In the Loop/,
    );
    // A lock left by a crash holds nothing up.
    writeFileSync(store.path('.inloop/builder.lock'), '999999999');
    await svc.call('projects:delete', ['crumb']);
    expect(await names()).toEqual(['garden']);
  });

  const lock = () => join(home, 'crumb', '.inloop', 'builder.lock');

  it.each(['projects:archive', 'projects:delete'])(
    '%s holds the builder’s lock, and looks for a meeting again once it has it',
    async (method) => {
      let free = () => {};
      const building = enqueue(join(home, 'crumb'), () => new Promise<void>((r) => (free = r)));
      const going = svc.call(method, ['crumb']);
      going.catch(() => {});
      await new Promise((r) => setTimeout(r, 50));
      expect(archivedMark('crumb', home)).toBeUndefined();
      expect(trash).not.toHaveBeenCalled();
      // Another copy starts a meeting after the first look.
      const live = { id: 'mtg_live', mode: 'live' as const, agenda: [] };
      openProject('crumb').upsertMeeting({ ...live, status: 'in_progress', pid: process.ppid });
      free();
      await building;
      await expect(going).rejects.toThrow(/“Crumb and Co” is in a meeting/);
      expect(archivedMark('crumb', home)).toBeUndefined();
      expect(trash).not.toHaveBeenCalled();
      expect(existsSync(lock())).toBe(false);
      openProject('crumb').upsertMeeting({ ...live, status: 'held' });
      await svc.call(method, ['crumb']);
      expect(await names()).toEqual(['garden']);
    },
  );

  it('has the lock during the Trash move, and lets go when the Trash refuses', async () => {
    let held = '';
    trash = async () => {
      held = readFileSync(lock(), 'utf8');
      throw new Error('No.');
    };
    await expect(svc.call('projects:delete', ['crumb'])).rejects.toThrow(/nothing was deleted/);
    expect(held).toBe(String(process.pid));
    expect(existsSync(lock())).toBe(false);
    await svc.call('projects:archive', ['crumb']);
    expect(existsSync(lock())).toBe(false);
  });

  it('gives way to a build another copy starts after the first look', async () => {
    // The last thing done before taking the lock: closing the Work view's server.
    const s = svc as unknown as { browse?: unknown; workPreview: () => Promise<void> };
    s.browse = { project: 'crumb', preview: { stop: () => {} } };
    mkdirSync(join(home, 'crumb', '.inloop'), { recursive: true });
    vi.spyOn(s, 'workPreview').mockImplementation(async () => {
      writeFileSync(lock(), String(process.ppid));
    });
    for (const method of ['projects:archive', 'projects:delete']) {
      rmSync(lock(), { force: true });
      await expect(svc.call(method, ['crumb'])).rejects.toThrow(/worked on by another copy/);
    }
    expect(archivedMark('crumb', home)).toBeUndefined();
    expect(trash).not.toHaveBeenCalled();
    // Its lock is still its own.
    expect(readFileSync(lock(), 'utf8')).toBe(String(process.ppid));
  });

  it('stops a build or a meeting another copy was getting ready when it was archived', async () => {
    const store = openProject('crumb');
    await svc.call('projects:archive', ['crumb']);
    const config = ConfigSchema.parse({});
    await expect(runBuilder(store, config, { kind: 'build' })).rejects.toThrow(/is archived/);
    await expect(
      runMeeting(store, config, { mode: 'live' } as never, { liveEdits: false, jobs: null }),
    ).rejects.toThrow(/is archived/);
    expect(store.meetings()).toEqual([]);
  });

  /** A build in progress, as buildInBackground registers one: stopping it marks it paused. */
  const building = (name: string) => {
    const abort = new AbortController();
    const ledger = new BuildLedger(home);
    ledger.set(name, 'building');
    (svc as unknown as { ledger: unknown }).ledger = { home, builds: ledger };
    const finished = new Promise<void>((r) =>
      abort.signal.addEventListener('abort', () =>
        setTimeout(() => {
          ledger.set(name, 'paused', 'Paused for your meeting');
          inside().jobs.delete(name);
          r();
        }, 20),
      ),
    );
    inside().jobs.set(name, { abort, finished, kind: 'building', done: 0, total: 2 });
    return { abort, ledger };
  };

  it('stops its build first, waits for it, and restoring picks it up', async () => {
    const { abort, ledger } = building('crumb');
    const r = (await svc.call('projects:archive', ['crumb'])) as ArchiveResult;
    expect(abort.signal.aborted).toBe(true);
    expect(r.stopped).toBe(true);
    // Still owed, but not started while it's archived, not even after a restart.
    expect(ledger.interrupted()).toEqual(['crumb']);
    const build = vi.spyOn(inside(), 'buildInBackground').mockImplementation(() => {});
    expect(await svc.resumeBuilds()).toEqual([]);
    expect(ledger.get('crumb')?.state).toBe('paused');
    expect(build).not.toHaveBeenCalled();
  });

  it('starts nothing in it while it is being put away', async () => {
    building('crumb');
    const going = svc.call('projects:archive', ['crumb']);
    await expect(svc.call('meeting:start', ['crumb'])).rejects.toThrow(/being put away/);
    await expect(svc.call('projects:delete', ['crumb'])).rejects.toThrow(/already being put away/);
    await going;
  });

  it('waits out a usage limit only once it is restored', async () => {
    const at = Date.now() + 3_600_000;
    new BuildLedger(home).set('crumb', 'failed', 'Claude reached its usage limit…', at);
    expect(svc.scheduleLimitRetries()).toEqual(['crumb']);
    await svc.call('projects:archive', ['crumb']);
    expect(inside().limitTimers.size).toBe(0);
    expect(svc.scheduleLimitRetries()).toEqual([]);
    await svc.call('projects:restore', ['crumb']);
    expect(inside().limitTimers.has('crumb')).toBe(true);
  });
});

describe('a loop inside another', () => {
  beforeEach(async () => {
    await createProject('launch', home, { title: 'Opening weekend', parent: 'crumb' });
  });
  const parentOnHome = async () =>
    ((await svc.call('projects:list', [])) as ProjectSummary[]).find((p) => p.name === 'launch')!
      .parent;

  it('stands on its own on Home while its parent is archived, and still knows what it knew', async () => {
    expect(await parentOnHome()).toBe('crumb');
    await svc.call('projects:archive', ['crumb']);
    expect(await parentOnHome()).toBeUndefined();
    expect(basename(parentOf(openProject('launch'))!.dir)).toBe('crumb');
    expect(boardChain('launch', home)).toEqual(['launch', 'crumb', null]);
    expect(listBoards(home).find((b) => b.key === 'launch')?.level).toBe('loop');
    await expect(svc.call('projects:create', ['new-one', { parent: 'crumb' }])).rejects.toThrow(
      /is archived/,
    );
    await svc.call('projects:restore', ['crumb']);
    expect(await parentOnHome()).toBe('crumb');
  });

  it('stays when its parent is deleted, and a later loop of that name does not adopt it', async () => {
    const q = (await svc.call('projects:before-delete', ['crumb'])) as DeleteFacts;
    expect(q.inside).toEqual(['Opening weekend']);
    await svc.call('projects:delete', ['crumb']);
    expect((await names()).sort()).toEqual(['garden', 'launch']);
    await svc.call('projects:create', ['crumb', { title: 'A new Crumb' }]);
    expect(await parentOnHome()).toBeUndefined();
    expect(openProject('launch').info()).toMatchObject({ loop: 'open' });
  });
});

describe('deleting a loop', () => {
  it('moves its own folder to the Trash and nothing else', async () => {
    const mine = tmp('inloop-mine-');
    writeFileSync(join(mine, 'budget.csv'), '1,2');
    mkdirSync(join(home, 'crumb', '.inloop'), { recursive: true });
    writeFileSync(
      join(home, 'crumb', '.inloop', 'folders.json'),
      JSON.stringify({ v: 1, folders: [{ path: mine, at: inDays(-1), via: 'picker' }] }),
    );
    new BuildLedger(home).set('crumb', 'failed', 'stopped');
    new NudgeLedger(home).record('crumb', '2026-12-01');
    await svc.call('projects:delete', ['crumb']);
    expect(trash).toHaveBeenCalledTimes(1);
    expect(trash).toHaveBeenCalledWith(join(home, 'crumb'));
    expect(existsSync(join(bin, 'crumb', 'plan.md'))).toBe(true);
    expect(readFileSync(join(mine, 'budget.csv'), 'utf8')).toBe('1,2');
    expect(existsSync(join(home, 'garden', 'plan.md'))).toBe(true);
    // A new loop of that name starts clean.
    expect(new BuildLedger(home).get('crumb')).toBeUndefined();
    expect(new NudgeLedger(home).last('crumb')).toBeUndefined();
    expect(loopIndex(home).map((l) => l.name)).toEqual(['garden']);
  });

  it('refuses anything that is not one of the loops, and never follows a link', async () => {
    const outside = tmp('inloop-outside-');
    writeFileSync(join(outside, 'plan.md'), '# Not a loop');
    symlinkSync(outside, join(home, 'linked'));
    mkdirSync(join(home, 'just-a-folder'));
    mkdirSync(join(home, 'odd', 'plan.md'), { recursive: true });
    for (const n of [
      'linked',
      'just-a-folder',
      'odd',
      'never-was',
      '',
      '.',
      '..',
      '../crumb',
      'crumb/site',
      '/etc',
      'Crumb',
      '.inloop',
    ])
      for (const m of ['projects:delete', 'projects:archive', 'projects:before-delete'])
        await expect(svc.call(m, [n]), `${m} ${n}`).rejects.toThrow(/isn’t one of your loops/);
    await expect(svc.call('projects:delete', [undefined])).rejects.toThrow(/isn’t one of/);
    expect(trash).not.toHaveBeenCalled();
    expect(existsSync(join(outside, 'plan.md'))).toBe(true);
    // A linked folder isn't listed as a loop either.
    expect(await names()).not.toContain('linked');
  });

  it('changes nothing when the Trash can’t take it', async () => {
    await createProject('launch', home, { title: 'Opening weekend', parent: 'crumb' });
    book('crumb');
    trash = async () => {
      throw new Error('The volume is read only.');
    };
    await expect(svc.call('projects:delete', ['crumb'])).rejects.toThrow(
      /“Crumb and Co” couldn’t be moved to the Trash, so nothing was deleted\. The volume is read only\./,
    );
    // Said to have worked, but it's still there: not deleted either.
    trash = async () => {};
    await expect(svc.call('projects:delete', ['crumb'])).rejects.toThrow(/nothing was deleted/);
    expect((await names()).sort()).toEqual(['crumb', 'garden', 'launch']);
    expect(booking('crumb')?.status).toBe('scheduled');
    expect(openProject('launch').info().parent).toBe('crumb');
    expect(existsSync(join(home, '.calendar'))).toBe(false);
  });

  it('never has a test fill the real Trash', async () => {
    await expect(macTrash(join(home, 'crumb'))).rejects.toThrow(/own trash/);
    expect(existsSync(join(home, 'crumb'))).toBe(true);
  });

  it('leaves the invite that takes its meeting out of a calendar', async () => {
    book('crumb');
    const gone = (await svc.call('projects:delete', ['crumb'])) as DeleteFacts;
    const t = (await svc.call('calendar:target', ['crumb', gone.booking!.id, 'cancelled'])) as {
      kind: string;
      value: string;
    };
    const ics = readFileSync(t.value, 'utf8');
    expect(ics).toContain('METHOD:CANCEL');
    expect(ics).toContain('UID:mtg_next_abc123@intheloop.local');
    await expect(
      svc.call('calendar:target', ['crumb', '../../etc/passwd', 'cancelled']),
    ).rejects.toThrow(/not a meeting id/);
    await expect(
      svc.call('calendar:target', ['crumb', 'mtg_other_one', 'cancelled']),
    ).rejects.toThrow(/no longer booked/);
  });

  it('deletes an archived one too, with its meeting still to take off the calendar', async () => {
    book('crumb');
    await svc.call('projects:archive', ['crumb']);
    const gone = (await svc.call('projects:delete', ['crumb'])) as DeleteFacts;
    expect(gone).toMatchObject({ archived: true, booking: { id: 'mtg_next_abc123' } });
    expect(await svc.call('projects:archived', [])).toEqual([]);
    expect(existsSync(join(bin, 'crumb'))).toBe(true);
  });

  it('finds a deleted loop’s cancelled invite after a new loop took its name', async () => {
    book('crumb');
    const gone = (await svc.call('projects:delete', ['crumb'])) as DeleteFacts;
    await svc.call('projects:create', ['crumb', { title: 'A new Crumb' }]);
    const target = async () =>
      (
        (await svc.call('calendar:target', ['crumb', gone.booking!.id, 'cancelled'])) as {
          value: string;
        }
      ).value;
    expect(await target()).toBe(join(home, '.calendar', 'mtg_next_abc123.ics'));
    expect(readFileSync(await target(), 'utf8')).toContain('METHOD:CANCEL');
  });

  it('stops answers still being looked up once it is gone, and nothing brings the folder back', async () => {
    const dir = join(home, 'crumb');
    const cancel = vi.fn();
    const runner = {
      start: () => ({ done: new Promise(() => {}), cancel, expedite: () => false }),
    };
    const supervisor = new JobSupervisor({
      runner: runner as never,
      file: () => ({ changed: [] }),
    });
    (svc as unknown as { supervisor: unknown }).supervisor = supervisor;
    const jobs = new JobBook(dir);
    supervisor.request(
      jobs,
      openProject('crumb'),
      {
        meetingId: 'mtg_a',
        meetingRunId: 'run_a',
        question: 'Which fonts?',
        why: '',
        need: 'now' as never,
      },
      { trace: { emit: () => {} } as never, model: 'm', request: () => ({}) as never },
      { ok: true } as never,
    );
    // The Trash refuses: the answer is still being looked up.
    const works = trash;
    trash = async () => {
      throw new Error('No.');
    };
    await expect(svc.call('projects:delete', ['crumb'])).rejects.toThrow(/nothing was deleted/);
    expect(cancel).not.toHaveBeenCalled();
    expect(jobs.list().map((j) => j.state)).toEqual(['running']);
    trash = works;
    await svc.call('projects:delete', ['crumb']);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(supervisor.busy).toBe(0);
    // Work that was waiting its turn doesn't make the folder again.
    await expect(enqueue(dir, async () => {})).rejects.toThrow(/isn’t here any more/);
    // Claude's reading of its moodboard lands a moment later.
    expect(() => changeBoard('crumb', () => {}, home)).toThrow(/isn’t here/);
    expect(existsSync(join(home, 'crumb'))).toBe(false);
    expect(loopExists('crumb', home)).toBe(false);
    rmSync(join(bin, 'crumb'), { recursive: true });
  });
});

describe('the question before deleting', () => {
  const facts: DeleteFacts = {
    name: 'crumb',
    title: 'Crumb',
    archived: false,
    shared: false,
    inside: [],
  };
  it('says what goes and what stays, only where it applies', () => {
    expect(deleteLines(facts)).toHaveLength(2);
    expect(deleteLines(facts)[0]).toMatch(/Trash/);
    const all = deleteLines({
      ...facts,
      shared: true,
      building: true,
      inside: ['A', 'B', 'C'],
      booking: { id: 'x', when: inDays(1) },
    }).join('\n');
    expect(all).toMatch(/Claude is working on it now/);
    expect(all).toMatch(/Its meeting tomorrow at .* is cancelled/);
    expect(all).toMatch(/“A”, “B” and “C” are part of it and stay/);
    expect(all).toMatch(/Only this Mac’s copy goes/);
    expect(deleteLines({ ...facts, inside: ['A'] }).join()).toMatch(/“A” is part of it and stays/);
  });
});
