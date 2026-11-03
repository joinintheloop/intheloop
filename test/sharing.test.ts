import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { commit, head, runGit, setCommitIdentity } from '../src/core/project/git.js';
import { createProject, openProject } from '../src/core/project/scaffold.js';
import { catchUpScript } from '../src/core/sharing/catch-up.js';
import { claimForMeeting, readClaim, takeOver, writeClaim } from '../src/core/sharing/claim.js';
import { elsewhereCard, summaryLine } from '../src/core/sharing/elsewhere.js';
import { isPrivatePath, PRIVATE, SHARED } from '../src/core/sharing/files.js';
import { repoFromLink } from '../src/core/sharing/github.js';
import { LocalGitHub } from '../src/core/sharing/github-local.js';
import { commitIdentityFor, readMembers, saveIdentity } from '../src/core/sharing/identity.js';
import { SharedLoops } from '../src/core/sharing/manager.js';
import type { MergeModel } from '../src/core/sharing/merge.js';
import { assertNothingPrivate, readLocal } from '../src/core/sharing/sync.js';
import { elsewhereNotice, localDay } from '../src/service/notices.js';
import { tmp } from './helpers.js';

/**
 * Two Macs, each with its own In the Loop home, sharing loops through a local stand-in for GitHub
 * (bare repos in a folder). ADR-091.
 */

const HOUR = 60 * 60_000;

interface Mac {
  home: string;
  loops: SharedLoops;
  changes: { project: string; card?: string }[];
  builds: string[];
  clock: { now: number };
}

let gh: string;
let mergeCalls = 0;
/** The stubbed Claude merge: keeps every line from both sides (a fair merge for a plan). */
const stubMerge: MergeModel = async (r) => {
  mergeCalls++;
  const lines = [...r.ours.split('\n')];
  for (const l of r.theirs.split('\n')) if (l.trim() && !lines.includes(l)) lines.push(l);
  return { merged: `${lines.join('\n').trim()}\n`, note: 'kept both sides’ tasks' };
};

function mac(login: string, name: string, machine: string, merge: MergeModel = stubMerge): Mac {
  const home = tmp(`inloop-share-${login}-`);
  saveIdentity(home, { id: login, name, github: login }, { name: machine });
  const clock = { now: Date.now() };
  const m: Mac = { home, changes: [], builds: [], clock, loops: undefined as never };
  m.loops = new SharedLoops({
    home,
    github: new LocalGitHub(gh, login, name),
    merge,
    onChange: (project, card) => m.changes.push({ project, ...(card && { card: card.headline }) }),
    startBuild: (p) => m.builds.push(p),
    isBuilding: () => false,
    inMeeting: () => false,
    now: () => new Date(clock.now),
    intervalMs: 3_600_000,
  });
  return m;
}

/** A builder commit, as the builder makes them (a run trailer, its files). */
async function build(dir: string, file: string, body: string, subject: string): Promise<string> {
  mkdirSync(join(dir, 'site'), { recursive: true });
  writeFileSync(join(dir, 'site', file), body);
  return (await commit(dir, subject, { 'InLoop-Run': 'run_x', 'InLoop-Task': 'task_x' }, [
    'site',
    'plan.md',
  ]))!;
}

/** A meeting's own commit: its decisions and its trailers. */
async function meet(dir: string, meetingId: string, decision?: string): Promise<void> {
  const store = openProject(dir.split('/').at(-1)!, join(dir, '..'));
  if (decision) store.addDecision({ question: decision, choice: 'yes', via: 'voice', meetingId });
  writeFileSync(join(dir, 'transcripts', `${meetingId}.md`), 'Jack: my private words\n');
  await commit(dir, `Meeting ${meetingId}`, { 'InLoop-Meeting': meetingId, 'InLoop-Run': 'run_m' });
}

let jack: Mac;
let sam: Mac;
let jackDir: string;
let samDir: string;

