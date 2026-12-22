import { describe, expect, it } from 'vitest';
import { sampleRoom } from '../src/app/renderer/src/sample-bridge.js';
import type { InLoopApi, SampleAction, UiEvent } from '../src/app/shared/ipc.js';

/** The app's bridge as the sample's room gets it: what was asked of it, and its events. */
function room() {
  const acts: SampleAction[] = [];
  const saved: unknown[] = [];
  const ended: boolean[] = [];
  const heard: UiEvent[] = [];
  let send: (e: UiEvent) => void = () => {};
  const app = {
    getVoice: async () => ({ presenter: 'orb' }),
    // The real saver, which the sample must never reach.
    setVoice: async (v: unknown) => saved.push(v),
    onEvent: (fn: (e: UiEvent) => void) => {
      send = fn;
      return () => {
        send = () => {};
      };
    },
    sample: {
      start: async () => undefined,
      leave: async () => undefined,
      act: async (a: SampleAction) => void acts.push(a),
      work: async () => [],
    },
  } as unknown as Parameters<typeof sampleRoom>[0] & Pick<InLoopApi, 'setVoice'>;
  const api = sampleRoom(app, (f) => ended.push(f));
  const off = api.onEvent((e) => heard.push(e));
  return { api, acts, saved, ended, heard, off, send: (e: UiEvent) => send(e) };
}
const pin = (selector: string) => JSON.stringify({ pinned: true, selector });

describe('the sample’s room', () => {
  it('hears the sample and nothing else', () => {
    const r = room();
    r.send({ type: 'host', text: 'from a real meeting' });
    r.send({ type: 'sample', event: { type: 'host', text: 'from the sample' } });
    expect(r.heard).toEqual([{ type: 'host', text: 'from the sample' }]);
    r.send({ type: 'sample', ended: { finished: true } });
    expect(r.ended).toEqual([true]);
    r.off();
    r.send({ type: 'sample', event: { type: 'host', text: 'late' } });
    expect(r.heard).toHaveLength(1);
  });

  it('changes how Claude presents without saving it', async () => {
    const r = room();
    await r.api.setVoice({ presenter: 'classic' });
    expect(r.acts).toEqual([{ do: 'presenter', style: 'classic' }]);
    expect(r.saved).toEqual([]);
  });

  it('sends a click on the work once, and not where they only looked', () => {
    const r = room();
    const set = r.api.nativeVoice!.setTarget!;
    set(JSON.stringify({ selector: '.p-float' }));
    expect(r.acts).toEqual([]);
    set(pin('.p-float'));
    set(pin('.p-float'));
    expect(r.acts).toEqual([{ do: 'point', at: pin('.p-float') }]);
    set(null);
    expect(r.acts.at(-1)).toEqual({ do: 'point', at: null });
  });

  it('has no microphone to start, and no calendar', async () => {
    const r = room();
    expect(r.api.nativeVoice!.start).toBeUndefined();
    await expect(r.api.addToCalendar('x', 'y', 'ics')).rejects.toThrow('part of the sample');
  });
});
