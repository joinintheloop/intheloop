import type { Beat, DecisionOptionT, ScriptSegment } from './stage.js';

/**
 * The sample meeting's words (ADR-147): what Claude says, where it points and how it answers, all
 * written ahead. No model is asked anything. The work it shows is in examples/sample-meeting/
 * (made by scripts/sample-meeting.ts); every `at` and part name here is on those pages, and
 * test/sample-meeting.test.ts checks that they are.
 */

export const SAMPLE_TITLE = 'Harbor Swim School';

/** The ids of the sample's sections, in order. */
export type SampleSegment = 'overview' | 'hero' | 'levels' | 'decision' | 'built' | 'wrap';
export type SamplePick = 'A' | 'B';

export const SAMPLE_QUESTION = 'How should a parent book a first lesson?';
export const SAMPLE_OPTIONS: DecisionOptionT[] = [
  {
    id: 'A',
    label: 'Pick a time',
    detail: 'Booked in a minute, at any hour. Someone has to keep the times up to date.',
    say: ['pick a time', 'a time', 'times'],
  },
  {
    id: 'B',
    label: 'Ask for a call',
    detail: 'Less to keep up. Some parents will wait for morning and forget.',
    say: ['ask for a call', 'a call', 'call back'],
  },
];

/** The page with each option built. */
export const SAMPLE_PAGES: Record<SamplePick, string> = { A: 'pick.html', B: 'call.html' };

/** Said once they've picked, before the built page comes up. */
export const AFTER_PICK: Record<SamplePick, string> = {
  A: "Pick a time it is. Normally I'd build that after we hang up, and you'd see it next time. This is a sample, so let's skip ahead.",
  B: "Ask for a call it is. Normally I'd build that after we hang up, and you'd see it next time. This is a sample, so let's skip ahead.",
};

const BUILT: Record<SamplePick, Beat[]> = {
  A: [
    { id: 'built-a1', say: 'Here it is. Three first lessons, right on the page.', at: 'times' },
    {
      id: 'built-a2',
      say: 'A parent taps one and it’s held. The phone number is still there for anyone who’d rather talk.',
      at: 'phone',
    },
    {
      id: 'built-a3',
      say: 'The buttons work, so try one. When you’re done, press Next and we’ll wrap up.',
    },
  ],
  B: [
    { id: 'built-b1', say: 'Here it is. A name, a number, and one button.', at: 'form' },
    {
      id: 'built-b2',
      say: 'It says when you’ll call back, so nobody’s left wondering.',
      at: 'promise',
    },
    {
      id: 'built-b3',
      say: 'The button works, so try it. When you’re done, press Next and we’ll wrap up.',
    },
  ],
};

/** They moved past the choice: Claude's own pick is shown, and it says so. */
const BUILT_UNDECIDED: Beat[] = [
  {
    id: 'built-u1',
    say: 'You left that one open, which is fine. It stays on the agenda. Here’s how picking a time would look.',
    at: 'times',
  },
  ...BUILT.A.slice(1),
];

/**
 * The parts of the pages a person can point at: what Claude calls each, and what it says. The
 * pages carry the name as a `p-<name>` class, which is what a click's selector shows.
 */
export const SAMPLE_PARTS: Record<string, { name: string; say: string }> = {
  headline: {
    name: 'the headline',
    say: "The headline, got it. In your own meeting you'd say what's off about it, and I'd know exactly which words you mean.",
  },
  sub: {
    name: 'the line under the headline',
    say: "That line under the headline. You could just say it's too long, and I'd know you mean this one.",
  },
  picture: {
    name: 'the picture',
    say: "The picture. You could say calmer, or fewer swimmers, and you'd see a new one next time.",
  },
  levels: {
    name: 'the levels',
    say: "The levels. You point, you say what you think, and I don't have to ask which part you mean.",
  },
  splash: {
    name: 'the Splash level',
    say: "Splash, the first level. In your own meeting you'd tell me what's wrong with it, and I'd change it.",
  },
  float: {
    name: 'the Float level',
    say: "Float, the middle one. In your own meeting you'd tell me what's wrong with it, and I'd change it.",
  },
  swim: {
    name: 'the Swim level',
    say: "Swim, the last level. In your own meeting you'd tell me what's wrong with it, and I'd change it.",
  },
  booking: {
    name: 'the booking part',
    say: "The booking part. In your own meeting you'd say what you'd change, and I'd know you mean this box.",
  },
  times: {
    name: 'the lesson times',
    say: "The times. You could say add Sundays, and they'd be here next time.",
  },
  form: {
    name: 'the call form',
    say: "The form. You could say ask for the child's age too, and it'd be here next time.",
  },
  phone: {
    name: 'the phone number',
    say: 'The phone number. Say bigger, smaller or gone, and I know which one you mean.',
  },
  promise: {
    name: 'the promise to call back',
    say: "The promise to call back. If noon is too soon, you'd say so and I'd change it.",
  },
};
export const OTHER_PART = {
  name: 'the part you pointed at',
  say: "That part, got it. In your own meeting you'd say what you'd change, and I'd know what you mean by this.",
};
/** After the first part they point at, only: how to go on. */
export const POINT_THEN = "Press Next when you're ready.";

/** The part a click's selector is in: the innermost `p-<name>` class on it. */
export function partFor(selector: string): { name: string; say: string } {
  const names = [...selector.matchAll(/\.p-([a-z]+)/g)].map((m) => m[1]!);
  for (const n of names.reverse()) if (Object.hasOwn(SAMPLE_PARTS, n)) return SAMPLE_PARTS[n]!;
  return OTHER_PART;
}

