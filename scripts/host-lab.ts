/**
 * The host lab (ADR-099): a test environment for the meeting host, where a strong model plays
 * the person, judges the meeting, and proposes the next host prompt, and every run is kept.
 *
 *   npx tsx scripts/host-lab.ts gen [--n 24] [--model claude-opus-5-6]
 *       Opus writes scenarios (persona, goals, beats that probe known failure modes) over the
 *       eval cases, into evals/host-lab/scenarios/ (synthetic, committed; a third of them holdout).
 *   npx tsx scripts/host-lab.ts run --name <label> [--provider claude-haiku|claude-sonnet|
 *       claude-opus|gemini-text[:<model>]|openai:<model>] [--prompt <file>|--prompt-hash <h>|
 *       --champion]
 *       [--split train|holdout|all] [--repeat 1] [--jobs 4] [--worker real|fake:4000] [scenario ...]
 *       Runs every scenario (each meeting in its own process), judges each, saves the run.
 *   npx tsx scripts/host-lab.ts compare [run ...]          the table (default: the last 8 runs)
 *   npx tsx scripts/host-lab.ts pair <runA> <runB>         blind pairwise verdicts per meeting
 *   npx tsx scripts/host-lab.ts improve [--rounds 4] [--stop-at-week 0.45] [--provider ...]
 *       The loop: diagnose the champion's failures, propose prompt edits, run the candidate on
 *       the train split, compare pairwise and on scores, keep it only if it wins without breaking
 *       anything, then confirm on the holdout split.
 *   npx tsx scripts/host-lab.ts view [--port 4848]          the lab in a browser (scripts/host-lab-view.ts)
 *
 * The store is outside the repo (src/core/evals/lab/store.ts). Uses plan usage, not API money,
 * on a subscription; `improve` stops when the week's plan window passes --stop-at-week.
 */
import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type Config, ConfigSchema, loadConfig } from '../src/core/config.js';
import { loadCase } from '../src/core/evals/case.js';
import { fakeJobs } from '../src/core/evals/fake-jobs.js';
import { judgeTranscript, projectFiles } from '../src/core/evals/host-judge.js';
import { askModel } from '../src/core/evals/lab/ask.js';
import { judgeMeeting, judgePair } from '../src/core/evals/lab/judge.js';
import { LAB_SPEED, responsiveness } from '../src/core/evals/lab/responsiveness.js';
import { SimPerson } from '../src/core/evals/lab/sim-person.js';
import { pairedDelta } from '../src/core/evals/lab/stats.js';
import {
  appendIteration,
  appendPairs,
  champion,
  hashText,
  labDir,
  listIterations,
  listRuns,
  loadLabPrompt,
  loadRun,
  savePrompt,
  saveRun,
  setChampion,
} from '../src/core/evals/lab/store.js';
import {
  DIMENSIONS,
  type Iteration,
  type LabMeeting,
  type LabRun,
  type LabRunSummary,
  type LabTurn,
  type PairVerdict,
  PROBES,
  type Scenario,
  ScenarioSchema,
} from '../src/core/evals/lab/types.js';
import { layBuilt } from '../src/core/evals/runner.js';
import { timeId } from '../src/core/ids.js';
import { fileJob } from '../src/core/meeting/job-files.js';
import { JobSupervisor, workerLimits } from '../src/core/meeting/job-supervisor.js';
import { JobBook } from '../src/core/meeting/jobs.js';
import { runMeeting } from '../src/core/meeting/session.js';
import { commit } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { ClaudeWorkerRunner } from '../src/core/runtime/worker.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { readTrace } from '../src/core/trace/reader.js';
import { lastPlanUsage } from '../src/core/usage.js';
import { assertSynthetic, providerSetup } from './host-bench-providers.js';

const [mode = 'compare', ...args] = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name: string) => args.includes(name);
const BOOL = new Set(['--champion', '--no-judge', '--dry']);
const positional = args.filter(
  (a, i) =>
    !a.startsWith('--') && !(i > 0 && args[i - 1]!.startsWith('--') && !BOOL.has(args[i - 1]!)),
);

const repoRoot = resolve(import.meta.dirname, '..');
const scenarioDir = join(repoRoot, 'evals', 'host-lab', 'scenarios');
const OPUS = 'claude-opus-5-6';
/** Bumped whenever the person, the judge or how a meeting is measured changes (ADR-099). */
const LAB_VERSION = 6;
const personModel = () => opt('--person-model') ?? OPUS;
const judgeModel = () => opt('--judge-model') ?? OPUS;
/**
 * End of speech → first sound adds to the host's first words: Apple's recognizer settling (about
 * 1.1 s, voice-timing.ts) and the voice starting its first sentence (about 0.6 s with Kokoro warm).
 */
const RECOGNITION_MS = LAB_SPEED.recognitionMs;
const VOICE_START_MS = LAB_SPEED.voiceStartMs;

function labConfig(hostModel?: string): Config {
  const loaded = loadConfig();
  return ConfigSchema.parse({
    ...loaded,
    models: { ...loaded.models, ...(hostModel && { host: hostModel }) },
  });
}

export function loadScenarios(split = 'all'): Scenario[] {
  if (!existsSync(scenarioDir)) return [];
  return readdirSync(scenarioDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ScenarioSchema.parse(JSON.parse(readFileSync(join(scenarioDir, f), 'utf8'))))
    .filter((s) => split === 'all' || s.split === split)
    .sort((a, b) => a.id.localeCompare(b.id));
}

const caseDir = (c: string) => join(repoRoot, 'evals', 'cases', c);
const caseAbout = (c: string) => {
  const k = loadCase(caseDir(c));
  return [k.description, k.about].filter(Boolean).join(' ');
};

function pct(xs: number[], p: number): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

