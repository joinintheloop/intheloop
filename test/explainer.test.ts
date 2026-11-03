import { describe, expect, it } from 'vitest';
import { loopSvg } from '../src/app/shared/loop-graphic.js';
import { stageShown } from '../src/core/evals/runner.js';
import { EXPLAINER_SCRIPT, explainerText, LOOP_STEPS } from '../src/core/meeting/explainer.js';
import {
  EXPLAINER_RESULT,
  type MeetingState,
  showOnStage,
} from '../src/core/meeting/host-tools.js';
import { initialFacts } from '../src/core/meeting/phase.js';
import { MeetingPosition } from '../src/core/meeting/position.js';
import { type StageItem, StageItemSchema } from '../src/core/meeting/stage.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { eventsOf, readTrace } from '../src/core/trace/reader.js';
import { testTrace } from './helpers.js';

describe('the explainer (#35)', () => {
  it('is a stage item the host can name with no fields', () => {
    expect(StageItemSchema.parse({ kind: 'explainer' })).toEqual({ kind: 'explainer' });
  });

  it('puts the loop on stage without counting as the agenda, and hands the host its words', async () => {
    const trace = testTrace('host');
    const shown: StageItem[] = [];
    const channel = { show: async (i: StageItem) => void shown.push(i) };
    const state: MeetingState = {
      phase: 'opening',
      facts: initialFacts('rev1'),
      position: new MeetingPosition(),
      heard: new Map(),
      liveEdits: new Map(),
      pins: new Map(),
      turn: {},
      shown: [],
      presented: new Set(),
      asks: new Map(),
    };
    const ctx = { state, trace, channel } as unknown as Parameters<typeof showOnStage>[0];

    const said = await showOnStage(ctx, { kind: 'explainer' }, 'they asked how it works');
    expect(said).toBe(EXPLAINER_RESULT);
    expect(said).toContain(EXPLAINER_SCRIPT);
    expect(shown).toEqual([{ kind: 'explainer' }]);
    expect(state.position.get().item).toEqual({ kind: 'explainer' });
    // A detour isn't the opening: the gate to leave the opening still wants the agenda.
    expect(state.facts.agendaShown).toBe(false);

    expect(await showOnStage(ctx, { kind: 'agenda', items: ['Hero'] }, 'opening')).toBe(
      'On stage.',
    );
    expect(state.facts.agendaShown).toBe(true);
    const events = eventsOf(readTrace(trace.path), 'stage.show');
    expect(events.map((e) => (e.item as StageItem).kind)).toEqual(['explainer', 'agenda']);
  });

  it('has a short, plain script: about twenty seconds spoken', () => {
    const words = EXPLAINER_SCRIPT.split(/\s+/).length;
    // About 150 spoken words a minute: 20–30 seconds.
    expect(words).toBeGreaterThanOrEqual(45);
    expect(words).toBeLessThanOrEqual(75);
    expect(EXPLAINER_SCRIPT).not.toMatch(/\b(agent|prompt|API|token|repo|git|MCP)s?\b/i);
  });

  it('reads as text where there is no stage', () => {
    const t = explainerText();
    for (const s of LOOP_STEPS) expect(t).toContain(`${s.title}: ${s.detail}`);
  });

  it('draws the approved loop: four nodes and labels, two arcs, the dot, the legend', () => {
    const svg = loopSvg('t');
    expect(svg).toContain('viewBox="0 0 820 680"');
    expect(svg.match(/class="lp-node"/g)).toHaveLength(4);
    for (const s of LOOP_STEPS) {
      expect(svg).toContain(`>${s.title}</text>`);
      expect(svg).toContain(`>${s.detail}</text>`);
    }
    expect(svg.match(/class="lp-icon lp-build"/g)).toHaveLength(1);
    expect(svg).toContain('stroke="url(#lp-grad-t)"');
    expect(svg).toContain('class="lp-between"');
    expect(svg).toContain('class="lp-orbit"');
    expect(svg).toContain('fill="#e0a422"');
    expect(svg).toContain('>One round</text>');
    expect(svg).toContain('>In the meeting</text>');
    expect(svg).toContain('>Between meetings</text>');
    expect(svg).toContain('aria-labelledby="t-t"');
    // Two drawings on one page don't share a gradient id.
    expect(loopSvg('u')).toContain('id="lp-grad-u"');
  });
});

describe('stage_shown check', () => {
  const ev = (type: string, data: unknown, n: number): TraceEvent =>
    ({ type, data, ts: `2026-10-30T10:00:0${n}Z`, role: 'host', run_id: 'r' }) as TraceEvent;
  const events = [
    ev('stage.show', { item: { kind: 'agenda' } }, 0),
    ev('transcript.line', { line_id: 'L1', speaker: 'person', text: 'how does this work?' }, 1),
    ev('transcript.line', { line_id: 'L1', speaker: 'host', text: 'In rounds.' }, 2),
    ev('stage.show', { item: { kind: 'explainer' } }, 3),
    ev('transcript.line', { line_id: 'L2', speaker: 'person', text: 'ok' }, 4),
  ];

  it('finds the item in answer to the line', () => {
    expect(stageShown(events, 'explainer', 'L1').at).toBeDefined();
    expect(stageShown(events, 'explainer').at).toBeDefined();
  });

  it('fails when it came a turn late, or never', () => {
    expect(stageShown(events, 'explainer', 'L2').at).toBeUndefined();
    const r = stageShown(events, 'slide', 'L1');
    expect(r.at).toBeUndefined();
    expect(r.shown).toEqual(['agenda', 'explainer']);
  });
});