/** Typed words the script has no answer for. The second is for when they keep asking. */
export const NO_ANSWER = [
  "I'm on a script here, so I can't answer that one. In your own meeting I would. Press Next to carry on.",
  'Still on the script, sorry. Your own meeting is where I can really answer. Press Next to carry on.',
];
export const NO_ANSWER_CHOICE =
  "I'm on a script here, so I can only take one of these two. Pick either, and I'll show you.";
export const NO_ANSWER_CONFIRM =
  "I'm on a script here, so I just need a yes or a no. Does that time work?";

export const BOOKED =
  "Booked. That's the whole idea: we meet, I build in between, and you decide what's next. Press Finish meeting when you're ready.";
export const LEFT_OPEN =
  "Then we'll leave it open, and you can meet whenever you like. Press Finish meeting when you're ready.";
export const offerInstead = (day: string) => `No problem. How about ${day} at 10?`;
export const askTime = (day: string) =>
  `Next meeting ${day} at 10:00. I’ll have the reminder ready.`;

const words = (beats: Beat[]) => beats.map((b) => b.say).join(' ');

/**
 * The meeting's sections. The last two depend on what the person did: the option they picked and
 * the part they pointed at, so this is made again when either changes.
 */
export function sampleSegments(s: {
  pick?: SamplePick | undefined;
  pointedAt?: string | undefined;
  /** The day of the next meeting, "Thursday". */
  day: string;
}): (ScriptSegment & { id: SampleSegment; beats: Beat[] })[] {
  const page = SAMPLE_PAGES[s.pick ?? 'A'];
  const built = s.pick ? BUILT[s.pick] : BUILT_UNDECIDED;
  const wrap: Beat[] = [
    { id: 'wrap-1', say: "Here's where we landed.", at: 'board' },
    ...(s.pointedAt
      ? [{ id: 'wrap-2', say: `You pointed at ${s.pointedAt}, so I'd start there.` }]
      : []),
    { id: 'wrap-3', say: 'Then I’d write the reminder parents get the night before.' },
    { id: 'wrap-4', say: `I could show you both on ${s.day} at 10. Does that work?` },
  ];
  const decided =
    s.pick === 'A'
      ? 'Decided: parents pick a time on the page'
      : s.pick === 'B'
        ? 'Decided: parents ask for a call'
        : 'Still your call: how a parent books';
  const make = (
    id: SampleSegment,
    title: string,
    section: string,
    stage: ScriptSegment['stage'],
    beats: Beat[],
  ) => ({ id, title, section, stage, beats, script: words(beats), say: words(beats) });
  return [
    make(
      'overview',
      'What changed since Monday',
      'What changed',
      {
        kind: 'changes',
        items: [
          { segment: 'hero', title: 'A clearer first screen', sha: 'sample-hero' },
          { segment: 'levels', title: 'Levels a parent can pick from', sha: 'sample-levels' },
        ],
      },
      [
        {
          id: 'overview-1',
          say: "Hi, I'm Claude. This is a sample meeting: the swim school is made up, and I'm reading from a script.",
        },
        {
          id: 'overview-2',
          say: 'Harbor Swim School wants more first lessons booked. Since Monday I changed two things on their site.',
        },
        {
          id: 'overview-3',
          say: "I'll show you both, then I need one decision from you. Press Next when you're ready.",
        },
      ],
    ),
    make(
      'hero',
      'A clearer first screen',
      'What changed',
      {
        kind: 'before_after',
        page: 'index.html',
        before: 'before',
        after: 'after',
        caption: 'The top of the home page',
      },
      [
        {
          id: 'hero-1',
          say: "On the left is Monday's page. It says welcome, but not who it's for or what to do.",
          at: 'before',
        },
        {
          id: 'hero-2',
          say: "Now it says what a first lesson is like, and there's one button. Drag the line to compare them.",
          at: 'after',
        },
      ],
    ),
    make(
      'levels',
      'Levels a parent can pick from',
      'What changed',
      { kind: 'site', page: 'index.html', caption: 'The levels, on the home page' },
      [
        {
          id: 'levels-1',
          say: 'Level 1, 2 and 3 meant nothing to a new parent. So now you start with what your child can do.',
          at: 'levels',
        },
        {
          id: 'levels-2',
          say: "This one's for a child who loves the bath and isn't sure about the pool.",
          at: 'splash',
        },
        {
          id: 'levels-3',
          say: 'Your turn. Click any part of the page to point at it, the way you would on a call.',
        },
      ],
    ),
    make(
      'decision',
      'How parents book',
      'Your call',
      { kind: 'decision', question: SAMPLE_QUESTION, options: SAMPLE_OPTIONS },
      [
        {
          id: 'decision-1',
          say: "Here's the decision. That button leads to a phone number, and the desk closes at five.",
        },
        {
          id: 'decision-2',
          say: "Parents could pick a time on the page, or ask for a call. I'd go with picking a time, since they'll mostly do this at night.",
        },
      ],
    ),
    make(
      'built',
      'Your decision, built',
      'Your call',
      { kind: 'site', page, caption: s.pick === 'B' ? 'Ask for a call' : 'Pick a time' },
      built,
    ),
    make(
      'wrap',
      'Wrap up',
      'Wrap up',
      {
        kind: 'text',
        title: 'Where we landed',
        body: [
          decided,
          ...(s.pointedAt ? [`First next time: ${s.pointedAt}`] : []),
          'Next: the reminder parents get the night before',
        ].join('\n'),
      },
      wrap,
    ),
  ];
}
