import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Ask, UiEvent } from '../src/app/shared/ipc.js';
import { ScriptedPerson } from '../src/core/evals/scripted.js';
import { decide, denyRules } from '../src/core/guards/hooks.js';
import { type HostContext, hostTools, type MeetingState } from '../src/core/meeting/host-tools.js';
import { withTranscript } from '../src/core/meeting/session.js';
import type { LivePreview } from '../src/core/preview/live.js';
import {
  checkSharedFolder,
  folderGlance,
  liveFolders,
  parseSharedFolders,
  sharedFolders,
  sharedFoldersContext,
  sharedFolderViews,
  sharedReadRoots,
  shareFolder,
  unshareFolder,
} from '../src/core/project/folders.js';
import { createProject } from '../src/core/project/scaffold.js';
import { PHONE_METHODS } from '../src/phone/protocol.js';
import { AppChannel } from '../src/service/app-channel.js';
import { InLoopService } from '../src/service/service.js';
import { testTrace, tmp } from './helpers.js';

function mac() {
  const base = realpathSync(tmp());
  const home = join(base, 'Users', 'sam');
  const inloop = join(home, 'InTheLoop');
  for (const d of [
    'Documents/Bakery plan/drafts',
    'Documents/Bakery plan/.git',
    'Library/Keychains',
    'Documents/site[old]',
    'Documents/Plans (2024)',
    '.ssh',
    'InTheLoop/crumb/site',
  ])
    mkdirSync(join(home, d), { recursive: true });
  writeFileSync(join(home, 'Documents/Bakery plan/menu.md'), '# Menu');
  writeFileSync(join(home, 'Documents/Bakery plan/.env'), 'KEY=1');
  writeFileSync(join(home, 'Documents/Bakery plan/drafts/server.pem'), 'x');
  writeFileSync(join(home, 'Documents/Bakery plan/deck.key'), 'keynote');
  writeFileSync(join(home, 'Documents/notes.txt'), 'a file');
  symlinkSync(join(home, '.ssh'), join(home, 'Documents/keys'));
  return { base, home, inloop, shared: join(home, 'Documents/Bakery plan') };
}

describe('which folders can be shared with a loop (ADR-110)', () => {
  const { base, home, inloop, shared } = mac();
  const check = (p: string) => checkSharedFolder(p, { home, inloopHome: inloop });

  it('allows a folder inside the home folder', () => {
    expect(check(shared).ok).toBe(true);
    expect(check(join(home, 'Documents')).ok).toBe(true);
  });

  it.each([
    ['the home folder itself', () => home],
    ['a folder above it', () => join(base, 'Users')],
    ['the root', () => '/'],
    ['a hidden folder', () => join(home, '.ssh')],
    ['a link to a hidden folder', () => join(home, 'Documents/keys')],
    ['the Library', () => join(home, 'Library/Keychains')],
    ['In the Loop’s own folder', () => join(inloop, 'crumb')],
    ['a file', () => join(home, 'Documents/notes.txt')],
    ['a folder that isn’t there', () => join(home, 'Documents/gone')],
    ['a system folder', () => '/usr'],
    ['a relative path', () => 'Documents'],
    // macOS ignores case: "~/library" is the Library, and "~/intheloop" is In the Loop's folder.
    ['the Library spelled in lower case', () => join(home, 'library/Keychains')],
    ['In the Loop’s folder spelled in lower case', () => join(home, 'intheloop/crumb')],
    // The deny rules read [ ] ( ) * ? as patterns, so these names can't be protected yet.
    ['a name with square brackets', () => join(home, 'Documents/site[old]')],
    ['a name with round brackets', () => join(home, 'Documents/Plans (2024)')],
  ])('refuses %s, with a reason in plain words', (_name, path) => {
    const v = check(path());
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/[.’a-z]$/);
  });

  it('keeps only well-formed entries from project.json, one per path', () => {
    const got = parseSharedFolders([
      { path: shared, at: '2026-11-10T00:00:00.000Z', via: 'meeting' },
      { path: shared, at: 'x', via: 'picker' },
      { path: 'relative' },
      null,
      { path: join(home, 'Documents/gone'), via: 'nonsense' },
    ]);
    expect(got.map((f) => f.via)).toEqual(['meeting', 'picker']);
    expect(liveFolders(got, { home })).toEqual([shared]);
    expect(parseSharedFolders(undefined)).toEqual([]);
  });

  it('tells Claude what is in a folder by name, and that it is read only', () => {
    expect(folderGlance(shared)).toBe('drafts/, deck.key, menu.md');
    const text = sharedFoldersContext([shared]);
    expect(text).toContain(shared);
    expect(text).toContain('read only');
    expect(sharedFoldersContext([])).toBe('');
  });
});