beforeAll(async () => {
  gh = tmp('inloop-github-');
  setCommitIdentity(commitIdentityFor);
  jack = mac('jack', 'Jack', 'Jack’s MacBook Pro');
  sam = mac('sam', 'Sam', 'Sam’s MacBook Air');
  // Jack's loop has a history before it's shared, with private files in it.
  const store = await createProject('crumb', jack.home, { title: 'Crumb and Co' });
  jackDir = store.dir;
  writeFileSync(join(jackDir, 'transcripts', '2026-10-30.md'), 'Jack: something private\n');
  store.addMemory({ text: 'Jack likes short meetings', evidence: 'said so' });
  await commit(jackDir, 'Meeting 2026-10-30', {
    'InLoop-Meeting': 'mtg_old',
    'InLoop-Run': 'run_o',
  });
  await build(jackDir, 'index.html', '<h1>Crumb</h1>', 'First page');
});

afterAll(() => {
  jack?.loops.stop();
  sam?.loops.stop();
  setCommitIdentity(undefined);
});

describe('the file audit', () => {
  it('names every file a loop folder holds, once, shared or private', () => {
    const shared = SHARED.map((r) => r.path);
    const priv = PRIVATE.map((r) => r.path);
    expect(shared.filter((p) => priv.includes(p))).toEqual([]);
    for (const p of [
      'plan.md',
      'decisions.md',
      'site/index.html',
      'feedback/shots/a.png',
      'meetings/mtg_1/script.json',
      '.inloop/visual/current.svg',
      '.inloop-shared/builder.json',
      'site/memory.md',
      'site/runs/x.html',
    ])
      expect(isPrivatePath(p), p).toBe(false);
    for (const p of [
      'transcripts/2026-10-30.md',
      'memory.md',
      'preferences.json',
      'sessions.json',
      'runs/run_1.jsonl',
      '.inloop/prepared.json',
      '.inloop/builder.lock',
      '.inloop/sharing.json',
      'meetings/mtg_1/invite.ics',
      '.env',
      'site/.env.local',
      'x.tmp',
      'site/.DS_Store',
    ])
      expect(isPrivatePath(p), p).toBe(true);
  });

  it('reads invitation links and repo names, and nothing else', () => {
    expect(repoFromLink('https://github.com/jack/crumb/invitations')).toBe('jack/crumb');
    expect(repoFromLink('https://github.com/jack/crumb.git')).toBe('jack/crumb');
    expect(repoFromLink('inloop://join?repo=jack/crumb')).toBe('jack/crumb');
    expect(repoFromLink('jack/crumb')).toBe('jack/crumb');
    expect(repoFromLink('https://evil.example/jack/crumb')).toBeUndefined();
    expect(repoFromLink('--upload-pack=x')).toBeUndefined();
  });
});