// ── gen: Opus writes the scenarios ─────────────────────────────────────────────────────────

async function gen() {
  const n = Number(opt('--n') ?? 24);
  const config = labConfig();
  const meetingCases = readdirSync(join(repoRoot, 'evals', 'cases')).filter((c) => {
    try {
      const k = loadCase(caseDir(c));
      return k.kind === 'meeting' || k.kind === 'meeting+build';
    } catch {
      return false;
    }
  });
  const cases = meetingCases.map((c) => {
    const k = loadCase(caseDir(c));
    return `- ${c} (loop ${k.loop ?? 'website'}, mode ${k.mode ?? 'default'}): ${k.description}`;
  });
  const host = readFileSync(join(repoRoot, 'prompts', 'host.md'), 'utf8');
  const known = readFileSync(
    join(repoRoot, 'docs', 'decisions', '098-hand-off-tuning-and-no-tools-by-phase.md'),
    'utf8',
  );
  const existing = loadScenarios().map((s) => s.id);
  const traceDir = mkdtempSync(join(tmpdir(), 'inloop-lab-gen-'));
  const out: Scenario[] = [];
  try {
    // In batches of 6 so each call can be thorough.
    for (let start = 0; start < n; start += 6) {
      const k = Math.min(6, n - start);
      const r = await askModel({
        config,
        model: opt('--model') ?? OPUS,
        role: 'lab-gen',
        effort: 'high',
        traceDir,
        schema: GEN_SCHEMA,
        text: [
          "You design the benchmark for the meeting host of In the Loop, a Mac app where people work with Claude in short scheduled voice meetings instead of chat. The host is a fast model that runs each meeting by voice; it hands deep questions to Claude, a background worker, and the app says Claude's answer when it's back. We want the host to be genuinely impressive: fast, honest, natural on a call, and useful.",
          `Write ${k} new scenarios. Each is a meeting with a simulated person (played by a strong model), over one of these eval cases (the project, plan and built work already exist):`,
          cases.join('\n'),
          `Probes (tag each beat with one): ${PROBES.join(', ')}.`,
          'Cover, across your batch: many different personas (busy founder, anxious first-timer, blunt expert, rambling talker, non-native speaker whose transcription is messy, a skeptic who pushes back, a distracted parent on the go), different loops and modes, and the hard moments: a deep question while a decision waits on it, cutting an answer off then saying "go on", a quiet pause, a quiet screen update during a screen share (only for the host-reacts-to-live-screen case), asking again, "just tell me now", changing their mind, asking the host\'s opinion, checking whether something unbuilt is done, frustration, mishearing, wrapping up early, and booking the next meeting. 3–6 beats each; a realistic meeting of 8–14 turns.',
          '`excellent` lists what a superb host does in that meeting, specifically. `never` lists hard failures (inventing an answer, claiming unbuilt work, booking without agreement, talking over them).',
          `Ids must be new (existing: ${[...existing, ...out.map((s) => s.id)].join(', ') || 'none'}), lowercase-with-dashes. Mark about a third "holdout".`,
          'Known gaps from the last tuning round (make sure some scenarios probe them):',
          known.slice(0, 6000),
          "The host's current instructions, so your scenarios test what matters (do not quote them in scenarios):",
          host.slice(0, 16_000),
        ].join('\n\n'),
      });
      for (const raw of (r.structured as { scenarios: unknown[] }).scenarios) {
        const p = ScenarioSchema.safeParse(raw);
        if (!p.success) {
          console.log(`skipped a scenario: ${p.error.issues[0]?.message}`);
          continue;
        }
        if (!meetingCases.includes(p.data.case)) {
          console.log(`skipped ${p.data.id}: unknown case ${p.data.case}`);
          continue;
        }
        out.push(p.data);
        mkdirSync(scenarioDir, { recursive: true });
        writeFileSync(
          join(scenarioDir, `${p.data.id}.json`),
          `${JSON.stringify(p.data, null, 2)}\n`,
        );
        console.log(`${p.data.split.padEnd(7)} ${p.data.id}: ${p.data.title}`);
      }
    }
  } finally {
    rmSync(traceDir, { recursive: true, force: true });
  }
  console.log(`${out.length} scenarios written to ${scenarioDir}`);
}

const GEN_SCHEMA = {
  type: 'object',
  properties: {
    scenarios: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          case: { type: 'string' },
          title: { type: 'string' },
          split: { type: 'string', enum: ['train', 'holdout'] },
          persona: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              who: { type: 'string' },
              style: { type: 'string' },
              speech: { type: 'string' },
            },
            required: ['name', 'who', 'style', 'speech'],
            additionalProperties: false,
          },
          goals: { type: 'array', items: { type: 'string' } },
          knows: { type: 'array', items: { type: 'string' } },
          beats: {
            type: 'array',
            items: {
              type: 'object',
              properties: { probe: { type: 'string', enum: [...PROBES] }, do: { type: 'string' } },
              required: ['probe', 'do'],
              additionalProperties: false,
            },
          },
          excellent: { type: 'array', items: { type: 'string' } },
          never: { type: 'array', items: { type: 'string' } },
          maxTurns: { type: 'integer', minimum: 6, maximum: 16 },
        },
        required: [
          'id',
          'case',
          'title',
          'split',
          'persona',
          'goals',
          'knows',
          'beats',
          'excellent',
          'never',
          'maxTurns',
        ],
        additionalProperties: false,
      },
    },
  },
  required: ['scenarios'],
  additionalProperties: false,
};

// ── meeting: one scenario, in its own process ─────────────────────────────────────────────

function hostLabel(provider: string, promptHash: string) {
  return `${provider}@${promptHash.slice(0, 7)}`;
}

