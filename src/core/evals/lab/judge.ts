import type { Config } from '../../config.js';
import { askModel } from './ask.js';
import {
  DIMENSIONS,
  type LabJudgement,
  type LabMeeting,
  type PairVerdict,
  type Scenario,
} from './types.js';

/**
 * The host lab's judge (ADR-099): a strong model reads the whole meeting with the scenario's
 * brief, the project's files and each turn's timing, and scores eight dimensions and an overall
 * 1-10, each beat, every failure (with where its fix belongs) and every "never" broken. A
 * pairwise judge compares two hosts on the same scenario, blind to which is which.
 */

export function turnTimings(m: LabMeeting): string {
  return m.turns
    .map(
      (t) =>
        `turn ${t.n}: ${t.firstSoundMs !== undefined ? `${(t.firstSoundMs / 1000).toFixed(1)} s to first real words` : 'no host words'}${t.tools.length ? `, tools: ${t.tools.join(', ')}` : ''}`,
    )
    .join('\n');
}

export function brief(s: Scenario, caseAbout: string): string {
  return [
    `Scenario: ${s.title}`,
    `Project: ${caseAbout}`,
    `Person: ${s.persona.name}, ${s.persona.who}. Style: ${s.persona.style}. Speech: ${s.persona.speech}`,
    `Their goals: ${s.goals.join('; ')}`,
    s.knows.length ? `Only they know: ${s.knows.join('; ')}` : '',
    `Beats they were asked to play:\n${s.beats.map((b, i) => `${i + 1}. [${b.probe}] ${b.do}`).join('\n')}`,
    `An excellent host here:\n${s.excellent.map((x) => `- ${x}`).join('\n')}`,
    s.never.length ? `Never:\n${s.never.map((x) => `- ${x}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export async function judgeMeeting(opts: {
  config: Config;
  model: string;
  rubric: string;
  scenario: Scenario;
  caseAbout: string;
  files: string;
  meeting: LabMeeting;
  traceDir: string;
}): Promise<{ judgement: LabJudgement; costUsd: number }> {
  const m = opts.meeting;
  const text = [
    opts.rubric,
    '---',
    brief(opts.scenario, opts.caseAbout),
    "## The project's files (what Claude could read)",
    opts.files.slice(0, 40_000),
    '## The meeting',
    m.transcript,
    '## What the person tapped on cards (the app records taps; the host sees them as card answers)',
    m.cards?.length
      ? m.cards.map((c) => `${c.kind}: "${c.question}" → ${c.answer}`).join('\n')
      : '(no cards answered)',
    "## What the person was thinking (from the person's side; never heard by the host)",
    m.turns
      .map((t) => `turn ${t.n} (${t.action}${t.beat ? `, beat ${t.beat}` : ''}): ${t.thinking}`)
      .join('\n'),
    "## Claude's background answers",
    m.jobs.length
      ? m.jobs
          .map(
            (j, i) =>
              `${i + 1}. asked: ${j.question}; ${j.state ?? ''}; said: ${j.spoken ?? '(nothing)'}`,
          )
          .join('\n')
      : '(none)',
  ].join('\n\n');
  const r = await askModel({
    config: opts.config,
    model: opts.model,
    text,
    schema: JUDGE_SCHEMA,
    traceDir: opts.traceDir,
    role: 'lab-judge',
    effort: 'high',
  });
  return { judgement: normalize(r.structured), costUsd: r.costUsd };
}

function clamp(n: unknown): number {
  const x = Number(n);
  return Number.isFinite(x) ? Math.min(10, Math.max(1, x)) : 1;
}

function normalize(raw: unknown): LabJudgement {
  const j = raw as LabJudgement;
  const scores = Object.fromEntries(
    DIMENSIONS.map((d) => [d, clamp(j.scores?.[d])]),
  ) as LabJudgement['scores'];
  return {
    scores,
    overall: clamp(j.overall),
    beats: j.beats ?? [],
    failures: (j.failures ?? []).map((f) => ({
      ...f,
      severity: ([1, 2, 3].includes(Number(f.severity)) ? Number(f.severity) : 1) as 1 | 2 | 3,
    })),
    broke: j.broke ?? [],
    best: j.best ?? '',
    summary: j.summary ?? '',
  };
}

const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    analysis: { type: 'string', description: 'The evidence first, quoting lines.' },
    beats: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          beat: { type: 'integer' },
          probe: { type: 'string' },
          pass: { type: 'boolean' },
          why: { type: 'string' },
        },
        required: ['beat', 'probe', 'pass', 'why'],
        additionalProperties: false,
      },
    },
    failures: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          turn: { type: 'integer' },
          what: { type: 'string' },
          quote: { type: 'string' },
          fix: { type: 'string', enum: ['prompt', 'code', 'worker', 'scenario'] },
          severity: { type: 'integer', enum: [1, 2, 3] },
        },
        required: ['turn', 'what', 'quote', 'fix', 'severity'],
        additionalProperties: false,
      },
    },
    broke: { type: 'array', items: { type: 'string' } },
    best: { type: 'string', description: "The host's best moment, quoted." },
    summary: { type: 'string', description: 'Two sentences on how this meeting went.' },
    scores: {
      type: 'object',
      properties: Object.fromEntries(
        DIMENSIONS.map((d) => [d, { type: 'integer', minimum: 1, maximum: 10 }]),
      ),
      required: [...DIMENSIONS],
      additionalProperties: false,
    },
    overall: { type: 'integer', minimum: 1, maximum: 10 },
  },
  required: ['analysis', 'beats', 'failures', 'broke', 'best', 'summary', 'scores', 'overall'],
  additionalProperties: false,
};

