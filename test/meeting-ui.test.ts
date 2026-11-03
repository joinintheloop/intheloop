import { describe, expect, it } from 'vitest';
import {
  barCanFade,
  choiceForKey,
  FINISH_ARM_MS,
  finishArmed,
  micNotice,
  newlyOpen,
  USAGE_WARN,
  usageIsHigh,
} from '../src/app/shared/meeting-ui.js';

const key = (
  k: string,
  mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {},
) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...mods,
});

describe('the control bar fades when idle (M3)', () => {
  it('fades in a voice meeting with nothing else going on', () => {
    expect(barCanFade({ voice: true, reducedMotion: false, busy: false })).toBe(true);
  });

  it('stays in a chat meeting, with reduced motion, or while a menu, toast or hint is up', () => {
    expect(barCanFade({ voice: false, reducedMotion: false, busy: false })).toBe(false);
    expect(barCanFade({ voice: true, reducedMotion: true, busy: false })).toBe(false);
    expect(barCanFade({ voice: true, reducedMotion: false, busy: true })).toBe(false);
  });
});

describe('plan usage shows in the panel only near a limit (M14)', () => {
  it('stays in ⋯ below the warning line', () => {
    expect(usageIsHigh(null)).toBe(false);
    expect(usageIsHigh({ fiveHour: 0.18, week: 0.31 })).toBe(false);
    expect(usageIsHigh({})).toBe(false);
  });

  it('comes into the panel when either limit reaches it', () => {
    expect(usageIsHigh({ fiveHour: USAGE_WARN, week: 0.1 })).toBe(true);
    expect(usageIsHigh({ week: 0.93 })).toBe(true);
  });
});

describe('number keys pick a choice (M12)', () => {
  it('maps 1 to the first option and 2 to the second', () => {
    expect(choiceForKey(key('1'), 2, false)).toBe(0);
    expect(choiceForKey(key('2'), 2, false)).toBe(1);
  });

  it('ignores numbers past the last option, letters, typing and modifiers', () => {
    expect(choiceForKey(key('3'), 2, false)).toBeNull();
    expect(choiceForKey(key('0'), 2, false)).toBeNull();
    expect(choiceForKey(key('a'), 2, false)).toBeNull();
    expect(choiceForKey(key('1'), 2, true)).toBeNull();
    expect(choiceForKey(key('1', { metaKey: true }), 2, false)).toBeNull();
    expect(choiceForKey(key('1', { altKey: true }), 2, false)).toBeNull();
  });
});

describe('a decision left open gets one toast (M20)', () => {
  it('names only decisions that just opened and were never told', () => {
    expect(newlyOpen([], ['logo'], new Set())).toEqual(['logo']);
    expect(newlyOpen(['logo'], ['logo'], new Set())).toEqual([]);
    expect(newlyOpen([], ['logo'], new Set(['logo']))).toEqual([]);
    expect(newlyOpen(['logo'], ['logo', 'name'], new Set(['logo']))).toEqual(['name']);
  });
});

describe('finishArmed', () => {
  it('ignores a press that was meant for Next, then takes one', () => {
    expect(finishArmed(1000, 1000)).toBe(false);
    expect(finishArmed(1000, 1000 + 300)).toBe(false);
    expect(finishArmed(1000, 1000 + FINISH_ARM_MS)).toBe(true);
  });
});

describe('micNotice', () => {
  const base = { muted: false, micOn: true, mic: 'on' as const, native: true };
  it('says nothing when Claude can hear you, or before macOS has said', () => {
    expect(micNotice(base)).toBeNull();
    expect(micNotice({ ...base, mic: null })).toBeNull();
    expect(micNotice({ ...base, mic: 'prompt' })).toBeNull();
  });
  it('says you are muted, with Unmute', () => {
    const n = micNotice({ ...base, muted: true });
    expect(n?.kind).toBe('muted');
    expect(n?.action?.does).toBe('unmute');
    expect(micNotice({ ...base, mic: 'muted' })?.kind).toBe('muted');
  });
  it('says the mic is off when you joined to type, with Turn on mic', () => {
    expect(micNotice({ ...base, micOn: false, mic: null })?.action?.does).toBe('turn-on');
  });
  it('puts access off before muted, and offers Settings only where it can open them', () => {
    expect(micNotice({ ...base, muted: true, mic: 'denied' })?.kind).toBe('denied');
    expect(micNotice({ ...base, mic: 'denied' })?.action?.does).toBe('settings');
    expect(micNotice({ ...base, mic: 'denied', native: false })?.action).toBeUndefined();
    expect(micNotice({ ...base, mic: 'error' })?.kind).toBe('error');
  });
});