describe('reading a shared folder: its work, never its keys', () => {
  const { home, shared } = mac();
  const root = join(home, 'InTheLoop/crumb');
  const cfg = {
    role: 'builder',
    projectRoot: root,
    allowedTools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'],
    readRoots: [shared],
  };

  it('reads files in it, and searches it', () => {
    expect(decide(cfg, 'Read', { file_path: join(shared, 'menu.md') }).ok).toBe(true);
    expect(decide(cfg, 'Read', { file_path: join(shared, 'deck.key') }).ok).toBe(true);
    expect(decide(cfg, 'Glob', { pattern: '**/*.md', path: shared }).ok).toBe(true);
    expect(decide(cfg, 'Grep', { pattern: 'menu', path: join(shared, 'drafts') }).ok).toBe(true);
  });

  it('never writes there, and never reads keys, passwords or git internals', () => {
    expect(decide(cfg, 'Write', { file_path: join(shared, 'new.md') }).ok).toBe(false);
    expect(decide(cfg, 'Edit', { file_path: join(shared, 'menu.md') }).ok).toBe(false);
    expect(decide(cfg, 'Read', { file_path: join(shared, '.env') }).ok).toBe(false);
    expect(decide(cfg, 'Read', { file_path: join(shared, '.git/config') }).ok).toBe(false);
    expect(decide(cfg, 'Read', { file_path: join(shared, 'drafts/server.pem') }).ok).toBe(false);
    expect(decide(cfg, 'Grep', { pattern: 'x', path: join(shared, '.git') }).ok).toBe(false);
    // The same files under another spelling, which a Mac's disk treats as the same.
    expect(decide(cfg, 'Read', { file_path: join(shared, '.ENV') }).ok).toBe(false);
    expect(decide(cfg, 'Read', { file_path: join(shared, '.Git/config') }).ok).toBe(false);
    expect(decide(cfg, 'Read', { file_path: join(root, '.ENV') }).ok).toBe(false);
    // Credential files a web page could ask the meeting worker to read and send on (#272).
    for (const f of [
      '.git-credentials',
      '.pypirc',
      'tools/.dockercfg',
      '.config/gcloud/credentials.db',
      '.azure/accessTokens.json',
      'keys/application_default_credentials.json',
      'deploy/service-account-prod.json',
      'client_secret_123.json',
    ])
      expect(decide(cfg, 'Read', { file_path: join(shared, f) }).ok, f).toBe(false);
    expect(decide(cfg, 'Read', { file_path: join(shared, 'menu.json') }).ok).toBe(true);
  });

  it('a folder that wasn’t shared stays closed, to Read and to a search', () => {
    const other = join(home, 'Documents');
    expect(decide(cfg, 'Read', { file_path: join(other, 'notes.txt') }).ok).toBe(false);
    expect(decide(cfg, 'Glob', { pattern: '*', path: other }).ok).toBe(false);
    expect(decide({ ...cfg, readRoots: [] }, 'Glob', { pattern: '*', path: shared }).ok).toBe(
      false,
    );
  });

  it('adds deny rules for the folder, so a search can’t reach its secrets either', () => {
    const rules = denyRules(root, [shared]);
    expect(rules).toContain(`Edit(/${shared}/**)`);
    expect(rules).toContain(`Read(/${shared}/**/.env*)`);
    expect(rules).toContain(`Read(/${shared}/**/.git/**)`);
    expect(rules).toContain(`Read(/${shared}/**/.git-credentials)`);
    expect(rules).toContain(`Read(/${shared}/**/.config/gcloud/**)`);
    expect(denyRules(root)).not.toContain(`Edit(/${shared}/**)`);
  });
});

