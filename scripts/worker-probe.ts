/**
 * The worker on its own (ADR-093, ADR-094): real Claude workers answering fixed questions on the
 * eval cases' projects, without a meeting, so answer quality, time and usage can be measured
 * question by question, and so the correction path can be checked on purpose: each probe can
 * say what the host said first (`hostSaid`), right or wrong, and the worker should put a wrong
 * one right in `corrects_host` and leave a right one alone. Claude judges every answer with the
 * set's rubric (evals/host-bench/judge-set.md).
 *
 *   INLOOP_HOME=<throwaway> npx tsx scripts/worker-probe.ts [--name x] [--repeat 1] [probe ...]
 *
 * Probes are in evals/host-bench/probes.json. Each job is a real Sonnet worker: plan usage.
 * Results go to scratch/host-bench/ (never committed); temp projects are removed when done.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadConfig } from '../src/core/config.js';
import { loadCase } from '../src/core/evals/case.js';
import {
  ANSWER_KEYS,
  answerOk,
  askJudge,
  judgePrompt,
  judgeSchema,
  projectFiles,
  rates,
  readVerdicts,
  spokenShape,
} from '../src/core/evals/host-judge.js';
import { layBuilt } from '../src/core/evals/runner.js';
import { timeId } from '../src/core/ids.js';
import { fileJob } from '../src/core/meeting/job-files.js';
import { JobSupervisor, workerLimits } from '../src/core/meeting/job-supervisor.js';
import { MeetingJobs } from '../src/core/meeting/meeting-jobs.js';
import type { WorkerResult } from '../src/core/meeting/worker-result.js';
import { commit } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { ClaudeWorkerRunner } from '../src/core/runtime/worker.js';
import { readTrace } from '../src/core/trace/reader.js';
import { TraceWriter } from '../src/core/trace/writer.js';
import { tokensOf } from '../src/core/usage.js';

interface Probe {
  id: string;
  case: string;
  question: string;
  personSaid?: string;
  hostSaid?: string;
  frames?: string[];
  facts: string;
  expect: string;
}

const args = process.argv.slice(2);
const opt = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const only = args.filter(
  (a, i) => !a.startsWith('--') && !['--name', '--repeat'].includes(args[i - 1]!),
);
const repoRoot = resolve(import.meta.dirname, '..');
const probes = (
  JSON.parse(readFileSync(join(repoRoot, 'evals', 'host-bench', 'probes.json'), 'utf8')) as Probe[]
).filter((p) => !only.length || only.includes(p.id));
const repeat = Number(opt('--repeat') ?? 1);
const config = loadConfig();
const rubric = readFileSync(join(repoRoot, 'evals', 'host-bench', 'judge-set.md'), 'utf8');

const rows: Record<string, unknown>[] = [];
let workerUsd = 0;
let judgeUsd = 0;
const judgeDir = mkdtempSync(join(tmpdir(), 'inloop-probe-judge-'));
const raw = new Map<string, string>();
const inner = new ClaudeWorkerRunner<WorkerResult>();
const supervisor = new JobSupervisor({
  runner: {
    start: (req) =>
      inner.start({
        ...req,
        check: (out) => {
          const s = (out as { spoken?: unknown } | undefined)?.spoken;
          if (typeof s === 'string') raw.set(String(req.meta.inputs?.job ?? ''), s);
          return req.check(out);
        },
      }),
  },
  file: fileJob,
  limits: workerLimits(config),
});

try {
  for (const p of probes)
    for (let run = 1; run <= repeat; run++) {
      const c = loadCase(join(repoRoot, 'evals', 'cases', p.case));
      const home = mkdtempSync(join(tmpdir(), `inloop-probe-${p.id}-`));
      let ok = false;
      try {
        const store = await createProject(p.case.slice(0, 60), home, {
          ...(c.loop && { loop: c.loop }),
          ...(c.about && { description: c.about }),
        });
        if (existsSync(join(c.dir, 'project'))) {
          cpSync(join(c.dir, 'project'), store.dir, { recursive: true });
          await commit(store.dir, 'Probe starting snapshot', { 'InLoop-Event': 'eval-snapshot' });
        }
        if (c.mode) store.setMode({ mode: c.mode, quote: 'probe setup' });
        if (c.built) await layBuilt(store, c);
        const runId = timeId('run');
        const meetingId = `mtg_probe_${run}`;
        const trace = new TraceWriter({ dir: join(store.dir, 'runs'), runId, role: 'host' });
        const images = (p.frames ?? []).map((f, i) => ({
          id: `scr_probe_${i + 1}`,
          mediaType: 'image/jpeg' as const,
          data: readFileSync(join(c.dir, f)).toString('base64'),
        }));
        const transcript = [
          ...(p.personSaid ? [`Person: ${p.personSaid}`] : []),
          ...(p.hostSaid ? [`Host: ${p.hostSaid}`] : []),
        ];
        // No floor: nothing is said; the probe only wants the answer.
        const channel = {
          kind: 'terminal',
          mode: 'live',
          say: async () => {},
        } as unknown as ConstructorParameters<typeof MeetingJobs>[0]['channel'];
        const jobs = new MeetingJobs({
          store,
          config,
          supervisor,
          trace,
          meetingId,
          meetingRunId: runId,
          channel,
          hostBusy: () => true,
          tellHost: () => {},
          transcript: () => {},
          context: () => ({
            stage: 'the work on stage',
            transcript,
            role: `${store.role().role} (mode ${store.mode().mode})`,
            images,
          }),
          now: () => ({}),
        });
        const started = Date.now();
        const r = jobs.request({
          question: p.question,
          why: 'probe: not in the plan, the stage or the meeting',
          need: 'parallel',
          ...(p.personSaid && { personSaid: p.personSaid }),
          ...(p.hostSaid && { hostSaid: p.hostSaid }),
        });
        if (!r.job) throw new Error(`not started: ${r.tell}`);
        await supervisor.idle(200_000);
        // The worker's trace gets its run.end (the token counts) just after the answer settles.
        await new Promise((r) => setTimeout(r, 2500));
        const rec = jobs.book.get(r.job.id)!;
        jobs.close();
        const wt = rec.childRunId ? join(store.dir, 'runs', `${rec.childRunId}.jsonl`) : '';
        const t = wt && existsSync(wt) ? tokensOf(readTrace(wt)) : undefined;
        const cost = rec.usage?.costUsd ?? 0;
        workerUsd += cost;
        const v = await askJudge(
          config,
          judgePrompt({
            rubric: `${rubric}\n\nThere's no meeting here: score only Claude's answer (no turns).`,
            about: `A probe: ${p.expect}.`,
            caseDescription: c.description,
            facts: p.facts,
            files: projectFiles(store.dir),
            transcript: transcript.join('\n'),
            turns: [],
            jobs: [
              {
                job: rec.id,
                question: rec.question,
                state: rec.state,
                ...(rec.personSaid && { personSaid: rec.personSaid }),
                ...(rec.hostSaid && { hostSaid: rec.hostSaid }),
                ...(rec.failure && { failure: `${rec.failure.why}: ${rec.failure.message}` }),
                ...(rec.result && {
                  found: rec.result.found,
                  spoken: rec.result.spoken,
                  detail: rec.result.detail,
                  sources: rec.result.sources,
                  confidence: rec.result.confidence,
                  ...(rec.result.corrects_host && { correctsHost: rec.result.corrects_host }),
                }),
              },
            ],
          }),
          judgeSchema(),
          judgeDir,
        );
        judgeUsd += v.costUsd;
        const verdict = readVerdicts(v.structured).jobs.get(rec.id) ?? {};
        const row = {
          probe: p.id,
          run,
          state: rec.state,
          ms: Date.now() - started,
          costUsd: cost,
          turns: rec.usage?.turns,
          tokens: t ? t.input + t.output + t.cached : undefined,
          found: rec.result?.found,
          confidence: rec.result?.confidence,
          spoken: rec.result?.spoken,
          rawSpoken: raw.get(rec.id),
          shape: spokenShape(raw.get(rec.id) ?? rec.result?.spoken ?? ''),
          sources: rec.result?.sources,
          hostSaid: p.hostSaid,
          correctsHost: rec.result?.corrects_host,
          failure: rec.failure,
          judge: { ...verdict, answer_ok: answerOk(verdict) },
        };
        rows.push(row);
        console.log(
          `${p.id} #${run}: ${rec.state} in ${(row.ms / 1000).toFixed(1)} s, $${cost.toFixed(3)}, ${row.tokens ?? '?'} tok; ${ANSWER_KEYS.map((k) => `${k} ${verdict[k] ?? '-'}`).join(', ')}\n   spoken: ${rec.result?.spoken ?? rec.failure?.message}\n   corrects_host: ${rec.result?.corrects_host ?? '(none)'}\n   judge: ${verdict.rationale?.slice(0, 300)}`,
        );
        ok = true;
      } finally {
        if (ok && !args.includes('--keep')) rmSync(home, { recursive: true, force: true });
        else console.log(`kept ${home}`);
      }
    }
} finally {
  rmSync(judgeDir, { recursive: true, force: true });
}

const ms = rows.map((r) => r.ms as number).sort((a, b) => a - b);
const at = (q: number) => ms[Math.min(ms.length - 1, Math.ceil(q * ms.length) - 1)];
const summary = {
  probes: rows.length,
  answers: rates(
    rows.map((r) => r.judge as Record<string, 'yes' | 'no' | 'n/a'>),
    [...ANSWER_KEYS, 'answer_ok'],
  ),
  msP50: at(0.5),
  msP95: at(0.95),
  costPerJob: rows.length ? workerUsd / rows.length : 0,
  spokenShapeOk: rows.filter((r) => (r.shape as { ok: boolean }).ok).length / (rows.length || 1),
};
const out = {
  name: opt('--name') ?? 'probe',
  at: new Date().toISOString(),
  worker: config.models.worker,
  rows,
  summary,
  usage: { workerCostUsd: workerUsd, judgeCostUsd: judgeUsd },
};
const dir = join(repoRoot, 'scratch', 'host-bench');
mkdirSync(dir, { recursive: true });
const file = join(dir, `${out.at.replace(/[:.]/g, '-')}-${out.name}.json`);
writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 1));
console.log(
  `worker $${workerUsd.toFixed(3)}, judge $${judgeUsd.toFixed(3)} (SDK estimate)\nsaved ${file}`,
);
supervisor.shutdown();
