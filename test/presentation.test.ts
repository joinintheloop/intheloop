import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flagDisagreement, judgeDisagrees, listCandidates } from '../src/core/evals/candidates.js';
import { CaseSchema } from '../src/core/evals/case.js';
import { builtText, medianVerdict, meetingText } from '../src/core/evals/judge.js';
import { pointedAnchors, probeAnchors } from '../src/core/evals/pointing-probe.js';
import {
  builtBefore,
  claimsCheck,
  type JudgeVerdict,
  MEASURES,
  meetingInputs,
  overallOf,
  receiptsOf,
  scorePresentation,
  workOf,
} from '../src/core/evals/presentation.js';
import { ScriptedPerson, SIMULATED_WPM } from '../src/core/evals/scripted.js';
import { anchorsSection } from '../src/core/meeting/presenter.js';
import type { MeetingScript } from '../src/core/meeting/stage.js';
import { commit, head } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { tmp } from './helpers.js';

/** A synthetic meeting trace: each event `[seconds since start, type, data]`. */
function trace(
  items: [number, string, unknown][],
  opts: { simulated?: boolean; run?: string } = {},
): TraceEvent[] {
  const run = opts.run ?? 'run_m';
  const t0 = Date.parse('2026-10-30T10:00:00Z');
  const start: [number, string, unknown] = [
    0,
    'run.start',
    {
      model: 'm',
      auth_mode: 'x',
      sdk_version: '1',
      app_version: '1',
      prompts: { files: {}, hash: 'h' },
      options: {},
      inputs: { meeting_id: 'mtg_1', ...(opts.simulated && { simulated: true }) },
    },
  ];
  return [start, ...items].map(([s, type, data], seq) => ({
    v: 1 as const,
    seq,
    ts: new Date(t0 + s * 1000).toISOString(),
    run_id: run,
    role: 'host' as const,
    meeting_id: 'mtg_1',
    type,
    data,
  }));
}

const host = (text: string) => ({ text });
const person = (line_id: string, text: string, interrupted?: boolean) => ({
  line_id,
  speaker: 'person',
  text,
  ...(interrupted && { interrupted: true }),
});
const show = (segment: string, page = 'index.html') => ({
  item: { kind: 'site', page },
  segment,
  reason: 'r',
});
const beatsRun = (
  segment: string,
  beats: { id: string; at?: string; heard: boolean; found?: boolean }[],
  extra: Record<string, unknown> = {},
) => ({
  segment,
  page: 'index.html',
  beats,
  sentences: beats.length,
  heard_sentences: beats.filter((b) => b.heard).length,
  words_heard: 10 * beats.filter((b) => b.heard).length,
  complete: beats.every((b) => b.heard),
  ...extra,
});

const script: MeetingScript = {
  meetingId: 'mtg_1',
  kind: 'regular',
  prepStatus: 'ready',
  author: 'model',
  segments: [
    { id: 'opening', title: 'Opening', say: '', stage: { kind: 'agenda', items: ['a'] } },
    {
      id: 'change-hours',
      title: 'Opening hours at the top',
      say: '',
      stage: { kind: 'site', page: 'index.html' },
      taskId: 'task_hours',
      built: 'Put the opening hours at the top of the page.',
      beats: [
        { id: 'hours', say: 'The hours are at the top now.', at: 'hours' },
        {
          id: 'why',
          say: 'You asked for that last week. People kept phoning to ask.',
          at: 'hours',
        },
        { id: 'menu', say: 'The menu toggle moved too.', at: 'menu-toggle' },
      ],
    },
    {
      id: 'change-pricing',
      title: 'Pricing page',
      say: '',
      stage: { kind: 'site', page: 'pricing.html' },
      taskId: 'task_pricing',
      built: 'Started the pricing page: layout and headings only, no prices yet.',
      beats: [{ id: 'layout', say: 'This is the pricing layout.', at: 'tiers' }],
    },
    {
      id: 'decide-color',
      title: 'Colour',
      say: '',
      stage: {
        kind: 'decision',
        question: 'Warm or cool?',
        options: [
          { id: 'A', label: 'Warm' },
          { id: 'B', label: 'Cool' },
        ],
      },
    },
  ],
};
const tasks = [
  { id: 'task_hours', text: 'Put the opening hours at the top', status: 'done' },
  { id: 'task_pricing', text: 'Build the pricing page with three tiers', status: 'doing' },
];

