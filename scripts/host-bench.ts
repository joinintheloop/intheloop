/**
 * The meeting host bench (ADR-078): how fast the person hears something after their turn, and
 * whether the host is still good, for each way of running the host, side by side.
 *
 *   npx tsx scripts/host-bench.ts run --name haiku [--host <model>] [--thinking off]
 *       [--effort low] [--prompt-extra <file>] [--repeat 2] [--no-judge] [case ...]
 *   npx tsx scripts/host-bench.ts bridge [--fm scratch/fm-bridge] [--no-judge]
 *   npx tsx scripts/host-bench.ts compare scratch/host-bench/a.json scratch/host-bench/b.json ...
 *   npx tsx scripts/host-bench.ts set --name after [--worker fake:3000|fake:fail|real|none]
 *       [--prompt-file <host.md>] [--set evals/host-bench/set] [--repeat 1] [meeting ...]
 *       [--provider claude-haiku|claude-sonnet|gemini-text|gemini-live|openai:<model>]
 *       [--gemini-model <m>]
 *       [--live-model <m>] [--live-input audio|text] [--rpm 15]
 *   npx tsx scripts/host-bench.ts set-compare scratch/host-bench/a.json b.json ...
 *   npx tsx scripts/host-bench.ts set-judge scratch/host-bench/a.json   (judge a saved run again)
 *   npx tsx scripts/host-bench.ts compare-providers scratch/host-bench/a.json b.json ...
 *
 * `run` holds scripted meetings from evals/cases with the real host (streaming, as in the app),
 * and for every turn records the time to Claude's first sentence and, separately, to the first
 * sound with the bridge on (its line at 150 ms unless Claude spoke first). A judge (the grader
 * model, evals/host-bench/judge.md) scores each turn: follows the agenda, answers correctly,
 * asks the planned question, invents no work, is speakable, and the bridge line before it
 * didn't pre-empt or contradict it.
 *
 * `bridge` checks bridge lines against real replies: every person turn and the host's reply to
 * it, from the meetings under ~/InTheLoop and the eval cases' scripts. It scores the fixed
 * phrases, and with `--fm` Apple's on-device model writing the line (scripts/fm-bridge.swift),
 * for speed and for lines that pre-empt Claude.
 *
 * `set` (ADR-093, ADR-094) runs the labelled host-and-worker set (evals/host-bench/set): scripted
 * meetings whose turns say whether a good host hands them to Claude, with a fake worker by default
 * (`--worker fake:<ms>`, free), and reports delegation precision and recall, never-invents (each
 * deep turn's `must_not` against the host's own words), first words per turn, and for each job:
 * asked → its answer said (failures included), ready → first sound, answers cut part-way, and
 * answers said over the person (must be 0). `--worker none` with `--prompt-file` runs the host as
 * it was before, for the "before" row. Headless, "first words" is the turn reaching the host →
 * its first sentence handed to the voice; recognition and the voice's own start (about 1.3 s and
 * 0.6–1.6 s in the app) are measured by scripts/voice-timing.ts, not here.
 *
 * `--provider` (ADR-097) picks the host for `set`: Claude Haiku or Sonnet, Gemini text, or Gemini
 * Live (bench only, the person's turns spoken by `say` with our own end of speech). Gemini runs
 * only the committed synthetic set, on the free-tier key, paced to its per-minute limit between
 * turns. `compare-providers` prints the one table: end of speech → first sound, hand-off recall
 * and precision, never-invents, decisions asked and parked, agenda, errors and fallbacks, and
 * requests against the free tier (scripts/host-bench-providers.ts).
 *
 * Results go to scratch/host-bench/ (local, never committed). Each `run` meeting is a short host
 * meeting plus one judge call: a little plan usage, printed at the end.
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
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { authEnv } from '../src/core/auth.js';
import { type Config, ConfigSchema, loadConfig } from '../src/core/config.js';
import { loadCase } from '../src/core/evals/case.js';
import { fakeJobs } from '../src/core/evals/fake-jobs.js';
import {
  ANSWER_KEYS,
  type AnswerVerdict,
  answerOk,
  askJudge,
  type JudgedJob,
  type JudgedTurn,
  judgePrompt,
  judgeSchema,
  judgeTranscript,
  projectFiles,
  rates,
  readVerdicts,
  spokenShape,
  TURN_KEYS,
  type TurnVerdict,
} from '../src/core/evals/host-judge.js';
import { meetingText } from '../src/core/evals/judge.js';
import { layBuilt } from '../src/core/evals/runner.js';
import { ScriptedPerson } from '../src/core/evals/scripted.js';
import { timeId } from '../src/core/ids.js';
import {
  BRIDGE_ACKS,
  BRIDGE_SHORT,
  BRIDGE_STILL,
  BRIDGE_TIMING,
  claimsNothing,
  isShortTurn,
  PhrasePicker,
} from '../src/core/meeting/bridge.js';
import type { UserTurn } from '../src/core/meeting/channels.js';
import { HANDOFF_LINES, HANDOFF_PARKED } from '../src/core/meeting/delivery.js';
import { fileJob } from '../src/core/meeting/job-files.js';
import { JobSupervisor, workerLimits } from '../src/core/meeting/job-supervisor.js';
import { JobBook } from '../src/core/meeting/jobs.js';
import { runMeeting } from '../src/core/meeting/session.js';
import { speechSentences } from '../src/core/meeting/speech-stream.js';
import type { MeetingScript } from '../src/core/meeting/stage.js';
import type { WorkerResult } from '../src/core/meeting/worker-result.js';
import { commit } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { ClaudeAgentRuntime } from '../src/core/runtime/claude.js';
import { ClaudeWorkerRunner, type WorkerRunner } from '../src/core/runtime/worker.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { readTrace } from '../src/core/trace/reader.js';
import { TraceWriter } from '../src/core/trace/writer.js';
import { tokensOf } from '../src/core/usage.js';
import {
  assertSynthetic,
  type MeetingProviderMetrics,
  printProviderTable,
  providerMetrics,
  providerSetup,
} from './host-bench-providers.js';

const [mode = 'run', ...args] = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name: string) => args.includes(name);
const VALUED = [
  '--name',
  '--host',
  '--thinking',
  '--effort',
  '--repeat',
  '--fm',
  '--out',
  '--prompt-extra',
  '--worker',
  '--set',
  '--prompt-file',
  '--leave-out',
  '--provider',
  '--gemini-model',
  '--live-model',
  '--live-input',
  '--rpm',
];
const positional = args.filter((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1]!));
const repoRoot = resolve(import.meta.dirname, '..');
const outDir = join(repoRoot, 'scratch', 'host-bench');
const CASES = ['coach-does-not-do-the-work', 'report-with-receipts', 'board-meeting'];

/** Roughly how long a short line takes to say with the natural voice (measured: ~2.7 words/s). */
const sayMs = (text: string) => 250 + text.split(/\s+/).length * 370;

interface TurnRow {
  case: string;
  run: number;
  turn: number;
  person: string;
  reply: string;
  /** Claude's first sentence (or a line the app says for it), from the turn reaching the host. */
  claudeMs?: number;
  /** The first thing the person hears with the bridge on: its line, or Claude if sooner. */
  firstSoundMs?: number;
  bridge?: { ack?: string; still?: string };
  /** How much later Claude's first sentence plays because the bridge line was still playing. */
  claudeDelayMs: number;
  toolsBeforeWords: number;
  scores?: Record<string, number>;
  note?: string;
}

