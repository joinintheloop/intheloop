import { describe, expect, it } from 'vitest';
import {
  cameraProblem,
  deviceMenu,
  fallbackNotice,
  isMissingDevice,
  joinsTalking,
  readiness,
} from '../src/app/renderer/src/audio-state.js';
import type { AudioDevices, AudioStatus, SpeechCheck } from '../src/app/shared/ipc.js';

const on: AudioStatus = { mic: 'on', echoCancellation: true };
const ok: SpeechCheck = { state: 'ok', fallback: false, permission: 'granted' };

describe('readiness (Codex 12)', () => {
  it('is ready when the mic is on and speech is recognized', () => {
    const r = readiness({ talk: true, status: on, speech: ok });
    expect(r).toEqual({ kind: 'ready', slow: false });
    expect(joinsTalking(r)).toBe(true);
  });

  it('respects joining without the mic', () => {
    const r = readiness({ talk: false, status: on, speech: ok });
    expect(r.kind).toBe('off');
    expect(joinsTalking(r)).toBe(false);
  });

  it('waits while the mic reports, and while the preview is still starting', () => {
    expect(readiness({ talk: true, status: null, speech: ok }).kind).toBe('checking');
    expect(
      readiness({ talk: true, status: { mic: 'off', echoCancellation: false }, speech: ok }).kind,
    ).toBe('checking');
  });

  it('names a refused, failed or unasked microphone', () => {
    const at = (mic: AudioStatus['mic']) =>
      readiness({ talk: true, status: { mic, echoCancellation: false }, speech: ok }).kind;
    expect(at('denied')).toBe('denied');
    expect(at('error')).toBe('error');
    expect(at('prompt')).toBe('prompt');
    // Asking happens on the way in, so a join still means to talk.
    expect(joinsTalking({ kind: 'prompt' })).toBe(true);
    expect(joinsTalking({ kind: 'denied' })).toBe(false);
    expect(joinsTalking({ kind: 'error' })).toBe(false);
  });

  it('defaults to typing when the mic works but nothing can turn speech into text', () => {
    const dictation = readiness({
      talk: true,
      status: on,
      speech: { state: 'dictation-off', fallback: false },
    });
    expect(dictation).toEqual({ kind: 'no-speech', reason: 'dictation-off' });
    expect(joinsTalking(dictation)).toBe(false);

    const refused = readiness({
      talk: true,
      status: on,
      speech: { state: 'unavailable', fallback: false, permission: 'denied' },
    });
    expect(refused).toEqual({ kind: 'no-speech', reason: 'permission' });

    const noModel = readiness({
      talk: true,
      status: on,
      speech: { state: 'unavailable', fallback: false, permission: 'granted' },
    });
    expect(noModel).toEqual({ kind: 'no-speech', reason: 'unavailable' });
  });

  it('still talks when the fallback recognizer hears you, and says when it is slower', () => {
    expect(
      readiness({ talk: true, status: on, speech: { state: 'dictation-off', fallback: true } }),
    ).toEqual({ kind: 'ready', slow: true });
    expect(
      readiness({ talk: true, status: on, speech: { state: 'unavailable', fallback: true } }),
    ).toEqual({ kind: 'ready', slow: false });
  });

  it("doesn't block on speech permission that macOS hasn't asked for yet", () => {
    const r = readiness({
      talk: true,
      status: on,
      speech: { state: 'unavailable', fallback: false, permission: 'prompt' },
    });
    expect(joinsTalking(r)).toBe(true);
  });

  it('blocks a voice join on a Mac with no on-device model, even before permission is asked', () => {
    const r = readiness({
      talk: true,
      status: on,
      speech: { state: 'unavailable', fallback: false, permission: 'prompt', onDevice: false },
    });
    expect(r).toEqual({ kind: 'no-speech', reason: 'unavailable' });
    expect(joinsTalking(r)).toBe(false);
  });

  it('lets the fallback recognizer cover a Mac with no on-device model', () => {
    expect(
      readiness({
        talk: true,
        status: on,
        speech: { state: 'unavailable', fallback: true, permission: 'prompt', onDevice: false },
      }),
    ).toEqual({ kind: 'ready', slow: false });
  });

  it('still waits on permission when the on-device model is there', () => {
    const r = readiness({
      talk: true,
      status: on,
      speech: { state: 'unavailable', fallback: false, permission: 'prompt', onDevice: true },
    });
    expect(r).toEqual({ kind: 'ready', slow: false });
  });

  it('treats no speech check (Electron) as ready', () => {
    expect(readiness({ talk: true, status: on, speech: null }).kind).toBe('ready');
  });
});