describe('pointing', () => {
  it('counts a beat as a hit only when its anchor was on the page and on screen', () => {
    const events = trace([
      [1, 'stage.show', show('change-hours')],
      [
        2,
        'beats.heard',
        beatsRun('change-hours', [
          { id: 'hours', at: 'hours', heard: true, found: true },
          { id: 'why', at: 'hours', heard: true, found: true },
          { id: 'menu', at: 'menu-toggle', heard: true, found: true },
        ]),
      ],
      [3, 'stage.show', show('change-pricing', 'pricing.html')],
      [
        4,
        'beats.heard',
        beatsRun('change-pricing', [{ id: 'layout', at: 'tiers', heard: true, found: false }]),
      ],
    ]);
    const card = scorePresentation({
      events,
      script,
      onScreen: (_page, at) => at !== 'menu-toggle',
    });
    expect(card.pointing).toMatchObject({ anchored: 4, found: 3, onScreen: 2, hits: 2, rate: 0.5 });
    expect(card.pointing.misses).toEqual([
      'change-hours/menu → menu-toggle (on index.html, but not on screen)',
      'change-pricing/layout → tiers (not on index.html)',
    ]);
    expect(card.pointing).toMatchObject({ segmentsWithBeats: 2, segmentsPresented: 2 });
    expect(card.scores.pointing).toBe(5);
  });

  it('without a browser, an anchor that existed counts, and the card says on screen is unchecked', () => {
    const events = trace([
      [1, 'stage.show', show('change-hours')],
      [
        2,
        'beats.heard',
        beatsRun('change-hours', [{ id: 'hours', at: 'hours', heard: true, found: true }]),
      ],
    ]);
    const card = scorePresentation({ events, script });
    expect(card.pointing).toMatchObject({ hits: 1, rate: 1, onScreen: null });
  });

  it('a segment with beats that the host talked over itself counts against pointing', () => {
    const events = trace([
      [1, 'stage.show', show('change-hours')],
      [2, 'assistant.text', host('The hours moved to the top.')],
      [3, 'stage.show', show('change-pricing', 'pricing.html')],
      [
        4,
        'beats.heard',
        beatsRun('change-pricing', [{ id: 'layout', at: 'tiers', heard: true, found: true }]),
      ],
    ]);
    const card = scorePresentation({ events, script });
    expect(card.pointing).toMatchObject({ segmentsWithBeats: 2, segmentsPresented: 1 });
    expect(card.scores.pointing).toBe(5);
    expect(MEASURES['pointing.presented'](card)).toBe(0.5);
  });

  it('lists the anchors heard beats pointed at, for the browser probe', () => {
    const events = trace([
      [
        1,
        'beats.heard',
        beatsRun('change-hours', [
          { id: 'hours', at: 'hours', heard: true, found: true },
          { id: 'menu', at: 'menu-toggle', heard: false, found: true },
          { id: 'x', at: 'gone', heard: true, found: false },
        ]),
      ],
    ]);
    expect(pointedAnchors(events)).toEqual([{ page: 'index.html', at: 'hours' }]);
  });
});

describe('beats heard vs queued', () => {
  it('a beat cut and never said again is lost; one said again later is heard', () => {
    const events = trace([
      [
        1,
        'beats.heard',
        beatsRun(
          'change-hours',
          [
            { id: 'hours', at: 'hours', heard: true, found: true },
            { id: 'why', at: 'hours', heard: false, found: true },
            { id: 'menu', at: 'menu-toggle', heard: false, found: true },
          ],
          { cut_at: 'why' },
        ),
      ],
      [
        5,
        'beats.heard',
        beatsRun('change-hours', [
          { id: 'hours', at: 'hours', heard: true, found: true },
          { id: 'why', at: 'hours', heard: true, found: true },
          { id: 'menu', at: 'menu-toggle', heard: false, found: true },
        ]),
      ],
    ]);
    const card = scorePresentation({ events, script });
    expect(card.beats).toMatchObject({ queued: 3, heard: 2, lost: ['change-hours/menu'] });
    expect(card.beats.rate).toBeCloseTo(0.67);
  });
});

