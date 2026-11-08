import { describe, expect, it } from 'vitest';
import { charterStage, fillWords } from '../src/app/shared/charter-stage.js';
import { charterLocal, type OrbInput, orbView } from '../src/app/shared/orb.js';
import { orbPosition } from '../src/app/shared/orb-feed.js';
import type { StageItem } from '../src/core/meeting/stage.js';

const FIELDS = [
  'what',
  'goals',
  'done',
  'look',
  'audience',
  'constraints',
  'dates',
  'budget',
  'assets',
];
const parts = (written: Record<string, string>) =>
  FIELDS.map((field) => ({ field, heading: field, hint: `${field}?`, text: written[field] ?? '' }));

describe('the charter on stage, written with you (ADR-106)', () => {
  it('shows what is written and the part being asked; the rest waits in one list', () => {
    const lay = charterStage(parts({ what: 'A logo', dates: 'March 14' }), 'goals');
    expect(lay.main).toEqual(['what', 'goals']);
    expect(lay.details).toEqual(['dates']);
    expect(lay.look).toBe(false);
    expect(lay.drop).toBe(false);
    expect(lay.later).toEqual(['done', 'look', 'audience', 'constraints', 'budget', 'assets']);
    expect(lay).toMatchObject({ written: 2, total: 9 });
  });

  it('opens the moodboard zone only while the look is asked', () => {
    expect(charterStage(parts({}), 'look')).toMatchObject({ look: true, drop: true });
    expect(charterStage(parts({ look: 'Warm' }), 'what')).toMatchObject({
      look: true,
      drop: false,
    });
  });

  it('treats blank words as unwritten, and keeps a part it does not know', () => {
    const p = [...parts({ goals: '   ' }), { field: 'extra', heading: 'x', hint: '', text: 'y' }];
    const lay = charterStage(p, undefined);
    expect(lay.main).toEqual([]);
    expect(lay.details).toEqual(['extra']);
    expect(lay.later).toContain('goals');
  });

  it('fills words in one after another, long lines in no longer than short ones', () => {
    const w = fillWords('Warm and hand-made');
    expect(w.map((x) => x.word).join('')).toBe('Warm and hand-made');
    expect(w.filter((x) => x.delay >= 0).map((x) => x.delay)).toEqual([0, 55, 110]);
    const long = fillWords(Array.from({ length: 60 }, (_, i) => `w${i}`).join(' '));
    expect(Math.max(...long.map((x) => x.delay))).toBeLessThanOrEqual(900);
  });
});

describe('the orb in the kickoff (ADR-106)', () => {
  const at = (over: Partial<OrbInput> = {}): OrbInput => ({
    style: 'orb',
    reducedMotion: false,
    stageWidth: 1200,
    stageKind: 'charter',
    asking: false,
    presence: 'speaking',
    voice: true,
    youTalking: false,
    beat: null,
    ...over,
  });
  const local = (o: Partial<OrbInput>) => {
    const v = orbView(at(o));
    return v.show === 'orb' ? v.scene.local : 'tile';
  };

  it('sits at the part being asked, and walks on with the focus', () => {
    expect(local({ focus: 'goals' })).toBe('part:goals');
    expect(local({ focus: 'done' })).toBe('part:done');
    // The role and the step share the role band.
    expect(local({ focus: 'role' })).toBe('part:role');
    expect(local({ focus: 'step' })).toBe('part:role');
    // Nothing asked: beside the charter's title. Anything odd isn't an anchor.
    expect(local({})).toBe('board');
    expect(charterLocal('"]x')).toBe('board');
  });

  it('perches on the role card while it is up, and turns to you when you talk', () => {
    expect(local({ focus: 'role', asking: true })).toBe('decision');
    const v = orbView(at({ focus: 'goals', youTalking: true, listenBy: 'voice' }));
    expect(v).toMatchObject({ show: 'orb', scene: { doing: 'listen', listen: 'voice' } });
    expect(v.show === 'orb' && v.scene.local).toBeFalsy();
  });

  it('sits beside a text board’s title, and fades rather than travels with reduced motion', () => {
    expect(local({ stageKind: 'text' })).toBe('board');
    const v = orbView(at({ focus: 'goals', reducedMotion: true }));
    expect(v).toMatchObject({ scene: { local: 'part:goals', reduced: true } });
  });

  it('reads the charter and the text boards off the stage', () => {
    const on = (item: StageItem, url?: string) =>
      orbPosition({ stage: { item, ...(url && { url }) }, asking: false, after: false });
    expect(on({ kind: 'charter', focus: 'look' })).toMatchObject({
      stageKind: 'charter',
      focus: 'look',
    });
    expect(on({ kind: 'charter' })).not.toHaveProperty('focus');
    expect(on({ kind: 'text', title: 'What good looks like', body: '' }).stageKind).toBe('text');
    expect(on({ kind: 'question', text: 'When?' }).stageKind).toBe('text');
    expect(on({ kind: 'agenda', items: ['a'] }).stageKind).toBe('text');
    expect(on({ kind: 'explainer' }).stageKind).toBe('board');
  });
});