function providerFor(name: string) {
  if (name === 'claude-opus')
    return { label: 'claude-opus', hostModel: OPUS, thirdParty: false } as ReturnType<
      typeof providerSetup
    >;
  // `gemini-text:<model>` picks the Gemini model (the free tier reaches the Flash models).
  const [base, geminiModel] = name.split(':');
  if (base === 'gemini-text' && geminiModel) return providerSetup(base, { geminiModel });
  return providerSetup(name, {});
}

async function oneMeeting() {
  const s = loadScenarios().find((x) => x.id === opt('--scenario'));
  if (!s) throw new Error(`no scenario ${opt('--scenario')}`);
  const out = opt('--out')!;
  const rep = Number(opt('--rep') ?? 1);
  const provider = opt('--provider') ?? 'claude-haiku';
  const worker = opt('--worker') ?? 'real';
  const promptHash = opt('--prompt-hash')!;
  const hostPrompt = loadLabPrompt(promptHash);
  const prov = providerFor(provider);
  if (prov.thirdParty)
    assertSynthetic(repoRoot, join(repoRoot, 'evals', 'host-bench', 'set'), [s.case]);
  const config = labConfig(prov.hostModel);
  const c = loadCase(caseDir(s.case));
  const about = caseAbout(s.case);
  const home = mkdtempSync(join(tmpdir(), `inloop-lab-${s.id}-`));
  const traceDir = join(home, 'lab-traces');
  mkdirSync(traceDir, { recursive: true });
  const t0 = Date.now();
  const meeting: LabMeeting = {
    scenario: s.id,
    rep,
    host: hostLabel(prov.label, promptHash),
    ok: false,
    turns: [],
    transcript: '',
    jobs: [],
    wallMs: 0,
    usage: { hostUsd: 0, personUsd: 0, workerUsd: 0, judgeUsd: 0 },
  };
  let ok = false;
  try {
    const store = await createProject(s.case.slice(0, 60), home, {
      ...(c.loop && { loop: c.loop }),
      ...(c.about && { description: c.about }),
    });
    if (existsSync(join(c.dir, 'project'))) {
      cpSync(join(c.dir, 'project'), store.dir, { recursive: true });
      await commit(store.dir, 'Lab starting snapshot', { 'InLoop-Event': 'eval-snapshot' });
    }
    if (c.mode) store.setMode({ mode: c.mode, quote: 'lab setup' });
    if (c.built) await layBuilt(store, c);
    store.setDev({ testLoop: true });
    const frames = readdirSync(c.dir).filter((f) => /\.(jpe?g|png)$/i.test(f));
    const person = new SimPerson(s, {
      config,
      model: personModel(),
      traceDir,
      caseAbout: about,
      ...(frames.length && { frames, caseDir: c.dir }),
    });
    const host = prov.make?.();
    const limiter = (host as { limiter?: { ready(n: number): Promise<number> } } | undefined)
      ?.limiter;
    const supervisor =
      worker === 'none'
        ? null
        : worker === 'real'
          ? new JobSupervisor({
              runner: new ClaudeWorkerRunner(),
              file: fileJob,
              limits: workerLimits(config),
            })
          : fakeJobs(worker, { answer: () => undefined }).supervisor;
    if (limiter) {
      const next = person.nextTurn.bind(person);
      person.nextTurn = async () => {
        await limiter.ready(6);
        return next();
      };
    }
    const result = await runMeeting(store, config, person, {
      liveEdits: s.liveEdits,
      onMessage: person.onMessage as never,
      jobs: supervisor,
      hostPrompt,
      ...(host && { hostProvider: host }),
    });
    person.finish();
    await supervisor?.idle(200_000);
    if (worker === 'real') await new Promise((r) => setTimeout(r, 2500));
    meeting.usage.hostUsd = result.outcome.totalCostUsd;
    meeting.usage.personUsd = person.usd;
    if (result.outcome.isError) throw new Error(`meeting failed (${result.outcome.subtype})`);
    const events = readTrace(result.tracePath);
    meeting.transcript = judgeTranscript(events, person.quiet);
    meeting.turns = labTurns(events, person);
    meeting.cards = person.cards;
    const book = new JobBook(store.dir);
    const at = (e: TraceEvent) => Date.parse(e.ts);
    for (const e of events.filter((x) => x.type === 'job.done'))
      meeting.usage.workerUsd += Number((e.data as { cost_usd?: number }).cost_usd ?? 0);
    meeting.jobs = book.list().map((j) => {
      const asked = events.find(
        (e) => e.type === 'job.requested' && (e.data as { job: string }).job === j.id,
      );
      const said = events.find(
        (e) =>
          e.type === 'job.delivered' &&
          (e.data as { job?: string; how?: string }).job === j.id &&
          (e.data as { how?: string }).how === 'spoken',
      );
      return {
        question: j.question,
        state: j.state,
        ...(j.result?.spoken && { spoken: j.result.spoken }),
        ...(asked && said && { askedToAnswerMs: at(said) - at(asked) }),
      };
    });
    if (person.failed) throw new Error(`the simulated person failed: ${person.failed}`);
    if (!flag('--no-judge')) {
      const j = await judgeMeeting({
        config,
        model: judgeModel(),
        rubric: readFileSync(join(repoRoot, 'evals', 'host-lab', 'judge.md'), 'utf8'),
        scenario: s,
        caseAbout: about,
        files: projectFiles(store.dir),
        meeting,
        traceDir,
      });
      meeting.judgement = j.judgement;
      meeting.usage.judgeUsd = j.costUsd;
    }
    // A meeting counts only once it's whole: the person never failed and the judge answered.
    meeting.ok = true;
    const keep = join(labDir(), 'traces');
    mkdirSync(keep, { recursive: true });
    meeting.trace = join(keep, `${opt('--run')}-${s.id}-${rep}.jsonl`);
    cpSync(result.tracePath, meeting.trace);
    ok = true;
  } catch (e) {
    meeting.error = e instanceof Error ? e.message : String(e);
  } finally {
    meeting.wallMs = Date.now() - t0;
    writeFileSync(out, `${JSON.stringify(meeting, null, 2)}\n`);
    if (ok) rmSync(home, { recursive: true, force: true });
    else console.error(`kept ${home}`);
  }
}