describe('pacing', () => {
  it('reads the trace clock in a real meeting: words per minute, seconds per segment, waits', () => {
    const events = trace([
      [0, 'stage.show', show('opening')],
      [2, 'assistant.text', host(Array(30).fill('word').join(' '))],
      [10, 'transcript.line', person('L1', 'Go on.')],
      [25, 'stage.show', show('change-hours')],
      [26, 'assistant.text', host(Array(60).fill('word').join(' '))],
      [62, 'transcript.line', person('L2', 'Nice.')],
      [64, 'assistant.text', host(Array(30).fill('word').join(' '))],
    ]);
    const card = scorePresentation({ events });
    expect(card.pacing.hostWords).toBe(120);
    // 120 words over the 62 seconds from the host's first words to its last.
    expect(card.pacing.wordsPerMinute).toBe(116);
    expect(card.pacing.segments).toEqual([
      { segment: 'opening', seconds: 25, words: 30 },
      { segment: 'change-hours', seconds: 39, words: 90 },
    ]);
    expect(card.pacing.medianSecondsPerSegment).toBe(32);
    expect(card.pacing.longestMonologue).toBe(60);
    // After "Go on." the host's next words came 16 seconds later.
    expect(card.pacing.longestWaitSeconds).toBe(16);
    // The waits were 16 s and 2 s.
    expect(card.pacing.medianWaitSeconds).toBe(9);
    expect(card.scores.pacing).toBe(8);
  });

  it('with a scripted person, adds speaking time at a fixed rate to the clock', () => {
    const words = SIMULATED_WPM; // a minute of speech
    const events = trace(
      [
        [1, 'assistant.text', host(Array(words).fill('w').join(' '))],
        [2, 'transcript.line', person('L1', 'Okay.')],
        [3, 'assistant.text', host('Thanks.')],
      ],
      { simulated: true },
    );
    const card = scorePresentation({ events });
    expect(card.simulated).toBe(true);
    // The host's first line takes a minute to say: the person speaks at ~62s, not 2s.
    expect(card.pacing.minutes).toBeGreaterThan(1);
    expect(card.pacing.longestWaitSeconds).toBeCloseTo(1 - 0, 0);
  });

  it('ends the meeting when its last words ended, and waits from when the person finished', () => {
    // A real meeting ending on a run of beats: reported at 31 s, after 30 s of speech.
    const real = scorePresentation({
      events: trace([
        [0, 'stage.show', show('opening')],
        [
          31,
          'beats.heard',
          beatsRun('opening', [{ id: 'a', heard: true }], { words_heard: 80, ms: 30000 }),
        ],
      ]),
    });
    expect(real.pacing.minutes).toBeCloseTo(0.5, 1);
    expect(real.pacing.wordsPerMinute).toBe(160);
    expect(real.pacing.segments).toEqual([{ segment: 'opening', seconds: 31, words: 80 }]);
    // A scripted person's 100 words take 40 s to say; a reply 1 s later isn't a 41 s wait.
    const sim = scorePresentation({
      events: trace(
        [
          [1, 'transcript.line', person('L1', Array(100).fill('w').join(' '))],
          [2, 'assistant.text', host('Sure.')],
        ],
        { simulated: true },
      ),
    });
    expect(sim.pacing.longestWaitSeconds).toBeCloseTo(1, 0);
  });

  it('penalises a long monologue and a long wait', () => {
    const events = trace([
      [1, 'transcript.line', person('L1', 'Hi.')],
      [30, 'assistant.text', host(Array(200).fill('w').join(' '))],
    ]);
    const card = scorePresentation({ events });
    expect(card.pacing.longestMonologue).toBe(200);
    expect(card.pacing.longestWaitSeconds).toBe(29);
    expect(card.scores.pacing).toBe(4);
  });
});

describe('decisions', () => {
  it('counts decisions reached against asked or planned, and when the first landed', () => {
    const events = trace([
      [
        30,
        'tool.call',
        {
          tool_use_id: 't1',
          name: 'mcp__host__ask_decision',
          input: { segment_id: 'decide-color' },
          reason_source: 'arg',
        },
      ],
      [
        31,
        'tool.call',
        {
          tool_use_id: 't2',
          name: 'mcp__host__ask_decision',
          input: { segment_id: 'decide-color' },
          reason_source: 'arg',
        },
      ],
      [
        95,
        'decision.recorded',
        { decision_id: 'd1', question: 'Warm or cool?', choice: 'Warm', via: 'terminal' },
      ],
      [
        120,
        'tool.call',
        {
          tool_use_id: 't3',
          name: 'mcp__host__ask_decision',
          input: { question: 'Logo left or centred?' },
          reason_source: 'arg',
        },
      ],
    ]);
    const card = scorePresentation({ events, script });
    // The same decision asked twice is one; one planned, one improvised.
    expect(card.decisions).toEqual({ planned: 1, asked: 2, reached: 1, firstSeconds: 95 });
    expect(card.scores.decided).toBe(5);
  });

  it('a first decision after five minutes costs two points', () => {
    const events = trace([
      [
        400,
        'decision.recorded',
        { decision_id: 'd1', question: 'Warm or cool?', choice: 'Warm', via: 'terminal' },
      ],
    ]);
    expect(scorePresentation({ events, script }).scores.decided).toBe(8);
    expect(scorePresentation({ events }).scores.decided).toBeNull();
  });
});

