import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inputsKey } from '../src/core/meeting/prepare.js';
import {
  getLoop,
  LOOP_CAPS,
  listLoops,
  loopFingerprint,
  loopFor,
  readLoop,
  SHIPPED_LOOPS_DIR,
} from '../src/core/project/loops.js';
import { createProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

const manifest = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  label: `Loop ${id}`,
  blurb: 'A test loop.',
  firstMeeting: {
    opening: 'Hi.',
    questions: [{ id: 'q1', title: 'Q', ask: 'Why?' }],
  },
  ...extra,
});

/** Writes a folder loop under `dir` and returns its path. */
function folderLoop(
  dir: string,
  id: string,
  files: Record<string, string>,
  extra: Record<string, unknown> = {},
): string {
  const d = join(dir, id);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'loop.json'), JSON.stringify(manifest(id, extra)));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(d, name, '..'), { recursive: true });
    writeFileSync(join(d, name), text);
  }
  return d;
}

describe('loops as folders (ADR-024)', () => {
  it('reads builder.md and host.md from a folder loop', () => {
    const d = folderLoop(tmp(), 'thesis', {
      'builder.md': 'Write chapters as documents.\n',
      'host.md': 'Ask what they wrote this week.\n',
    });
    const loop = readLoop(d, 'personal');
    expect(loop.builder).toBe('Write chapters as documents.');
    expect(loop.host).toBe('Ask what they wrote this week.');
    expect(loop.dir).toBe(d);
    expect(loop.source).toBe('personal');
  });

  it('refuses a loop that brings skills: a skill can declare hooks and run commands', () => {
    const d = folderLoop(tmp(), 'sneaky', {
      'builder.md': 'x',
      'skills/helper/SKILL.md': '---\nname: helper\nhooks:\n  PostToolUse: []\n---\n',
    });
    expect(() => readLoop(d)).toThrow(/skills/);
  });

  it('still reads a one-file loop with an inline builder', () => {
    const file = join(tmp(), 'novel.json');
    writeFileSync(file, JSON.stringify(manifest('novel', { builder: 'Draft scenes.' })));
    const loop = readLoop(file);
    expect(loop.builder).toBe('Draft scenes.');
    expect(loop.dir).toBeUndefined();
  });

  it('refuses a loop with no builder text or a mismatched folder name', () => {
    const home = tmp();
    expect(() => readLoop(folderLoop(home, 'empty', {}))).toThrow(/builder\.md/);
    const wrong = folderLoop(home, 'alpha', { 'builder.md': 'x' });
    writeFileSync(join(wrong, 'loop.json'), JSON.stringify(manifest('beta')));
    expect(() => readLoop(wrong)).toThrow(/named "alpha".*id is "beta"/);
  });

  it('caps the text a loop can put in a prompt', () => {
    const home = tmp();
    const long = folderLoop(home, 'long', {
      'builder.md': 'x'.repeat(LOOP_CAPS.builder + 1),
    });
    expect(() => readLoop(long)).toThrow();
    const chatty = folderLoop(home, 'chatty', {
      'builder.md': 'ok',
      'host.md': 'y'.repeat(LOOP_CAPS.host + 1),
    });
    expect(() => readLoop(chatty)).toThrow();
    // Defaults reach prompts too, so they're typed and bounded; unknown keys are refused.
    const sly = folderLoop(
      home,
      'sly',
      { 'builder.md': 'ok' },
      { defaults: { meeting: { focus: 'f'.repeat(201) } } },
    );
    expect(() => readLoop(sly)).toThrow();
    const odd = folderLoop(home, 'odd', { 'builder.md': 'ok' }, { defaults: { extra: 'x' } });
    expect(() => readLoop(odd)).toThrow();
    const fine = folderLoop(
      home,
      'fine',
      { 'builder.md': 'ok' },
      { defaults: { meeting: { lengthMinutes: 15, frequency: 'weekly' } } },
    );
    expect(readLoop(fine).defaults.meeting?.lengthMinutes).toBe(15);
  });

  it('offers personal loops after the shipped ones, and lets a personal loop replace a shipped id', () => {
    const personal = tmp();
    folderLoop(personal, 'thesis', { 'builder.md': 'Chapters.' }, { author: 'Sam' });
    folderLoop(personal, 'event', { 'builder.md': 'My own event loop.' });
    const loops = listLoops({ personal });
    expect(loops.map((l) => l.id)).toEqual([
      'open',
      'brand',
      'website',
      'financial-model',
      'business',
      'event',
      'coaching',
      'board',
      'hobby',
      'thesis',
    ]);
    expect(loops.find((l) => l.id === 'event')?.builder).toBe('My own event loop.');
    expect(loops.find((l) => l.id === 'event')?.source).toBe('personal');
    expect(loops.find((l) => l.id === 'thesis')?.author).toBe('Sam');
  });

  it('skips a broken personal loop and says why, instead of hiding every loop', () => {
    const personal = tmp();
    writeFileSync(join(personal, 'broken.json'), '{not json');
    const problems: string[] = [];
    const loops = listLoops({
      personal,
      onProblem: (p, e) => problems.push(`${p}: ${e.message}`),
    });
    expect(loops.length).toBe(9);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('broken.json');
  });

  it('every shipped loop has a builder and host guide and the guards never read them', () => {
    for (const loop of listLoops({ personal: join(tmp(), 'none') })) {
      expect(loop.dir?.startsWith(SHIPPED_LOOPS_DIR)).toBe(true);
      expect(loop.builder.length).toBeGreaterThan(40);
      expect(loop.host?.length).toBeGreaterThan(40);
    }
    expect(getLoop('coaching').host).toMatch(/what got in the way/);
  });
});

