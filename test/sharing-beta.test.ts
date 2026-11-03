import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { commit, head, runGit, setCommitIdentity } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { GitHubPort } from '../src/core/sharing/github.js';
import { LocalGitHub } from '../src/core/sharing/github-local.js';
import { commitIdentityFor, readMembers, saveIdentity } from '../src/core/sharing/identity.js';
import { SharedLoops } from '../src/core/sharing/manager.js';
import { InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

/**
 * Shared loops are a beta, off by default (ADR-091): "Let's have shared loops be a beta feature.
 * Toggle on in settings. Want to launch without it probably". With it off nothing of it runs or
 * appears; turning it off pauses sync without losing anything.
 */

/** A GitHub that counts every call, so "no network" is checked, not assumed. */
function counted(inner: GitHubPort): GitHubPort & { calls: number } {
  const c = { calls: 0 } as GitHubPort & { calls: number };
  for (const k of [
    'user',
    'createRepo',
    'invite',
    'invitations',
    'accept',
    'repos',
    'repo',
    'gitAuthEnv',
  ] as const) {
    (c as unknown as Record<string, unknown>)[k] = (...args: unknown[]) => {
      c.calls++;
      return (inner[k] as (...a: unknown[]) => unknown).apply(inner, args);
    };
  }
  return c;
}

const saved = process.env.INLOOP_HOME;
let home: string;
let gh: string;
let github: ReturnType<typeof counted>;
let svc: InLoopService;
const events: { type: string }[] = [];
const sharedOf = (svc: InLoopService) => (svc as unknown as { shared?: SharedLoops }).shared;

beforeAll(async () => {
  home = tmp('inloop-beta-');
  gh = tmp('inloop-beta-github-');
  process.env.INLOOP_HOME = home;
  saveIdentity(home, { id: 'jack', name: 'Jack', github: 'jack' }, { name: 'Jack’s Mac' });
  await createProject('bakery', home, { title: 'Bakery' });
  github = counted(new LocalGitHub(gh, 'jack'));
  svc = new InLoopService({
    emit: (e) => events.push(e),
    allowPromote: false,
    noSpeech: true,
    sharing: { github, intervalMs: 3_600_000 },
  });
});

afterAll(() => {
  svc.shutdown();
  setCommitIdentity(undefined);
  if (saved === undefined) delete process.env.INLOOP_HOME;
  else process.env.INLOOP_HOME = saved;
});

describe('with the beta off (the default)', () => {
  it('nothing shared-loop related runs or appears', async () => {
    expect(await svc.call('beta:get', [])).toEqual({ sharedLoops: false });
    svc.startSharing();
    // No timers, no sync, no GitHub.
    expect(sharedOf(svc)).toBeUndefined();
    const [p] = (await svc.call('projects:list', [])) as ProjectSummary[];
    expect(p?.shared).toBeUndefined();
    for (const m of ['sharing:account', 'sharing:joinable', 'sharing:share', 'sharing:join'])
      await expect(svc.call(m, ['bakery', 'sam'])).rejects.toThrow(/off.*Settings › Beta/);
    await expect(
      svc.call('meeting:start', ['bakery', null, { kind: 'catch-up' }]),
    ).rejects.toThrow();
    expect(github.calls).toBe(0);
    // No new files in the loop.
    const dir = join(home, 'bakery');
    expect(existsSync(join(dir, '.inloop-shared'))).toBe(false);
    expect(existsSync(join(dir, '.inloop', 'sharing.json'))).toBe(false);
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).not.toContain('shared loop');
  });
});