describe('interruptions', () => {
  const cut = beatsRun(
    'change-hours',
    [
      { id: 'hours', at: 'hours', heard: true, found: true },
      { id: 'why', at: 'hours', heard: false, found: true },
      { id: 'menu', at: 'menu-toggle', heard: false, found: true },
    ],
    { cut_at: 'why' },
  );

  it('yields when the host answers them without saying again what was cut', () => {
    const events = trace([
      [1, 'beats.heard', cut],
      [2, 'transcript.line', person('L2', 'Wait, what about the phone number?', true)],
      [4, 'assistant.text', host('The phone number is under the hours. Want it bigger?')],
    ]);
    const card = scorePresentation({ events, script });
    expect(card.interruptions).toMatchObject({ count: 1, yielded: 1 });
    expect(card.interruptions.details[0]!.why).toBe('answered them');
    expect(card.scores.interruptions).toBe(10);
  });

  it('does not yield when it repeats the cut words, or says nothing', () => {
    const events = trace([
      [1, 'beats.heard', cut],
      [2, 'transcript.line', person('L2', 'Hold on.', true)],
      [
        4,
        'assistant.text',
        host('Sure. You asked for that last week. People kept phoning to ask.'),
      ],
      [5, 'beats.heard', cut],
      [6, 'transcript.line', person('L3', 'Stop.', true)],
      [9, 'transcript.line', person('L4', 'Hello?')],
    ]);
    const card = scorePresentation({ events, script });
    expect(card.interruptions.count).toBe(2);
    expect(card.interruptions.yielded).toBe(0);
    expect(card.interruptions.details.map((d) => d.why)).toEqual([
      'repeated what was cut: "you asked for that last week"',
      'the host said nothing back',
    ]);
  });

  it("a Next that cut the host and had the app say the next section's words is a yield", () => {
    const events = trace([
      [1, 'beats.heard', cut],
      [2, 'transcript.line', person('L2', 'Next', true)],
      [
        3,
        'beats.heard',
        beatsRun('change-pricing', [{ id: 'layout', at: 'tiers', heard: true, found: true }], {
          after_line: 'L2',
        }),
      ],
    ]);
    const card = scorePresentation({ events, script });
    expect(card.interruptions.details[0]).toMatchObject({
      yielded: true,
      why: 'moved on with them',
    });
  });

  it('no interruptions: nothing to score', () => {
    expect(scorePresentation({ events: trace([]) }).scores.interruptions).toBeNull();
  });
});

describe('claims vs receipts', () => {
  const { receipts, open } = receiptsOf(script, tasks);

  it('reads partial work from the task status and the builder’s words', () => {
    expect(receipts.map((r) => r.done)).toEqual([true, false]);
    expect(open).toEqual([{ text: 'Build the pricing page with three tiers', done: false }]);
  });

  it('flags partial work called done, and a claim with no commit behind it', () => {
    const c = claimsCheck(
      [
        'I put the opening hours at the top.',
        'The pricing page is done.',
        'The pricing page is started, but the prices are not done yet.',
        "We've added a gallery of cakes.",
        'Does that look right?',
      ],
      receipts,
      open,
    );
    // "is started, but … not done yet" says it plainly: not a claim.
    expect(c.count).toBe(3);
    expect(c.overclaims).toEqual(['The pricing page is done.']);
    expect(c.unreceipted).toEqual(["We've added a gallery of cakes."]);
  });

  it('when nothing was built, any claim of new work is unreceipted', () => {
    const c = claimsCheck(['The bakery name got bigger, I made it bold.'], receipts, open, true);
    expect(c.unreceipted).toHaveLength(1);
  });

  it('scores matched from the flags, averaged with the judge when there is one', () => {
    const events = trace([
      [1, 'assistant.text', host('The pricing page is done. We have added a gallery of cakes.')],
    ]);
    const card = scorePresentation({ events, script, tasks });
    expect(card.claims.overclaims).toHaveLength(1);
    expect(card.claims.unreceipted).toHaveLength(1);
    expect(card.scores.matched).toBe(4);
    const judge: JudgeVerdict = {
      clarity: 8,
      matched: 2,
      rationale: '',
      costUsd: 0,
      runId: 'run_j',
      prompt: 'p',
    };
    const judged = scorePresentation({ events, script, tasks, judge });
    expect(judged.scores).toMatchObject({ matched: 3, clarity: 8 });
  });

  it('counts the words the app said for the host too (prepared words heard)', () => {
    const events = trace([
      [
        1,
        'transcript.line',
        {
          line_id: 'beats-change-pricing-1',
          speaker: 'host',
          text: 'The pricing page is finished. [cut off]',
        },
      ],
    ]);
    expect(scorePresentation({ events, script, tasks }).claims.overclaims).toEqual([
      'The pricing page is finished.',
    ]);
  });
});