describe('sharing with a loop, kept on this Mac', () => {
  const { home, inloop, shared } = mac();
  const loop = join(inloop, 'crumb');
  const o = { home, inloopHome: inloop, at: '2026-11-10T00:00:00.000Z' };

  it('shares, lists and stops sharing; a folder inside a shared one adds nothing', () => {
    expect(sharedFolders(loop)).toEqual([]);
    expect(shareFolder(loop, join(shared, 'drafts'), 'meeting', o).ok).toBe(true);
    expect(shareFolder(loop, shared, 'picker', o).ok).toBe(true);
    // The wider folder replaced the one inside it.
    expect(sharedFolders(loop).map((f) => [f.path, f.via])).toEqual([[shared, 'picker']]);
    expect(shareFolder(loop, join(shared, 'drafts'), 'picker', o).ok).toBe(true);
    expect(sharedFolders(loop)).toHaveLength(1);
    expect(sharedReadRoots(loop, { home })).toEqual([shared]);
    const [view] = sharedFolderViews(loop, home);
    expect(view).toMatchObject({
      name: 'Bakery plan',
      where: '~/Documents/Bakery plan',
      missing: false,
    });
    // A hand-written entry that could never have been shared is not read.
    writeFileSync(
      join(loop, '.inloop/folders.json'),
      JSON.stringify([
        ...sharedFolders(loop),
        { path: join(home, '.ssh'), at: 'x', via: 'picker' },
      ]),
    );
    expect(sharedReadRoots(loop, { home })).toEqual([shared]);
    expect(unshareFolder(loop, join(home, '.ssh'))).toBe(true);
    expect(unshareFolder(loop, shared)).toBe(true);
    expect(unshareFolder(loop, shared)).toBe(false);
    expect(sharedReadRoots(loop)).toEqual([]);
  });

  it('refuses what can’t be shared and writes nothing', () => {
    const v = shareFolder(loop, home, 'picker', o);
    expect(v.ok).toBe(false);
    expect(sharedFolders(loop)).toEqual([]);
  });

  it('lives in .inloop, which stays on this Mac and no agent reads', () => {
    shareFolder(loop, shared, 'picker', o);
    expect(existsSync(join(loop, '.inloop/folders.json'))).toBe(true);
    expect(existsSync(join(loop, 'project.json'))).toBe(false);
    unshareFolder(loop, shared);
  });
});

