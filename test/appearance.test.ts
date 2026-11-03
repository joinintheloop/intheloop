import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_APPEARANCE, LOOK_COLORS, toAppearance } from '../src/core/appearance.js';
import { loadConfig } from '../src/core/config.js';
import { InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

describe('your look (#23)', () => {
  it('keeps known looks and colours, and falls back one field at a time', () => {
    expect(toAppearance({ style: 'bloom', color: 'iris' })).toEqual({
      style: 'bloom',
      color: 'iris',
    });
    expect(toAppearance(undefined)).toEqual(DEFAULT_APPEARANCE);
    expect(toAppearance('bloom')).toEqual(DEFAULT_APPEARANCE);
    // A look a later version dropped keeps its colour.
    expect(toAppearance({ style: 'hologram', color: 'rose' })).toEqual({
      style: 'initial',
      color: 'rose',
    });
    // A patch over the saved look changes only what it names.
    expect(toAppearance({ color: 'clay' }, { style: 'outline', color: 'sky' })).toEqual({
      style: 'outline',
      color: 'clay',
    });
  });

  it('has no amber, which is Claude’s dot', () => {
    for (const c of LOOK_COLORS) expect(c.hex).not.toMatch(/^#e0a4/i);
  });
});

describe('the look is saved per person, for every meeting', () => {
  const saved = process.env.INLOOP_HOME;
  afterEach(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  const service = () => new InLoopService({ emit: () => {}, allowPromote: false });

  it('starts as the initial on sky', async () => {
    process.env.INLOOP_HOME = tmp();
    expect(loadConfig().me.appearance).toEqual(DEFAULT_APPEARANCE);
    const me = (await service().call('me:get', [])) as { appearance: unknown };
    expect(me.appearance).toEqual(DEFAULT_APPEARANCE);
  });

  it('remembers a pick across restarts and keeps the rest of the config', async () => {
    const home = tmp();
    process.env.INLOOP_HOME = home;
    writeFileSync(join(home, 'config.json'), JSON.stringify({ voice: { speak: false } }));
    await service().call('me:set', [{ appearance: { style: 'outline' } }]);
    const after = (await service().call('me:set', [{ appearance: { color: 'sky' } }])) as {
      appearance: unknown;
    };
    expect(after.appearance).toEqual({ style: 'outline', color: 'sky' });
    // A fresh service (an app restart) reads it back from ~/InTheLoop/config.json.
    const me = (await service().call('me:get', [])) as { appearance: unknown };
    expect(me.appearance).toEqual({ style: 'outline', color: 'sky' });
    const raw = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    expect(raw.voice).toEqual({ speak: false });
    expect(raw.me).toEqual({ appearance: { style: 'outline', color: 'sky' } });
  });

  it('ignores what isn’t a look, and a broken saved value never breaks the config', async () => {
    const home = tmp();
    process.env.INLOOP_HOME = home;
    await service().call('me:set', [{ appearance: { style: 'bloom', color: 'iris' } }]);
    const r = (await service().call('me:set', [
      { appearance: { style: '<script>', color: 42 }, name: 'Mallory' },
    ])) as { appearance: unknown };
    expect(r.appearance).toEqual({ style: 'bloom', color: 'iris' });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ me: { appearance: 'purple' } }));
    expect(loadConfig().me.appearance).toEqual(DEFAULT_APPEARANCE);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ me: 'nope' }));
    await service().call('me:set', [{ appearance: { color: 'slate' } }]);
    expect(loadConfig().me.appearance).toEqual({ style: 'initial', color: 'slate' });
  });
});