describe('share and join', () => {
  it('shares: a private repo, the history pushed without private files, Sam invited', async () => {
    const before = await head(jackDir);
    await jack.loops.share('crumb', 'sam', 'Crumb and Co');
    const m = readMembers(jackDir)!;
    expect(m.repo).toBe('jack/crumb');
    expect(m.owner).toBe('jack');
    expect(m.invited).toEqual(['sam']);
    // The old history stays on this Mac only, under its own ref.
    const kept = await runGit(jackDir, ['rev-parse', 'refs/inloop/before-share']);
    expect(kept.stdout).toBe(before);
    // Private files are still on disk, untracked.
    expect(existsSync(join(jackDir, 'transcripts', '2026-10-30.md'))).toBe(true);
    expect(readFileSync(join(jackDir, 'memory.md'), 'utf8')).toContain('short meetings');
    // The history kept its commits (same subjects), minus the private files.
    const subjects = (await runGit(jackDir, ['log', '--format=%s'])).stdout.split('\n');
    expect(subjects).toContain('First page');
    expect(subjects).toContain('Meeting 2026-10-30');
    expect(subjects[0]).toBe('Shared with sam');
  });

  it('nothing private is ever in the shared repo (hard test)', async () => {
    const bare = join(gh, 'repos', 'jack', 'crumb.git');
    const all = (
      await runGit(bare, ['log', '--all', '--root', '-m', '--name-only', '--format='])
    ).stdout
      .split('\n')
      .filter(Boolean);
    expect(all.length).toBeGreaterThan(5);
    expect(all.filter(isPrivatePath)).toEqual([]);
    // And a commit that sneaks one in is refused before it's pushed.
    const sneak = tmp('inloop-sneak-');
    await runGit(sneak, ['clone', '-q', bare, 'c']);
    const c = join(sneak, 'c');
    writeFileSync(join(c, 'memory.md'), 'secret\n');
    await runGit(c, ['add', '-f', 'memory.md']);
    await runGit(c, ['commit', '-q', '-m', 'oops']);
    await expect(assertNothingPrivate(c)).rejects.toThrow(/private files: memory.md/);
  });

  it('Sam sees the invitation and joins: a clone with his own private files, and he’s a member', async () => {
    const joinable = await sam.loops.joinable();
    expect(joinable).toEqual([
      expect.objectContaining({
        repo: 'jack/crumb',
        from: { login: 'jack' },
        title: 'Crumb and Co',
      }),
    ]);
    const name = await sam.loops.join({ invitation: joinable[0]!.invitation! });
    expect(name).toBe('crumb');
    samDir = join(sam.home, name);
    expect(existsSync(join(samDir, 'site', 'index.html'))).toBe(true);
    expect(existsSync(join(samDir, 'transcripts', '2026-10-30.md'))).toBe(false);
    expect(readFileSync(join(samDir, 'memory.md'), 'utf8')).not.toContain('Jack');
    expect(readMembers(samDir)!.people.map((p) => p.id)).toEqual(['jack', 'sam']);
    // It appears like any loop.
    expect(openProject('crumb', sam.home).readPlan().title).toBe('Crumb and Co');
    // Joining shows no "done on another device" card for the history he joined into.
    expect(await elsewhereCard(samDir, sam.loops.identity()!, new Date())).toBeUndefined();
    // Jack's Mac pulls the join.
    await jack.loops.syncNow('crumb');
    expect(readMembers(jackDir)!.people.map((p) => p.name)).toEqual(['Jack', 'Sam']);
    expect(readMembers(jackDir)!.invited).toEqual([]);
  });

  it('commits say who made them', async () => {
    const r = await runGit(samDir, [
      'log',
      '-1',
      '--format=%an|%ae|%(trailers:key=InLoop-By,valueonly)',
    ]);
    expect(r.stdout).toBe('Sam (via In the Loop)|sam@users.noreply.github.com|sam');
  });
});

describe('pulling before a meeting and a build', () => {
  it('a meeting and a build each start from what the other Mac pushed', async () => {
    await build(samDir, 'hours.html', '<p>Wed–Sun</p>', 'Opening hours');
    await sam.loops.syncNow('crumb');
    expect(existsSync(join(jackDir, 'site', 'hours.html'))).toBe(false);
    await jack.loops.beforeMeeting('crumb', 'mtg_pre');
    expect(readFileSync(join(jackDir, 'site', 'hours.html'), 'utf8')).toBe('<p>Wed–Sun</p>');
    await commit(jackDir, 'Meeting pre', { 'InLoop-Meeting': 'mtg_pre' });
    await jack.loops.afterMeeting('crumb', 'mtg_pre');
    await sam.loops.syncNow('crumb');
    // Sam's later change reaches Jack's build before it starts.
    await build(samDir, 'hours.html', '<p>Wed–Mon</p>', 'Mondays too');
    await sam.loops.syncNow('crumb');
    expect(await jack.loops.beforeBuild('crumb')).toBe(true);
    expect(readFileSync(join(jackDir, 'site', 'hours.html'), 'utf8')).toBe('<p>Wed–Mon</p>');
    await jack.loops.afterBuild('crumb');
    await sam.loops.syncNow('crumb');
    await sam.loops.seen('crumb');
  });
});