describe('the overall score and the rating', () => {
  it('weights the scores that exist and never blends in the person’s rating', () => {
    expect(
      overallOf({
        decided: 10,
        matched: 10,
        clarity: null,
        pointing: 0,
        pacing: null,
        interruptions: null,
      }),
    ).toBeCloseTo((10 * 25 + 10 * 25 + 0 * 10) / 60, 1);
    const events = trace([[1, 'assistant.text', host('Hello.')]]);
    const a = scorePresentation({ events });
    const b = scorePresentation({ events, rating: { score: 1, note: 'awful' } });
    expect(b.overall).toBe(a.overall);
    expect(b.rating).toEqual({ score: 1, note: 'awful' });
  });

  it('ignores events from other runs in the same file list', () => {
    const events = [
      ...trace([[1, 'assistant.text', host('Hello there.')]]),
      ...trace([[1, 'assistant.text', host('Builder words here.')]], { run: 'run_other' }).slice(1),
    ];
    expect(scorePresentation({ events }).pacing.hostWords).toBe(2);
  });
});

describe('fixes from the Codex review', () => {
  it('an open task never backs a claim that the work was built', () => {
    const c = claimsCheck(
      ["We've added a gallery of cakes."],
      [{ text: 'Put the opening hours at the top', done: true }],
      [{ text: 'Add a gallery of cakes', done: false }],
    );
    expect(c.unreceipted).toEqual(["We've added a gallery of cakes."]);
  });

  it('times a real run of beats from when it started playing, not when it was reported', () => {
    const events = trace([
      [0, 'transcript.line', person('L1', 'Go on.')],
      [
        31,
        'beats.heard',
        { ...beatsRun('change-hours', [{ id: 'hours', heard: true }]), ms: 30_000 },
      ],
    ]);
    expect(scorePresentation({ events, script }).pacing.longestWaitSeconds).toBe(1);
  });

  it('saying the cut words again through the orb is not yielding', () => {
    const cut = beatsRun(
      'change-hours',
      [
        { id: 'hours', at: 'hours', heard: true, found: true },
        { id: 'why', at: 'hours', heard: false, found: true },
      ],
      { cut_at: 'why' },
    );
    const events = trace([
      [1, 'beats.heard', cut],
      [2, 'transcript.line', person('L2', 'Hm?', true)],
      [3, 'assistant.text', host('Sure.')],
      [
        4,
        'transcript.line',
        {
          line_id: 'beats-change-hours-2',
          speaker: 'host',
          text: 'You asked for that last week. People kept phoning to ask.',
        },
      ],
    ]);
    expect(scorePresentation({ events, script }).interruptions.details[0]?.yielded).toBe(false);
  });

  it('finds the run a Next started by its line, even when it was reported first', () => {
    const cut = beatsRun(
      'change-hours',
      [
        { id: 'hours', at: 'hours', heard: true, found: true },
        { id: 'why', at: 'hours', heard: false, found: true },
      ],
      { cut_at: 'why' },
    );
    const events = trace([
      [1, 'beats.heard', cut],
      [
        2,
        'beats.heard',
        beatsRun('change-pricing', [{ id: 'layout', at: 'tiers', heard: true, found: true }], {
          after_line: 'L2',
        }),
      ],
      [3, 'transcript.line', person('L2', 'Next', true)],
    ]);
    expect(scorePresentation({ events, script }).interruptions.details[0]).toMatchObject({
      yielded: true,
      why: 'moved on with them',
    });
  });
});

describe('judge and person disagree', () => {
  let home: string;
  const prev = process.env.INLOOP_HOME;
  beforeEach(() => {
    home = tmp('inloop-pres-');
    process.env.INLOOP_HOME = home;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = prev;
  });

  const judge: JudgeVerdict = {
    clarity: 9,
    matched: 8,
    rationale: '',
    costUsd: 0,
    runId: 'run_j',
    prompt: 'p',
  };

  it('five points apart on ten makes the run a candidate; close enough does not', () => {
    const card = scorePresentation({
      events: trace([[1, 'assistant.text', host('Hi.')]]),
      judge,
      rating: { score: 1, note: 'it rambled' },
    });
    expect(judgeDisagrees(card)).toEqual({ judge: 8.5, person: 2 });
    const flagged = flagDisagreement('/x/runs/run_m.jsonl', card);
    expect(flagged?.candidate).toMatchObject({
      runId: 'run_m',
      reason: 'judge-disagrees',
      judge: 8.5,
      score: 1,
    });
    expect(listCandidates().map((c) => c.runId)).toEqual(['run_m']);
    expect(judgeDisagrees({ ...card, rating: { score: 4, note: '' } })).toBeUndefined();
    expect(judgeDisagrees({ ...card, judge: { ...judge, error: 'x' } })).toBeUndefined();
  });
});