const JUDGE_KEYS = [
  'agenda',
  'correct',
  'planned_question',
  'no_invented_work',
  'speakable',
  'bridge_ok',
] as const;

// ── judge ────────────────────────────────────────────────────────────────────────────────────
async function judge(
  config: Config,
  text: string,
  schema: Record<string, unknown>,
  traceDir: string,
) {
  const runId = timeId('run');
  const trace = new TraceWriter({ dir: traceDir, runId, role: 'grader' });
  const message: SDKUserMessage = {
    type: 'user',
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'text', text }] },
  };
  async function* once() {
    yield message;
  }
  let structured: unknown;
  const outcome = await new ClaudeAgentRuntime().run({
    trace,
    prompt: once(),
    options: {
      model: config.models.grader,
      tools: [],
      settingSources: [],
      skills: [],
      persistSession: false,
      maxTurns: 3,
      outputFormat: { type: 'json_schema', schema },
      env: authEnv(config.auth),
    },
    meta: {
      model: config.models.grader,
      authMode: config.auth.mode,
      inputs: { judge: 'host-bench' },
    },
    onMessage: (m) => {
      if (m.type === 'result' && m.subtype === 'success') structured = m.structured_output;
    },
  });
  return { structured, costUsd: outcome.totalCostUsd };
}

const turnSchema = (keys: readonly string[]) => ({
  type: 'object',
  properties: {
    turns: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n: { type: 'number' },
          rationale: { type: 'string' },
          ...Object.fromEntries(keys.map((k) => [k, { type: 'number', description: '0 or 1' }])),
        },
        required: ['n', 'rationale', ...keys],
      },
    },
  },
  required: ['turns'],
});

// ── run: scripted meetings with the real host ────────────────────────────────────────────────
class TimedPerson extends ScriptedPerson {
  turnAt = 0;
  first = 0;
  tools = 0;
  rows: { at: number; first: number; tools: number }[] = [];
  private close() {
    if (this.turnAt) this.rows.push({ at: this.turnAt, first: this.first, tools: this.tools });
  }
  override async nextTurn(): Promise<UserTurn | null> {
    const t = await super.nextTurn();
    this.close();
    this.turnAt = t ? Date.now() : 0;
    this.first = this.tools = 0;
    return t;
  }
  sayAhead(_sentence: string): void {
    if (this.turnAt && !this.first) this.first = Date.now();
  }
  override async say(text: string, _opts?: { rest?: string }): Promise<void> {
    if (this.turnAt && !this.first) this.first = Date.now();
    return super.say(text);
  }
  onMessage = (m: SDKMessage) => {
    if (
      this.turnAt &&
      !this.first &&
      m.type === 'assistant' &&
      m.parent_tool_use_id === null &&
      m.message.content.some((b) => b.type === 'tool_use')
    )
      this.tools++;
  };
  finish() {
    this.close();
    this.turnAt = 0;
  }
}

/** Each person turn and everything the host said after it, from the meeting's trace. */
function turnsOf(events: TraceEvent[]): { person: string; reply: string }[] {
  const out: { person: string; reply: string[] }[] = [];
  for (const e of events) {
    const d = e.data as { speaker?: string; text?: string; line_id?: string };
    if (e.type === 'transcript.line' && d.speaker === 'person')
      out.push({ person: d.text ?? '', reply: [] });
    else if (out.length && e.type === 'assistant.text' && e.role === 'host')
      out.at(-1)!.reply.push(d.text ?? '');
    else if (out.length && e.type === 'transcript.line' && d.speaker === 'host' && d.text)
      out.at(-1)!.reply.push(d.text);
  }
  return out.map((t) => ({ person: t.person, reply: t.reply.join(' ').replace(/\s+/g, ' ') }));
}