describe('the builder rule: whichever Mac took the meeting does the work', () => {
  it('Jack meets: his Mac claims the builder; Sam’s Mac only pulls', async () => {
    const notes = await jack.loops.beforeMeeting('crumb', 'mtg_jack1');
    await jack.loops.idle('crumb');
    expect(notes.join(' ')).toMatch(/Sam also works on this loop/);
    expect(readClaim(jackDir)).toMatchObject({ holder: { person: 'jack' }, state: 'meeting' });
    // Sam's Mac sees Jack meeting, and may not build.
    await sam.loops.syncNow('crumb');
    const v = await sam.loops.view('crumb');
    expect(v?.meeting?.person.name).toBe('Jack');
    expect(await sam.loops.beforeBuild('crumb')).toBe(false);
  });

  it('the meeting ends: Jack’s Mac builds and pushes; Sam’s sees "Jack’s Mac is building"', async () => {
    await meet(jackDir, 'mtg_jack1', 'Use the warm colours');
    expect(await jack.loops.afterMeeting('crumb', 'mtg_jack1')).toBe(true);
    expect(await jack.loops.beforeBuild('crumb')).toBe(true);
    await build(jackDir, 'index.html', '<h1>Crumb and Co</h1>', 'Bigger headline');
    jack.loops.afterCommit('crumb');
    await build(jackDir, 'logo.svg', '<svg/>', 'A logo');
    jack.loops.afterCommit('crumb');
    await jack.loops.idle('crumb');
    await sam.loops.syncNow('crumb');
    const v = await sam.loops.view('crumb');
    expect(v?.building).toMatchObject({ person: { name: 'Jack' }, mac: 'Jack’s MacBook Pro' });
    expect(v?.meeting).toBeUndefined();
    expect(v?.elsewhere?.finished).toBe(false);
    expect(v?.elsewhere?.headline).toMatch(/^Jack’s Mac is still working on/);
  });

  it('the build is done: Sam’s loop shows "Jack’s Mac finished the work", with a notice-worthy change', async () => {
    await jack.loops.afterBuild('crumb');
    expect(readClaim(jackDir)?.state).toBe('done');
    sam.changes.length = 0;
    await sam.loops.syncNow('crumb');
    const card = (await sam.loops.view('crumb'))!.elsewhere!;
    expect(card.headline).toBe('Jack’s Mac finished the work from today’s meeting');
    expect(card.summary).toBe('1 page changed, a logo, 1 decision');
    expect(card.built).toEqual(['Bigger headline', 'A logo']);
    expect(card.decisions).toEqual(['Use the warm colours → yes']);
    expect(card.work.sort()).toEqual(['site/index.html', 'site/logo.svg']);
    expect(card.counts).toMatchObject({ pages: 1, work: 2, decisions: 1 });
    expect(card.person).toMatchObject({ id: 'jack', name: 'Jack' });
    expect(sam.changes.some((c) => c.card === card.headline)).toBe(true);
    // Sam never pulled Jack's transcript.
    expect(existsSync(join(samDir, 'transcripts', 'mtg_jack1.md'))).toBe(false);
  });

  it('the catch-up meeting: an agenda from the pulled work and the other meeting’s decisions', async () => {
    const c = (await sam.loops.catchUp('crumb'))!;
    expect(c.agenda).toEqual([
      'What Jack’s Mac built (2 changes)',
      'What Jack decided',
      'What you think',
    ]);
    const script = await catchUpScript(samDir, 'mtg_catch', c.card);
    expect(script.kind).toBe('catch-up');
    expect(script.segments.map((s) => s.title)).toEqual([
      'Catch-up',
      'Bigger headline',
      'A logo',
      'What Jack decided',
      'What you think',
    ]);
    expect(script.segments[0]!.say).toMatch(/about 5 minutes/);
    expect(script.segments[1]!.stage).toMatchObject({ kind: 'before_after', page: 'index.html' });
  });

  it('dismissing the card hides it until new work comes in', async () => {
    await sam.loops.seen('crumb');
    expect((await sam.loops.view('crumb'))?.elsewhere).toBeUndefined();
    expect(readLocal(samDir).seenHead).toBe(await head(samDir));
  });
});

