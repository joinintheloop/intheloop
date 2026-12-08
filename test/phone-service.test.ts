import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PhoneStatus, TakeoverResult, UiEvent } from '../src/app/shared/ipc.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { createProject } from '../src/core/project/scaffold.js';
import { deviceName } from '../src/phone/bridge.js';
import { AppChannel } from '../src/service/app-channel.js';
import { InLoopService, type PhonePort } from '../src/service/service.js';
import { tmp } from './helpers.js';

const STATUS: PhoneStatus = { serving: true, phones: [], connect: { on: false, running: false } };

/** A phone port that records what the service hands it. */
function fakePort(): PhonePort & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  const ok =
    (name: string) =>
    async (...a: unknown[]) => {
      calls.push([name, ...a]);
      return STATUS;
    };
  return {
    calls,
    status: () => STATUS,
    pair: ok('pair'),
    cancelPair: ok('cancel'),
    unpair: ok('unpair'),
    rename: ok('rename'),
    connectView: () => STATUS.connect,
    setConnect: ok('connect'),
    approve: ok('approve'),
  };
}

describe('the phone’s service methods (Settings › Your phone)', () => {
  const saved = process.env.INLOOP_HOME;
  beforeAll(() => {
    process.env.INLOOP_HOME = tmp();
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  it('refuses them in a shell without a phone', async () => {
    const s = new InLoopService({ emit: () => undefined, allowPromote: false, noSpeech: true });
    await expect(s.call('phone:list', [])).rejects.toThrow('isn’t available');
    await expect(s.call('connect:set', [true])).rejects.toThrow('isn’t available');
  });

  it('hands each one to the phone, checked first', async () => {
    const s = new InLoopService({ emit: () => undefined, allowPromote: false, noSpeech: true });
    const port = fakePort();
    s.setPhone(port);
    expect(await s.call('phone:list', [])).toEqual(STATUS);
    expect(await s.call('connect:status', [])).toEqual(STATUS.connect);
    await s.call('phone:pair', []);
    await s.call('phone:pair', ['cancel']);
    await s.call('phone:unpair', ['3f9a2c1e']);
    await s.call('phone:unpair', ['c:Xr4TqL0pYz2b8Vw1Kc9mNd3sAe7f']);
    await s.call('phone:rename', ['3f9a2c1e', 'Kitchen']);
    await s.call('phone:rename', ['3f9a2c1e', '']);
    await s.call('connect:set', [false]);
    await s.call('connect:approve', ['pY3k8Q2w-vT9zL1xR6mN4bC7d', 'uid_1', true]);
    expect(port.calls).toEqual([
      ['pair'],
      ['cancel'],
      ['unpair', '3f9a2c1e'],
      ['unpair', 'c:Xr4TqL0pYz2b8Vw1Kc9mNd3sAe7f'],
      ['rename', '3f9a2c1e', 'Kitchen'],
      ['rename', '3f9a2c1e', ''],
      ['connect', false],
      ['approve', 'pY3k8Q2w-vT9zL1xR6mN4bC7d', 'uid_1', true],
    ]);

    await expect(s.call('phone:pair', ['now'])).rejects.toThrow('not a pairing action');
    await expect(s.call('phone:unpair', ['../phone'])).rejects.toThrow('not a phone id');
    await expect(s.call('phone:unpair', [{ id: 1 }])).rejects.toThrow('not a phone id');
    await expect(s.call('phone:rename', ['../phone', 'x'])).rejects.toThrow('not a phone id');
    await expect(s.call('phone:rename', ['3f9a2c1e', 7])).rejects.toThrow('a name');
    await expect(s.call('phone:rename', ['3f9a2c1e', null])).rejects.toThrow('a name');
    await expect(s.call('connect:set', ['on'])).rejects.toThrow('on or off');
    await expect(s.call('connect:approve', ['short', 'uid', true])).rejects.toThrow('invite');
    await expect(
      s.call('connect:approve', ['pY3k8Q2w-vT9zL1xR6mN4bC7d', 'u/../x', true]),
    ).rejects.toThrow('not a phone id');
    await expect(
      s.call('connect:approve', ['pY3k8Q2w-vT9zL1xR6mN4bC7d', 'uid_1', 'yes']),
    ).rejects.toThrow('approve or deny');
    expect(port.calls).toHaveLength(8);
  });

  it('takes over only a meeting that is on the phone', async () => {
    const s = new InLoopService({ emit: () => undefined, allowPromote: false, noSpeech: true });
    await expect(s.call('meeting:takeover', [true])).rejects.toThrow('no meeting on your phone');
  });

  it('reads the phone’s own name from its header, safely', () => {
    expect(deviceName(encodeURIComponent('Jack’s iPhone'))).toBe('Jack’s iPhone');
    expect(deviceName('%E0%A4%A')).toBeUndefined();
    expect(deviceName(encodeURIComponent('a\nb\u0007'))).toBe('ab');
    expect(deviceName(['x'])).toBeUndefined();
    expect(deviceName('x'.repeat(80))).toHaveLength(40);
  });
});

describe('taking a phone meeting over', () => {
  const saved = { home: process.env.INLOOP_HOME, bin: process.env.INLOOP_CLAUDE_BIN };
  const home = tmp();
  const events: UiEvent[] = [];
  let service: InLoopService;

  beforeAll(async () => {
    process.env.INLOOP_HOME = home;
    // A Claude that never answers: the meeting stays open, getting ready, for the test.
    const bin = join(home, 'claude');
    writeFileSync(bin, '#!/bin/sh\nexec sleep 8\n');
    chmodSync(bin, 0o755);
    process.env.INLOOP_CLAUDE_BIN = bin;
    await createProject('crumb', home);
    service = new InLoopService({
      emit: (e) => events.push(e),
      allowPromote: false,
      noSpeech: true,
      tts: () => undefined,
    });
  });
  afterAll(async () => {
    service.shutdown();
    await new Promise((r) => setTimeout(r, 200));
    for (const [k, v] of [
      ['INLOOP_HOME', saved.home],
      ['INLOOP_CLAUDE_BIN', saved.bin],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    // Shutdown waits on the service and the temp folder; under a loaded machine (several builds at
    // once) the default 10 s hook limit flaked twice, so give it room.
  }, 30_000);

  it('moves the meeting to the Mac: voice back on, the room replayed, the phone a follower', async () => {
    await service.call('meeting:start', ['crumb', null, { channel: 'phone' }]);
    expect(service.liveMeeting()).toMatchObject({ project: 'crumb', channel: 'phone' });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'phone-meeting', project: 'crumb' }),
    );
    expect(events).toContainEqual({ type: 'speaking', on: false });
    // B23: the recognizer is handed the loop's own words, the loop's name first.
    const hears = events.find((e) => e.type === 'hears') as { words: string[] } | undefined;
    expect(hears?.words[0]).toBe('crumb');

    const r = (await service.call('meeting:takeover', [true])) as TakeoverResult;
    // The Mac that takes over listens for the same words.
    expect(r.events.some((e) => e.type === 'hears')).toBe(true);
    expect(r.project.name).toBe('crumb');
    // The meeting so far, in order: it started on the phone, and the voice is back now.
    const notes = r.events
      .filter((e) => e.type === 'note')
      .map((e) => (e as { text: string }).text);
    expect(notes[0]).toMatch(/on your phone/);
    expect(notes.at(-1)).toMatch(/took this meeting over on the Mac/);
    expect(r.events.findLast((e) => e.type === 'speaking')).toEqual({ type: 'speaking', on: true });
    // Nothing the room doesn't show (the mic meter, usage, the phone's own status).
    expect(r.events.some((e) => e.type === 'usage' || e.type === 'projects-changed')).toBe(false);
    expect(service.liveMeeting()).toMatchObject({ project: 'crumb', channel: 'mac' });
    expect(events.at(-2)).toEqual({ type: 'phone-meeting' });
    await expect(service.call('meeting:takeover', [true])).rejects.toThrow(
      'no meeting on your phone',
    );
    await service.call('meeting:leave', []);
  }, 20_000);
});

describe('Next from the phone', () => {
  it('puts the plan’s next section up, as the window’s Next does', () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel(
      (e) => events.push(e),
      { url: (p?: string) => `http://x/${p ?? ''}` } as unknown as LivePreview,
      undefined,
    );
    ch.setPlan([
      { id: 'a', title: 'The name', stage: { kind: 'site', caption: 'The name' } },
      { id: 'b', title: 'The button', stage: { kind: 'site', caption: 'The button' } },
    ]);
    ch.next();
    expect(events).toContainEqual({ type: 'note', text: 'You went to The name' });
    ch.next();
    expect(events).toContainEqual({ type: 'note', text: 'You went to The button' });
    // Past the last section, it says "Next, please." for the person, as before.
    ch.next();
    expect(events).toContainEqual({ type: 'you', text: 'Next, please.' });
  });
});