describe('Claude asks for a folder in a meeting', () => {
  const preview = { url: () => '', stop: async () => {} } as unknown as LivePreview;

  it('the card is answered by its button; "sure" leaves it up, other words take it down', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    const asked = ch.askFolder('The folder with your menu drafts, so Claude can start from them.');
    const ask = (events.findLast((e) => e.type === 'ask') as { ask: Ask }).ask;
    expect(ask).toMatchObject({ kind: 'folder', what: expect.stringContaining('menu drafts') });
    // Looking for the folder: the card stays.
    ch.userTurn('sure, one sec');
    expect(events.some((e) => e.type === 'answered')).toBe(false);
    ch.answer({ id: ask.id, kind: 'folder', given: true });
    expect(await asked).toMatchObject({ ok: true, via: 'click' });
    expect(events).toContainEqual({ type: 'answered', id: ask.id, text: 'Folder shared' });

    const second = ch.askFolder('Your old site folder, to bring its pages in.');
    const ask2 = (events.findLast((e) => e.type === 'ask') as { ask: Ask }).ask;
    ch.userTurn('not now, let’s talk about the prices first');
    expect(await second).toMatchObject({ ok: false, said: expect.stringContaining('prices') });
    expect(events).toContainEqual({ type: 'answered', id: ask2.id, text: '' });

    // Short words that aren't "wait" answer the card too: it never hangs the meeting.
    for (const words of ['cancel', 'move on', 'What about pricing?']) {
      const again = ch.askFolder('Your old site folder, to bring its pages in.');
      ch.userTurn(words);
      expect(await again).toMatchObject({ ok: false, said: words });
    }

    const third = ch.askFolder('Your old site folder, to bring its pages in.');
    const ask3 = (events.findLast((e) => e.type === 'ask') as { ask: Ask }).ask;
    ch.answer({ id: ask3.id, kind: 'folder', given: false });
    expect(await third).toMatchObject({ ok: false });
  });

  it('reaches the host through the meeting’s recording channel', () => {
    const ch = new AppChannel(() => {}, preview, undefined);
    expect(withTranscript(ch, () => {}).askFolder).toBeTypeOf('function');
    expect(withTranscript(new ScriptedPerson([], [], []), () => {}).askFolder).toBeUndefined();
  });

  it('on the phone there is no picker: the host is told to point at the loop’s page', async () => {
    const ch = new AppChannel(() => {}, preview, undefined);
    ch.setVoicedOnPhone(true);
    const r = await ch.askFolder('Your menu drafts folder.');
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('phone') });
  });

  it('the host’s tool reports the folder shared, by name, and exists only with a picker', async () => {
    const { home, inloop, shared } = mac();
    const trace = testTrace('host', inloop);
    const store = (await createProject('crumb2', inloop)).withTrace(trace);
    const base = {
      store,
      trace,
      meetingId: 'mtg_x',
      state: {} as MeetingState,
    };
    const without = hostTools({ ...base, channel: new ScriptedPerson([], [], []) } as HostContext);
    expect(without.map((t) => t.name)).not.toContain('ask_for_folder');

    let share = true;
    const channel = Object.assign(new ScriptedPerson([], [], []), {
      askFolder: async () => {
        if (!share) return { ok: false as const, error: 'they chose not to share a folder now' };
        shareFolder(store.dir, shared, 'meeting', { home, inloopHome: inloop });
        return { ok: true as const, via: 'click' as const };
      },
    });
    const tool = hostTools({ ...base, channel } as HostContext).find(
      (t) => t.name === 'ask_for_folder',
    )!;
    const call = async () => {
      const r = (await tool.handler(
        { what: 'The folder with your menu drafts.', reason: 'test' } as never,
        {} as never,
      )) as { content: { text: string }[]; isError?: boolean };
      return { text: r.content[0]!.text, error: Boolean(r.isError) };
    };
    const yes = await call();
    expect(yes.error).toBe(false);
    expect(yes.text).toContain('"Bakery plan"');
    expect(yes.text).toContain('menu.md');
    expect(yes.text).toContain('look_into');
    share = false;
    const no = await call();
    expect(no.error).toBe(true);
    expect(no.text).toContain('Carry on without it');
  });
});

describe('the window’s folder calls', () => {
  const saved = process.env.INLOOP_HOME;
  afterEach(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  it('lists, refuses a folder that can’t be shared in plain words, and never from the phone', async () => {
    const home = tmp();
    process.env.INLOOP_HOME = home;
    await createProject('alpha');
    const service = new InLoopService({ emit: () => {}, allowPromote: false });
    expect(await service.call('folders:list', ['alpha'])).toEqual([]);
    // A temp folder is outside the home folder: refused, nothing written.
    const r = (await service.call('folders:add', ['alpha', tmp(), 'picker'])) as {
      folders: unknown[];
      refused?: string;
    };
    expect(r.refused).toMatch(/home folder/);
    expect(r.folders).toEqual([]);
    expect(await service.call('folders:remove', ['alpha', '/nowhere'])).toEqual([]);
    expect(PHONE_METHODS.filter((m) => m.startsWith('folders:'))).toEqual([]);
  });
});
