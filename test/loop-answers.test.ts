import { describe, expect, it } from 'vitest';
import { projectContext } from '../src/core/builder/builder.js';
import { ScriptedPerson } from '../src/core/evals/scripted.js';
import { type HostContext, hostTools, type MeetingState } from '../src/core/meeting/host-tools.js';
import { initialFacts } from '../src/core/meeting/phase.js';
import { MeetingPosition } from '../src/core/meeting/position.js';
import { onboardingScript, prepareMeeting } from '../src/core/meeting/prepare.js';
import { StageItemSchema } from '../src/core/meeting/stage.js';
import { choiceQuestion } from '../src/core/project/loop-answers.js';
import { getLoop, LoopManifestSchema } from '../src/core/project/loops.js';
import { createProject } from '../src/core/project/scaffold.js';
import { testTrace, tmp } from './helpers.js';

// ADR-103: a loop's pick-one questions are cards in the kickoff, and the picks are kept.

describe('a loop question with options', () => {
  it('is a decision card in the kickoff; a question without options stays a hint', () => {
    const script = onboardingScript('mtg_1', getLoop('hobby'));
    const ids = script.segments.map((s) => s.id);
    for (const id of ['often', 'level', 'style', 'homework']) {
      const seg = script.segments.find((s) => s.id === id)!;
      expect(seg.stage.kind, id).toBe('decision');
      expect(StageItemSchema.safeParse(seg.stage).success, id).toBe(true);
    }
    const often = script.segments.find((s) => s.id === 'often')!;
    expect(often.stage.kind === 'decision' && often.stage.options.map((o) => o.id)).toEqual([
      'weekly',
      'twice',
      'fortnight',
    ]);
    // The frequency is code's business, not the card's.
    expect(JSON.stringify(often.stage)).not.toContain('frequency');
    expect(often.say).toMatch(/card/);
    // The cards come after the kickoff's own parts, before the standard.
    expect(ids.indexOf('often')).toBeGreaterThan(ids.indexOf('details'));
    expect(ids.indexOf('homework')).toBeLessThan(ids.indexOf('standard'));
    // Coaching's questions have no options: still asked as ideas.
    const coaching = onboardingScript('mtg_1', getLoop('coaching'));
    expect(coaching.segments.find((s) => s.id === 'goal')?.stage.kind).toBe('text');
  });

  it('refuses options that are too few or share an id', () => {
    const base = {
      id: 'mine',
      label: 'Mine',
      blurb: 'x',
      firstMeeting: { opening: 'Hi', questions: [] as unknown[] },
    };
    const withOptions = (options: unknown[]) => ({
      ...base,
      firstMeeting: { opening: 'Hi', questions: [{ id: 'q1', title: 'Q', ask: 'Q?', options }] },
    });
    expect(LoopManifestSchema.safeParse(withOptions([{ id: 'aa', label: 'A' }])).success).toBe(
      false,
    );
    expect(
      LoopManifestSchema.safeParse(
        withOptions([
          { id: 'aa', label: 'A' },
          { id: 'aa', label: 'B' },
        ]),
      ).success,
    ).toBe(false);
    expect(
      LoopManifestSchema.safeParse(
        withOptions([
          { id: 'aa', label: 'A', frequency: 'weekly' },
          { id: 'bb', label: 'B' },
        ]),
      ).success,
    ).toBe(true);
    expect(choiceQuestion(getLoop('hobby'), 'style')?.options).toHaveLength(4);
    expect(choiceQuestion(getLoop('hobby'), 'goals')).toBeUndefined();
  });

  it('does not ask how often again when it was picked on the start sheet', async () => {
    const store = await createProject('learn', tmp(), { loop: 'hobby', frequency: 'twice a week' });
    const script = await prepareMeeting(store, 'mtg_1');
    const ids = script.segments.map((s) => s.id);
    expect(ids).not.toContain('often');
    expect(ids).toContain('style');
    expect(script.segments[0]?.say).toMatch(/already chose to meet twice a week/);
    // Not picked: asked.
    const fresh = await createProject('learn2', tmp(), { loop: 'hobby' });
    expect((await prepareMeeting(fresh, 'mtg_1')).segments.map((s) => s.id)).toContain('often');
  });
});