describe('both meet at once', () => {
  it('the second meeting is told, queues behind, and builds when the first is done', async () => {
    await jack.loops.beforeMeeting('crumb', 'mtg_jack2');
    await jack.loops.idle('crumb');
    const notes = await sam.loops.beforeMeeting('crumb', 'mtg_sam1');
    expect(notes.join(' ')).toMatch(/Jack is in a meeting on this loop now/);
    // Both record decisions, each tagged with who.
    openProject('crumb', jack.home).addDecision({
      question: 'Open on Mondays?',
      choice: 'no',
      via: 'voice',
    });
    openProject('crumb', sam.home).addDecision({
      question: 'Add a menu page?',
      choice: 'yes',
      via: 'voice',
    });
    await commit(jackDir, 'Meeting jack2', { 'InLoop-Meeting': 'mtg_jack2' });
    await commit(samDir, 'Meeting sam1', { 'InLoop-Meeting': 'mtg_sam1' });
    expect(await jack.loops.afterMeeting('crumb', 'mtg_jack2')).toBe(true);
    // Sam's meeting ends while Jack's Mac holds the builder: it queues.
    expect(await sam.loops.afterMeeting('crumb', 'mtg_sam1')).toBe(false);
    await jack.loops.syncNow('crumb');
    const decisions = openProject('crumb', jack.home).decisions();
    expect(decisions.map((d) => [d.text, d.attrs.who])).toEqual(
      expect.arrayContaining([
        ['Open on Mondays? → no', 'jack'],
        ['Add a menu page? → yes', 'sam'],
      ]),
    );
    expect(readClaim(jackDir)?.next.map((n) => n.person)).toEqual(['sam']);
    expect((await sam.loops.view('crumb'))?.queued).toBe(true);
    // Jack's build ends: the claim passes to Sam's Mac, which starts building on its next sync.
    await jack.loops.afterBuild('crumb');
    expect(readClaim(jackDir)).toMatchObject({
      holder: { person: 'sam' },
      meetingId: 'mtg_sam1',
      state: 'building',
    });
    sam.builds.length = 0;
    await sam.loops.syncNow('crumb');
    expect(sam.builds).toEqual(['crumb']);
    expect(await sam.loops.beforeBuild('crumb')).toBe(true);
    expect(await jack.loops.beforeBuild('crumb')).toBe(false);
    await sam.loops.afterBuild('crumb');
    await jack.loops.syncNow('crumb');
  });
});

describe('takeover after the builder goes quiet, only with consent', () => {
  it('a Mac quiet for two hours is offered for takeover; yes moves the work here', async () => {
    // Jack meets and his Mac starts building, then goes away (lid closed).
    await jack.loops.beforeMeeting('crumb', 'mtg_jack3');
    await jack.loops.afterMeeting('crumb', 'mtg_jack3');
    await sam.loops.syncNow('crumb');
    expect((await sam.loops.view('crumb'))?.building?.quiet).toBeUndefined();
    sam.clock.now += 3 * HOUR;
    const v = await sam.loops.view('crumb');
    expect(v?.building).toMatchObject({ quiet: true, person: { name: 'Jack' } });
    // Nothing happens on its own.
    await sam.loops.syncNow('crumb');
    expect(readClaim(samDir)?.holder.person).toBe('jack');
    sam.builds.length = 0;
    await sam.loops.takeOver('crumb');
    expect(sam.builds).toEqual(['crumb']);
    expect(readClaim(samDir)).toMatchObject({
      holder: { person: 'sam' },
      takenOver: { from: { person: 'jack' } },
      meetingId: 'mtg_jack3',
    });
    // Jack's Mac comes back: it's no longer the builder, and stops.
    jack.clock.now = sam.clock.now;
    await jack.loops.syncNow('crumb');
    expect(jack.loops.stillBuilder('crumb')).toBe(false);
    await sam.loops.afterBuild('crumb');
  });

  it('a meeting starting doesn’t replace a quiet Mac’s unfinished claim; only takeover does', () => {
    const dir = tmp('inloop-claim-');
    const jackMe = {
      person: { id: 'jack', name: 'Jack' },
      mac: { id: 'mac-j', name: 'Jack’s Mac' },
    };
    const samMe = { person: { id: 'sam', name: 'Sam' }, mac: { id: 'mac-s', name: 'Sam’s Mac' } };
    const then = new Date('2026-11-01T09:00:00Z');
    const later = new Date(then.getTime() + 3 * HOUR);
    writeClaim(dir, {
      v: 1,
      holder: { person: 'jack', mac: 'mac-j', macName: 'Jack’s Mac' },
      meetingId: 'mtg_j',
      since: then.toISOString(),
      state: 'building',
      heartbeat: then.toISOString(),
      next: [],
    });
    expect(claimForMeeting(dir, samMe, 'mtg_s', later)).toBe('behind');
    expect(readClaim(dir)).toMatchObject({ holder: { person: 'jack' }, meetingId: 'mtg_j' });
    // The person says yes: now it's Sam's, with the takeover recorded.
    takeOver(dir, samMe, later);
    expect(readClaim(dir)).toMatchObject({
      holder: { person: 'sam' },
      takenOver: { from: { person: 'jack' } },
    });
    // A done claim is free to take.
    expect(claimForMeeting(dir, jackMe, 'mtg_j2', later)).toBe('behind');
    writeClaim(dir, { ...readClaim(dir)!, state: 'done' });
    expect(claimForMeeting(dir, jackMe, 'mtg_j2', later)).toBe('claimed');
  });

  it('a claim that isn’t quiet can’t be taken over', async () => {
    await jack.loops.syncNow('crumb');
    await jack.loops.beforeMeeting('crumb', 'mtg_jack4');
    await jack.loops.idle('crumb');
    await sam.loops.syncNow('crumb');
    await expect(sam.loops.takeOver('crumb')).rejects.toThrow(/still working/);
    await jack.loops.afterMeeting('crumb', 'mtg_jack4');
    await jack.loops.afterBuild('crumb');
    await sam.loops.syncNow('crumb');
  });
});