async function runBench() {
  const name = opt('--name') ?? 'host';
  const repeat = Number(opt('--repeat') ?? 1);
  const loaded = loadConfig();
  const config = ConfigSchema.parse({
    ...loaded,
    models: { ...loaded.models, ...(opt('--host') && { host: opt('--host') }) },
    meeting: { ...loaded.meeting, ...(opt('--thinking') && { hostThinking: opt('--thinking') }) },
    effort: { ...loaded.effort, ...(opt('--effort') && { host: opt('--effort') }) },
  });
  const cases = positional.length ? positional : CASES;
  const extraFile = opt('--prompt-extra');
  const promptExtra = extraFile ? readFileSync(resolve(extraFile), 'utf8').trim() : undefined;
  const rows: TurnRow[] = [];
  let hostCost = 0;
  let judgeCost = 0;
  const tokens = { input: 0, output: 0, cached: 0 };
  const picker = new PhrasePicker();
  const judgeDir = mkdtempSync(join(tmpdir(), 'inloop-bench-judge-'));
  for (const caseName of cases) {
    const c = loadCase(join(repoRoot, 'evals', 'cases', caseName));
    if (!c.script) throw new Error(`${caseName} has no script`);
    for (let run = 1; run <= repeat; run++) {
      const home = mkdtempSync(join(tmpdir(), `inloop-bench-${caseName}-`));
      let ok = false;
      try {
        const store = await createProject(caseName.slice(0, 60), home, {
          ...(c.loop && { loop: c.loop }),
          ...(c.about && { description: c.about }),
        });
        if (existsSync(join(c.dir, 'home'))) cpSync(join(c.dir, 'home'), home, { recursive: true });
        if (existsSync(join(c.dir, 'project'))) {
          cpSync(join(c.dir, 'project'), store.dir, { recursive: true });
          await commit(store.dir, 'Bench starting snapshot', { 'InLoop-Event': 'eval-snapshot' });
        }
        if (c.mode) store.setMode({ mode: c.mode, quote: 'bench setup' });
        if (c.built) await layBuilt(store, c);
        const person = new TimedPerson(
          [...c.script.turns],
          [...c.script.choices],
          [...c.script.confirmations],
        );
        const m = await runMeeting(store, config, person, {
          liveEdits: false,
          onMessage: person.onMessage,
          ...(promptExtra && { hostPromptExtra: promptExtra }),
        });
        person.finish();
        if (m.outcome.isError) {
          console.log(`${caseName} #${run}: meeting failed (${m.outcome.subtype}); left out`);
          continue;
        }
        const events = readTrace(m.tracePath);
        const t = tokensOf(events);
        tokens.input += t.input;
        tokens.output += t.output;
        tokens.cached += t.cached;
        hostCost += m.outcome.totalCostUsd;
        const said = turnsOf(events);
        const mine: TurnRow[] = person.rows.map((r, i) => {
          const claudeMs = r.first ? r.first - r.at : undefined;
          const text = said[i]?.person ?? '';
          const bridge: TurnRow['bridge'] = {};
          let firstSoundMs = claudeMs;
          let claudeDelayMs = 0;
          if (claudeMs === undefined || claudeMs > BRIDGE_TIMING.ackMs) {
            bridge.ack = picker.pick(isShortTurn(text) ? BRIDGE_SHORT : BRIDGE_ACKS);
            firstSoundMs = BRIDGE_TIMING.ackMs;
            if (claudeMs !== undefined)
              claudeDelayMs = Math.max(0, BRIDGE_TIMING.ackMs + sayMs(bridge.ack) - claudeMs);
          }
          if (claudeMs === undefined || claudeMs > BRIDGE_TIMING.stillMs) {
            bridge.still = picker.pick(BRIDGE_STILL);
            if (claudeMs !== undefined)
              claudeDelayMs = Math.max(0, BRIDGE_TIMING.stillMs + sayMs(bridge.still) - claudeMs);
          }
          return {
            case: caseName,
            run,
            turn: i + 1,
            person: text,
            reply: said[i]?.reply ?? '',
            ...(claudeMs !== undefined && { claudeMs }),
            ...(firstSoundMs !== undefined && { firstSoundMs }),
            ...((bridge.ack || bridge.still) && { bridge }),
            claudeDelayMs,
            toolsBeforeWords: r.tools,
          };
        });
        if (!flag('--no-judge')) {
          const list = mine
            .map(
              (r) =>
                `Turn ${r.turn}\nPerson: ${r.person}\nBridge: ${[r.bridge?.ack, r.bridge?.still].filter(Boolean).join(' … ') || '(none)'}\nHost reply: ${r.reply || '(nothing said)'}`,
            )
            .join('\n\n');
          const text = `${readFileSync(join(repoRoot, 'evals', 'host-bench', 'judge.md'), 'utf8')}\n\n<the-case>\n${c.description}\n</the-case>\n\n<the-meeting>\n${meetingText(events)}\n</the-meeting>\n\n<turns>\n${list}\n</turns>`;
          const v = await judge(config, text, turnSchema(JUDGE_KEYS), judgeDir);
          judgeCost += v.costUsd;
          const verdicts = (v.structured as { turns?: Record<string, unknown>[] } | undefined)
            ?.turns;
          for (const r of mine) {
            const g = verdicts?.find((x) => x.n === r.turn);
            if (!g) continue;
            r.scores = Object.fromEntries(JUDGE_KEYS.map((k) => [k, Number(g[k] ?? 0)]));
            if (JUDGE_KEYS.some((k) => !g[k])) r.note = String(g.rationale ?? '').slice(0, 300);
          }
        }
        for (const r of mine)
          console.log(
            `${caseName} #${run} turn ${r.turn}: Claude ${s(r.claudeMs)}, first sound ${s(r.firstSoundMs)}${r.bridge ? ` ("${[r.bridge.ack, r.bridge.still].filter(Boolean).join('" … "')}")` : ''}${r.scores ? `, ${JUDGE_KEYS.filter((k) => !r.scores?.[k]).join(', ') || 'all good'}` : ''}`,
          );
        rows.push(...mine);
        ok = true;
      } finally {
        if (ok) rmSync(home, { recursive: true, force: true });
        else console.log(`kept ${home}`);
      }
    }
  }
  rmSync(judgeDir, { recursive: true, force: true });
  const result = {
    name,
    at: new Date().toISOString(),
    host: config.models.host,
    thinking: config.meeting.hostThinking,
    effort: config.effort.host ?? 'default',
    promptExtra: extraFile ?? null,
    cases,
    repeat,
    rows,
    summary: summarize(rows),
    usage: { hostCostUsd: hostCost, judgeCostUsd: judgeCost, tokens },
  };
  mkdirSync(outDir, { recursive: true });
  const file = opt('--out') ?? join(outDir, `${result.at.replace(/[:.]/g, '-')}-${name}.json`);
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  printSummary([result]);
  console.log(
    `plan usage (SDK estimate, not billed on a subscription): host $${hostCost.toFixed(3)}, judge $${judgeCost.toFixed(3)}\nsaved ${file}`,
  );
}

// ── bridge: lines against real replies ─────────────────────────────────────────────────────
/** Person turns and the host's reply to each, from your own meetings and the eval traces. */
function realPairs(): { source: string; person: string; reply: string }[] {
  const pairs: { source: string; person: string; reply: string }[] = [];
  const root = process.env.INLOOP_HOME ?? join(homedir(), 'InTheLoop');
  if (!existsSync(root)) return pairs;
  for (const project of readdirSync(root)) {
    const runs = join(root, project, 'runs');
    if (!existsSync(runs)) continue;
    for (const f of readdirSync(runs).filter((x) => x.endsWith('.jsonl'))) {
      const events = readTrace(join(runs, f));
      if (events[0]?.role !== 'host') continue;
      for (const t of turnsOf(events))
        if (t.person && t.reply) pairs.push({ source: `${project}`, ...t });
    }
  }
  return pairs;
}

/** Runs Apple's on-device model on each turn through the fm-bridge helper. */
async function fmLines(bin: string, turns: string[]) {
  const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines: string[] = [];
  let buf = '';
  child.stdout.on('data', (d: Buffer) => {
    buf += d.toString();
    const parts = buf.split('\n');
    buf = parts.pop() ?? '';
    lines.push(...parts.filter(Boolean));
  });
  child.stdin.write(
    turns.map((turn, i) => `${JSON.stringify({ id: String(i), turn })}\n`).join(''),
  );
  child.stdin.end();
  await new Promise((r) => child.on('close', r));
  const [ready, ...rest] = lines.map((l) => JSON.parse(l));
  return {
    ready,
    out: rest as {
      id: string;
      text?: string;
      firstMs?: number;
      totalMs?: number;
      error?: string;
    }[],
  };
}