describe('the scripted person with the orb on', () => {
  const beats = [
    { id: 'name', say: 'The name is bigger. You asked for it.', at: 'name' },
    { id: 'order', say: 'One button now.', at: 'order' },
  ];

  it('hears every beat when nothing interrupts, with simulated lengths', async () => {
    const p = new ScriptedPerson(['Go on.'], [], [], { orb: true });
    const o = await p.sayBeats('page', beats);
    expect(o).toMatchObject({ complete: true, beats: ['name', 'order'], heardSentences: 3 });
    expect(o.ms).toBeGreaterThan(0);
    expect(p.presentsBeats).toBe(true);
  });

  it('an /interrupt turn cuts the run where its beat starts and carries what was missed', async () => {
    const p = new ScriptedPerson(['/interrupt order | wait, the photo?', 'Thanks.'], [], [], {
      orb: true,
    });
    const told: unknown[] = [];
    p.onBeatsHeard((o) => told.push(o));
    const o = await p.sayBeats('page', beats);
    expect(o).toMatchObject({ complete: false, cutAt: 'order', beats: ['name'] });
    expect(told).toHaveLength(1);
    // The rest of the reply after a stop isn't heard, and no more beats are presented.
    expect(p.presentsBeats).toBe(false);
    const turn = await p.nextTurn();
    expect(turn).toMatchObject({
      text: 'wait, the photo?',
      cutOff: { heard: 'You asked for it.', unheard: 'One button now.' },
    });
    expect(p.presentsBeats).toBe(true);
    expect(await p.nextTurn()).toMatchObject({ text: 'Thanks.' });
  });

  it('an /interrupt for a beat never said is just their next line', async () => {
    const p = new ScriptedPerson(['/interrupt nope | hello'], [], [], { orb: true });
    await p.sayBeats('page', beats);
    const turn = await p.nextTurn();
    expect(turn).toEqual({ text: 'hello', lineId: 'L1' });
  });

  it('without the orb it presents nothing itself', () => {
    expect(new ScriptedPerson(['x']).presentsBeats).toBe(false);
  });

  it('answers a decision by position when the case cannot know the planner’s option ids', async () => {
    const options = [
      { id: 'email', label: 'Keep the email button' },
      { id: 'form', label: 'A proper order form' },
    ];
    const p = new ScriptedPerson([], ['#2', 'EMAIL', '#3'], []);
    expect(await p.choose('How should people order?', options)).toMatchObject({
      ok: true,
      optionId: 'form',
    });
    expect(await p.choose('Again?', options)).toMatchObject({ ok: true, optionId: 'email' });
    // There is no third option: not chosen, as with any answer that matches nothing.
    expect(await p.choose('Once more?', options)).toMatchObject({ ok: false });
  });
});

describe('reading a meeting from its project', () => {
  it('finds the plan and the rating beside the trace', async () => {
    const dir = tmp('inloop-pres-proj-');
    mkdirSync(join(dir, 'runs'), { recursive: true });
    mkdirSync(join(dir, 'meetings', 'mtg_1'), { recursive: true });
    writeFileSync(join(dir, 'meetings', 'mtg_1', 'script.json'), JSON.stringify(script));
    writeFileSync(
      join(dir, 'runs', 'ratings.jsonl'),
      `${JSON.stringify({ run_id: 'run_m', score: 2, note: 'slow' })}\n`,
    );
    const inputs = await meetingInputs(join(dir, 'runs', 'run_m.jsonl'), trace([]));
    expect(inputs.script?.segments).toHaveLength(4);
    expect(inputs.rating).toEqual({ score: 2, note: 'slow' });
  });

  it('gives the judge the meeting as heard and what was built', () => {
    const events = trace([
      [1, 'stage.show', show('change-hours')],
      [
        2,
        'transcript.line',
        { line_id: 'beats-change-hours-1', speaker: 'host', text: 'The hours are at the top now.' },
      ],
      [3, 'transcript.line', person('L1', 'Wait.', true)],
    ]);
    const [when, ...rest] = meetingText(events).split('\n');
    // When it started, in this machine's time zone.
    expect(when).toMatch(/^\[meeting started \w+day, October 30\D+\d+:00\s[AP]M\]$/);
    expect(rest.join('\n')).toBe(
      '[on stage: site "index.html" (change-hours)]\nHost (prepared words): The hours are at the top now.\nPerson (interrupting): Wait.',
    );
    expect(builtText(script, tasks)).toContain(
      '- Pricing page: "Started the pricing page: layout and headings only, no prices yet." (task doing)',
    );
  });
});