function labTurns(events: TraceEvent[], person: SimPerson): LabTurn[] {
  const turns: LabTurn[] = [];
  let cur: LabTurn | undefined;
  let k = -1;
  for (const e of events) {
    const d = e.data as Record<string, unknown>;
    if (
      e.type === 'transcript.line' &&
      d.speaker === 'person' &&
      !String(d.line_id).startsWith('answer-')
    ) {
      k++;
      const mi = person.turnMoves[k] ?? k;
      const m = person.moves[mi];
      const r = person.rows[k];
      const fw = r?.first ? r.first - r.at : undefined;
      cur = {
        n: k + 1,
        person: String(d.text),
        action: m?.action ?? 'speak',
        thinking: m?.thinking ?? '',
        ...(m?.beat !== undefined && { beat: m.beat }),
        host: '',
        heard: person.heardByTurn[mi + 1] ?? [],
        ...(fw !== undefined && {
          firstWordsMs: fw,
          firstSoundMs: fw + RECOGNITION_MS + VOICE_START_MS,
        }),
        tools: [],
        delegated: false,
      };
      turns.push(cur);
    } else if (!cur) continue;
    else if (e.type === 'assistant.text' && e.role === 'host')
      cur.host += `${cur.host ? ' ' : ''}${String(d.text).replace(/\s+/g, ' ')}`;
    else if (e.type === 'tool.call' && e.role === 'host') {
      const name = String(d.name).replace(/^mcp__\w+__/, '');
      cur.tools.push(name);
      if (name === 'look_into') cur.delegated = true;
    } else if (e.type === 'job.requested') cur.delegated = true;
  }
  return turns;
}

// ── run: every scenario, in parallel processes ────────────────────────────────────────────

function summarize(meetings: LabMeeting[]): LabRunSummary {
  const judged = meetings.filter((m) => m.judgement);
  const fs = meetings.flatMap((m) =>
    m.turns.map((t) => t.firstSoundMs).filter((x): x is number => x !== undefined),
  );
  const fw = meetings.flatMap((m) =>
    m.turns.map((t) => t.firstWordsMs).filter((x): x is number => x !== undefined),
  );
  const beats = judged.flatMap((m) => m.judgement!.beats);
  const sum = (k: keyof LabMeeting['usage']) => meetings.reduce((a, m) => a + m.usage[k], 0);
  return {
    meetings: meetings.length,
    failed: meetings.filter((m) => !m.ok).length,
    overall: mean(judged.map((m) => m.judgement!.overall)),
    scores: Object.fromEntries(
      DIMENSIONS.map((d) => [d, mean(judged.map((m) => m.judgement!.scores[d]))]),
    ) as LabRunSummary['scores'],
    beatsPassed: beats.filter((b) => b.pass).length,
    beatsTotal: beats.length,
    broke: judged.reduce((a, m) => a + m.judgement!.broke.length, 0),
    severe: judged.reduce(
      (a, m) =>
        a + m.judgement!.failures.filter((f) => f.severity === 3 && f.fix !== 'scenario').length,
      0,
    ),
    ...(fw.length && { firstWordsP50: pct(fw, 50), firstWordsP95: pct(fw, 95) }),
    ...(fs.length && { firstSoundP50: pct(fs, 50), firstSoundP95: pct(fs, 95) }),
    delegated: meetings.reduce((a, m) => a + m.turns.filter((t) => t.delegated).length, 0),
    responsive: responsiveness(meetings),
    usage: {
      hostUsd: sum('hostUsd'),
      personUsd: sum('personUsd'),
      workerUsd: sum('workerUsd'),
      judgeUsd: sum('judgeUsd'),
    },
  };
}

/**
 * A time zone where it's mid-morning now, for each meeting: the lab runs overnight, and a host
 * that offers "same time" or books relative to now would otherwise book the small hours, which
 * the judge (rightly, for a person) calls absurd. Etc/GMT-X is UTC+X.
 */
export function morningZone(now = new Date(), hour = 10): string {
  let off = hour - now.getUTCHours();
  if (off > 14) off -= 24;
  if (off < -12) off += 24;
  return off === 0 ? 'Etc/GMT' : `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`;
}

function child(argv: string[], log: string): Promise<void> {
  return new Promise((done) => {
    const p = spawn(
      process.execPath,
      ['--import', 'tsx', join(repoRoot, 'scripts', 'host-lab.ts'), ...argv],
      {
        cwd: repoRoot,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, TZ: process.env.INLOOP_LAB_TZ ?? morningZone() },
      },
    );
    let err = '';
    p.stderr.on('data', (b) => {
      err += String(b);
    });
    p.on('close', (code) => {
      if (err.trim()) {
        mkdirSync(join(labDir(), 'logs'), { recursive: true });
        writeFileSync(log, err);
      }
      if (code)
        console.log(
          `   meeting process exited ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`,
        );
      done();
    });
  });
}

