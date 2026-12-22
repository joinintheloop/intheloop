/**
 * The site's sample loops (web/examples/): real loops, run by the app, with a model playing the
 * person (the host lab's SimPerson, ADR-099). The work is whatever the builder made; nobody edits
 * it by hand. What each person wants, meeting by meeting, is in scripts/sample-loops.json.
 *
 *   export INLOOP_HOME=<a throwaway folder>      (your own loops folder is refused)
 *   npx tsx scripts/sample-loops.ts meet <loop> <round>     round 1 creates the loop
 *   npx tsx scripts/sample-loops.ts build <loop>            the build, then the next meeting's plan
 *   npx tsx scripts/sample-loops.ts publish <loop>          its site/ into web/examples/<loop>/
 *   npx tsx scripts/sample-loops.ts spent                   plan usage so far, as an API estimate
 *
 * A round is about $1 to $5 of plan usage. The person can't see the stage, only what's said and
 * each item's label, so look at the build yourself and write their next round from it.
 */
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { runBuilder } from '../src/core/builder/builder.js';
import { closeBrowser } from '../src/core/builder/screenshot.js';
import { inloopHome, loadConfig } from '../src/core/config.js';
import { SimPerson } from '../src/core/evals/lab/sim-person.js';
import { type Scenario, ScenarioSchema } from '../src/core/evals/lab/types.js';
import { fileJob } from '../src/core/meeting/job-files.js';
import { JobSupervisor, workerLimits } from '../src/core/meeting/job-supervisor.js';
import { writeMeetingPlan } from '../src/core/meeting/presenter.js';
import { runMeeting } from '../src/core/meeting/session.js';
import { createProject, openProject } from '../src/core/project/scaffold.js';
import { ClaudeWorkerRunner } from '../src/core/runtime/worker.js';
import { readTrace } from '../src/core/trace/reader.js';
import { formatPlan, lastPlanUsage } from '../src/core/usage.js';

interface Sample {
  title: string;
  loop: string;
  about: string;
  persona: Scenario['persona'];
  rounds: Pick<Scenario, 'title' | 'goals' | 'knows' | 'beats' | 'maxTurns'>[];
}

const [step, name = '', round = '1'] = process.argv.slice(2);
const home = inloopHome();
if (resolve(home) === join(homedir(), 'InTheLoop'))
  throw new Error('set INLOOP_HOME to a throwaway folder first');
const ledger = join(home, 'spent.jsonl');
const spent = (what: string, usd: number) =>
  appendFileSync(ledger, `${JSON.stringify({ at: new Date().toISOString(), name, what, usd })}\n`);

function sample(): Sample {
  const all = JSON.parse(
    readFileSync(join(import.meta.dirname, 'sample-loops.json'), 'utf8'),
  ) as Record<string, Sample>;
  const s = all[name];
  if (!s) throw new Error(`no sample loop "${name}"; one of ${Object.keys(all).join(', ')}`);
  return s;
}

async function meet() {
  const s = sample();
  const r = s.rounds[Number(round) - 1];
  if (!r) throw new Error(`${name} has no round ${round}`);
  const config = loadConfig();
  const store =
    round === '1'
      ? await createProject(name, home, { title: s.title, loop: s.loop, description: s.about })
      : openProject(name, home);
  const traceDir = join(home, 'person-traces');
  mkdirSync(traceDir, { recursive: true });
  const scenario = ScenarioSchema.parse({
    id: `${name}-${round}`,
    case: name,
    split: 'train',
    persona: s.persona,
    ...r,
    excellent: ['The person leaves with their next version agreed'],
    never: ['Claims work that is not built'],
  });
  const person = new SimPerson(scenario, {
    config,
    model: config.models.builder,
    traceDir,
    caseAbout: s.about,
  });
  const jobs = new JobSupervisor({
    runner: new ClaudeWorkerRunner(),
    file: fileJob,
    limits: workerLimits(config),
  });
  const m = await runMeeting(store, config, person, { onMessage: person.onMessage as never, jobs });
  person.finish();
  await jobs.idle(200_000);
  await closeBrowser();
  const worker = readTrace(m.tracePath)
    .filter((e) => e.type === 'job.done')
    .reduce((sum, e) => sum + Number((e.data as { cost_usd?: number }).cost_usd ?? 0), 0);
  spent(`meeting ${round}`, m.outcome.totalCostUsd + person.usd + worker);
  console.log(readFileSync(join(store.dir, m.transcriptPath), 'utf8'));
  console.log('cards:', JSON.stringify(person.cards, null, 1));
  console.log(`${m.meetingId} ended in ${m.endedIn}, ${m.outcome.subtype}, trace ${m.tracePath}`);
  if (person.failed) throw new Error(`the simulated person failed: ${person.failed}`);
}