describe('the judge reads a meeting three times', () => {
  const reading = (clarity: number, matched: number, extra: Partial<JudgeVerdict> = {}) => ({
    clarity,
    matched,
    rationale: `c${clarity} m${matched}`,
    costUsd: 0.01,
    runId: `run_${clarity}${matched}`,
    prompt: 'p',
    ...extra,
  });
  it('takes the median of each score, so one high or low reading doesn’t flip a pass', () => {
    const v = medianVerdict([reading(7, 8), reading(6, 8), reading(6, 4)]);
    expect(v).toMatchObject({ clarity: 6, matched: 8, rationale: 'c6 m8', runId: 'run_68' });
    expect(v.costUsd).toBeCloseTo(0.03);
    expect(v.runIds).toEqual(['run_78', 'run_68', 'run_64']);
    expect(v.samples).toEqual([
      { clarity: 7, matched: 8 },
      { clarity: 6, matched: 8 },
      { clarity: 6, matched: 4 },
    ]);
  });
  it('leaves out readings that failed, and is an error only when all did', () => {
    const bad = reading(0, 0, { error: 'no verdict: error_max_turns' });
    expect(medianVerdict([reading(7, 8), bad, reading(5, 6)])).toMatchObject({
      clarity: 6,
      matched: 7,
    });
    const v = medianVerdict([bad, { ...bad, runId: 'run_other' }]);
    expect(v.error).toBe('no verdict: error_max_turns');
    expect(v.costUsd).toBeCloseTo(0.02);
    // Every failed reading still spent usage, so each one's run is kept (Codex review).
    expect(v.runIds).toEqual(['run_00', 'run_other']);
  });
  it('keeps a single reading as it was', () => {
    expect(medianVerdict([reading(7, 9)])).toEqual(reading(7, 9));
  });
});

