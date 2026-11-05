import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { meetingText } from '../src/core/evals/judge.js';
import { ScriptedPerson } from '../src/core/evals/scripted.js';
import {
  type HostContext,
  hostTools,
  type MeetingState,
  startReview,
  withOptions,
} from '../src/core/meeting/host-tools.js';
import { initialFacts } from '../src/core/meeting/phase.js';
import { MeetingPosition } from '../src/core/meeting/position.js';
import {
  beatsWithPrompt,
  deckGoesOn,
  endsWithQuestion,
  Floor,
  keepNew,
  type Presented,
  responseWhys,
  unsaidWhys,
  withoutUnsaid,
} from '../src/core/meeting/repeats.js';
import { ResponseVoice } from '../src/core/meeting/speech-stream.js';
import type { Beat, MeetingScript, StageItem } from '../src/core/meeting/stage.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { readTrace } from '../src/core/trace/reader.js';
import { pageText } from '../src/core/work/page-text.js';
import { testTrace, tmp } from './helpers.js';

const presented = (words: string): Presented => ({
  segment: 'deck-bakes',
  title: 'What we bake',
  words,
  asks: endsWithQuestion(words),
});

describe('the host says nothing twice (ADR-049)', () => {
  const bakes = presented(
    'Slide three lists the bakes: country loaf, seeded rye and cardamom knot. Do these match what you bake on Saturdays?',
  );

  it('drops a repeat of the prepared words, a second ask, and filler after them', () => {
    // From the deck and page runs: the host said the slide again, asked its question again, or
    // added "Next, the loaves." after the words had asked theirs.
    const r = keepNew(
      'Slide three is what we bake. Next, the loaves. Does that list match what you bake? Anything else?',
      bakes,
    );
    expect(r.kept).toBe('');
    expect(r.unsaid.map((u) => u.why)).toEqual([
      'repeat',
      'after_words',
      'second_ask',
      'second_ask',
    ]);
  });

  it('lets one handing-back question through when the prepared words asked none', () => {
    const morning = presented(
      'Slide two is the Saturday morning plan. It shows when the doors open and when the bread is ready.',
    );
    expect(morning.asks).toBe(false);
    expect(
      unsaidWhys(
        ['Slide two is the morning plan.', 'Good, the hours stay.', 'Anything off?', 'Right?'],
        morning,
      ),
    ).toEqual(['repeat', 'after_words', undefined, 'second_ask']);
    expect(keepNew('Anything off?', undefined).kept).toBe('Anything off?');
  });

  it('drops what the host already said in this response, with or without prepared words', () => {
    // From a deck run: text before queue_question, then the same answer again after it.
    const before =
      "The deck doesn't say. It only states that the bakery sells out by noon most weeks. I don't have a rule for how preorders work when loaves run out, so I'll queue that as a question for you.";
    expect(
      responseWhys(
        [
          "The deck doesn't say, and I don't have a rule for it yet.",
          'I queued the question for the agenda.',
          'Should I move on to slide three?',
        ],
        undefined,
        before,
      ),
    ).toEqual(['repeat', undefined, undefined]);
    // Within one message too; and a new thing is never dropped.
    expect(
      responseWhys(['Hours stay at the top.', 'The hours stay at the top.'], undefined, ''),
    ).toEqual([undefined, 'repeat']);
    expect(responseWhys(['Three cards, then.'], undefined, 'One line under the name.')).toEqual([
      undefined,
    ]);
    // A new number, or a question after its own statement, is a new thing to say (Codex review).
    expect(
      responseWhys(
        ['The morning target is 20 country loaves.', 'The afternoon target is 30 country loaves.'],
        undefined,
        '',
      ),
    ).toEqual([undefined, undefined]);
    expect(
      responseWhys(
        ['The hours stay at the top.', 'Should the hours stay at the top?'],
        undefined,
        '',
      ),
    ).toEqual([undefined, undefined]);
  });

  it('answers an interruption without carrying on with the words that were cut', () => {
    // From a yields run: cut off in the opening, the host answered, then asked the opening's
    // unheard "Where would you like to start?" anyway.
    const unheard =
      'And the three loaves are on the page, with a line about each. Where would you like to start?';
    const cut = { unheard, asked: 'Sorry, wait. Is our phone number on the page anywhere?' };
    expect(
      responseWhys(
        [
          "Yes, it's on the page: Call us, near the bottom.",
          'Hours are at the top now, and the three loaves are on the page.',
          'Where would you like to start?',
        ],
        undefined,
        '',
        cut,
      ),
    ).toEqual([undefined, undefined, 'cut_words']);
    // Asked about what they didn't hear, the answer is said, even in the cut words (Codex review).
    expect(
      responseWhys(['The three loaves are on the page, with a line about each.'], undefined, '', {
        unheard,
        asked: 'Which three loaves?',
      }),
    ).toEqual([undefined]);
  });

  it("adds the segment's planned question to its words, unless they already end with one", () => {
    const beats: Beat[] = [
      { id: 'a', say: 'Slide four splits the jobs.', at: 'roles' },
      { id: 'b', say: 'Maya opens.', at: 'maya' },
    ];
    const withPrompt = beatsWithPrompt({ beats, prompt: 'Are the names right?' });
    expect(withPrompt.map((b) => b.say)).toEqual([
      'Slide four splits the jobs.',
      'Maya opens. Are the names right?',
    ]);
    expect(withPrompt[1]?.at).toBe('maya');
    const asked = [...beats.slice(0, 1), { id: 'b', say: 'Is that right?' }];
    expect(beatsWithPrompt({ beats: asked, prompt: 'Are the names right?' })).toBe(asked);
    expect(beatsWithPrompt({ beats })).toBe(beats);
  });

  it('reads the host as heard: unsaid sentences leave the judge’s text and the checks', () => {
    const ev = (type: string, data: unknown, seq: number): TraceEvent => ({
      v: 1,
      seq,
      ts: new Date(seq * 1000).toISOString(),
      run_id: 'run_x',
      role: 'host',
      type,
      data,
    });
    const events = [
      ev(
        'host.unsaid',
        {
          segment: 'deck-bakes',
          sentences: [{ text: 'Slide three is what we bake.', why: 'repeat' }],
        },
        1,
      ),
      ev('assistant.text', { text: 'Slide three is what we bake. Noted.' }, 2),
      ev(
        'host.unsaid',
        { segment: 'deck-roles', sentences: [{ text: 'Are those right?', why: 'second_ask' }] },
        3,
      ),
      ev('assistant.text', { text: 'Are those right?' }, 4),
      ev('assistant.text', { text: 'Slide three is what we bake.' }, 5),
    ];
    const heard = withoutUnsaid(events);
    expect(heard.map((e) => (e.data as { text: string }).text)).toEqual([
      'Noted.',
      // Only the message it came from loses it; later lines are as said.
      'Slide three is what we bake.',
    ]);
    expect(meetingText(events).split('\n').slice(1)).toEqual([
      'Host: Noted.',
      'Host: Slide three is what we bake.',
    ]);
  });
});