const mic = { id: 'mbp', name: 'MacBook Pro Microphone' };
const airpods = { id: 'pods', name: 'AirPods Pro' };
const base: AudioDevices = {
  inputs: [mic, airpods],
  outputs: [],
  input: '',
  output: '',
  inputDefault: 'mbp',
};

describe('deviceMenu (owner note, Codex 15)', () => {
  it('lists each device once, the system default marked on its own row', () => {
    const m = deviceMenu(base, 'input');
    expect(m.options).toEqual([
      { value: '', label: 'MacBook Pro Microphone', hint: 'System default' },
      { value: 'pods', label: 'AirPods Pro' },
    ]);
    expect(m.options.filter((o) => o.label === 'MacBook Pro Microphone')).toHaveLength(1);
    expect(m.value).toBe('');
    expect(m.label).toBe('MacBook Pro Microphone');
    expect(m.missing).toBeUndefined();
  });

  it('checks a chosen device, and checks the default row when the choice is the default', () => {
    expect(deviceMenu({ ...base, input: 'pods' }, 'input')).toMatchObject({
      value: 'pods',
      label: 'AirPods Pro',
    });
  });

  it('shows a pin on the default device as that pin, still one row (Codex review)', () => {
    const pinned = deviceMenu({ ...base, input: 'mbp' }, 'input');
    expect(pinned.options).toHaveLength(2);
    expect(pinned.options[0]).toEqual({
      value: 'mbp',
      label: 'MacBook Pro Microphone',
      hint: 'System default',
    });
    expect(pinned.value).toBe('mbp');
    // macOS moves the default to the AirPods: following the system is a row of its own again.
    const moved = deviceMenu({ ...base, input: 'mbp', inputDefault: 'pods' }, 'input');
    expect(moved.value).toBe('mbp');
    expect(moved.options).toContainEqual({
      value: '',
      label: 'AirPods Pro',
      hint: 'System default',
    });
  });

  it('falls back visibly when the saved device is gone, and keeps it saved', () => {
    const m = deviceMenu(
      { ...base, inputs: [mic], input: 'pods', inputName: 'AirPods Pro' },
      'input',
    );
    // The gone device stays the value: no row is checked, so picking the default row is a real
    // change that clears it (Codex review).
    expect(m.value).toBe('pods');
    expect(m.options.some((o) => o.value === m.value)).toBe(false);
    expect(m.label).toBe('MacBook Pro Microphone');
    expect(m.missing).toBe('AirPods Pro');
    expect(fallbackNotice(m)).toBe("AirPods Pro isn't connected. Using MacBook Pro Microphone.");
  });

  it('names a gone device it never knew the name of', () => {
    const m = deviceMenu({ ...base, inputs: [mic], input: 'old' }, 'input');
    expect(fallbackNotice(m)).toBe(
      "Your chosen device isn't connected. Using MacBook Pro Microphone.",
    );
  });

  it("keeps one default row when the shell can't say which device is the default", () => {
    const { inputDefault: _, ...noDefault } = base;
    const m = deviceMenu(noDefault, 'input', 'MacBook Pro Microphone');
    expect(m.options[0]).toEqual({ value: '', label: 'System default' });
    expect(m.options).toHaveLength(3);
    const elsewhere = deviceMenu(noDefault, 'input', 'USB Mic');
    expect(elsewhere.options[0]).toEqual({ value: '', label: 'USB Mic', hint: 'System default' });
  });

  it('works with nothing loaded yet', () => {
    const m = deviceMenu(null, 'output', 'MacBook Pro Speakers');
    expect(m.label).toBe('MacBook Pro Speakers');
    expect(m.missing).toBeUndefined();
  });
});

describe('cameraProblem (Codex 14)', () => {
  it('tells a refusal, a busy camera and no camera apart', () => {
    expect(cameraProblem({ name: 'NotAllowedError' })).toBe('denied');
    expect(cameraProblem({ name: 'NotReadableError' })).toBe('busy');
    expect(cameraProblem({ name: 'NotFoundError' })).toBe('none');
    expect(cameraProblem({ name: 'TypeError' })).toBe('failed');
  });

  it('retries a missing saved camera as the system camera', () => {
    expect(isMissingDevice({ name: 'OverconstrainedError' })).toBe(true);
    expect(isMissingDevice({ name: 'NotFoundError' })).toBe(true);
    expect(isMissingDevice({ name: 'NotAllowedError' })).toBe(false);
  });
});
