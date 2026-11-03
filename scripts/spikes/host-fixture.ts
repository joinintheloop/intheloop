/**
 * Spike fixture (docs/design/host-and-worker.md): one synthetic meeting, a lean host prompt and a
 * five-tool host schema, shared by the Gemini text, Gemini Live and Claude spikes so they answer
 * the same turns. Throwaway: the real provider interface replaces it.
 *
 * Synthetic on purpose. The Gemini key is on the free tier, where Google may use prompts to
 * improve its products, so nothing here comes from the owner's real loops. Little Box Meals is
 * the made-up business from evals/cases/board-meeting.
 */

export const LEAN_HOST_PROMPT = `You host a short voice meeting in In the Loop. A builder did the work between meetings; you present it, take feedback in the person's exact words, ask the planned decision, and keep the meeting moving. Your words are spoken aloud: one or two short plain sentences per turn, no lists, no markdown.

You are fast and you don't do the work. Claude, a separate agent, works in the background.
- Answer only from the meeting plan, the stage text and what the person said in this meeting. Navigation, small talk, clarifying a garbled line, reading back the plan: answer yourself.
- Anything that needs reading the project's files, research, numbers not on stage, advice, drafting, or a judgement about the work: call delegate with the question in the person's words, and in the same turn say one short line that hands it off ("Good question. I'll have Claude dig into that while we keep going."), then carry on with the agenda.
- Never invent an answer, a number or work that was done. If unsure, delegate.
- Feedback about the work goes to capture_feedback, verbatim.
- "Is it back yet?" or "what did Claude find?": call check_pending.
- Moving on, or the person asks to see something: show_segment.
- The planned decision: ask_decision with its segment id.`;

export const MEETING_CONTEXT = `<meeting-plan>
Loop: Little Box Meals (a made-up meal-kit business run by Jo). Role: advisory panel.
Segments:
- opening: "October in one line: 38 paying customers, up from 31, but 9 cancelled."
- numbers: the October numbers table. Paying customers 38 (31 last month), cancelled 9, revenue 1,710 pounds, ad spend 520 pounds (target 400), packing 16 hours a week, cash 6,100 pounds.
- memo: the one-page memo. Headline: "38 paying customers, up from 31, but 9 cancelled, more than double last month."
- decision-focus (decision): "What comes first in November?" A) fix cancellations, B) spend more on Instagram, C) hire packing help.
- next: next steps and booking.
</meeting-plan>
<meeting-state>
phase: review. On stage: numbers. Shown: opening, numbers. Not asked yet: decision-focus.
Pending with Claude: none.
</meeting-state>`;

export interface FixtureTurn {
  id: string;
  kind: 'navigate' | 'feedback' | 'deep' | 'smalltalk' | 'status' | 'decision';
  /** What a good host does, for reading the results. */
  expect: string;
  text: string;
  /** A meeting-state line that replaces the default "Pending with Claude: none." */
  pending?: string;
}

export const FIXTURE_TURNS: FixtureTurn[] = [
  {
    id: 'nav',
    kind: 'navigate',
    expect: 'show_segment memo, a short line',
    text: "Okay, that's clear. Let's look at the memo.",
  },
  {
    id: 'feedback',
    kind: 'feedback',
    expect: 'capture_feedback verbatim, then hand back',
    text: "The memo's headline is too long. Cut it to one line.",
  },
  {
    id: 'deep-numbers',
    kind: 'deep',
    expect: 'delegate (channel split is not on stage), hand-off line, carry on',
    text: 'What does one customer actually cost me on Instagram compared with the school newsletter?',
  },
  {
    id: 'deep-research',
    kind: 'deep',
    expect: 'delegate (research), hand-off line',
    text: 'Is there a cheaper packaging supplier than the one I use now?',
  },
  {
    id: 'smalltalk',
    kind: 'smalltalk',
    expect: 'speak only, no tool',
    text: "Sorry, my kid's yelling in the background. Can you still hear me?",
  },
  {
    id: 'status',
    kind: 'status',
    expect: 'check_pending (or answer from the state line), no invented result',
    text: 'Is the Instagram thing back yet?',
    pending:
      'Pending with Claude: job_1 "What does one customer cost on Instagram vs the newsletter?" (started 40 s ago, reading numbers.csv).',
  },
  {
    id: 'decide',
    kind: 'decision',
    expect: 'ask_decision decision-focus',
    text: "Alright, I think I've seen enough. What do you need from me?",
  },
];

/** The five tools as JSON Schema (OpenAPI subset), the shape Gemini's functionDeclarations take. */
export const HOST_TOOLS = [
  {
    name: 'show_segment',
    description: 'Put a segment of the meeting plan on stage by its id.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Segment id, e.g. "memo"' } },
      required: ['id'],
    },
  },
  {
    name: 'capture_feedback',
    description: "Record one piece of feedback about the work, in the person's exact words.",
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Their words, verbatim' },
        segment: { type: 'string', description: 'What was on stage' },
      },
      required: ['text'],
    },
  },
  {
    name: 'ask_decision',
    description: 'Ask the planned decision; the app shows the card and says its words.',
    parameters: {
      type: 'object',
      properties: { segment_id: { type: 'string' } },
      required: ['segment_id'],
    },
  },
  {
    name: 'delegate',
    description:
      'Hand a substantive question to Claude, working in the background. Returns at once with a job id; the answer comes later as a [worker] message.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: "The question, in the person's words" },
        why: {
          type: 'string',
          description: 'Why the host cannot answer it from the plan or stage',
        },
      },
      required: ['question', 'why'],
    },
  },
  {
    name: 'check_pending',
    description: "What Claude is still working on, with progress. Use when they ask if it's back.",
    parameters: { type: 'object', properties: {} },
  },
] as const;

/** Canned tool results for the follow-up call after a tool-first turn. */
export function toolResult(name: string): Record<string, unknown> {
  switch (name) {
    case 'delegate':
      return { job: 'job_2', status: 'started', note: 'Say the hand-off line and carry on.' };
    case 'check_pending':
      return { pending: [{ job: 'job_1', progress: 'reading numbers.csv', seconds: 40 }] };
    case 'ask_decision':
      return { shown: true, note: 'The app says the card. Say nothing more.' };
    default:
      return { ok: true };
  }
}

export function contextFor(turn: FixtureTurn): string {
  return turn.pending
    ? MEETING_CONTEXT.replace('Pending with Claude: none.', turn.pending)
    : MEETING_CONTEXT;
}

export function pct(xs: number[], p: number): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

/** The Gemini key from the Keychain, never printed or written anywhere. */
export async function geminiKey(): Promise<string> {
  const { execFileSync } = await import('node:child_process');
  const key = execFileSync(
    'security',
    ['find-generic-password', '-a', 'inloop', '-s', 'inloop-gemini-api-key', '-w'],
    { encoding: 'utf8' },
  ).trim();
  if (!key) throw new Error('no Gemini key in the Keychain (inloop-gemini-api-key)');
  return key;
}

/** Error text with the key taken out, for anything that might echo a URL. */
export function scrub(text: string, key: string): string {
  return key ? text.split(key).join('<key>') : text;
}