describe('conflicts', () => {
  it('plan.md: Claude merges it; decisions: the union; site/: the builder’s side, the other kept in history', async () => {
    await jack.loops.syncNow('crumb');
    await sam.loops.syncNow('crumb');
    mergeCalls = 0;
    // Jack holds the builder (his last meeting).
    expect(readClaim(jackDir)?.holder.person).toBe('jack');
    const jStore = openProject('crumb', jack.home);
    const sStore = openProject('crumb', sam.home);
    jStore.updatePlan(
      [
        { op: 'add_phase', title: 'Launch' },
        { op: 'add_task', phase: 'Launch', text: 'Print flyers' },
      ],
      'test',
    );
    sStore.updatePlan(
      [
        { op: 'add_phase', title: 'Menu' },
        { op: 'add_task', phase: 'Menu', text: 'Write the menu' },
      ],
      'test',
    );
    jStore.addFeedback({ text: 'Warmer photos' });
    sStore.addFeedback({ text: 'Bigger prices' });
    await build(jackDir, 'index.html', '<h1>Jack’s version</h1>', 'Jack’s headline');
    await commit(jackDir, 'Jack notes', {}, ['plan.md', 'feedback.md']);
    await build(samDir, 'index.html', '<h1>Sam’s version</h1>', 'Sam’s headline');
    await commit(samDir, 'Sam notes', {}, ['plan.md', 'feedback.md']);
    await sam.loops.syncNow('crumb'); // Sam pushes first
    await jack.loops.syncNow('crumb'); // Jack pulls and merges
    expect(mergeCalls).toBe(1);
    const plan = readFileSync(join(jackDir, 'plan.md'), 'utf8');
    expect(plan).toContain('Print flyers');
    expect(plan).toContain('Write the menu');
    const fb = openProject('crumb', jack.home)
      .feedback()
      .map((f) => `${f.text}:${f.attrs.who}`);
    expect(fb).toEqual(expect.arrayContaining(['Warmer photos:jack', 'Bigger prices:sam']));
    // The work: the builder's (Jack's) side; Sam's stays in history as the merge's other parent.
    expect(readFileSync(join(jackDir, 'site', 'index.html'), 'utf8')).toBe(
      '<h1>Jack’s version</h1>',
    );
    const msg = (await runGit(jackDir, ['log', '-1', '--format=%B'])).stdout;
    expect(msg).toMatch(/^Merge work from Sam/);
    expect(msg).toContain('plan.md: claude');
    expect(msg).toContain("site/index.html: the builder's version (ours)");
    const other = (await runGit(jackDir, ['show', 'HEAD^2:site/index.html'])).stdout;
    expect(other).toBe('<h1>Sam’s version</h1>');
    // It's all pushed; Sam gets the merge.
    await sam.loops.syncNow('crumb');
    expect(await head(samDir)).toBe(await head(jackDir));
  });

  it('when Claude’s merge loses something, both versions are kept and it’s flagged', async () => {
    // Jack's Mac again, with a merge that drops Sam's task.
    const jackLossy = new SharedLoops({
      home: jack.home,
      github: new LocalGitHub(gh, 'jack'),
      merge: async (r) => ({ merged: r.ours, note: 'took mine' }),
      onChange: () => {},
      startBuild: () => {},
      isBuilding: () => false,
      inMeeting: () => false,
    });
    const jStore = openProject('crumb', jack.home);
    const sStore = openProject('crumb', sam.home);
    jStore.updatePlan([{ op: 'add_task', phase: 'Launch', text: 'Book a stall' }], 'test');
    sStore.updatePlan([{ op: 'add_task', phase: 'Launch', text: 'Price the menu' }], 'test');
    await commit(jackDir, 'Jack plan', {}, ['plan.md']);
    await commit(samDir, 'Sam plan', {}, ['plan.md']);
    await sam.loops.syncNow('crumb');
    await jackLossy.syncNow('crumb');
    const plan = readFileSync(join(jackDir, 'plan.md'), 'utf8');
    expect(plan).toContain('Book a stall');
    const kept = (await runGit(jackDir, ['ls-files', '.inloop-shared/kept'])).stdout
      .split('\n')
      .filter(Boolean);
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(jackDir, kept[0]!), 'utf8')).toContain('Price the menu');
    expect(openProject('crumb', jack.home).questions().at(-1)?.text).toMatch(
      /Both versions were kept: plan.md/,
    );
    expect((await jack.loops.view('crumb'))?.sync.state).toBe('attention');
    jackLossy.stop();
  });
});

