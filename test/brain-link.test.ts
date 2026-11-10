import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { brainStateLine } from '../src/app/shared/brain-app.js';
import {
  BRAIN_READ_TOOLS,
  brainMcpServer,
  brainVault,
  readBrainLink,
} from '../src/core/brain-link.js';
import { ConfigSchema } from '../src/core/config.js';
import { decide } from '../src/core/guards/hooks.js';
import { fileInbox, readFiled } from '../src/core/moodboard/filing.js';
import { inboxDir, readInbox } from '../src/core/moodboard/inbox.js';
import { pinOf } from '../src/core/moodboard/keeper.js';
import type { MoodModel } from '../src/core/moodboard/model.js';
import { moveItem, readItems } from '../src/core/moodboard/store.js';
import { createProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
const NOW = Date.parse('2026-11-09T22:00:00Z');
const ENV = ['BRAIN_CONFIG', 'BRAIN_VAULT', 'BRAIN_STATE'] as const;

/** A Claude that must not be asked: Brain's saves always carry a target. */
const noModel = (async () => {
  throw new Error('no model call expected');
}) as unknown as MoodModel;

/** What Brain's engine writes (brain/engine/intheloop.py `send`), byte for byte in shape. */
function brainEntry(home: string, id: string, extra: Record<string, unknown> = {}) {
  mkdirSync(inboxDir(home), { recursive: true });
  const e = {
    v: 1,
    id,
    savedAt: '2026-11-09T21:59:00.12Z',
    from: 'brain',
    target: { project: 'crumb' },
    kind: 'text',
    source: 'Brain',
    brainNote: 'apple-notes-x1A',
    title: 'Warm wood counters',
    text: 'Oak, not pine. Rounded edges.',
    ...extra,
  };
  writeFileSync(join(inboxDir(home), `${id}.json`), `${JSON.stringify(e, null, 2)}\n`);
  return e;
}

describe('moodboards from Brain (ADR-108)', () => {
  it('files a Brain save where it asked, with no model call, and marks the pin', async () => {
    const home = tmp();
    await createProject('crumb', home, { title: 'Crumb and Co' });
    brainEntry(home, 'mb_01m724h9ab6z10tyd24aczqqpt');
    expect(readInbox(home)).toHaveLength(1);
    const r = await fileInbox({ home, model: noModel });
    expect(r.filed).toHaveLength(1);
    const [pin] = readItems('crumb', home);
    expect(pin).toMatchObject({
      id: 'mb_01m724h9ab6z10tyd24aczqqpt',
      kind: 'note',
      title: 'Warm wood counters',
      source: 'Brain',
      addedBy: 'you',
      fromBrain: { note: 'apple-notes-x1A' },
      filed: { by: 'target', reason: 'You added it here from Brain.' },
    });
    expect(pinOf(pin!).fromBrain).toEqual({ note: 'apple-notes-x1A' });
    expect(readFiled(home)[0]).toMatchObject({ from: 'brain', board: 'crumb' });
  });

  it('a link with its screenshot, and the account board', async () => {
    const home = tmp();
    const id = 'mb_01m724h9ab6z10tyd24aczqqpv';
    mkdirSync(inboxDir(home), { recursive: true });
    writeFileSync(join(inboxDir(home), `${id}.jpg`), JPEG);
    brainEntry(home, id, {
      target: { account: true },
      kind: 'link',
      url: 'https://example.com/bakery',
      asset: `${id}.jpg`,
    });
    await fileInbox({ home, model: noModel });
    const [pin] = readItems(null, home);
    expect(pin).toMatchObject({ kind: 'link', url: 'https://example.com/bakery', fromBrain: {} });
    expect(pin!.asset).toBe(`assets/${id}.jpg`);
  });

  it('keeps the mark when the pin moves', async () => {
    const home = tmp();
    await createProject('crumb', home, { title: 'Crumb and Co' });
    brainEntry(home, 'mb_01m724h9ab6z10tyd24aczqqpw');
    await fileInbox({ home, model: noModel });
    moveItem('crumb', 'mb_01m724h9ab6z10tyd24aczqqpw', null, { by: 'you', at: 'now' }, home);
    expect(readItems(null, home)[0]!.fromBrain).toEqual({ note: 'apple-notes-x1A' });
  });

  it('refuses a bad backlink rather than filing it', () => {
    const home = tmp();
    brainEntry(home, 'mb_01m724h9ab6z10tyd24aczqqpx', { brainNote: '../../etc/passwd' });
    expect(readInbox(home)).toEqual([]);
  });
});

describe('finding Brain (ADR-108)', () => {
  const saved: Partial<Record<(typeof ENV)[number], string>> = {};
  let root: string;
  beforeEach(() => {
    for (const k of ENV) saved[k] = process.env[k];
    root = tmp();
    process.env.BRAIN_CONFIG = join(root, 'config.json');
    process.env.BRAIN_STATE = join(root, 'state');
    delete process.env.BRAIN_VAULT;
    mkdirSync(join(root, 'state'), { recursive: true });
  });
  afterEach(() => {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const vault = () => {
    const v = join(root, 'vault');
    mkdirSync(join(v, '_brain'), { recursive: true });
    writeFileSync(process.env.BRAIN_CONFIG!, JSON.stringify({ vault: v }));
    return v;
  };
  const beat = (v: string, at: string) =>
    writeFileSync(join(v, '_brain', 'helper.json'), JSON.stringify({ at, host: 'mac' }));

  it('says not found when there is no Brain', () => {
    process.env.BRAIN_VAULT = join(root, 'nowhere');
    const b = readBrainLink(NOW);
    expect(b.state).toBe('not-found');
    expect(brainStateLine({ ...b, search: false })).toBe('Not on this Mac');
  });

  it('reads the vault from Brain’s settings, and what Brain published', () => {
    const v = vault();
    expect(brainVault()).toBe(v);
    beat(v, '2026-11-09T21:59:30Z');
    expect(readBrainLink(NOW).state).toBe('not-linked');
    const home = tmp();
    const publish = (o: Record<string, unknown>) =>
      writeFileSync(join(v, '_brain', 'intheloop.json'), JSON.stringify(o));
    publish({ found: true, home, pins_mirrored: 42, sent: 3, mirror: true, last_mirror: 'x' });
    const b = readBrainLink(NOW, home);
    expect(b).toMatchObject({ state: 'connected', pinsMirrored: 42, sent: 3, mirror: true });
    expect(brainStateLine({ ...b, search: false })).toBe('Connected · 42 pins in Brain');
    // Brain found no In the Loop, or one in another folder: not connected to this one.
    publish({ found: false, home });
    expect(readBrainLink(NOW, home).state).toBe('elsewhere');
    publish({ found: true, home: tmp() });
    const other = readBrainLink(NOW, home);
    expect(other.state).toBe('elsewhere');
    expect(brainStateLine({ ...other, search: false })).toBe(
      'Found · Brain can’t see these moodboards yet',
    );
    publish({ found: true, home });
    beat(v, '2026-11-09T20:00:00Z');
    expect(readBrainLink(NOW, home).state).toBe('helper-off');
  });

  it('starts Brain’s MCP server only from a well-formed local file', () => {
    const here = join(root, 'state', 'helper-here.json');
    const server = join(root, 'engine', 'brain_mcp.py');
    const python = join(root, 'venv', 'bin', 'python3');
    mkdirSync(join(root, 'engine'), { recursive: true });
    mkdirSync(join(root, 'venv', 'bin'), { recursive: true });
    writeFileSync(server, '');
    writeFileSync(python, '');
    writeFileSync(here, JSON.stringify({ at: 'x', mcp: { python, server } }));
    expect(brainMcpServer()).toEqual({ type: 'stdio', command: python, args: ['-B', server] });
    for (const mcp of [
      { python: '/bin/sh', server },
      { python, server: join(root, 'engine', 'evil.py') },
      { python: 'python3', server },
      { python, server: join(root, 'missing', 'brain_mcp.py') },
    ]) {
      writeFileSync(here, JSON.stringify({ at: 'x', mcp }));
      expect(brainMcpServer()).toBeUndefined();
    }
  });

  it('the builder may only read Brain, and only when it’s switched on', () => {
    expect(ConfigSchema.parse({}).brainApp.search).toBe(false);
    const cfg = { role: 'builder', projectRoot: '/p', allowedTools: ['Read', ...BRAIN_READ_TOOLS] };
    expect(decide(cfg, 'mcp__brain__search', { query: 'oak' }).ok).toBe(true);
    expect(decide(cfg, 'mcp__brain__add_to_inbox', { title: 'x' }).ok).toBe(false);
    expect(decide(cfg, 'mcp__brain__file_sort', {}).ok).toBe(false);
  });
});