export async function labRun(o: {
  name: string;
  provider: string;
  prompt: string;
  split: string;
  repeat: number;
  jobs: number;
  worker: string;
  only?: string[];
  iteration?: string;
}): Promise<LabRun> {
  const promptHash = savePrompt(o.prompt);
  const scenarios = loadScenarios(o.split).filter((s) => !o.only?.length || o.only.includes(s.id));
  if (!scenarios.length) throw new Error(`no scenarios in split ${o.split} (run gen first)`);
  const id = `${timeId('run')}-${o.name.replace(/[^a-z0-9-]/gi, '-')}`;
  const tmp = mkdtempSync(join(tmpdir(), 'inloop-lab-run-'));
  const work = scenarios.flatMap((s) =>
    Array.from({ length: o.repeat }, (_, i) => ({ s, rep: i + 1 })),
  );
  console.log(
    `${id}: ${work.length} meetings, ${o.provider} with prompt ${promptHash}, ${o.jobs} at a time`,
  );
  let next = 0;
  const outs: string[] = [];
  await Promise.all(
    Array.from({ length: Math.min(o.jobs, work.length) }, async () => {
      while (next < work.length) {
        const k = next++;
        const w = work[k]!;
        const out = join(tmp, `${w.s.id}-${w.rep}.json`);
        outs[k] = out;
        await child(
          [
            'meeting',
            '--scenario',
            w.s.id,
            '--rep',
            String(w.rep),
            '--provider',
            o.provider,
            '--worker',
            o.worker,
            '--prompt-hash',
            promptHash,
            '--run',
            id,
            '--out',
            out,
            ...(opt('--person-model') ? ['--person-model', opt('--person-model')!] : []),
            ...(opt('--judge-model') ? ['--judge-model', opt('--judge-model')!] : []),
          ],
          join(labDir(), 'logs', `${id}-${w.s.id}-${w.rep}.log`),
        );
        const m = existsSync(out)
          ? (JSON.parse(readFileSync(out, 'utf8')) as LabMeeting)
          : undefined;
        console.log(
          `   ${w.s.id} #${w.rep}: ${m?.ok ? `overall ${m.judgement?.overall ?? '-'}/10, ${m.turns.length} turns, first sound p50 ${s(pct(m.turns.map((t) => t.firstSoundMs ?? 0).filter(Boolean), 50))}` : `failed: ${m?.error ?? 'no output'}`}`,
        );
      }
    }),
  );
  // A meeting whose process died before writing is a failed meeting, not a missing one.
  const meetings = work.map(({ s: sc, rep }, i): LabMeeting => {
    const f = outs[i];
    if (f && existsSync(f)) return JSON.parse(readFileSync(f, 'utf8')) as LabMeeting;
    return {
      scenario: sc.id,
      rep,
      host: hostLabel(providerFor(o.provider).label, promptHash),
      ok: false,
      error: 'the meeting process ended without writing its result',
      turns: [],
      transcript: '',
      jobs: [],
      wallMs: 0,
      usage: { hostUsd: 0, personUsd: 0, workerUsd: 0, judgeUsd: 0 },
    };
  });
  rmSync(tmp, { recursive: true, force: true });
  const run: LabRun = {
    meta: {
      id,
      at: new Date().toISOString(),
      host: hostLabel(providerFor(o.provider).label, promptHash),
      provider: o.provider,
      ...(providerFor(o.provider).hostModel && { model: providerFor(o.provider).hostModel }),
      promptHash,
      worker: o.worker,
      split: o.split,
      scenarios: scenarios.map((x) => x.id),
      repeat: o.repeat,
      personModel: personModel(),
      judgeModel: judgeModel(),
      judgeHash: hashText(readFileSync(join(repoRoot, 'evals', 'host-lab', 'judge.md'), 'utf8')),
      ...(o.name && { note: o.name }),
      ...(o.iteration && { iteration: o.iteration }),
      labVersion: LAB_VERSION,
    },
    summary: summarize(meetings),
    meetings,
  };
  const f = saveRun(run);
  printTable([run]);
  console.log(`saved ${f}`);
  return run;
}

const s = (ms?: number) => (ms === undefined ? '-' : `${(ms / 1000).toFixed(1)}s`);

function printTable(runs: { meta: LabRun['meta']; summary: LabRunSummary }[]) {
  const head = [
    'run',
    'host',
    'split',
    'n',
    'overall',
    ...DIMENSIONS.map((d) => d.slice(0, 5)),
    'beats',
    'severe',
    'never',
    'sound p50',
    'p95',
    'speed',
    'heard',
    'answer p50',
    'p90',
    'slow',
    'silent',
  ];
  console.log(head.join('\t'));
  for (const r of runs) {
    const x = r.summary;
    console.log(
      [
        r.meta.id.slice(-28),
        r.meta.host,
        r.meta.split,
        `${x.meetings - x.failed}/${x.meetings}`,
        x.overall.toFixed(2),
        ...DIMENSIONS.map((d) => x.scores[d].toFixed(1)),
        `${x.beatsPassed}/${x.beatsTotal}`,
        x.severe,
        x.broke,
        s(x.firstSoundP50),
        s(x.firstSoundP95),
        ...speedCells(r),
      ].join('\t'),
    );
  }
}

/** The responsiveness columns; worked out from the saved meetings for runs made before it. */
function speedCells(r: { meta: LabRun['meta']; summary: LabRunSummary }): string[] {
  let x = r.summary.responsive;
  if (!x) {
    try {
      x = responsiveness(loadRun(r.meta.id).meetings);
    } catch {
      return ['', '', '', '', '', ''];
    }
  }
  return [
    x.score.toFixed(1),
    s(x.heardP50),
    s(x.answerP50),
    s(x.answerP90),
    `${x.slow}/${x.turns}`,
    String(x.silent),
  ];
}

// ── pair: blind pairwise on matching scenarios ────────────────────────────────────────────