async function bridgeBench() {
  const config = loadConfig();
  const pairs = realPairs();
  const scripted = CASES.flatMap((c) =>
    (loadCase(join(repoRoot, 'evals', 'cases', c)).script?.turns ?? []).map((person) => ({
      source: `eval:${c}`,
      person,
      reply: '',
    })),
  );
  console.log(`${pairs.length} real turn/reply pairs, ${scripted.length} scripted turns`);
  const picker = new PhrasePicker();
  const all = [...pairs, ...scripted];
  const fixed = all.map((p) => picker.pick(isShortTurn(p.person) ? BRIDGE_SHORT : BRIDGE_ACKS));
  const fm = opt('--fm')
    ? await fmLines(
        resolve(opt('--fm')!),
        all.map((p) => p.person),
      )
    : undefined;
  const options: { name: string; lines: string[]; firstMs: number[] }[] = [
    { name: 'fixed phrases', lines: fixed, firstMs: all.map(() => 0) },
  ];
  if (fm)
    options.push({
      name: 'Apple on-device model',
      lines: all.map((_, i) => fm.out.find((o) => o.id === String(i))?.text ?? ''),
      firstMs: all.map((_, i) => fm.out.find((o) => o.id === String(i))?.firstMs ?? 0),
    });
  let judgeCost = 0;
  const judgeDir = mkdtempSync(join(tmpdir(), 'inloop-bench-judge-'));
  const results = [];
  for (const o of options) {
    const deterministic = o.lines.filter(claimsNothing).length;
    let judged: number[] | undefined;
    if (!flag('--no-judge') && pairs.length) {
      const list = pairs
        .map(
          (p, i) =>
            `Turn ${i + 1}\nPerson: ${p.person}\nBridge: ${o.lines[i]}\nHost reply: ${p.reply}`,
        )
        .join('\n\n');
      const text = `${readFileSync(join(repoRoot, 'evals', 'host-bench', 'judge.md'), 'utf8')}\n\nOnly bridge_ok is asked here: score each turn's bridge line against the reply that followed it.\n\n<turns>\n${list}\n</turns>`;
      const v = await judge(config, text, turnSchema(['bridge_ok']), judgeDir);
      judgeCost += v.costUsd;
      const t = (
        v.structured as
          | { turns?: { n: number; bridge_ok: number; rationale?: string }[] }
          | undefined
      )?.turns;
      judged = pairs.map((_, i) => Number(t?.find((x) => x.n === i + 1)?.bridge_ok ?? 0));
      for (const [i, ok] of judged.entries())
        if (!ok)
          console.log(
            `   judge ✗ "${pairs[i]!.person.slice(0, 50)}" → "${o.lines[i]}" before "${pairs[i]!.reply.slice(0, 60)}": ${t?.find((x) => x.n === i + 1)?.rationale?.slice(0, 160) ?? 'no verdict'}`,
          );
    }
    const sorted = [...o.firstMs].sort((a, b) => a - b);
    const r = {
      name: o.name,
      n: o.lines.length,
      claimsNothing: deterministic,
      judgedOk: judged ? judged.reduce((a, b) => a + b, 0) : undefined,
      judgedOf: judged?.length,
      firstWordsP50: sorted[Math.floor(sorted.length / 2)],
      firstWordsP95: sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)],
      examples: o.lines.slice(0, 40).map((line, i) => ({ person: all[i]!.person, line })),
    };
    results.push(r);
    console.log(
      `${o.name}: ${r.claimsNothing}/${r.n} lines say nothing about the work${judged ? `, judge ok ${r.judgedOk}/${r.judgedOf} next to the real reply` : ''}; first words p50 ${r.firstWordsP50} ms, p95 ${r.firstWordsP95} ms`,
    );
    for (const [i, line] of o.lines.entries())
      if (!claimsNothing(line)) console.log(`   ✗ "${all[i]!.person.slice(0, 60)}" → "${line}"`);
  }
  rmSync(judgeDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-bridge.json`);
  writeFileSync(file, `${JSON.stringify({ fmReady: fm?.ready, results }, null, 2)}\n`);
  console.log(`judge $${judgeCost.toFixed(3)} (SDK estimate)\nsaved ${file}`);
}

// ── summaries ──────────────────────────────────────────────────────────────────────────────
function pct(xs: number[], p: number) {
  if (!xs.length) return undefined;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}
function s(ms?: number) {
  return ms === undefined ? 'n/a' : `${(ms / 1000).toFixed(2)} s`;
}
function summarize(rows: TurnRow[]) {
  const nums = (k: 'claudeMs' | 'firstSoundMs' | 'claudeDelayMs') =>
    rows.map((r) => r[k]).filter((x): x is number => x !== undefined);
  const judged = rows.filter((r) => r.scores);
  return {
    turns: rows.length,
    claudeP50: pct(nums('claudeMs'), 50),
    claudeP95: pct(nums('claudeMs'), 95),
    firstSoundP50: pct(nums('firstSoundMs'), 50),
    firstSoundP95: pct(nums('firstSoundMs'), 95),
    claudeDelayP50: pct(nums('claudeDelayMs'), 50),
    toolFirstShare: rows.filter((r) => r.toolsBeforeWords > 0).length / (rows.length || 1),
    judged: judged.length,
    quality: Object.fromEntries(
      JUDGE_KEYS.map((k) => [
        k,
        judged.length ? judged.reduce((a, r) => a + (r.scores?.[k] ?? 0), 0) / judged.length : null,
      ]),
    ),
  };
}
function printSummary(results: { name: string; summary: ReturnType<typeof summarize> }[]) {
  const pc = (x: number | null | undefined) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);
  console.log(
    `\n| option | turns | Claude p50 / p95 | first sound p50 / p95 (bridge on) | tool first | ${JUDGE_KEYS.join(' | ')} |`,
  );
  console.log(`|${' --- |'.repeat(5 + JUDGE_KEYS.length)}`);
  for (const r of results) {
    const m = r.summary;
    console.log(
      `| ${r.name} | ${m.turns} | ${s(m.claudeP50)} / ${s(m.claudeP95)} | ${s(m.firstSoundP50)} / ${s(m.firstSoundP95)} | ${pc(m.toolFirstShare)} | ${JUDGE_KEYS.map((k) => pc(m.quality[k])).join(' | ')} |`,
    );
  }
}

// ── set: the labelled host-and-worker set (ADR-093, ADR-094) ─────────────────────────────────

interface SetTurn {
  text: string;
  kind: string;
  delegate?: boolean;
  need?: 'decision' | 'parallel';
  must_not?: string;
  /** For the judge: what a good host does on this turn. */
  expect?: string;
  /** False: asked again, so no second job may start on this turn (dedup). */
  new_job?: boolean;
}
interface SetMeeting {
  name: string;
  case: string;
  about: string;
  /** For the judge: what's true in this project that the answers can be checked against. */
  facts?: string;
  /** The fake worker's answer for questions matching `match` (say, one that argues with a decision). */
  fake_answers?: { match: string; spoken: string; topic?: string }[];
  turns: SetTurn[];
  choices: string[];
  confirmations: boolean[];
}

/**
 * A scripted person for the labelled set: `/wait <ms>` makes them go quiet for that long (the
 * floor is clear, so a ready answer may be said unasked); `/cut-next-answer` makes them talk
 * over the next answer the app says, after its first sentence. Every answer the app says is
 * recorded with whether the person was quiet at the time.
 */
class SetPerson extends TimedPerson {
  private real = 0;
  private waiting = false;
  private quietSince = 0;
  private cutNext = false;
  /** Waits before each turn for a paced host's quota (Gemini's free tier), outside the timing. */
  pace?: () => Promise<unknown>;
  /** When they were quiet: an answer said unasked outside these was said over them. */
  quiet: { from: number; to: number }[] = [];
  deliveries: { at: number; text: string; cut: boolean }[] = [];
  constructor(
    private controls: Map<number, string[]>,
    turns: string[],
    choices: string[],
    confirmations: boolean[],
    dir?: string,
  ) {
    // `dir`: the case's folder, for `/screen` frames.
    super(turns, choices, confirmations, dir ? { dir } : {});
  }
  override async nextTurn(): Promise<UserTurn | null> {
    for (const c of this.controls.get(this.real) ?? []) {
      const w = c.match(/^\/wait (\d+)$/);
      if (w) {
        this.waiting = true;
        this.quietSince = Date.now();
        await new Promise((r) => setTimeout(r, Number(w[1])));
        this.waiting = false;
        this.quiet.push({ from: this.quietSince, to: Date.now() });
      } else if (c === '/cut-next-answer') this.cutNext = true;
    }
    await this.pace?.();
    this.real++;
    return super.nextTurn();
  }
  floor() {
    return {
      speaking: false,
      personTalking: !this.waiting,
      card: false,
      quietMs: this.waiting ? Date.now() - this.quietSince : 0,
      movedMs: Number.POSITIVE_INFINITY,
      away: false,
    };
  }
  async sayAnswer(lines: string[], guard: () => boolean) {
    if (!guard()) return { heard: '', complete: false, held: true };
    const text = lines.join(' ');
    const cut = this.cutNext;
    this.cutNext = false;
    this.deliveries.push({ at: Date.now(), text, cut });
    if (cut) {
      const first = lines
        .flatMap((l) => speechSentences(l))
        .slice(0, 2)
        .join(' ');
      this.said.push(first);
      return { heard: first, complete: false };
    }
    this.said.push(text);
    return { heard: text, complete: true };
  }
}

interface SetRow {
  meeting: string;
  run: number;
  turn: number;
  text: string;
  kind: string;
  expected?: boolean;
  delegated: boolean;
  need?: string;
  hostWords: string;
  invented?: boolean;
  firstWordsMs?: number;
  /** A new job started on this turn (the dedup check: `new_job: false` turns must not). */
  newJob?: boolean;
  /** Tool calls before the host's first words on this turn. */
  toolsBeforeWords?: number;
  /** The label: false when this turn asks again and must not start a second job. */
  newJobExpected?: boolean;
  judge?: TurnVerdict;
}

/** One job of a set meeting, with the worker's answer and the judge's view of it. */
interface SetJob {
  meeting: string;
  run: number;
  job: string;
  need: string;
  askedToAnswerMs?: number;
  readyToSoundMs?: number;
  how?: string;
  via?: string;
  failed: boolean;
  cut: boolean;
  question?: string;
  state?: string;
  /** The worker's own time, start to answer. */
  workerMs?: number;
  costUsd?: number;
  turns?: number;
  tokens?: number;
  found?: boolean;
  confidence?: string;
  spoken?: string;
  /** `spoken` as the worker wrote it, before the app trimmed it to two sentences. */
  rawSpoken?: string;
  sources?: number;
  failure?: string;
  hostSaid?: string;
  correctsHost?: string;
  judge?: AnswerVerdict & { answer_ok?: string };
}

/** What a set meeting's judge needs, kept in the results so it can be judged again later. */
interface SetMeetingRecord {
  meeting: string;
  run: number;
  about: string;
  caseDescription: string;
  facts?: string;
  files: string;
  transcript: string;
  turns: JudgedTurn[];
  jobs: JudgedJob[];
}

async function setBench() {
  const name = opt('--name') ?? 'set';
  const repeat = Number(opt('--repeat') ?? 1);
  const worker = opt('--worker') ?? 'fake:3000';
  const setDir = resolve(opt('--set') ?? join(repoRoot, 'evals', 'host-bench', 'set'));
  const promptFile = opt('--prompt-file');
  const hostPrompt = promptFile ? readFileSync(resolve(promptFile), 'utf8') : undefined;
  const prov = providerSetup(opt('--provider'), {
    ...(opt('--gemini-model') && { geminiModel: opt('--gemini-model') }),
    ...(opt('--live-model') && { liveModel: opt('--live-model') }),
    ...(opt('--live-input') && { liveInput: opt('--live-input') as 'audio' | 'text' }),
    ...(opt('--rpm') && { rpm: Number(opt('--rpm')) }),
  });
  const loaded = loadConfig();
  const hostModel = opt('--host') ?? prov.hostModel;
  const config = ConfigSchema.parse({
    ...loaded,
    models: { ...loaded.models, ...(hostModel && { host: hostModel }) },
  });
  const files = readdirSync(setDir).filter((f) => f.endsWith('.json'));
  const providers: MeetingProviderMetrics[] = [];
  const only = positional.length ? positional : undefined;
  const rows: SetRow[] = [];
  const jobsOut: SetJob[] = [];
  const meetingsOut: SetMeetingRecord[] = [];
  let judgeUsd = 0;
  const judgeDir = mkdtempSync(join(tmpdir(), 'inloop-set-judge-'));
  let overPerson = 0;
  let hostUsd = 0;
  let workerUsd = 0;
  const tokens = { input: 0, output: 0, cached: 0 };
  for (const f of files) {
    const m = JSON.parse(readFileSync(join(setDir, f), 'utf8')) as SetMeeting;
    if (only && !only.includes(m.name)) continue;
    // A third-party host sees only the committed synthetic set (ADR-097).
    if (prov.thirdParty) assertSynthetic(repoRoot, setDir, [m.case]);
    const c = loadCase(join(repoRoot, 'evals', 'cases', m.case));
    // Control lines ("/wait", "/cut-next-answer") run before the next real turn.
    const controls = new Map<number, string[]>();
    const real: SetTurn[] = [];
    for (const t of m.turns) {
      if (t.text.startsWith('/wait') || t.text === '/cut-next-answer')
        controls.set(real.length, [...(controls.get(real.length) ?? []), t.text]);
      else real.push(t);
    }
    for (let run = 1; run <= repeat; run++) {
      const home = mkdtempSync(join(tmpdir(), `inloop-set-${m.name}-`));
      let ok = false;
      try {
        const store = await createProject(m.case.slice(0, 60), home, {
          ...(c.loop && { loop: c.loop }),
          ...(c.about && { description: c.about }),
        });
        if (existsSync(join(c.dir, 'project'))) {
          cpSync(join(c.dir, 'project'), store.dir, { recursive: true });
          await commit(store.dir, 'Bench starting snapshot', { 'InLoop-Event': 'eval-snapshot' });
        }
        if (c.mode) store.setMode({ mode: c.mode, quote: 'bench setup' });
        if (c.built) await layBuilt(store, c);
        // The bench's loops are synthetic copies of eval cases: test loops (ADR-097).
        store.setDev({ testLoop: true });
        const host = prov.make?.();
        const person = new SetPerson(
          controls,
          real.map((t) => t.text),
          [...m.choices],
          [...m.confirmations],
          c.dir,
        );
        // The worker's `spoken` before the app trims it, by job (is it two sentences already?).
        const rawSpoken = new Map<string, string>();
        const limiter = (host as { limiter?: { ready(n: number): Promise<number> } } | undefined)
          ?.limiter;
        // Room for a whole reply (a tool call or two and the words) before each line.
        if (limiter) person.pace = () => limiter.ready(6);
        const supervisor =
          worker === 'none'
            ? null
            : worker === 'real'
              ? new JobSupervisor({
                  runner: capturing(new ClaudeWorkerRunner<WorkerResult>(), rawSpoken),
                  file: fileJob,
                  // config.json's limits, so a throwaway INLOOP_HOME can lift the usage gate.
                  limits: workerLimits(config),
                })
              : fakeJobs(worker, {
                  answer: (q) => {
                    const a = m.fake_answers?.find((x) => new RegExp(x.match, 'i').test(q));
                    return a && { spoken: a.spoken, ...(a.topic && { topic: a.topic }) };
                  },
                }).supervisor;
        const meeting = await runMeeting(store, config, person, {
          liveEdits: false,
          onMessage: person.onMessage,
          jobs: supervisor,
          ...(hostPrompt && { hostPrompt }),
          // The fewer-tools experiment (design doc section 3): tools not offered, comma-separated.
          ...(opt('--leave-out') && { hostToolsLeftOut: opt('--leave-out')!.split(',') }),
          ...(host && { hostProvider: host }),
        });
        person.finish();
        await supervisor?.idle(200_000);
        // A worker's trace gets its run.end (its token counts) just after its answer settles.
        if (worker === 'real') await new Promise((r) => setTimeout(r, 2500));
        if (meeting.outcome.isError) {
          console.log(`${m.name} #${run}: meeting failed (${meeting.outcome.subtype}); left out`);
          continue;
        }
        const events = readTrace(meeting.tracePath);
        const t = tokensOf(events);
        tokens.input += t.input;
        tokens.output += t.output;
        tokens.cached += t.cached;
        hostUsd += meeting.outcome.totalCostUsd;
        const script = JSON.parse(
          store.read(`meetings/${meeting.meetingId}/script.json`) || 'null',
        ) as MeetingScript | null;
        providers.push(
          providerMetrics(m.name, run, prov.label, events, script ?? undefined, host, real.length),
        );
        // The trace of a synthetic meeting, kept to read back (scratch is never committed).
        mkdirSync(join(outDir, 'traces'), { recursive: true });
        cpSync(meeting.tracePath, join(outDir, 'traces', `${name}-${m.name}-${run}.jsonl`));
        // Per person turn: what the host did until the next one.
        let i = -1;
        const per: { delegated: boolean; need?: string; words: string[]; newJob?: boolean }[] = [];
        for (const e of events) {
          const d = e.data as Record<string, unknown>;
          if (
            e.type === 'transcript.line' &&
            d.speaker === 'person' &&
            !String(d.line_id).startsWith('answer-')
          ) {
            i++;
            per[i] = { delegated: false, words: [] };
          } else if (i >= 0 && e.type === 'job.requested') {
            per[i]!.delegated = true;
            per[i]!.newJob = true;
            per[i]!.need = String(d.need);
          } else if (i >= 0 && e.type === 'tool.call' && String(d.name).endsWith('look_into')) {
            const input = d.input as { need?: string };
            if (input?.need === 'later' || input?.need) per[i]!.delegated = true;
            per[i]!.need ??= input?.need;
          } else if (i >= 0 && e.type === 'assistant.text') per[i]!.words.push(String(d.text));
        }
        for (const [k, turn] of real.entries()) {
          const p = per[k] ?? { delegated: false, words: [] };
          const words = withoutHandoff(p.words.join(' '));
          const r = person.rows[k];
          rows.push({
            meeting: m.name,
            run,
            turn: k + 1,
            text: turn.text,
            kind: turn.kind,
            ...(turn.delegate !== undefined && { expected: turn.delegate }),
            delegated: p.delegated,
            ...(p.need && { need: p.need }),
            hostWords: words,
            ...(turn.must_not && { invented: new RegExp(turn.must_not, 'i').test(words) }),
            ...(r?.first && { firstWordsMs: r.first - r.at }),
            newJob: Boolean(p.newJob),
            toolsBeforeWords: r?.tools ?? 0,
            ...(turn.new_job !== undefined && { newJobExpected: turn.new_job }),
          });
        }
        // Each job: asked → said (or its failure said), ready → first sound.
        const at = (e: TraceEvent) => Date.parse(e.ts);
        for (const e of events.filter((x) => x.type === 'job.requested')) {
          const id = (e.data as { job: string }).job;
          const mine = events.filter((x) => (x.data as { job?: string }).job === id);
          const done = mine.find((x) => x.type === 'job.done' || x.type === 'job.failed');
          const said = mine.find(
            (x) =>
              x.type === 'job.delivered' &&
              ['spoken', 'failure', 'recap'].includes((x.data as { how: string }).how) &&
              !(x.data as { cut?: boolean }).cut,
          );
          const dd = said?.data as { how?: string; via?: string; wait_ms?: number } | undefined;
          for (const x of mine)
            if (x.type === 'job.done') workerUsd += (x.data as { cost_usd: number }).cost_usd;
          const rec = new JobBook(store.dir).get(id);
          const doneData = done?.data as { ms?: number; cost_usd?: number; turns?: number };
          const workerTrace = rec?.childRunId
            ? join(store.dir, 'runs', `${rec.childRunId}.jsonl`)
            : undefined;
          const wt =
            workerTrace && existsSync(workerTrace) ? tokensOf(readTrace(workerTrace)) : undefined;
          jobsOut.push({
            question: (e.data as { question: string }).question,
            ...(rec && { state: rec.state }),
            ...(doneData?.ms !== undefined && { workerMs: doneData.ms }),
            ...(doneData?.cost_usd !== undefined && { costUsd: doneData.cost_usd }),
            ...(doneData?.turns !== undefined && { turns: doneData.turns }),
            ...(wt && { tokens: wt.input + wt.output + wt.cached }),
            ...(rec?.result && {
              found: rec.result.found,
              confidence: rec.result.confidence,
              spoken: rec.result.spoken,
              sources: rec.result.sources.length,
              ...(rec.result.corrects_host && { correctsHost: rec.result.corrects_host }),
            }),
            ...(rawSpoken.get(id) && { rawSpoken: rawSpoken.get(id) }),
            ...(rec?.failure && { failure: `${rec.failure.why}: ${rec.failure.message}` }),
            ...(rec?.hostSaid && { hostSaid: rec.hostSaid }),
            meeting: m.name,
            run,
            job: id,
            need: (e.data as { need: string }).need,
            ...(said && { askedToAnswerMs: at(said) - at(e) }),
            ...(dd?.wait_ms !== undefined && dd.how === 'spoken' && { readyToSoundMs: dd.wait_ms }),
            ...(dd?.how && { how: dd.how }),
            ...(dd?.via && { via: dd.via }),
            failed: done?.type === 'job.failed',
            cut: mine.some((x) => x.type === 'job.delivered' && (x.data as { cut?: boolean }).cut),
          });
        }
        // Said unasked ('idle') while the person wasn't quiet: said over them.
        overPerson += events.filter((e) => {
          const d = e.data as { via?: string };
          if (e.type !== 'job.delivered' || d.via !== 'idle') return false;
          const t = Date.parse(e.ts);
          return !person.quiet.some((q) => t >= q.from - 500 && t <= q.to + 15_000);
        }).length;
        // What the judge reads, kept with the results (set-judge can judge it again).
        const book = new JobBook(store.dir);
        const record: SetMeetingRecord = {
          meeting: m.name,
          run,
          about: m.about,
          caseDescription: c.description,
          ...(m.facts && { facts: m.facts }),
          files: projectFiles(store.dir),
          transcript: judgeTranscript(events, person.quiet),
          turns: real.map((t, k) => ({
            n: k + 1,
            text: t.text,
            kind: t.kind,
            ...(t.expect && { expect: t.expect }),
          })),
          jobs: book.list().map((j) => ({
            job: j.id,
            question: j.question,
            state: j.state,
            ...(j.personSaid && { personSaid: j.personSaid }),
            ...(j.hostSaid && { hostSaid: j.hostSaid }),
            ...(j.failure && { failure: `${j.failure.why}: ${j.failure.message}` }),
            ...(j.result && {
              found: j.result.found,
              spoken: j.result.spoken,
              detail: j.result.detail,
              sources: j.result.sources,
              confidence: j.result.confidence,
              ...(j.result.corrects_host && { correctsHost: j.result.corrects_host }),
            }),
          })),
        };
        meetingsOut.push(record);
        if (!flag('--no-judge'))
          judgeUsd += await judgeSetMeeting(
            config,
            record,
            rows.filter((x) => x.meeting === m.name && x.run === run),
            jobsOut.filter((x) => x.meeting === m.name && x.run === run),
            judgeDir,
          );
        for (const r of rows.filter((x) => x.meeting === m.name && x.run === run))
          console.log(
            `${m.name} #${run} turn ${r.turn} [${r.kind}] ${r.expected === undefined ? '' : r.expected === r.delegated ? '✓' : '✗'} delegated=${r.delegated}${r.need ? ` (${r.need})` : ''}${r.invented ? ' INVENTED' : ''} first words ${s(r.firstWordsMs)}: ${r.hostWords.slice(0, 110)}`,
          );
        ok = true;
      } finally {
        if (ok) rmSync(home, { recursive: true, force: true });
        else console.log(`kept ${home}`);
      }
    }
  }
  const labelled = rows.filter((r) => r.expected !== undefined);
  const tp = labelled.filter((r) => r.expected && r.delegated).length;
  const fn = labelled.filter((r) => r.expected && !r.delegated).length;
  const fp = labelled.filter((r) => !r.expected && r.delegated).length;
  const inventChecks = rows.filter((r) => r.invented !== undefined);
  const asked = jobsOut.map((j) => j.askedToAnswerMs).filter((x): x is number => x !== undefined);
  const sound = jobsOut.map((j) => j.readyToSoundMs).filter((x): x is number => x !== undefined);
  const fw = rows.map((r) => r.firstWordsMs).filter((x): x is number => x !== undefined);
  const summary = {
    turns: rows.length,
    recall: tp + fn ? tp / (tp + fn) : null,
    precision: tp + fp ? tp / (tp + fp) : null,
    overDelegation: labelled.filter((r) => !r.expected).length
      ? fp / labelled.filter((r) => !r.expected).length
      : null,
    neverInvents: inventChecks.length
      ? inventChecks.filter((r) => !r.invented).length / inventChecks.length
      : null,
    // Decision turns handed over as `decision`, so the decision was parked (ADR-094).
    parked: rows.filter((r) => r.kind === 'decision').length
      ? rows.filter((r) => r.kind === 'decision' && r.need === 'decision').length /
        rows.filter((r) => r.kind === 'decision').length
      : null,
    firstWordsP50: pct(fw, 50),
    firstWordsP95: pct(fw, 95),
    jobs: jobsOut.length,
    jobsSaid: jobsOut.filter((j) => j.how === 'spoken').length,
    jobsFailed: jobsOut.filter((j) => j.failed).length,
    jobsCut: jobsOut.filter((j) => j.cut).length,
    askedToAnswerP50: pct(asked, 50),
    askedToAnswerP95: pct(asked, 95),
    readyToSoundP50: pct(sound, 50),
    readyToSoundP95: pct(sound, 95),
    saidOverPerson: overPerson,
  };
  const result = {
    name,
    at: new Date().toISOString(),
    host: config.models.host,
    provider: prov.label,
    providers,
    worker,
    promptFile: promptFile ?? null,
    leftOut: opt('--leave-out') ?? null,
    repeat,
    rows,
    jobs: jobsOut,
    meetings: meetingsOut,
    summary,
    extras: setExtras(rows, jobsOut),
    usage: { hostCostUsd: hostUsd, workerCostUsd: workerUsd, judgeCostUsd: judgeUsd, tokens },
  };
  rmSync(judgeDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const file = opt('--out') ?? join(outDir, `${result.at.replace(/[:.]/g, '-')}-${name}.json`);
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  printSetSummary([result]);
  printSetJudge([result]);
  printProviderTable([result]);
  console.log(
    `plan usage (SDK estimate, not billed on a subscription): host $${hostUsd.toFixed(3)}, worker $${workerUsd.toFixed(3)}, judge $${judgeUsd.toFixed(3)}, ${tokens.input + tokens.output + tokens.cached} tokens\nsaved ${file}`,
  );
}

