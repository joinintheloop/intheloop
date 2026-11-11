import { describe, expect, it } from 'vitest';
import {
  fromSummary,
  NO_BUILD,
  onBuildEvent,
  presentBuild,
} from '../src/app/shared/build-state.js';
import {
  addPending,
  echo,
  type Line,
  nearBottom,
  REQUEST_ID,
  requestId,
  retrying,
  settle,
} from '../src/app/shared/chat.js';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { frameKey, type KeyPress, meetingKey } from '../src/app/shared/keys.js';
import { onPage, pageOf, samePage } from '../src/app/shared/page.js';

const key = (k: Partial<KeyPress> & { key: string; code?: string }): KeyPress => ({
  code: k.key === ' ' ? 'Space' : '',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  composing: false,
  editing: false,
  control: false,
  ...k,
});
const talking = { after: false, micOn: true, muted: false, pushToTalk: true };

describe('the meeting keyboard (Codex 03, 04, Fable K2)', () => {
  it('Space talks only in push-to-talk, with no control or field focused', () => {
    expect(meetingKey(key({ key: ' ' }), talking)).toEqual({ kind: 'hold' });
    // Always listening: Space is the page's (a focused button still presses).
    expect(meetingKey(key({ key: ' ' }), { ...talking, pushToTalk: false })).toBeNull();
    expect(meetingKey(key({ key: ' ', control: true }), talking)).toBeNull();
    expect(meetingKey(key({ key: ' ', editing: true }), talking)).toBeNull();
    expect(meetingKey(key({ key: ' ' }), { ...talking, muted: true })).toBeNull();
    expect(meetingKey(key({ key: ' ' }), { ...talking, after: true })).toBeNull();
  });

  it('a composing input method keeps its keys', () => {
    const typing = { ...talking, micOn: false };
    expect(meetingKey(key({ key: 'k' }), typing)).toEqual({ kind: 'type', char: 'k' });
    expect(meetingKey(key({ key: 'k', composing: true }), typing)).toBeNull();
    expect(meetingKey(key({ key: 'Process' }), typing)).toBeNull();
    expect(meetingKey(key({ key: 'Dead' }), typing)).toBeNull();
    expect(meetingKey(key({ key: 'Escape', composing: true }), talking)).toBeNull();
  });

  it('arrows stay for focus; ⌘←/→ and PageUp/PageDown move the meeting', () => {
    expect(meetingKey(key({ key: 'ArrowRight' }), talking)).toBeNull();
    expect(meetingKey(key({ key: 'ArrowRight', metaKey: true }), talking)).toEqual({
      kind: 'next',
    });
    expect(meetingKey(key({ key: 'PageUp' }), talking)).toEqual({ kind: 'back' });
    expect(meetingKey(key({ key: 'PageDown', editing: true }), talking)).toEqual({
      kind: 'next',
    });
    expect(meetingKey(key({ key: 'PageDown' }), { ...talking, after: true })).toBeNull();
  });

  it('with a choice up, the number keys pick it, before typing to the chat (M12)', () => {
    const typing = { ...talking, micOn: false, choices: 2 };
    expect(meetingKey(key({ key: '2' }), typing)).toEqual({ kind: 'choose', index: 1 });
    expect(meetingKey(key({ key: '3' }), typing)).toEqual({ kind: 'type', char: '3' });
    expect(meetingKey(key({ key: '1', editing: true }), typing)).toBeNull();
    expect(meetingKey(key({ key: '1', metaKey: true }), typing)).toBeNull();
    expect(meetingKey(key({ key: '1' }), { ...typing, choices: 0 })).toEqual({
      kind: 'type',
      char: '1',
    });
    expect(meetingKey(key({ key: '1' }), { ...typing, after: true })).toBeNull();
  });

  it("a deck's own arrows move a slide, never a section", () => {
    expect(meetingKey(key({ key: 'ArrowLeft', deck: true }), talking)).toEqual({
      kind: 'back',
      slideOnly: true,
    });
    expect(meetingKey(key({ key: 'ArrowLeft', deck: true, editing: true }), talking)).toBeNull();
  });

  it('the shortcuts work by key position, as on a Mac with ⌥ held', () => {
    const cmd = (code: string, extra: Partial<KeyPress> = {}) =>
      meetingKey(key({ key: '', code, metaKey: true, ...extra }), talking);
    expect(cmd('KeyD')).toEqual({ kind: 'mute' });
    expect(cmd('KeyE')).toEqual({ kind: 'camera' });
    expect(cmd('KeyC', { altKey: true })).toEqual({ kind: 'panel' });
    expect(cmd('KeyD', { shiftKey: true })).toEqual({ kind: 'trace' });
    expect(cmd('KeyC')).toBeNull();
  });

  it('only well-formed, known keys are accepted from the work on stage', () => {
    const ok = frameKey({
      type: 'inloop:key',
      phase: 'down',
      key: 'PageDown',
      code: 'PageDown',
      metaKey: 'yes',
      deck: true,
    });
    expect(ok).toMatchObject({ phase: 'down', key: 'PageDown', metaKey: false, deck: true });
    expect(frameKey({ type: 'inloop:key', phase: 'down', key: 'a', code: 'KeyA' })).toBeNull();
    expect(frameKey({ type: 'inloop:key', phase: 'sideways', code: 'Space' })).toBeNull();
    expect(frameKey({ type: 'inloop:pointed', phase: 'down', code: 'Space' })).toBeNull();
    expect(frameKey(null)).toBeNull();
    // A forwarded key never types into the chat.
    const d = frameKey({ type: 'inloop:key', phase: 'down', key: 'd', code: 'KeyD' });
    expect(d && meetingKey(d, { ...talking, micOn: false })).toBeNull();
  });
});