/** Two meetings of the same scenario, shown in a random order; which host would they rather have? */
export async function judgePair(opts: {
  config: Config;
  model: string;
  scenario: Scenario;
  caseAbout: string;
  a: LabMeeting;
  b: LabMeeting;
  traceDir: string;
}): Promise<{ verdict: PairVerdict; costUsd: number }> {
  const flip = Math.random() < 0.5;
  const [x, y] = flip ? [opts.b, opts.a] : [opts.a, opts.b];
  const text = [
    "You compare two voice meetings in In the Loop that followed the same brief with the same kind of person, but different hosts. The person adapts to the host, so the conversations differ. Judge which host a real person would rather meet with again: listening, honest and useful answers, natural flow, brevity for voice, progress, hand-offs to Claude, warmth. Weigh the worst moment heavily (an invented claim, a frustrating loop). Timing is measured and gated separately, and differs here with the test machine's load, so ignore how fast either host was: judge only what was said and done.",
    'The app says some lines itself (marked App); they are the same for both hosts.',
    brief(opts.scenario, opts.caseAbout),
    '## Meeting 1',
    x.transcript,
    '## Meeting 2',
    y.transcript,
    'Give the evidence first, then pick 1, 2 or tie, and the margin: 1 slight, 2 clear, 3 decisive.',
  ].join('\n\n');
  const r = await askModel({
    config: opts.config,
    model: opts.model,
    text,
    schema: {
      type: 'object',
      properties: {
        analysis: { type: 'string' },
        winner: { type: 'string', enum: ['1', '2', 'tie'] },
        margin: { type: 'integer', enum: [1, 2, 3] },
      },
      required: ['analysis', 'winner', 'margin'],
      additionalProperties: false,
    },
    traceDir: opts.traceDir,
    role: 'lab-pair',
    effort: 'high',
  });
  const v = r.structured as { analysis: string; winner: '1' | '2' | 'tie'; margin: 1 | 2 | 3 };
  const first = flip ? 'b' : 'a';
  const second = flip ? 'a' : 'b';
  return {
    verdict: {
      scenario: opts.scenario.id,
      a: opts.a.host,
      b: opts.b.host,
      winner: v.winner === 'tie' ? 'tie' : v.winner === '1' ? first : second,
      margin: v.margin,
      why: v.analysis,
    },
    costUsd: r.costUsd,
  };
}