async function build() {
  const config = loadConfig();
  const store = openProject(name, home);
  const b = await runBuilder(store, config, { kind: 'build' });
  spent('build', b.outcome.totalCostUsd);
  console.log(b.outcome.result?.trim() ?? b.outcome.errors.join('; '));
  console.log(`${b.state.commits.length} commits, ${b.outcome.subtype}, trace ${b.tracePath}`);
  for (const v of b.violations) console.log(`! contract: ${v}`);
  const p = await writeMeetingPlan(store, config, { parentRunId: b.runId });
  await closeBrowser();
  if (p.outcome) spent('next meeting plan', p.outcome.totalCostUsd);
  console.log(`next meeting: ${p.script?.story ?? p.skipped ?? p.errors.join('; ')}`);
}

/** The link back, first on every page of a sample. The only thing added to what the app made. */
const STRIP = `<a href="/#made" class="inloop-sample" style="all:unset;box-sizing:border-box;display:block;width:100%;padding:8px 16px;background:#0b0f0e;color:#f4efe6;font:500 13px/1.4 system-ui,sans-serif;text-align:center;cursor:pointer">Made in In the Loop, a sample. <span style="text-decoration:underline">Back to the site</span></a>
<style>.inloop-sample:focus-visible{outline:2px solid #f0a63a!important;outline-offset:-3px!important}@media print{.inloop-sample{display:none!important}}</style>`;

/** What a page is made of. Anything else in the folder (notes, data, a backup) stops the publish. */
const WEB_FILE = /\.(html|css|js|svg|png|jpe?g|webp|gif|ico|woff2?|mp3|wav)$/i;

/**
 * Copies the work as it is, and adds noindex and the link back to each page. A page that frames
 * another is left out. Checked in full before the published copy is touched.
 */
function publish() {
  sample();
  const from = join(openProject(name, home).dir, 'site');
  const to = resolve(import.meta.dirname, '..', 'web', 'examples', name);
  const pages = new Map<string, string>();
  const leftOut = new Set<string>();
  for (const f of readdirSync(from, { recursive: true }) as string[]) {
    const st = lstatSync(join(from, f));
    if (st.isDirectory()) continue;
    // A link would be copied as one, and writing the page would change what it points at.
    if (!st.isFile()) throw new Error(`${f} is a link, not a file; look at it before publishing`);
    if (!WEB_FILE.test(f) || f.split('/').some((p) => p.startsWith('.')))
      throw new Error(`${f} isn't part of a page; look at it before publishing`);
    if (!/\.html$/i.test(f)) continue;
    const html = readFileSync(join(from, f), 'utf8');
    if (/<iframe\b/i.test(html)) {
      // The site refuses to be framed (web/_headers), its own pages included: it would show blank.
      leftOut.add(f);
      console.log(`left out ${f}: it frames another page`);
      continue;
    }
    const out = html
      .replace(/<head[^>]*>/i, (m) => `${m}\n    <meta name="robots" content="noindex">`)
      .replace(/<body[^>]*>/i, (m) => `${m}\n${STRIP}`);
    if (!out.includes('noindex') || !out.includes(STRIP))
      throw new Error(`${f} has no head or body`);
    pages.set(f, out);
  }
  if (!pages.size) throw new Error('there is no page to publish');
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  for (const f of leftOut) rmSync(join(to, f));
  for (const [f, out] of pages) writeFileSync(join(to, f), out);
  console.log(`published ${to}`);
}

if (step === 'meet') await meet();
else if (step === 'build') await build();
else if (step === 'publish') publish();
else if (step !== 'spent')
  throw new Error('meet <loop> <round>, build <loop>, publish <loop> or spent');
const lines = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n') : [];
const total = lines.reduce((n, l) => n + (JSON.parse(l) as { usd: number }).usd, 0);
console.log(
  `spent $${total.toFixed(2)} in all (API estimate) · plan ${formatPlan(lastPlanUsage())}`,
);
process.exit(0);
