import { describe, expect, it } from 'vitest';
import {
  answeredByShell,
  DEFAULT_TIMEOUT_MS,
  guardBridge,
  guardNativeBridge,
  SERVICE_LOST,
  TIMED_OUT,
  type Timers,
  timeoutFor,
} from '../src/app/renderer/src/bridge-guard.js';
import { draftKeys, draftsOf, fieldName, recoveryNotice } from '../src/app/renderer/src/drafts.js';
import type { UiEvent } from '../src/app/shared/ipc.js';

/** Timers that only fire when the test says so. */
function fakeTimers() {
  let now = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  let n = 0;
  const timers: Timers = {
    set: (fn, ms) => {
      due.set(++n, { at: now + ms, fn });
      return n;
    },
    clear: (h) => {
      due.delete(h as number);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [h, t] of [...due]) {
      if (t.at <= now) {
        due.delete(h);
        t.fn();
      }
    }
  };
  return { timers, advance, count: () => due.size };
}

/** A bridge whose calls never answer until the test resolves them. */
function fakeBridge() {
  const listeners = new Set<(e: UiEvent) => void>();
  const answers: ((v: unknown) => void)[] = [];
  const hang = () => new Promise((resolve) => answers.push(resolve));
  const api = {
    listProjects: hang,
    workExport: hang,
    say: hang,
    startMeeting: hang,
    media: { devices: hang, allowMic: hang },
    app: { stashDrafts: () => undefined, checks: hang },
    nativeVoice: { hold: () => undefined },
    onEvent: (fn: (e: UiEvent) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const emit = (e: UiEvent) => {
    for (const l of listeners) l(e);
  };
  return { api, emit, answers };
}

describe('bridge time limits', () => {
  it('gives each kind of call a limit that fits it', () => {
    expect(timeoutFor('listProjects')).toBe(DEFAULT_TIMEOUT_MS);
    expect(timeoutFor('media.devices')).toBe(DEFAULT_TIMEOUT_MS);
    // Long jobs get minutes, not the default.
    expect(timeoutFor('workExport')).toBeGreaterThanOrEqual(5 * 60_000);
    expect(timeoutFor('previewClaudeVoice')).toBeGreaterThanOrEqual(5 * 60_000);
    expect(timeoutFor('startMeeting')).toBeGreaterThan(DEFAULT_TIMEOUT_MS);
    // Waiting on the person, or on the meeting: no limit.
    expect(timeoutFor('say')).toBeNull();
    expect(timeoutFor('leave')).toBeNull();
    expect(timeoutFor('media.allowMic')).toBeNull();
    expect(timeoutFor('saveRecap')).toBeNull();
    // The shell times these itself, at 5 and 10 minutes; 30 s cut both off mid-way.
    expect(timeoutFor('account.installClaudeCode')).toBeNull();
    expect(timeoutFor('account.signIn')).toBeNull();
  });

  it('fails a call that never answers, at its own limit', async () => {
    const { api } = fakeBridge();
    const t = fakeTimers();
    const guard = guardBridge(api, t.timers);
    const list = api.listProjects();
    const exp = api.workExport();
    t.advance(DEFAULT_TIMEOUT_MS);
    await expect(list).rejects.toThrow(TIMED_OUT);
    // The export is still allowed to run.
    expect(guard.pending()).toBe(1);
    t.advance(5 * 60_000);
    await expect(exp).rejects.toThrow(TIMED_OUT);
    expect(guard.pending()).toBe(0);
  });

  it('passes answers through and clears their timers', async () => {
    const { api, answers } = fakeBridge();
    const t = fakeTimers();
    const guard = guardBridge(api, t.timers);
    const list = api.listProjects();
    expect(t.count()).toBe(1);
    answers[0]!(['crumb']);
    await expect(list).resolves.toEqual(['crumb']);
    expect(t.count()).toBe(0);
    expect(guard.pending()).toBe(0);
  });

  it('wraps nested calls in place, so code holding the bridge already is covered', async () => {
    const { api } = fakeBridge();
    const held = api.media;
    const t = fakeTimers();
    guardBridge(api, t.timers);
    const p = held.devices();
    t.advance(DEFAULT_TIMEOUT_MS);
    await expect(p).rejects.toThrow(TIMED_OUT);
  });

  it('leaves fire-and-forget calls and the event subscription alone', () => {
    const { api } = fakeBridge();
    const hold = api.nativeVoice.hold;
    const stash = api.app.stashDrafts;
    const onEvent = api.onEvent;
    guardBridge(api, fakeTimers().timers);
    expect(api.nativeVoice.hold).toBe(hold);
    expect(api.app.stashDrafts).toBe(stash);
    expect(api.onEvent).toBe(onEvent);
  });
});

describe('when the service is lost', () => {
  it('fails every waiting service call at once, including ones with no time limit', async () => {
    const { api, emit } = fakeBridge();
    const guard = guardBridge(api, fakeTimers().timers);
    const turn = api.say();
    const meeting = api.startMeeting();
    const list = api.listProjects();
    expect(guard.pending()).toBe(3);
    emit({ type: 'service', state: 'reconnecting' });
    await expect(turn).rejects.toThrow(SERVICE_LOST);
    await expect(meeting).rejects.toThrow(SERVICE_LOST);
    await expect(list).rejects.toThrow(SERVICE_LOST);
    expect(guard.pending()).toBe(0);
  });

  it('still lets the shell answer what it answers itself, Restart above all', async () => {
    const { api, emit, answers } = fakeBridge();
    guardBridge(api, fakeTimers().timers);
    const mic = api.media.allowMic(); // waiting on a permission prompt, not on the service
    emit({ type: 'service', state: 'lost' });
    const checks = api.app.checks();
    expect(answers).toHaveLength(2); // both reached the shell
    answers[0]!({ mic: 'on' });
    answers[1]!({ git: true });
    await expect(mic).resolves.toEqual({ mic: 'on' });
    await expect(checks).resolves.toEqual({ git: true });
    expect(answeredByShell('app.restartService')).toBe(true);
    expect(answeredByShell('listProjects')).toBe(false);
  });

  it('fails new calls straight away until the service is running again', async () => {
    const { api, emit, answers } = fakeBridge();
    guardBridge(api, fakeTimers().timers);
    emit({ type: 'service', state: 'lost', detail: 'exited with code 1' });
    await expect(api.listProjects()).rejects.toThrow(SERVICE_LOST);
    expect(answers).toHaveLength(0); // never reached the shell
    emit({ type: 'service', state: 'running' });
    const p = api.listProjects();
    answers[0]!([]);
    await expect(p).resolves.toEqual([]);
  });

  it('a late answer after the loss changes nothing', async () => {
    const { api, emit, answers } = fakeBridge();
    guardBridge(api, fakeTimers().timers);
    const p = api.listProjects();
    emit({ type: 'service', state: 'reconnecting' });
    answers[0]!(['late']);
    await expect(p).rejects.toThrow(SERVICE_LOST);
  });

  it('only guards the Mac app’s bridge', () => {
    expect(guardNativeBridge({ listProjects: () => Promise.resolve([]) })).toBeUndefined();
    expect(guardNativeBridge(undefined)).toBeUndefined();
    expect(guardNativeBridge(fakeBridge().api)).toBeDefined();
  });
});

describe('drafts kept through a recovery', () => {
  const field = (
    attrs: Record<string, string>,
    value: string,
    tag = 'TEXTAREA',
    type?: string,
  ) => ({
    tagName: tag,
    ...(type && { type }),
    value,
    getAttribute: (n: string) => attrs[n] ?? null,
  });

  it('names fields by what they are, and skips secrets and nameless fields', () => {
    expect(fieldName(field({ 'aria-label': 'Message' }, ''))).toBe('textarea:Message');
    expect(fieldName(field({ 'data-draft': 'note', id: 'x' }, ''))).toBe('textarea:note');
    expect(fieldName(field({ placeholder: 'API key' }, '', 'INPUT', 'password'))).toBeNull();
    expect(fieldName(field({ autocomplete: 'off', placeholder: 'Key' }, '', 'INPUT'))).toBeNull();
    expect(fieldName(field({}, ''))).toBeNull();
  });

  it('keeps only typed text, and tells same-named fields apart', () => {
    const fields = [
      field({ placeholder: 'Note' }, 'first'),
      field({ placeholder: 'Note' }, 'second'),
      field({ placeholder: 'Empty' }, '   '),
    ];
    expect(draftKeys(fields)).toEqual(['|textarea:Note', '|textarea:Note#1', '|textarea:Empty']);
    expect(draftsOf(fields)).toEqual([
      { key: '|textarea:Note', value: 'first' },
      { key: '|textarea:Note#1', value: 'second' },
    ]);
  });

  it('keys a draft to where it was typed, so another project’s same field never gets it', () => {
    // Codex review: project A's Work note restored into project B's identical field.
    const a = field({ 'aria-label': 'Note for Claude' }, 'make the logo bigger', 'INPUT');
    const b = field({ 'aria-label': 'Note for Claude' }, '', 'INPUT');
    const scopes = new Map([
      [a, 'Crumb and Co website|Crumb and Co website'],
      [b, 'Garden club|Garden club'],
    ]);
    const scope = (f: typeof a) => scopes.get(f) ?? '';
    const [draft] = draftsOf([a], scope);
    expect(draftKeys([b], scope)).not.toContain(draft!.key);
    expect(draftKeys([a], scope)).toContain(draft!.key);
  });

  it('says what happened, and mentions drafts only when there were some', () => {
    expect(recoveryNotice({ reason: 'service', meeting: false, drafts: [] })).toBe(
      'The background service stopped for a moment and is running again.',
    );
    expect(recoveryNotice({ reason: 'service', meeting: true, drafts: [] })).toContain(
      'ended the meeting',
    );
    expect(
      recoveryNotice({ reason: 'webkit', meeting: false, drafts: [{ key: 'k', value: 'v' }] }),
    ).toBe('The window reloaded after a problem. Anything you’d typed is kept.');
  });
});