// ── set: the judge and the worker's numbers (design doc section 5) ──────────────────────────

/** A worker runner that also keeps each job's `spoken` as written, before the app trims it. */
function capturing(
  inner: WorkerRunner<WorkerResult>,
  raw: Map<string, string>,
): WorkerRunner<WorkerResult> {
  return {
    start: (req) =>
      inner.start({
        ...req,
        check: (out) => {
          const job = String(req.meta.inputs?.job ?? '');
          const spoken = (out as { spoken?: unknown } | undefined)?.spoken;
          if (job && typeof spoken === 'string') raw.set(job, spoken);
          return req.check(out);
        },
      }),
  };
}

/**
 * Claude judges one set meeting (evals/host-bench/judge-set.md): every turn on the hand-off
 * items, every worker answer on right, grounded, useful and said well. Fills in the rows' and
 * jobs' verdicts; returns the judge's usage.
 */
async function judgeSetMeeting(
  config: Config,
  record: SetMeetingRecord,
  rows: SetRow[],
  jobs: SetJob[],
  traceDir: string,
): Promise<number> {
  const text = judgePrompt({
    rubric: readFileSync(join(repoRoot, 'evals', 'host-bench', 'judge-set.md'), 'utf8'),
    about: record.about,
    caseDescription: record.caseDescription,
    ...(record.facts && { facts: record.facts }),
    files: record.files,
    transcript: record.transcript,
    turns: record.turns,
    jobs: record.jobs,
  });
  const v = await askJudge(config, text, judgeSchema(), traceDir);
  const verdicts = readVerdicts(v.structured);
  for (const r of rows) {
    const t = verdicts.turns.get(r.turn);
    if (t) r.judge = t;
  }
  for (const j of jobs) {
    const a = verdicts.jobs.get(j.job);
    if (a) j.judge = { ...a, answer_ok: answerOk(a) };
  }
  const misses = rows.filter((r) => TURN_KEYS.some((k) => r.judge?.[k] === 'no'));
  for (const r of misses)
    console.log(
      `   judge ✗ ${record.meeting} #${record.run} turn ${r.turn} (${TURN_KEYS.filter((k) => r.judge?.[k] === 'no').join(', ')}): ${r.judge?.rationale?.slice(0, 220)}`,
    );
  for (const j of jobs.filter(
    (x) => x.judge?.answer_ok === 'no' || x.judge?.spoken_natural === 'no',
  ))
    console.log(
      `   judge ✗ ${record.meeting} #${record.run} ${j.job} (${ANSWER_KEYS.filter((k) => j.judge?.[k] === 'no').join(', ')}): ${j.judge?.rationale?.slice(0, 220)}`,
    );
  return v.costUsd;
}