describe('offline', () => {
  it('works offline and catches up later', async () => {
    const bare = join(gh, 'repos', 'jack', 'crumb.git');
    const away = `${bare}.away`;
    // GitHub "goes away".
    renameSync(bare, away);
    await build(samDir, 'menu.html', '<h1>Menu</h1>', 'A menu page');
    await sam.loops.syncNow('crumb');
    const v = await sam.loops.view('crumb');
    expect(v?.sync.state).toBe('offline');
    expect(v?.sync.ahead).toBeGreaterThan(0);
    renameSync(away, bare);
    await sam.loops.syncNow('crumb');
    expect((await sam.loops.view('crumb'))?.sync).toMatchObject({ state: 'ok' });
    await jack.loops.syncNow('crumb');
    expect(existsSync(join(jackDir, 'site', 'menu.html'))).toBe(true);
  });
});

describe('the card’s words', () => {
  it('says what changed in one line', () => {
    expect(
      summaryLine(['site/a.html', 'site/b.html', 'site/c.html', 'site/logo.svg'], 0, true),
    ).toBe('3 pages changed, a logo, the plan updated');
    expect(summaryLine(['site/pitch.slides.md'], 2, false)).toBe('a deck, 2 decisions');
  });

  it('a claim file that’s torn reads as no claim', () => {
    const d = tmp();
    mkdirSync(join(d, '.inloop-shared'), { recursive: true });
    writeFileSync(join(d, '.inloop-shared', 'builder.json'), '{ nope');
    expect(readClaim(d)).toBeUndefined();
    writeClaim(d, {
      v: 1,
      holder: { person: 'a', mac: 'm_1', macName: 'A' },
      since: 'x',
      state: 'done',
      heartbeat: 'x',
      next: [],
    });
    expect(readClaim(d)?.holder.person).toBe('a');
  });
});

describe('the notice', () => {
  const p = { name: 'crumb', title: 'Crumb and Co' } as ProjectSummary;
  const card = {
    headline: 'Jack’s Mac finished the work from today’s meeting',
    summary: '1 page changed',
  };
  it('follows the build notice’s limit: one a day per loop, none on a meeting day', () => {
    const now = new Date('2026-11-03T15:00:00');
    const d = elsewhereNotice(p, card, now);
    expect(d.notice?.body).toBe(
      'Jack’s Mac finished the work from today’s meeting: 1 page changed. A quick catch-up shows you what changed.',
    );
    expect(d.notice?.link).toBe('inloop://project/crumb');
    expect(elsewhereNotice(p, card, now, localDay(now)).notice).toBeUndefined();
    const booked = { ...p, nextMeeting: new Date('2026-11-03T18:00:00').toISOString() };
    expect(elsewhereNotice(booked, card, now).notice).toBeUndefined();
  });
});