describe('sending a message (Codex 06, 07)', () => {
  it('shows at once, is confirmed in place by its echo, and a spoken turn is added', () => {
    let lines: Line[] = [{ who: 'host', text: 'Hi' }];
    lines = addPending(lines, { id: 'r1', text: ' Make it green ', anchor: '{"page":"a"}' });
    expect(lines.at(-1)).toMatchObject({ text: 'Make it green', status: 'sending' });
    lines = echo(lines, { text: 'Spoken words' });
    lines = echo(lines, { text: 'Make it green', id: 'r1', target: 'the button' });
    expect(lines.map((l) => [l.text, l.status ?? 'sent'])).toEqual([
      ['Hi', 'sent'],
      ['Make it green', 'sent'],
      ['Spoken words', 'sent'],
    ]);
    expect(lines[1]?.target).toBe('the button');
    // A retry of a message that had arrived is not added twice.
    expect(echo(lines, { text: 'Make it green', id: 'r1' })).toHaveLength(3);
  });

  it('keeps a failed message, with its context, until it goes', () => {
    let lines = addPending([], { id: 'r1', text: 'Hello', anchor: 'A' });
    lines = settle(lines, 'r1', false);
    expect(lines[0]).toMatchObject({ status: 'failed', anchor: 'A', text: 'Hello' });
    lines = retrying(lines, 'r1');
    expect(lines[0]?.status).toBe('sending');
    lines = settle(lines, 'r1', true);
    expect(lines[0]?.status).toBeUndefined();
    // A message already confirmed by its echo stays sent if the call later fails.
    const confirmed = echo(addPending([], { id: 'r2', text: 'x' }), { text: 'x', id: 'r2' });
    expect(settle(confirmed, 'r2', false)[0]?.status).toBeUndefined();
  });

  it('makes request ids the service accepts', () => {
    const a = requestId();
    const b = requestId();
    expect(a).not.toBe(b);
    expect(REQUEST_ID.test(a)).toBe(true);
    expect(REQUEST_ID.test('r1; drop')).toBe(false);
  });
});

describe('the chat follows you only at the bottom (Codex 27)', () => {
  it('counts within 48px of the bottom as at the bottom', () => {
    expect(nearBottom({ scrollTop: 552, scrollHeight: 1000, clientHeight: 400 })).toBe(true);
    expect(nearBottom({ scrollTop: 551, scrollHeight: 1000, clientHeight: 400 })).toBe(false);
    expect(nearBottom({ scrollTop: 0, scrollHeight: 300, clientHeight: 400 })).toBe(true);
  });
});