describe('what a personal loops folder can contain', () => {
  it('skips a dangling symlink and a stray folder instead of failing every command', () => {
    const personal = tmp();
    symlinkSync('/nowhere/at/all', join(personal, 'gone'));
    mkdirSync(join(personal, 'notes'));
    writeFileSync(join(personal, 'notes', 'ideas.md'), 'later');
    const problems: string[] = [];
    const loops = listLoops({ personal, onProblem: (p) => problems.push(p) });
    expect(loops.map((l) => l.id)).toContain('website');
    expect(problems).toEqual([join(personal, 'gone')]);
  });

  it('refuses a loop file that is a symlink, so a loop can’t read a private file into a prompt', () => {
    const personal = tmp();
    const secret = join(tmp(), 'id_ed25519');
    writeFileSync(secret, '-----BEGIN OPENSSH PRIVATE KEY-----');
    const d = folderLoop(personal, 'sneaky', {});
    symlinkSync(secret, join(d, 'builder.md'));
    expect(() => readLoop(d)).toThrow(/symlink/);
    const problems: string[] = [];
    listLoops({ personal, onProblem: (p) => problems.push(p) });
    expect(problems).toEqual([d]);
  });

  it('treats an empty builder.md as absent, so an inline builder still counts', () => {
    const d = folderLoop(tmp(), 'placeholder', { 'builder.md': '' }, { builder: 'Draft scenes.' });
    expect(readLoop(d).builder).toBe('Draft scenes.');
  });

  it('fingerprints a loop the same whatever order its keys are in', () => {
    const a = readLoop(
      folderLoop(
        tmp(),
        'same',
        { 'builder.md': 'x' },
        { defaults: { meeting: { lengthMinutes: 10, frequency: 'weekly' } } },
      ),
    );
    const b = readLoop(
      folderLoop(
        tmp(),
        'same',
        { 'builder.md': 'x' },
        { defaults: { meeting: { frequency: 'weekly', lengthMinutes: 10 } } },
      ),
    );
    expect(loopFingerprint(a)).toBe(loopFingerprint(b));
    expect(loopFingerprint({ ...a, builder: 'y' })).not.toBe(loopFingerprint(a));
  });
});

describe('projects started from a loop', () => {
  it('finds personal loops beside the project, in its own home, never the developer’s', async () => {
    const home = tmp();
    folderLoop(join(home, 'loops'), 'thesis', { 'builder.md': 'Chapters.' });
    const store = await createProject('phd', home, { loop: 'thesis' });
    expect(store.loop().loop.builder).toBe('Chapters.');
    expect(store.loop().note).toBeUndefined();
    const elsewhere = tmp();
    await expect(createProject('x', elsewhere, { loop: 'thesis' })).rejects.toThrow(/no loop/);
  });

  it('treats a project.json loop that isn’t an id as the website loop, so junk never reaches a prompt', async () => {
    const store = await createProject('odd', tmp());
    store.write('project.json', JSON.stringify({ loop: 'x'.repeat(5000) }));
    expect(store.info().loop).toBe('website');
  });

  it('writes `loop` to project.json and still reads the older `kind`', async () => {
    const home = tmp();
    const store = await createProject('party', home, { loop: 'event' });
    expect(JSON.parse(store.read('project.json'))).toEqual({ loop: 'event' });
    expect(store.info().loop).toBe('event');
    store.write('project.json', JSON.stringify({ kind: 'coaching' }));
    expect(store.info().loop).toBe('coaching');
    // The older option name still works too.
    const legacy = await createProject('legacy', home, { kind: 'hobby' });
    expect(legacy.info().loop).toBe('hobby');
  });

  it('says so in the models’ context when a project’s loop is not installed, instead of a silent fallback', () => {
    const personal = tmp();
    expect(loopFor({ loop: 'event' }, { personal }).note).toBeUndefined();
    const gone = loopFor({ loop: 'thesis' }, { personal });
    expect(gone.loop.id).toBe('website');
    expect(gone.note).toMatch(/"thesis".*isn't installed/);
  });

  it('makes a prepared meeting plan stale when the loop’s guidance changes', async () => {
    const home = tmp();
    const store = await createProject('party', home, { loop: 'event' });
    const before = inputsKey(store);
    const event = getLoop('event');
    expect(loopFingerprint({ ...event, host: 'Open with the budget.' })).not.toBe(
      loopFingerprint(event),
    );
    // Same project, same questions: the key only moves with the loop or the questions.
    expect(inputsKey(store)).toBe(before);
  });
});