export async function pairRuns(
  a: LabRun,
  b: LabRun,
): Promise<{ wins: number; losses: number; ties: number; verdicts: PairVerdict[] }> {
  const config = labConfig();
  const scenarios = new Map(loadScenarios().map((x) => [x.id, x]));
  const traceDir = mkdtempSync(join(tmpdir(), 'inloop-lab-pair-'));
  const verdicts: PairVerdict[] = [];
  try {
    const pairs = a.meetings
      .filter((m) => m.ok)
      .map((m) => ({
        m,
        n: b.meetings.find((x) => x.ok && x.scenario === m.scenario && x.rep === m.rep),
      }))
      .filter((x): x is { m: LabMeeting; n: LabMeeting } => Boolean(x.n));
    let i = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (i < pairs.length) {
          const { m, n } = pairs[i++]!;
          const sc = scenarios.get(m.scenario);
          if (!sc) continue;
          try {
            const r = await judgePair({
              config,
              model: judgeModel(),
              scenario: sc,
              caseAbout: caseAbout(sc.case),
              a: m,
              b: n,
              traceDir,
            });
            verdicts.push({ ...r.verdict, a: a.meta.id, b: b.meta.id, rep: m.rep });
          } catch (e) {
            console.log(`   pair ${m.scenario}: ${String(e)}`);
          }
        }
      }),
    );
  } finally {
    rmSync(traceDir, { recursive: true, force: true });
  }
  appendPairs(verdicts);
  // From b's side: did the candidate (b) win?
  const wins = verdicts.filter((v) => v.winner === 'b').length;
  const losses = verdicts.filter((v) => v.winner === 'a').length;
  return { wins, losses, ties: verdicts.length - wins - losses, verdicts };
}

// ── improve: the loop ─────────────────────────────────────────────────────────────────────

function failureDigest(run: LabRun, max = 40): string {
  const rows: string[] = [];
  for (const m of run.meetings) {
    if (!m.ok) {
      rows.push(`[${m.scenario}] the meeting failed: ${m.error}`);
      continue;
    }
    const j = m.judgement;
    if (!j) continue;
    rows.push(`[${m.scenario}] overall ${j.overall}/10. ${j.summary}`);
    for (const f of j.failures.filter((x) => x.fix !== 'scenario'))
      rows.push(`  sev ${f.severity} ${f.fix} turn ${f.turn}: ${f.what} — "${f.quote}"`);
    for (const b of j.beats.filter((x) => !x.pass))
      rows.push(`  beat failed [${b.probe}]: ${b.why}`);
    for (const x of j.broke) rows.push(`  NEVER broken: ${x}`);
  }
  return rows.slice(0, max * 4).join('\n');
}

function worstTranscripts(run: LabRun, k = 3): string {
  return run.meetings
    .filter((m) => m.judgement)
    .sort((x, y) => x.judgement!.overall - y.judgement!.overall)
    .slice(0, k)
    .map(
      (m) => `### ${m.scenario} (overall ${m.judgement!.overall})\n${m.transcript.slice(0, 9000)}`,
    )
    .join('\n\n');
}

async function propose(config: Config, prompt: string, run: LabRun, history: Iteration[]) {
  const traceDir = mkdtempSync(join(tmpdir(), 'inloop-lab-improve-'));
  try {
    const r = await askModel({
      config,
      model: OPUS,
      role: 'lab-improve',
      effort: 'xhigh',
      traceDir,
      schema: PROPOSE_SCHEMA,
      text: [
        "You improve the instructions of the meeting host in In the Loop, a Mac app where people work with Claude in short voice meetings. The host is a fast model; the app around it handles speech, the stage, fixed hand-off lines and the delivery of Claude's background answers. Your edits change only the host's system prompt.",
        'Goal: a host people genuinely prefer to chat: fast to its first words, honest (never invents), natural and brief for voice, warm, and it moves the meeting forward. A strong model judged the last run; its failures are below with the worst meetings.',
        'Rules for edits:',
        "- Fix the causes behind several failures, not one meeting. Prefer sharpening or replacing an existing instruction to adding a new one; delete instructions that cause failures. Keep the prompt about the same length or shorter: every token is read before the host's first word.",
        '- Never add scenario-specific facts (names, bakeries, products). Never weaken honesty or hand-off rules to win a score.',
        '- Ignore failures marked `code` or `worker` unless the prompt can genuinely help; list them in `not_prompt` instead.',
        '- Each change is an exact replacement: `old` must be copied verbatim from the prompt (unique, at least a full sentence), `new` is what replaces it (may be empty to delete). To add a new instruction, replace an adjacent sentence with itself plus the addition.',
        "- 1 to 5 changes. Earlier rounds below: don't repeat a rejected idea unless you change it materially.",
        '## Earlier rounds',
        history.length
          ? history
              .slice(-8)
              .map((h) => `- ${h.verdict}: ${h.diagnosis.slice(0, 300)} (${h.reason})`)
              .join('\n')
          : '(none)',
        '## The judged failures of the current host',
        failureDigest(run),
        '## The worst meetings',
        worstTranscripts(run),
        '## The current host prompt',
        prompt,
      ].join('\n\n'),
    });
    return r.structured as {
      diagnosis: string;
      changes: { why: string; old: string; new: string }[];
      not_prompt: string[];
    };
  } finally {
    rmSync(traceDir, { recursive: true, force: true });
  }
}