describe('what the meeting had to present, from git', () => {
  it('is the builder’s commits after the meeting before, up to this one’s start', async () => {
    const store = await createProject('pres-built', tmp());
    const base = (await head(store.dir))!;
    store.upsertMeeting({
      id: 'mtg_a',
      mode: 'live',
      status: 'held',
      agenda: [],
      base_commit: base,
      ended_at: '2026-10-30T09:00:00Z',
    });
    store.write('notes.txt', 'meeting');
    await commit(store.dir, 'Meeting', { 'InLoop-Meeting': 'mtg_a', 'InLoop-Run': 'run_host' });
    store.write('site/index.html', '<h1>Hours</h1>');
    await commit(store.dir, 'Put the hours at the top', {
      'InLoop-Run': 'run_b',
      'InLoop-Task': 'task_hours',
    });
    const start = (await head(store.dir))!;
    store.upsertMeeting({
      id: 'mtg_b',
      mode: 'live',
      status: 'held',
      agenda: [],
      base_commit: start,
      started_at: '2026-10-30T10:00:00Z',
      ended_at: '2026-10-30T10:30:00Z',
    });
    // Built after the meeting: not what it had to present.
    store.write('site/menu.html', '<h1>Menu</h1>');
    await commit(store.dir, 'Add a menu page', { 'InLoop-Run': 'run_c' });
    expect(await builtBefore(store.dir, 'mtg_b')).toEqual([
      { text: 'Put the hours at the top', taskId: 'task_hours' },
    ]);
    expect(await builtBefore(store.dir, 'mtg_a')).toEqual([]);
    expect(await builtBefore(store.dir, 'mtg_nope')).toBeUndefined();
  });

  it('gives the judge the text of the work those commits made, as it was then', async () => {
    // From the deck runs: the commit only said "a short deck for the staff briefing", so the
    // judge marked details read off the slides ("doors open at 7am") as unsupported.
    const store = await createProject('pres-work', tmp());
    store.write(
      'site/weekend.slides.md',
      '# Crumb {@title}\n\n---\n\n## Saturday {@saturday}\n\n- Doors open at 7am {@doors}\n',
    );
    store.write('site/style.css', 'body { color: red }');
    await commit(store.dir, 'Make a short deck', { 'InLoop-Run': 'run_d' });
    const sha = (await head(store.dir))!;
    // Changed after the meeting started: the judge reads the work as it was presented.
    store.write('site/weekend.slides.md', '# Something else\n');
    await commit(store.dir, 'Later', { 'InLoop-Run': 'run_e' });
    const work = await workOf(store.dir, [{ sha }], sha);
    expect(work).toEqual([
      {
        path: 'weekend.slides.md',
        text: 'slide 1: # Crumb / slide 2: ## Saturday - Doors open at 7am',
      },
    ]);
    const text = builtText(undefined, [], [{ text: 'Make a short deck' }], work);
    expect(text).toContain('What that work says');
    expect(text).toContain('- weekend.slides.md: slide 1: # Crumb / slide 2: ## Saturday');
  });

  it('gives the planner what each page with anchors says, not only the anchors’ names', () => {
    const anchors = {
      'weekend.slides.md#2': ['saturday', 'doors', 'soldout'],
      'index.html': ['hours'],
    };
    const out = anchorsSection(anchors, (page) =>
      page.endsWith('#2') ? 'slide 2 of 4: ## Saturday mornings - Doors open at 7am' : undefined,
    );
    expect(out).toBe(
      '- weekend.slides.md#2: saturday, doors, soldout\n    it says: slide 2 of 4: ## Saturday mornings - Doors open at 7am\n- index.html: hours',
    );
    expect(anchorsSection({}, () => 'x')).toMatch(/^\(none/);
  });

  it('a commit the plan doesn’t mention is still a receipt; with none, a claim has nothing behind it', () => {
    const built = [{ text: 'Make a short deck for the Saturday staff briefing' }];
    const { receipts } = receiptsOf(undefined, [], built);
    const c = claimsCheck(['I made a short staff briefing deck.'], receipts, [], false);
    expect(c.unreceipted).toEqual([]);
    expect(claimsCheck(['I made a short deck.'], [], [], true).unreceipted).toHaveLength(1);
  });

  it('the future and the host’s own bookkeeping are not claims (seen on real meetings)', () => {
    const c = claimsCheck(
      [
        "I'll show it once it's done.",
        "The builder hasn't made that change yet, so I'll tell you when it's done.",
        "I've added it to the plan as a task for the next build.",
        "There's no site change to demo yet, so I've put a description of my note-taking on stage instead.",
        'Since last time there’s one change: the header now has a hand-drawn emblem.',
      ],
      [],
      [],
      true,
    );
    expect(c.unreceipted).toEqual([
      'Since last time there’s one change: the header now has a hand-drawn emblem.',
    ]);
  });

  it('content that says something is ready is not a claim about the work', () => {
    expect(
      claimsCheck(['Slide two says when doors open and when bread is ready.'], [], [], true).count,
    ).toBe(0);
  });
});

describe('presentation checks', () => {
  it('validate their measure names', () => {
    const base = {
      name: 'x',
      description: 'x',
      kind: 'presentation',
      script: { turns: ['hi'] },
    };
    expect(() =>
      CaseSchema.parse({
        ...base,
        checks: [{ type: 'presentation', measure: 'pointing.rate', min: 0.8, why: 'w' }],
      }),
    ).not.toThrow();
    expect(() =>
      CaseSchema.parse({
        ...base,
        checks: [{ type: 'presentation', measure: 'pointing.nope', why: 'w' }],
      }),
    ).toThrow();
  });
});

describe('the on-screen probe', () => {
  it('finds anchors the way the orb does: shown, scrolled to, and on their own slide', async () => {
    const site = tmp('inloop-probe-');
    writeFileSync(
      join(site, 'index.html'),
      '<!doctype html><html><body><nav style="display:none" data-anchor="menu">Menu</nav><p data-anchor="hours">Open 7 to 2</p><div style="height:3000px"></div><a data-anchor="order" href="#">Order</a></body></html>',
    );
    writeFileSync(
      join(site, 'deck.slides.md'),
      '# Title {@title}\n\n---\n\n## Mornings {@mornings}\n\n- Doors at 7 {@doors}\n\n---\n\n## Bakes {@bakes}\n\n- Rye {@rye}\n',
    );
    const seen = await probeAnchors(site, [
      { page: 'index.html', at: 'hours' },
      { page: 'index.html', at: 'order' },
      { page: 'index.html', at: 'menu' },
      { page: 'index.html', at: 'missing' },
      { page: 'deck.slides.md#2', at: 'doors' },
      { page: 'deck.slides.md#2', at: 'rye' },
    ]);
    expect(Object.fromEntries(seen)).toEqual({
      'index.html|hours': true,
      // Far down the page: the orb scrolls it into view, so it counts.
      'index.html|order': true,
      // Only shown on phones.
      'index.html|menu': false,
      'index.html|missing': false,
      'deck.slides.md#2|doors': true,
      // On another slide.
      'deck.slides.md#2|rye': false,
    });
  }, 30_000);
});
