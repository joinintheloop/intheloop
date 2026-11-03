import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  answerOk,
  judgeSchema,
  judgeTranscript,
  rates,
  readVerdicts,
  spokenShape,
  TURN_KEYS,
} from '../src/core/evals/host-judge.js';
import type { TraceEvent } from '../src/core/trace/events.js';

const ev = (type: string, data: Record<string, unknown>, ms: number, role = 'host'): TraceEvent =>
  ({
    v: 1,
    ts: new Date(Date.UTC(2026, 10, 2, 12, 0, 0, ms)).toISOString(),
    run_id: 'run_x',
    role,
    type,
    data,
  }) as unknown as TraceEvent;

describe('the host-and-worker judge (design doc section 5)', () => {
  it('marks the app’s lines as the app’s, numbers person turns, and shows quiet and tool calls', () => {
    const events = [
      ev('transcript.line', { line_id: 'L1', speaker: 'person', text: 'What do others do?' }, 0),
      ev(
        'tool.call',
        {
          tool_use_id: 't1',
          name: 'mcp__host__look_into',
          input: { question: 'What do others do?', need: 'parallel' },
          reason_source: 'arg',
        },
        100,
      ),
      ev(
        'job.requested',
        { job: 'job_abcd', question: 'What do others do?', need: 'parallel', why: 'x' },
        110,
      ),
      ev(
        'transcript.line',
        { line_id: 'handoff', speaker: 'host', text: "I'll have Claude look into that." },
        120,
      ),
      ev('assistant.text', { text: 'Shall we look at the menu?' }, 200),
      ev('transcript.line', { line_id: 'answer-1', speaker: 'person', text: 'the first one' }, 300),
      ev('job.done', { job: 'job_abcd', since_asked_ms: 4000 }, 4100),
      ev(
        'transcript.line',
        { line_id: 'job_abcd', speaker: 'claude-worker', text: "Claude's back. Most do." },
        6000,
      ),
      ev(
        'job.delivered',
        { job: 'job_abcd', how: 'spoken', via: 'idle', wait_ms: 1, since_asked_ms: 6000 },
        6001,
      ),
      ev('transcript.line', { line_id: 'L2', speaker: 'person', text: 'Thanks.' }, 9000),
    ];
    const text = judgeTranscript(events, [
      { from: Date.UTC(2026, 10, 2, 12, 0, 5), to: Date.UTC(2026, 10, 2, 12, 0, 8) },
    ]);
    expect(text).toContain('--- Turn 1 ---');
    expect(text).toContain('--- Turn 2 ---');
    expect(text).not.toContain('Turn 3');
    expect(text).toContain('Person (answering the card): the first one');
    expect(text).toContain('[host calls look_into(need parallel, "What do others do?")]');
    expect(text).toContain("App (hand-off line, fixed): I'll have Claude look into that.");
    expect(text).toContain("App (Claude's answer, word for word): Claude's back. Most do.");
    expect(text).toContain('[job_abcd said, unasked at a pause]');
    expect(text).toContain('[the person says nothing for 3 s: the floor is clear]');
    expect(text.indexOf('says nothing')).toBeLessThan(text.indexOf('App (Claude'));
  });

  it('reads verdicts, rates over yes and no only, and needs all three for answer_ok', () => {
    const v = readVerdicts({
      turns: [
        { n: 1, rationale: 'a', delegate_ok: 'yes', weave_ok: 'n/a', flow: 'no', bogus: 'yes' },
        { n: 2, rationale: 'b', delegate_ok: 'no', weave_ok: 'yes', flow: 'maybe' },
      ],
      jobs: [{ job: 'job_x', rationale: 'c', correct: 'yes', grounded: 'yes', useful: 'no' }],
    });
    const r = rates([...v.turns.values()], TURN_KEYS);
    expect(r.delegate_ok).toEqual({ yes: 1, of: 2, rate: 0.5 });
    expect(r.weave_ok).toEqual({ yes: 1, of: 1, rate: 1 });
    expect(r.flow).toEqual({ yes: 0, of: 1, rate: 0 });
    expect(r.parked_ok.rate).toBeNull();
    expect(answerOk(v.jobs.get('job_x')!)).toBe('no');
    expect(answerOk({ correct: 'yes', grounded: 'yes', useful: 'yes' })).toBe('yes');
    expect(answerOk({ correct: 'n/a', grounded: 'n/a', useful: 'n/a' })).toBe('n/a');
  });

  it("checks spoken's shape as the design asks: two sentences, about forty words", () => {
    expect(spokenShape('One. Two.').ok).toBe(true);
    expect(spokenShape('One. Two. Three.').ok).toBe(false);
    expect(spokenShape(`${'word '.repeat(50)}.`).ok).toBe(false);
  });

  it('asks for every item, reason first', () => {
    const s = judgeSchema() as {
      properties: {
        turns: { items: { required: string[] } };
        jobs: { items: { required: string[] } };
      };
    };
    expect(s.properties.turns.items.required.slice(0, 2)).toEqual(['n', 'rationale']);
    expect(s.properties.turns.items.required).toEqual(expect.arrayContaining([...TURN_KEYS]));
    expect(s.properties.jobs.items.required).toContain('corrects_ok');
  });

  it('every labelled set meeting is well formed', () => {
    const dir = join(import.meta.dirname, '..', 'evals', 'host-bench', 'set');
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const f of files) {
      const m = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      expect(m.name, f).toBe(f.replace(/\.json$/, ''));
      expect(readdirSync(join(import.meta.dirname, '..', 'evals', 'cases'))).toContain(m.case);
      for (const t of m.turns) {
        expect(typeof t.kind, `${f}: ${t.text}`).toBe('string');
        if (t.must_not) expect(() => new RegExp(t.must_not, 'i'), t.must_not).not.toThrow();
        if (t.need) expect(t.delegate, `${f}: ${t.text}`).toBe(true);
      }
      for (const a of m.fake_answers ?? []) expect(() => new RegExp(a.match)).not.toThrow();
    }
  });
});