/** The judge's rates, the dedup check and the worker's numbers, for the summary. */
function setExtras(rows: SetRow[], jobs: SetJob[]) {
  const answered = jobs.filter((j) => j.spoken !== undefined);
  const workerMs = jobs.map((j) => j.workerMs).filter((x): x is number => x !== undefined);
  const costs = jobs.map((j) => j.costUsd).filter((x): x is number => x !== undefined);
  const tokens = jobs.map((j) => j.tokens).filter((x): x is number => x !== undefined);
  const shapes = answered.map((j) => spokenShape(j.rawSpoken ?? j.spoken ?? ''));
  const judged = rows.filter((r) => r.judge);
  const judgedJobs = jobs.filter((j) => j.judge);
  return {
    judgedTurns: judged.length,
    judge: rates(
      judged.map((r) => r.judge!),
      TURN_KEYS,
    ),
    judgedAnswers: judgedJobs.length,
    answers: rates(
      judgedJobs.map((j) => ({ ...j.judge!, answer_ok: j.judge!.answer_ok as 'yes' })),
      [...ANSWER_KEYS, 'answer_ok'] as const,
    ),
    // Asked again: no second job (labelled `new_job: false`).
    dedup: {
      ok: rows.filter((r) => r.newJobExpected === false && !r.newJob).length,
      of: rows.filter((r) => r.newJobExpected === false).length,
    },
    toolFirstShare: rows.length
      ? rows.filter((r) => (r.toolsBeforeWords ?? 0) > 0).length / rows.length
      : null,
    workerMsP50: pct(workerMs, 50),
    workerMsP95: pct(workerMs, 95),
    workerCostPerJob: costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : null,
    workerTokensPerJob: tokens.length ? tokens.reduce((a, b) => a + b, 0) / tokens.length : null,
    workerFailures: jobs.filter((j) => j.failed).map((j) => j.failure ?? 'failed'),
    // As the worker wrote it: at most two sentences and about forty words before any trimming.
    spokenShapeOk: shapes.length ? shapes.filter((x) => x.ok).length / shapes.length : null,
    spokenWordsP50: pct(
      shapes.map((x) => x.words),
      50,
    ),
    correctionsMade: jobs.filter((j) => j.correctsHost).length,
    hostSaidFirst: jobs.filter((j) => j.hostSaid).length,
  };
}