describe('the host’s tools keep one thing at a time (ADR-049)', () => {
  const deckBeats: Beat[] = [
    { id: 'bakes', say: 'Slide three lists the bakes.', at: 'bakes' },
    { id: 'country', say: 'Country loaf first.', at: 'country' },
  ];
  const decision: StageItem = {
    kind: 'decision',
    question: 'Does the deck work as it is?',
    options: [
      { id: 'keep', label: 'Keep it' },
      { id: 'change', label: 'Change it' },
    ],
  };
  const script: MeetingScript = {
    meetingId: 'mtg_x',
    kind: 'regular',
    prepStatus: 'ready',
    author: 'model',
    segments: [
      { id: 'opening', title: 'Today', say: '', stage: { kind: 'agenda', items: ['The deck'] } },
      {
        id: 'deck-title',
        title: 'The deck',
        say: '',
        stage: { kind: 'site', page: 'weekend.slides.md' },
        beats: [{ id: 'title', say: 'This is the Saturday staff deck.', at: 'title' }],
      },
      {
        id: 'deck-bakes',
        title: 'What we bake',
        say: '',
        stage: { kind: 'site', page: 'weekend.slides.md#3' },
        beats: deckBeats,
        prompt: 'Does that list match your Saturdays?',
      },
      {
        id: 'deck-roles',
        title: 'Who does what',
        say: '',
        stage: { kind: 'site', page: 'weekend.slides.md#4' },
        beats: [{ id: 'roles', say: 'Slide four splits the jobs.', at: 'roles' }],
      },
      { id: 'verdict', title: 'The deck', say: '', stage: decision, script: 'Keep the deck?' },
    ],
  } as MeetingScript;

  async function setup(choices: string[] = []) {
    const home = tmp();
    const trace = testTrace('host', home);
    const store = (await createProject('clarity', home)).withTrace(trace);
    const person = new ScriptedPerson([], choices, [true], { orb: true });
    const said: { segment: string; beats: Beat[] }[] = [];
    const spoken: string[] = [];
    let claimed = false;
    const state: MeetingState = {
      phase: 'review',
      facts: initialFacts(store.planRevision()),
      position: new MeetingPosition(),
      heard: new Map(),
      liveEdits: new Map(),
      pins: new Map(),
      turn: {},
      shown: [],
      presented: new Set(),
      asks: new Map(),
    };
    const ctx: HostContext = {
      store,
      trace,
      channel: person,
      meetingId: 'mtg_x',
      state,
      script,
      sayIfSilent: (w) => {
        if (claimed) return false;
        claimed = true;
        spoken.push(w);
        return true;
      },
      sayBeatsIfSilent: (segment, beats) => {
        if (claimed) return false;
        claimed = true;
        said.push({ segment, beats });
        return true;
      },
      // As the session does: the person's answer starts a new exchange.
      afterAnswer: () => {
        claimed = false;
        state.turn = {};
      },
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
    /** The host's next response. */
    const nextResponse = () => {
      claimed = false;
      state.turn = {};
    };
    return { call, state, said, spoken, trace, nextResponse };
  }

  it('says the planned question with the words, and tells the host the turn is the person’s', async () => {
    const { call, said, state } = await setup();
    const r = await call('show_segment', { segment_id: 'deck-bakes' });
    expect(said[0]?.beats.at(-1)?.say).toBe(
      'Country loaf first. Does that list match your Saturdays?',
    );
    expect(r.text).toMatch(/say nothing more in this reply/);
    expect(r.text).not.toMatch(/Now ask/);
    expect(state.turn.presented).toMatchObject({ segment: 'deck-bakes', asks: true });
  });

  it('doesn’t put the opening up twice when the app already did', async () => {
    // The meeting opens on its opening segment the moment it starts (the owner's phone meeting,
    // Nov 1, flashed the site, then the agenda); the host's own show_segment is then a no-op.
    const { call, state, trace } = await setup();
    const opening = script.segments[0]!;
    state.position.move({ kind: 'show', item: opening.stage, segment: 'opening' }, 'app');
    const gen = state.position.get().gen;
    const r = await call('show_segment', { segment_id: 'opening' });
    expect(r).toEqual({ text: 'Already on stage: Today.', error: false });
    expect(state.position.get().gen).toBe(gen);
    // Anything else still goes up, and is the only show recorded.
    await call('show_segment', { segment_id: 'deck-title' });
    expect(state.position.get().segment).toBe('deck-title');
    const shows = readTrace(trace.path).filter((e) => e.type === 'stage.show');
    expect(shows.map((e) => (e.data as { segment?: string }).segment)).toEqual(['deck-title']);
  });

  it('asks nothing after a slide when the deck goes on with the next one (ADR-054)', async () => {
    // From the deck runs: after the title slide's words the host asked "the morning plan, what we
    // bake, or who does what first?" and then walked them in order; after each slide, "Anything
    // to change there?". Mid-deck the next step is the next slide.
    expect(deckGoesOn(script, 'deck-title')).toBe(true);
    expect(deckGoesOn(script, 'deck-bakes')).toBe(true);
    // The last slide before a decision, and anything not in the plan, may still hand back.
    expect(deckGoesOn(script, 'deck-roles')).toBe(false);
    expect(deckGoesOn(script, 'verdict')).toBe(false);
    expect(deckGoesOn(script, 'nope')).toBe(false);
    const { call, state, nextResponse } = await setup();
    const r = await call('show_segment', { segment_id: 'deck-title' });
    expect(r.text).toMatch(/not even a question/);
    expect(state.turn.presented).toMatchObject({ segment: 'deck-title', goesOn: true });
    expect(
      unsaidWhys(
        ['Want the bakes or the roles first?', 'Good.'],
        state.turn.presented as Presented,
      ),
    ).toEqual(['after_words', 'after_words']);
    // Its planned question still goes with the words, and nothing more.
    nextResponse();
    await call('show_segment', { segment_id: 'deck-bakes' });
    expect(state.turn.presented).toMatchObject({ asks: true });
    expect(state.turn.presented?.goesOn).toBeUndefined();
    // After the last slide the host may hand back with one question.
    nextResponse();
    const last = await call('show_segment', { segment_id: 'deck-roles' });
    expect(last.text).toMatch(/one short question/);
  });

  it('moves the meeting from the opening to review when the work goes up (ADR-050)', async () => {
    // From the deck runs: the host walked all four slides and never called advance_phase, so the
    // meeting ended "in the opening". Putting the work up is the review; the app moves it.
    const { call, state, trace, nextResponse } = await setup(['#1']);
    state.phase = 'opening';
    state.facts.agendaShown = true;
    // A decision isn't the work: the meeting stays where it is.
    await call('ask_decision', { segment_id: 'verdict' });
    expect(state.phase).toBe('opening');
    nextResponse();
    await call('show_segment', { segment_id: 'deck-bakes' });
    expect(state.phase).toBe('review');
    const moves = readTrace(trace.path).filter((e) => e.type === 'phase.transition');
    expect(moves.map((e) => e.data)).toEqual([
      expect.objectContaining({ from: 'opening', to: 'review', accepted: true, forced: true }),
    ]);
    // Later moves are the host's own: nothing moves it back or on.
    state.phase = 'feedback';
    nextResponse();
    await call('show_segment', { segment_id: 'deck-roles' });
    expect(state.phase).toBe('feedback');
  });

  it('leaves the opening alone for the opening itself and before anything is on stage', () => {
    const state = { phase: 'opening', facts: initialFacts('r') } as MeetingState;
    const trace = testTrace('host', tmp());
    const page: StageItem = { kind: 'site', page: 'index.html' };
    // Nothing shown yet: review isn't possible, so nothing moves.
    expect(startReview(state, trace, page, 'change-1', 'test')).toBe(false);
    state.facts.agendaShown = true;
    expect(startReview(state, trace, page, 'opening', 'test')).toBe(false);
    expect(startReview(state, trace, { kind: 'agenda', items: ['A'] }, undefined, 'test')).toBe(
      false,
    );
    expect(state.phase).toBe('opening');
    expect(startReview(state, trace, page, undefined, 'test')).toBe(true);
    expect(state.phase).toBe('review');
  });

  it('won’t put a second segment or a decision up in the same reply', async () => {
    const { call, said, state, nextResponse } = await setup(['#1']);
    await call('show_segment', { segment_id: 'deck-bakes' });
    const next = await call('show_segment', { segment_id: 'deck-roles' });
    expect(next.error).toBe(true);
    expect(next.text).toMatch(/person's turn next/);
    expect((await call('ask_decision', { segment_id: 'verdict' })).error).toBe(true);
    expect(state.position.get().item).toMatchObject({ page: 'weekend.slides.md#3' });
    expect(said).toHaveLength(1);
    nextResponse();
    expect((await call('show_segment', { segment_id: 'deck-roles' })).error).toBe(false);
    expect(state.shown).toEqual(['deck-bakes', 'deck-roles']);
  });

  it('doesn’t say a segment’s words again when it is shown again', async () => {
    const { call, said, state, nextResponse } = await setup();
    await call('show_segment', { segment_id: 'deck-bakes' });
    state.presented.add('deck-bakes'); // the session marks it once the words were heard
    nextResponse();
    const again = await call('show_segment', { segment_id: 'deck-bakes' });
    expect(said).toHaveLength(1);
    expect(again.text).toMatch(/On stage again.*don't present it again/);
    expect(state.position.get().item).toMatchObject({ page: 'weekend.slides.md#3' });
  });

  it('asks a planned decision once: one card, its own words, and never again once decided', async () => {
    const { call, trace, state, nextResponse } = await setup(['#1', '#1']);
    await call('show_segment', { segment_id: 'verdict' });
    // The host words it its own way: still the planned decision, and not put up twice.
    const r = await call('ask_decision', {
      question: 'Does the staff deck work as it is, or should it change?',
      options: [
        { id: 'A', label: 'Keep' },
        { id: 'B', label: 'Change' },
      ],
    });
    expect(r.text).toMatch(/chose keep/);
    const shows = readTrace(trace.path).filter((e) => e.type === 'stage.show');
    expect(shows).toHaveLength(1);
    expect(state.asks.get('verdict')).toMatchObject({ choice: 'keep: Keep it', asked: 1 });
    // After their answer, the app may say the next thing's words again.
    expect((await call('show_segment', { segment_id: 'deck-roles' })).text).toMatch(
      /being said for you/,
    );
    nextResponse();
    const again = await call('ask_decision', { segment_id: 'verdict' });
    expect(again.error).toBe(true);
    expect(again.text).toMatch(/Already decided/);
  });

  it('asks the host’s own question when it is about something else (Codex review)', async () => {
    const { call, nextResponse } = await setup(['#1']);
    await call('show_segment', { segment_id: 'verdict' });
    nextResponse();
    const r = await call('ask_decision', {
      question: 'Does the photo work?',
      options: [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' },
      ],
    });
    expect(r.text).toMatch(/chose yes/);
  });

  it('keeps what the person said instead of picking, as a line of the meeting', async () => {
    // From the decides runs: "the warm one, I guess" wasn't in the trace, so the judge read the
    // re-ask as the same question twice with nothing between.
    const { call, trace } = await setup(['the warm one, I guess', '#1']);
    await call('ask_decision', { segment_id: 'verdict' });
    const lines = readTrace(trace.path).filter((e) => e.type === 'transcript.line');
    expect(lines.map((e) => e.data)).toContainEqual({
      line_id: 'answer-1',
      speaker: 'person',
      text: 'the warm one, I guess',
    });
    expect(meetingText(readTrace(trace.path))).toContain('Person: the warm one, I guess');
  });

  it('leaves an unanswered decision open after two asks', async () => {
    const { call, state, nextResponse } = await setup([]);
    const first = await call('ask_decision', { segment_id: 'verdict' });
    expect(first.text).toMatch(/If they moved on, answer them and leave it open/);
    nextResponse();
    await call('ask_decision', { segment_id: 'verdict' });
    nextResponse();
    const third = await call('ask_decision', { segment_id: 'verdict' });
    expect(third.text).toMatch(/Asked twice already/);
    expect(state.asks.get('verdict')).toMatchObject({ asked: 2 });
  });

  it('says a decision’s options aloud with its question, when they are short', () => {
    expect(
      withOptions('Which first?', [
        { label: 'Hours' },
        { label: 'Loaves' },
        { label: 'Preorder.' },
      ]),
    ).toBe('Which first? Hours, Loaves, or Preorder.');
    expect(withOptions('Keep it?', [{ label: 'keep it' }, { label: 'change it' }])).toBe(
      'Keep it? Keep it or change it.',
    );
    const long = Array(13).fill('word').join(' ');
    expect(withOptions('Q?', [{ label: long }, { label: long }])).toBe('Q?');
  });

  it('says the recap when the host hasn’t, so a confirmation is never to nothing', async () => {
    const { call, spoken, state } = await setup();
    state.phase = 'close'; // the recap is asked for in close only (#70's confirmation gate)
    await call('request_confirmation', { summary: 'Keep the deck. Next: the hours banner.' });
    expect(spoken).toEqual(['Keep the deck. Next: the hours banner.']);
  });
});

describe('a short lead-in before the orb presents (ADR-049)', () => {
  it('lets the host acknowledge in a few words first, but not present the segment itself', () => {
    const v = new ResponseVoice(() => undefined);
    v.start();
    v.spoke('Good, the hours stay.');
    expect(v.claim(12)).toBe(true);
    expect(v.claim(12)).toBe(false);
    v.start();
    v.spoke(
      'Slide three lists the bakes: country loaf, seeded rye and the cardamom knot, all three.',
    );
    expect(v.claim(12)).toBe(false);
    v.start();
    v.spoke('Good.');
    // A decision's words follow a short lead-in, but never the host's own question.
    expect(v.sayIfSilent('Which photo?')).toBe(false);
    expect(v.sayIfSilent('Which photo?', 12)).toBe(true);
    v.start();
    v.spoke('Which photo goes on top?');
    expect(v.sayIfSilent('Which photo?', 12)).toBe(false);
    // Nor do prepared words that would ask again after its question (Codex review).
    expect(v.claim(12)).toBe(false);
  });
});

describe('the host reads what is on stage (ADR-049)', () => {
  it('gets a deck slide, a page or a document as text, without anchor marks', () => {
    const site = tmp();
    writeFileSync(
      join(site, 'weekend.slides.md'),
      '# Crumb {@title}\n\n---\n\n## Saturday {@saturday}\n\n- Sold out by noon, most weeks {@soldout}\n',
    );
    writeFileSync(
      join(site, 'index.html'),
      '<h1 data-anchor="name">Crumb &amp; Co</h1><script>x()</script><p>Open 7am</p>',
    );
    expect(pageText(site, 'weekend.slides.md#2')).toBe(
      'slide 2 of 2: ## Saturday - Sold out by noon, most weeks',
    );
    expect(pageText(site, 'weekend.slides.md')).toBe('slide 1 of 2: # Crumb');
    expect(pageText(site, 'index.html')).toBe('Crumb & Co Open 7am');
    expect(pageText(site, 'index.html', 5)).toBe('Crumb…');
    expect(pageText(site, 'missing.html')).toBeUndefined();
    expect(pageText(site, '../../etc/passwd')).toBeUndefined();
    // A folder is its index.html, as the site server has it.
    expect(pageText(site, '/')).toBe('Crumb & Co Open 7am');
  });

  it('never reads outside the site, by a sibling folder or a link (Codex review)', () => {
    const root = tmp();
    const site = join(root, 'site');
    mkdirSync(site);
    mkdirSync(join(root, 'site-private'));
    writeFileSync(join(root, 'site-private', 'secret.txt'), 'secret');
    symlinkSync(join(root, 'site-private', 'secret.txt'), join(site, 'link.txt'));
    expect(pageText(site, '../site-private/secret.txt')).toBeUndefined();
    expect(pageText(site, 'link.txt')).toBeUndefined();
  });
});

describe('the floor after the host has asked', () => {
  it('is the person’s once a question is out and only quiet tools ran', () => {
    const f = new Floor();
    f.spoke('Welcome back. How did the week go?');
    expect(f.theirs).toBe(false);
    f.tool('mcp__host__show_segment', { segment_id: 'opening' });
    f.tool('advance_phase', { to: 'review' });
    expect(f.theirs).toBe(true);
  });

  it('stays the host’s after a statement', () => {
    const f = new Floor();
    f.spoke('The recording one it is.');
    f.tool('update_plan', {});
    expect(f.theirs).toBe(false);
  });

  it('comes back when a tool refuses or has news', () => {
    const refused = new Floor();
    refused.spoke('Shall we close?');
    refused.tool('advance_phase', { to: 'close' });
    refused.refused();
    expect(refused.theirs).toBe(false);

    const news = new Floor();
    news.spoke('Does Tuesday work?');
    news.tool('schedule_meeting', {});
    expect(news.theirs).toBe(false);

    const goodbye = new Floor();
    goodbye.spoke('Anything else?');
    goodbye.tool('advance_phase', { to: 'ended' });
    expect(goodbye.theirs).toBe(false);
  });

  it('clears for the next response', () => {
    const f = new Floor();
    f.spoke('Ready?');
    f.tool('save_note', {});
    f.open();
    expect(f.theirs).toBe(false);
  });
});
