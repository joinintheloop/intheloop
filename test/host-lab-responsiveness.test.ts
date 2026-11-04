import { describe, expect, it } from 'vitest';
import { LAB_SPEED, responsiveness, turnSpeed } from '../src/core/evals/lab/responsiveness.js';
import type { LabTurn } from '../src/core/evals/lab/types.js';
import { QUIET_SCREEN_TEXT } from '../src/core/meeting/screens.js';

const turn = (o: Partial<LabTurn>): LabTurn => ({
  n: 1,
  person: 'Is the pricing page ready for the launch on Friday?',
  action: 'speak',
  thinking: '',
  host: 'Not yet.',
  heard: ['Not yet.'],
  tools: [],
  delegated: false,
  ...o,
});

describe('turnSpeed', () => {
  it('fills a slow reply with the bridge, and Claude waits for its line', () => {
    const s = turnSpeed(3000, 'Is the pricing page ready for the launch on Friday?');
    expect(s.bridge).toEqual(['ack']);
    expect(s.heardMs).toBe(1100 + 150 + 100);
    expect(s.answerMs).toBe(1100 + 3000 + 600);
  });

  it('adds the still line past 4.5 s, and Claude never starts inside a bridge line', () => {
    const s = turnSpeed(4700, 'Is the pricing page ready for the launch on Friday?');
    expect(s.bridge).toEqual(['ack', 'still']);
    expect(s.answerMs).toBe(1100 + 4500 + 100 + 850);
  });

  it("drops a bridge line Claude's words beat to the speaker", () => {
    const s = turnSpeed(200, 'Is the pricing page ready for the launch on Friday?');
    expect(s.bridge).toEqual([]);
    expect(s.answerMs).toBe(1100 + 200 + 600);
  });

  it('says nothing when Claude is already speaking', () => {
    const s = turnSpeed(100, 'go on');
    expect(s.bridge).toEqual([]);
    expect(s.heardMs).toBe(s.answerMs);
  });

  it('without the bridge, the person hears nothing until Claude', () => {
    const s = turnSpeed(3000, 'go on', { ...LAB_SPEED, bridge: false });
    expect(s.heardMs).toBe(4700);
  });
});

describe('responsiveness', () => {
  it('scores fast turns 10, counts slow and silent turns, skips leaves, quiet screens and failed meetings', () => {
    const r = responsiveness([
      {
        ok: true,
        turns: [
          turn({ firstWordsMs: 100 }),
          turn({ firstWordsMs: 8000 }),
          turn({ heard: [], host: '' }),
          turn({ heard: ["Claude's back on the hours question."] }),
          turn({ action: 'leave', firstWordsMs: 9000 }),
          turn({ person: QUIET_SCREEN_TEXT, heard: [], host: '' }),
        ],
      },
      { ok: false, turns: [turn({ firstWordsMs: 20000 })] },
    ]);
    const waited = responsiveness([
      { ok: true, turns: [turn({ action: 'wait', firstWordsMs: 100 })] },
    ]);
    expect(waited.turns).toBe(1);
    expect(r.turns).toBe(4);
    expect(r.silent).toBe(1);
    expect(r.slow).toBe(1);
    // 10 (fast), 0.375 (a 9.7 s answer), 0 (silent); the app-line turn has no time to score.
    expect(r.score).toBeCloseTo((10 + (10 * (10000 - 9700)) / 8000 + 0) / 3, 5);
  });
});