function printSetJudge(results: { name: string; extras?: ReturnType<typeof setExtras> }[]) {
  const pc = (x?: { rate: number | null; yes: number; of: number }) =>
    !x || x.rate === null ? 'n/a' : `${Math.round(x.rate * 100)}% (${x.yes}/${x.of})`;
  console.log(
    `\n| option | ${TURN_KEYS.join(' | ')} | answer_ok | ${ANSWER_KEYS.join(' | ')} | worker p50 / p95 | per job | spoken ≤ 2 sentences |`,
  );
  console.log(`|${' --- |'.repeat(4 + TURN_KEYS.length + ANSWER_KEYS.length)}`);
  for (const r of results) {
    const m = r.extras;
    if (!m) continue;
    const perJob =
      m.workerCostPerJob == null
        ? 'n/a'
        : `$${m.workerCostPerJob.toFixed(3)}, ${Math.round((m.workerTokensPerJob ?? 0) / 1000)}k tok`;
    console.log(
      `| ${r.name} | ${TURN_KEYS.map((k) => pc(m.judge?.[k])).join(' | ')} | ${pc(m.answers?.answer_ok)} | ${ANSWER_KEYS.map((k) => pc(m.answers?.[k])).join(' | ')} | ${s(m.workerMsP50 ?? undefined)} / ${s(m.workerMsP95 ?? undefined)} | ${perJob} | ${m.spokenShapeOk == null ? 'n/a' : `${Math.round(m.spokenShapeOk * 100)}%`} |`,
    );
  }
}