describe('a pick on a loop question’s card', () => {
  async function setup(choices: string[]) {
    const home = tmp();
    const trace = testTrace('host', home);
    const store = (await createProject('learn', home, { loop: 'hobby' })).withTrace(trace);
    const script = onboardingScript('mtg_x', store.loop().loop, { role: store.role() });
    const state = {
      phase: 'opening',
      facts: initialFacts(store.planRevision()),
      position: new MeetingPosition(),
      heard: new Map(),
      liveEdits: new Map(),
      pins: new Map(),
      turn: {},
      shown: [],
      presented: new Set(),
      asks: new Map(),
    } as unknown as MeetingState;
    const ctx: HostContext = {
      store,
      trace,
      channel: new ScriptedPerson([], choices, [true]),
      meetingId: 'mtg_x',
      state,
      script,
    };
    const tools = hostTools(ctx);
    const call = async (name: string, args: Record<string, unknown>) => {
      const t = tools.find((x) => x.name === name)!;
      const r = (await t.handler({ reason: 'test', ...args } as never, {} as never)) as {
        content: { text: string }[];
        isError?: boolean;
      };
      return { text: r.content[0]!.text, error: Boolean(r.isError) };
    };
    return { call, store };
  }

  it('sets the cadence from the check-in card and keeps every pick for the builder', async () => {
    const { call, store } = await setup(['twice', 'basics', 'videos', 'small']);
    const often = await call('ask_decision', { segment_id: 'often' });
    expect(often.error).toBe(false);
    expect(often.text).toMatch(/Meetings are now twice a week/);
    expect(often.text).toMatch(/save_loop/);
    expect(store.preferences()['meeting.frequency']).toBe('twice a week');
    for (const id of ['level', 'style', 'homework']) {
      const r = await call('ask_decision', { segment_id: id });
      expect(r.error, id).toBe(false);
      expect(r.text, id).not.toMatch(/Meetings are now/);
    }
    const notes = store.notes().map((n) => n.text);
    expect(notes).toEqual([
      'Check-ins: Twice a week (Smaller lessons, faster progress)',
      "Where you're starting: Some basics (Skip what I know, firm up the rest)",
      'How you like to learn: Videos (Watching someone show it)',
      'Homework: Yes, small (15 to 30 minutes)',
    ]);
    // The decisions are recorded as for any card.
    expect(store.decisions()).toHaveLength(4);
    // The builder reads them in its context, beside the loop's guidance on what to make.
    const context = projectContext(store);
    expect(context).toContain('How you like to learn: Videos');
    expect(context).toContain('Homework: Yes, small');
    expect(context).toMatch(/syllabus\.md/);
    expect(context).toMatch(/lesson-01\.slides\.md/);
    expect(context).toMatch(/never invent one/);
  });

  // Codex review: accepting the suggested manager card dropped the loop's day steps to the
  // manager's small ones, so the first build made the syllabus and stopped before lesson 1.
  it('keeps the loop’s step size when they pick the role it suggests', async () => {
    const { call, store } = await setup(['manager']);
    expect(store.role()).toMatchObject({ role: 'manager', step: 'day', source: 'loop' });
    await call('ask_decision', { segment_id: 'role' });
    expect(store.role()).toMatchObject({ role: 'manager', step: 'day', source: 'set' });
    // Another role brings its own.
    store.setRole({ role: 'intern', quote: 'x', via: 'app' });
    expect(store.role().step).toBe('small');
  });

  it('only acts on the kickoff’s own cards', async () => {
    const { call, store } = await setup(['B']);
    const r = await call('ask_decision', {
      question: 'Which colour?',
      options: [
        { id: 'A', label: 'Red' },
        { id: 'B', label: 'Blue' },
      ],
    });
    expect(r.error).toBe(false);
    expect(store.notes()).toHaveLength(0);
  });
});