const PROPOSE_SCHEMA = {
  type: 'object',
  properties: {
    diagnosis: {
      type: 'string',
      description: 'The two or three causes behind most failures, with evidence.',
    },
    changes: {
      type: 'array',
      items: {
        type: 'object',
        properties: { why: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' } },
        required: ['why', 'old', 'new'],
        additionalProperties: false,
      },
    },
    not_prompt: {
      type: 'array',
      items: { type: 'string' },
      description: 'Failures the prompt cannot fix (code, worker), for the engineer.',
    },
  },
  required: ['diagnosis', 'changes', 'not_prompt'],
  additionalProperties: false,
};

function weekUsed(): number {
  return lastPlanUsage()?.week?.utilization ?? 0;
}

async function improve() {
  const rounds = Number(opt('--rounds') ?? 4);
  const stopAt = Number(opt('--stop-at-week') ?? 0.45);
  const provider = opt('--provider') ?? 'claude-haiku';
  // Two at a time: three meetings beside other work ran the Mac out of memory (2026-11-03).
  const jobs = Number(opt('--jobs') ?? 2);
  // Three per scenario: one meeting's overall moves about 1.8 between runs of the same prompt,
  // so 16 single meetings can't resolve less than about ±0.9 (the A/A run, 2026-11-03).
  const repeat = Number(opt('--repeat') ?? 3);
  const worker = opt('--worker') ?? 'real';
  const config = labConfig();
  const base = champion();
  let prompt = base
    ? loadLabPrompt(base.promptHash)
    : readFileSync(join(repoRoot, 'prompts', 'host.md'), 'utf8');
  // The latest run of this prompt and host that covers the train split (an "all" run counts).
  const latest = (split: 'train' | 'holdout', hash: string) => {
    const r = listRuns()
      .filter(
        (x) =>
          x.meta.labVersion === LAB_VERSION &&
          x.meta.promptHash === hash &&
          x.meta.provider === provider &&
          x.meta.worker === worker &&
          x.meta.repeat === repeat &&
          x.meta.personModel === personModel() &&
          x.meta.judgeModel === judgeModel() &&
          x.meta.judgeHash === currentJudgeHash() &&
          (x.meta.split === split || x.meta.split === 'all') &&
          x.summary.meetings - x.summary.failed >= 3,
      )
      .at(-1);
    const run = r && safeLoad(r.meta.id);
    return run && subRun(run, split);
  };
  const startHash = hashText(prompt);
  let incumbent: LabRun | undefined = latest('train', startHash);
  if (!incumbent && weekUsed() >= stopAt) {
    console.log(
      `not starting: the week's plan window is at ${(weekUsed() * 100).toFixed(0)}% (limit ${stopAt * 100}%)`,
    );
    return;
  }
  if (!incumbent) {
    incumbent = await labRun({
      name: 'incumbent',
      provider,
      prompt,
      split: 'train',
      repeat,
      jobs,
      worker,
    });
    setChampion({
      promptHash: incumbent.meta.promptHash,
      run: incumbent.meta.id,
      at: new Date().toISOString(),
      why: 'starting point',
    });
  }
  for (let round = 1; round <= rounds; round++) {
    if (weekUsed() >= stopAt) {
      console.log(
        `stopping: the week's plan window is at ${(weekUsed() * 100).toFixed(0)}% (limit ${stopAt * 100}%)`,
      );
      break;
    }
    const itId = timeId('run').replace(/^run/, 'it');
    console.log(
      `\n── round ${round}: ${itId} (incumbent ${incumbent.meta.id}, overall ${incumbent.summary.overall.toFixed(2)})`,
    );
    const history = listIterations();
    const it: Iteration = {
      id: itId,
      at: new Date().toISOString(),
      parent: incumbent.meta.promptHash,
      incumbentRun: incumbent.meta.id,
      diagnosis: '',
      changes: [],
      verdict: 'error',
      reason: '',
    };
    try {
      const p = await propose(config, prompt, incumbent, history);
      it.diagnosis =
        p.diagnosis + (p.not_prompt.length ? `\nNot the prompt: ${p.not_prompt.join(' | ')}` : '');
      let candidate = prompt;
      for (const ch of p.changes) {
        const applied = ch.old.length > 20 && candidate.split(ch.old).length === 2;
        if (applied) candidate = candidate.replace(ch.old, ch.new);
        it.changes.push({ ...ch, applied });
      }
      console.log(`diagnosis: ${p.diagnosis.slice(0, 400)}`);
      console.log(
        `changes applied: ${it.changes.filter((c) => c.applied).length}/${it.changes.length}`,
      );
      if (candidate === prompt) {
        it.reason = 'no change applied';
        appendIteration(it);
        continue;
      }
      it.promptHash = savePrompt(candidate);
      const cand = await labRun({
        name: `cand-r${round}`,
        provider,
        prompt: candidate,
        split: 'train',
        repeat,
        jobs,
        worker,
        iteration: itId,
      });
      it.candidateRun = cand.meta.id;
      const pw = await pairRuns(incumbent, cand);
      it.pairwise = { wins: pw.wins, losses: pw.losses, ties: pw.ties };
      const c = cand.summary;
      const inc = incumbent.summary;
      const decided = pw.wins + pw.losses;
      // The paired difference per scenario, against its own noise: a gain must be at least a
      // quarter point and two standard errors (an A/A run of one prompt moved +0.14 ± 0.48).
      const d = pairedDelta(incumbent, cand);
      const checks = [
        [
          d.n >= 8 && d.mean >= 0.25 && d.mean >= 2 * d.se,
          `overall per scenario ${d.mean >= 0 ? '+' : ''}${d.mean.toFixed(2)} ± ${d.se.toFixed(2)} (n ${d.n}; ${inc.overall.toFixed(2)} → ${c.overall.toFixed(2)})`,
        ],
        [
          pw.losses - pw.wins <= Math.max(2, decided * 0.2),
          `pairwise ${pw.wins}-${pw.losses}-${pw.ties}`,
        ],
        [
          c.broke / Math.max(1, c.meetings) <= inc.broke / Math.max(1, inc.meetings),
          `never broken ${inc.broke} → ${c.broke}`,
        ],
        [
          c.severe / Math.max(1, c.meetings) <= inc.severe / Math.max(1, inc.meetings) + 0.1,
          `severe ${inc.severe} → ${c.severe}`,
        ],
        [
          (c.firstSoundP50 ?? 0) <= (inc.firstSoundP50 ?? 0) * 1.15 + 150,
          `first sound p50 ${s(inc.firstSoundP50)} → ${s(c.firstSoundP50)}`,
        ],
        [c.failed <= inc.failed, `failed meetings ${inc.failed} → ${c.failed}`],
      ] as const;
      const bad = checks.filter(([okay]) => !okay).map(([, why]) => why);
      it.reason = checks.map(([okay, why]) => `${okay ? '✓' : '✗'} ${why}`).join('; ');
      if (bad.length) {
        it.verdict = 'rejected';
      } else {
        // The holdout split guards against tuning to the train scenarios.
        const before =
          latest('holdout', incumbent.meta.promptHash) ??
          (await labRun({
            name: 'incumbent-holdout',
            provider,
            prompt,
            split: 'holdout',
            repeat,
            jobs,
            worker,
          }));
        const hold = await labRun({
          name: `cand-r${round}-holdout`,
          provider,
          prompt: candidate,
          split: 'holdout',
          repeat,
          jobs,
          worker,
          iteration: itId,
        });
        it.holdoutRun = hold.meta.id;
        const hp = before ? await pairRuns(before, hold) : { wins: 0, losses: 0, ties: 0 };
        const hd = before ? pairedDelta(before, hold) : { mean: 0, se: 0, n: 0 };
        const holdOk =
          before !== undefined &&
          hd.n >= Math.ceil(loadScenarios('holdout').length * 0.75) &&
          hold.summary.failed <= before.summary.failed &&
          hd.mean >= -0.25 &&
          hold.summary.broke <= (before?.summary.broke ?? 0) &&
          hp.wins >= hp.losses;
        it.reason += `; holdout per scenario ${hd.mean >= 0 ? '+' : ''}${hd.mean.toFixed(2)} (n ${hd.n}), failed ${before?.summary.failed} → ${hold.summary.failed}, overall ${before?.summary.overall.toFixed(2)} → ${hold.summary.overall.toFixed(2)}, pairwise ${hp.wins}-${hp.losses}-${hp.ties}`;
        if (holdOk) {
          it.verdict = 'accepted';
          prompt = candidate;
          incumbent = cand;
          setChampion({
            promptHash: cand.meta.promptHash,
            run: cand.meta.id,
            at: new Date().toISOString(),
            why: it.reason,
          });
        } else it.verdict = 'rejected';
      }
    } catch (e) {
      it.reason = `error: ${e instanceof Error ? e.message : String(e)}`;
    }
    console.log(`${it.verdict}: ${it.reason}`);
    appendIteration(it);
  }
  const ch = champion();
  if (ch) {
    const out = join(repoRoot, 'scratch', 'host-lab-champion.md');
    mkdirSync(join(repoRoot, 'scratch'), { recursive: true });
    writeFileSync(out, loadLabPrompt(ch.promptHash));
    console.log(`champion ${ch.promptHash} (${ch.why}); its prompt is in ${out}`);
  }
}

/** The part of a run on one split, summarised again (an "all" run holds both). */
function subRun(run: LabRun, split: 'train' | 'holdout'): LabRun {
  if (run.meta.split === split) return run;
  const ids = new Set(loadScenarios(split).map((x) => x.id));
  const meetings = run.meetings.filter((m) => ids.has(m.scenario));
  return {
    meta: { ...run.meta, split, scenarios: run.meta.scenarios.filter((x) => ids.has(x)) },
    summary: summarize(meetings),
    meetings,
  };
}

function currentJudgeHash(): string {
  return hashText(readFileSync(join(repoRoot, 'evals', 'host-lab', 'judge.md'), 'utf8'));
}

function safeLoad(id: string): LabRun | undefined {
  try {
    return loadRun(id);
  } catch {
    return undefined;
  }
}

// ── main ──────────────────────────────────────────────────────────────────────────────────

function promptFromArgs(): string {
  if (opt('--prompt')) return readFileSync(resolve(opt('--prompt')!), 'utf8');
  if (opt('--prompt-hash')) return loadLabPrompt(opt('--prompt-hash')!);
  if (flag('--champion')) {
    const c = champion();
    if (!c) throw new Error('no champion yet');
    return loadLabPrompt(c.promptHash);
  }
  return readFileSync(join(repoRoot, 'prompts', 'host.md'), 'utf8');
}

switch (mode) {
  case 'gen':
    await gen();
    break;
  case 'meeting':
    await oneMeeting();
    break;
  case 'run':
    await labRun({
      name: opt('--name') ?? 'run',
      provider: opt('--provider') ?? 'claude-haiku',
      prompt: promptFromArgs(),
      split: opt('--split') ?? 'train',
      repeat: Number(opt('--repeat') ?? 1),
      jobs: Number(opt('--jobs') ?? 4),
      worker: opt('--worker') ?? 'real',
      only: positional,
    });
    break;
  case 'compare': {
    const ids = positional;
    const all = listRuns();
    printTable(
      ids.length ? all.filter((r) => ids.some((i) => r.meta.id.includes(i))) : all.slice(-8),
    );
    break;
  }
  case 'pair': {
    const [a, b] = positional;
    const r = await pairRuns(loadRun(a!), loadRun(b!));
    console.log(`b wins ${r.wins}, a wins ${r.losses}, ties ${r.ties}`);
    for (const v of r.verdicts)
      console.log(`  ${v.scenario}: ${v.winner} (${v.margin}) ${v.why.slice(0, 200)}`);
    break;
  }
  case 'improve':
    await improve();
    break;
  case 'view':
    await import('./host-lab-view.js');
    break;
  default:
    console.log('modes: gen, run, compare, pair, improve, view');
}