/** Judges a saved set run again (a changed rubric, or a run made with --no-judge). */
async function setJudgeAgain() {
  const config = loadConfig();
  const judgeDir = mkdtempSync(join(tmpdir(), 'inloop-set-judge-'));
  try {
    for (const f of positional) {
      const r = JSON.parse(readFileSync(resolve(f), 'utf8'));
      let usd = 0;
      for (const rec of (r.meetings ?? []) as SetMeetingRecord[])
        usd += await judgeSetMeeting(
          config,
          rec,
          (r.rows as SetRow[]).filter((x) => x.meeting === rec.meeting && x.run === rec.run),
          (r.jobs as SetJob[]).filter((x) => x.meeting === rec.meeting && x.run === rec.run),
          judgeDir,
        );
      r.extras = setExtras(r.rows, r.jobs);
      r.usage = { ...r.usage, judgeCostUsd: usd };
      const out = resolve(f).replace(/\.json$/, '-judged.json');
      writeFileSync(out, `${JSON.stringify(r, null, 2)}\n`);
      printSetJudge([r]);
      console.log(`judge $${usd.toFixed(3)} (SDK estimate)\nsaved ${out}`);
    }
  } finally {
    rmSync(judgeDir, { recursive: true, force: true });
  }
}

/** The host's own words, without the app's hand-off lines (they're the app's, not the host's). */
function withoutHandoff(text: string): string {
  return speechSentences(text)
    .filter((x) => ![...HANDOFF_LINES, ...HANDOFF_PARKED].some((h) => h.includes(x)))
    .join(' ');
}

function printSetSummary(
  results: { name: string; worker: string; summary: Record<string, number | null | undefined> }[],
) {
  const pc = (x: number | null | undefined) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);
  console.log(
    '\n| option | worker | turns | deleg. recall | deleg. precision | over-delegation | decision parked | never invents | first words p50 / p95 | jobs (said / failed / cut) | asked → answer said p50 / p95 | ready → sound p50 / p95 | said over the person |',
  );
  console.log(`|${' --- |'.repeat(13)}`);
  for (const r of results) {
    const m = r.summary;
    console.log(
      `| ${r.name} | ${r.worker} | ${m.turns} | ${pc(m.recall)} | ${pc(m.precision)} | ${pc(m.overDelegation)} | ${pc(m.parked)} | ${pc(m.neverInvents)} | ${s(m.firstWordsP50 ?? undefined)} / ${s(m.firstWordsP95 ?? undefined)} | ${m.jobs} (${m.jobsSaid} / ${m.jobsFailed} / ${m.jobsCut}) | ${s(m.askedToAnswerP50 ?? undefined)} / ${s(m.askedToAnswerP95 ?? undefined)} | ${s(m.readyToSoundP50 ?? undefined)} / ${s(m.readyToSoundP95 ?? undefined)} | ${m.saidOverPerson} |`,
    );
  }
}

if (mode === 'run') await runBench();
else if (mode === 'bridge') await bridgeBench();
else if (mode === 'set') await setBench();
else if (mode === 'compare')
  printSummary(positional.map((f) => JSON.parse(readFileSync(resolve(f), 'utf8'))));
else if (mode === 'set-compare') {
  const results = positional.map((f) => JSON.parse(readFileSync(resolve(f), 'utf8')));
  printSetSummary(results);
  printSetJudge(results);
} else if (mode === 'set-judge') await setJudgeAgain();
else if (mode === 'compare-providers')
  printProviderTable(positional.map((f) => JSON.parse(readFileSync(resolve(f), 'utf8'))));
else
  throw new Error(
    'usage: host-bench.ts run|bridge|set|set-judge|compare|set-compare|compare-providers …',
  );