describe('page identity on stage (Codex 22)', () => {
  it('treats a deck at another slide as the same page, and drops context from another', () => {
    expect(pageOf('http://127.0.0.1:5000/')).toBe('index.html');
    expect(pageOf('http://127.0.0.1:5000/pitch.slides.md#3')).toBe('pitch.slides.md#3');
    expect(samePage('pitch.slides.md#3', 'pitch.slides.md#4')).toBe(true);
    expect(samePage('index.html', 'menu.html')).toBe(false);
    expect(samePage('', 'menu.html')).toBe(false);
    expect(onPage({ page: 'index.html' }, 'index.html')).toBe(true);
    expect(onPage({ page: 'index.html' }, 'menu.html')).toBe(false);
    expect(onPage(null, 'menu.html')).toBe(false);
  });
});

describe('build state (Codex 23, 24)', () => {
  const ev = (
    status: 'started' | 'progress' | 'done' | 'failed' | 'paused',
    text = '',
    p = 'crumb',
  ) => ({ type: 'build', status, text, project: p }) as const;

  it("ignores other projects' builds and events with no project", () => {
    const s = onBuildEvent(NO_BUILD, ev('done', 'Claude is ready', 'garden'), 'crumb');
    expect(s).toBe(NO_BUILD);
    const anon = { type: 'build', status: 'done', text: 'x' } as const;
    expect(onBuildEvent(NO_BUILD, anon, 'crumb')).toBe(NO_BUILD);
  });

  it('a failed build says it stopped, offers Try again, and never looks alive', () => {
    let s = onBuildEvent(NO_BUILD, ev('started', 'Working'), 'crumb');
    expect(presentBuild(s)).toMatchObject({ label: 'Building', presence: 'thinking' });
    s = onBuildEvent(s, ev('progress', 'Planning the next meeting.'), 'crumb');
    expect(s.phase).toBe('planning');
    s = onBuildEvent(s, ev('failed', 'The build stopped after 1 change.'), 'crumb');
    const v = presentBuild(s);
    expect(v).toMatchObject({
      heading: 'The build stopped',
      presence: 'idle',
      retry: true,
      tone: 'problem',
    });
    expect(v.heading).not.toMatch(/ready/i);
    expect(s.reason).toBe('The build stopped after 1 change.');
    // What's listed is what was done: the line said as a build starts isn't one of them.
    expect(s.lines).toEqual(['Planning the next meeting.', 'The build stopped after 1 change.']);
  });

  it('paused is still, with its reason; done is idle and ready', () => {
    const paused = onBuildEvent(NO_BUILD, ev('paused', 'Paused for your meeting.'), 'crumb');
    expect(presentBuild(paused)).toMatchObject({
      label: 'Paused',
      presence: 'idle',
      detail: 'Paused for your meeting.',
    });
    const done = onBuildEvent(NO_BUILD, ev('done', 'Claude is ready'), 'crumb');
    expect(presentBuild(done)).toMatchObject({ label: 'Done for now', presence: 'idle' });
  });

  it("starts from the project's snapshot until an event arrives", () => {
    const p = (o: Partial<ProjectSummary>) => ({ status: 'idle', ...o }) as ProjectSummary;
    expect(fromSummary(NO_BUILD, p({ status: 'building' })).phase).toBe('building');
    expect(fromSummary(NO_BUILD, p({ status: 'ready' })).phase).toBe('done');
    expect(
      fromSummary(NO_BUILD, p({ status: 'waiting', lastBuild: { status: 'failed', text: 'x' } })),
    ).toMatchObject({ phase: 'failed', reason: 'x' });
    // An event already heard is newer than any snapshot.
    const heard = onBuildEvent(NO_BUILD, ev('started'), 'crumb');
    expect(fromSummary(heard, p({ status: 'ready' }))).toBe(heard);
  });
});
