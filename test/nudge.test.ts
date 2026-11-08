import { describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { cardNudgeLine, lastQuestion, nudgeNote } from '../src/core/meeting/nudge.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { AppChannel } from '../src/service/app-channel.js';

const preview = {} as LivePreview;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const options = [
  { id: 'manager', label: 'Your manager', detail: '' },
  { id: 'coworker', label: 'A coworker', detail: '' },
  { id: 'intern', label: 'An intern', detail: '' },
];

/** A meeting with the voice off (nothing to wait for) and a short nudge clock. */
function meeting(ms = 30) {
  const events: UiEvent[] = [];
  const ch = new AppChannel((e) => events.push(e), preview, undefined, undefined, false);
  ch.setNudge(ms);
  return { ch, events };
}

describe('the words of a nudge (ADR-102)', () => {
  it('finds the question a line leaves waiting, even with a sentence after it', () => {
    // The owner's welcome, 2026-11-08: the question, then a line about the card.
    expect(
      lastQuestion([
        'Welcome.',
        'What do you want to learn?',
        'The loop card on stage fills in as we go.',
      ]),
    ).toBe('What do you want to learn?');
    expect(lastQuestion(['Is that right?', 'Then a.', 'Then b.'])).toBeUndefined();
    expect(lastQuestion(['Saved.'])).toBeUndefined();
  });

  it('asks the host for one gentle re-ask, never a scolding', () => {
    const n = nudgeNote('What do you want to learn?', 21_400);
    expect(n).toContain('21 seconds');
    expect(n).toContain('"What do you want to learn?"');
    expect(n).toMatch(/Nudge once, gently/);
    expect(n).toMatch(/Don't say they've been quiet/);
    expect(n).toMatch(/won't prompt you again/);
  });

  it('says how to answer a waiting card, naming two of its options at most', () => {
    expect(cardNudgeLine({ kind: 'choice', options })).toBe(
      'No rush. You can say one, like Your manager or A coworker, or pick it on the card.',
    );
    expect(cardNudgeLine({ kind: 'confirm' })).toMatch(/Say yes/);
    expect(cardNudgeLine({ kind: 'choice', options: [] })).toMatch(/pick it on the card/);
  });
});

describe('one nudge after a quiet question (ADR-102)', () => {
  it('hands the host its nudge once the floor has been quiet, and only once', async () => {
    const { ch } = meeting();
    await ch.say('Welcome. What do you want to learn? The card fills in as we go.');
    const turn = await ch.nextTurn();
    expect(turn?.nudge).toMatchObject({ asked: 'What do you want to learn?' });
    expect(turn?.nudge?.quietMs).toBeGreaterThanOrEqual(30);
    expect(turn?.text).toBe('');
    // The host re-asks; quiet again, there's no second nudge.
    await ch.say('What would you like to get better at?');
    let second: unknown = 'none';
    void ch.nextTurn().then((t) => {
      second = t;
    });
    await wait(90);
    expect(second).toBe('none');
    // Their answer opens a new stretch: the next unanswered question may nudge again.
    ch.userTurn('Using Claude well.');
    await wait(5);
    expect(second).toMatchObject({ text: 'Using Claude well.' });
    await ch.say('Got it. By when?');
    expect((await ch.nextTurn())?.nudge?.asked).toBe('By when?');
    ch.leave();
  });

  it('never nudges after a line that asks nothing', async () => {
    const { ch } = meeting();
    await ch.say('Saved. That is the plan for this week.');
    let got: unknown = 'none';
    void ch.nextTurn().then((t) => {
      got = t;
    });
    await wait(90);
    expect(got).toBe('none');
    ch.leave();
    await wait(1);
    expect(got).toBeNull();
  });

  it('waits while they are muted or typing, and while they talk', async () => {
    const { ch } = meeting();
    await ch.say('What do you want to learn?');
    ch.setFloor('listening', true);
    let got: unknown = 'none';
    void ch.nextTurn().then((t) => {
      got = t;
    });
    await wait(90);
    expect(got).toBe('none');
    // Talking keeps the floor busy, and counts as activity.
    ch.setFloor('hearing', false);
    await wait(60);
    expect(got).toBe('none');
    ch.leave();
  });

  it('says the voice may take a short answer while a question waits', async () => {
    const { ch, events } = meeting(0);
    await ch.say('Does that work for you?');
    void ch.nextTurn();
    await wait(1);
    expect(events.filter((e) => e.type === 'presence').at(-1)).toEqual({
      type: 'presence',
      presence: 'listening',
      question: true,
    });
    ch.userTurn('Yes.');
    await ch.say('Saved.');
    void ch.nextTurn();
    await wait(1);
    expect(events.filter((e) => e.type === 'presence').at(-1)).toEqual({
      type: 'presence',
      presence: 'listening',
    });
    ch.leave();
  });

  it('over a waiting card, the app says how to answer it itself, once, and the card stays', async () => {
    const { ch, events } = meeting();
    const heard: string[] = [];
    ch.onNudge((n) => heard.push(`${n.kind}: ${n.said}`));
    let decided: unknown = 'none';
    void ch.choose('How do you want me involved?', options).then((r) => {
      decided = r;
    });
    await wait(120);
    expect(heard).toEqual([
      'choice: No rush. You can say one, like Your manager or A coworker, or pick it on the card.',
    ]);
    expect(events).toContainEqual({ type: 'host', text: heard[0]!.slice('choice: '.length) });
    expect(decided).toBe('none');
    ch.userTurn('A coworker');
    await wait(5);
    expect(decided).toMatchObject({ ok: true, optionId: 'coworker' });
    ch.leave();
  });

  it('holds through a long answer, whose "hearing" report is never refreshed (Codex review)', async () => {
    const { ch } = meeting();
    await ch.say('What do you want to learn?');
    ch.setFloor('hearing');
    let got: unknown = 'none';
    void ch.nextTurn().then((t) => {
      got = t;
    });
    // Well past the nudge clock, and the report is only sent once: still talking, no nudge.
    await wait(120);
    expect(got).toBe('none');
    ch.leave();
  });

  it('never nudges in a meeting the phone voices (Codex review)', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined, undefined, false);
    ch.setVoicedOnPhone(true);
    ch.setNudge(30);
    await ch.say('What do you want to learn?');
    let got: unknown = 'none';
    void ch.nextTurn().then((t) => {
      got = t;
    });
    await wait(90);
    expect(got).toBe('none');
    ch.leave();
  });

  it('is off at 0', async () => {
    const { ch } = meeting(0);
    await ch.say('What do you want to learn?');
    let got: unknown = 'none';
    void ch.nextTurn().then((t) => {
      got = t;
    });
    await wait(60);
    expect(got).toBe('none');
    ch.leave();
  });
});