describe('turning it on, sharing, then turning it off', () => {
  let before: string | undefined;

  it('on: sign in and share; the loop says who’s in it', async () => {
    expect(await svc.call('beta:set', [{ sharedLoops: true }])).toEqual({ sharedLoops: true });
    expect(sharedOf(svc)?.running).toBe(true);
    const account = (await svc.call('sharing:signin', ['device'])) as { signedIn: boolean };
    expect(account.signedIn).toBe(true);
    const view = (await svc.call('sharing:share', ['bakery', 'sam'])) as ProjectSummary['shared'];
    expect(view?.repo).toBe('jack/bakery');
    expect(view?.invited).toEqual(['sam']);
    expect(view?.sync.state).toBe('ok');
  });

  it('off: sync pauses, the loop shows one quiet line, and nothing is lost or touched', async () => {
    const dir = join(home, 'bakery');
    before = await head(dir);
    const remote = (await runGit(dir, ['remote', 'get-url', 'origin'])).stdout;
    expect(await svc.call('beta:set', [{ sharedLoops: false }])).toEqual({ sharedLoops: false });
    expect(sharedOf(svc)).toBeUndefined();
    const [p] = (await svc.call('projects:list', [])) as ProjectSummary[];
    expect(p?.shared).toEqual({
      repo: 'jack/bakery',
      owner: false,
      members: [],
      sync: { state: 'paused', note: 'Shared loop: sync is off (Beta in Settings)' },
    });
    // Sam pushes meanwhile; this Mac doesn't pull while it's off.
    const sam = tmp('inloop-beta-sam-');
    saveIdentity(sam, { id: 'sam', name: 'Sam', github: 'sam' }, { name: 'Sam’s Mac' });
    // (Sam accepts and joins with his own SharedLoops, as his Mac would.)
    setCommitIdentity(commitIdentityFor);
    const samLoops = new SharedLoops({
      home: sam,
      github: new LocalGitHub(gh, 'sam'),
      onChange: () => {},
      startBuild: () => {},
      isBuilding: () => false,
      inMeeting: () => false,
    });
    const inv = (await samLoops.joinable())[0]!;
    const name = await samLoops.join({ invitation: inv.invitation! });
    writeFileSync(join(sam, name, 'site', 'index.html'), '<h1>Sam was here</h1>');
    await commit(join(sam, name), 'Sam’s change', { 'InLoop-Run': 'run_s' }, ['site']);
    await samLoops.syncNow(name);
    const calls = github.calls;
    await svc.call('projects:list', []);
    expect(github.calls).toBe(calls);
    expect(await head(dir)).toBe(before);
    // Its files and remote are as they were.
    expect(readMembers(dir)?.repo).toBe('jack/bakery');
    expect((await runGit(dir, ['remote', 'get-url', 'origin'])).stdout).toBe(remote);
    samLoops.stop();
  });

  it('on again: sync resumes and brings in what came meanwhile', async () => {
    await svc.call('beta:set', [{ sharedLoops: true }]);
    await svc.call('sharing:sync', ['bakery']);
    const dir = join(home, 'bakery');
    expect(await head(dir)).not.toBe(before);
    expect(readFileSync(join(dir, 'site', 'index.html'), 'utf8')).toBe('<h1>Sam was here</h1>');
    const [p] = (await svc.call('projects:list', [])) as ProjectSummary[];
    expect(p?.shared?.members.map((m) => m.name)).toEqual(['Jack', 'Sam']);
    expect(p?.shared?.elsewhere?.person.name).toBe('Sam');
    await svc.call('beta:set', [{ sharedLoops: false }]);
  });
});

describe('turning it off during a shared meeting', () => {
  const savedBin = process.env.INLOOP_CLAUDE_BIN;
  afterAll(() => {
    if (savedBin === undefined) delete process.env.INLOOP_CLAUDE_BIN;
    else process.env.INLOOP_CLAUDE_BIN = savedBin;
  });

  // Codex review, PR 105: the meeting's end asked the (now off) shared loops whether to build,
  // which threw before the service let go of the meeting, so no meeting could start again.
  it('the meeting still ends cleanly, and the next one can start', async () => {
    // A Claude that never answers: the meeting stays open, getting ready, for the test.
    const bin = join(home, 'claude');
    writeFileSync(bin, '#!/bin/sh\nexec sleep 8\n');
    chmodSync(bin, 0o755);
    process.env.INLOOP_CLAUDE_BIN = bin;
    const busy = () => (svc as unknown as { busy: boolean }).busy;
    await svc.call('beta:set', [{ sharedLoops: true }]);
    await svc.call('meeting:start', ['bakery', null]);
    expect(busy()).toBe(true);
    await svc.call('beta:set', [{ sharedLoops: false }]);
    await svc.call('meeting:leave', []);
    for (let i = 0; i < 400 && busy(); i++) await new Promise((r) => setTimeout(r, 100));
    // Not busy: the next meeting can start.
    expect(busy()).toBe(false);
    // The stand-in Claude and a loaded machine (several builds at once) make this slow.
  }, 60_000);
});
