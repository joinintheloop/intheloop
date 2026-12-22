/**
 * Would a scoped on-device reaction beat the bridge's fixed phrase? (ADR-078 option B, tried
 * again with guided generation.) Takes the person's turns from a lab run where the bridge
 * would speak, runs Apple's on-device model on each (scripts/fm-react.swift: a kind and a few
 * of the person's words, never a sentence), builds the line (src/core/evals/lab/react.ts), and
 * has Opus read each against what Claude actually said next: does the line claim anything,
 * misname the subject, and is it better than the fixed phrase?
 *
 *   npx tsx scripts/host-lab-react.ts [--run <id>] [--n 60] [--no-judge]
 *
 * Free on the Mac (the on-device model), plus one Opus call of plan usage for the judge.
 * Writes the rows to <lab dir>/react/<time>.json.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ConfigSchema, loadConfig } from '../src/core/config.js';
import { askModel } from '../src/core/evals/lab/ask.js';
import { buildReaction, type ReactKind } from '../src/core/evals/lab/react.js';
import { labDir, listRuns, loadRun } from '../src/core/evals/lab/store.js';
import { timeId } from '../src/core/ids.js';
import {
  BRIDGE_ACKS,
  BRIDGE_TIMING,
  isShortTurn,
  PhrasePicker,
} from '../src/core/meeting/bridge.js';

const repoRoot = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};

const runId =
  opt('--run') ??
  listRuns()
    .filter((r) => r.meta.provider === 'claude-haiku' && !r.meta.id.includes('-cand-'))
    .at(-1)?.meta.id;
if (!runId) throw new Error('no lab run to read turns from');
const run = loadRun(runId);
const n = Number(opt('--n') ?? 60);

// Turns where the bridge would speak, and the person said enough to have a subject.
const pool = run.meetings
  .filter((m) => m.ok)
  .flatMap((m) =>
    m.turns
      .filter(
        (t) =>
          (t.action === 'speak' || t.action === 'cut') &&
          (t.firstWordsMs ?? 0) > BRIDGE_TIMING.ackMs &&
          !isShortTurn(t.person) &&
          t.host,
      )
      .map((t) => ({ id: `${m.scenario}#${m.rep}.${t.n}`, person: t.person, claude: t.host })),
  );
const step = Math.max(1, pool.length / n);
const turns = Array.from(
  { length: Math.min(n, pool.length) },
  (_, i) => pool[Math.floor(i * step)]!,
);

const bin = join(repoRoot, 'scratch', 'fm-react');
if (!existsSync(bin)) {
  mkdirSync(join(repoRoot, 'scratch'), { recursive: true });
  execFileSync('swiftc', ['-O', join(repoRoot, 'scripts', 'fm-react.swift'), '-o', bin]);
}
const out = spawnSync(bin, {
  input: turns.map((t) => JSON.stringify({ id: t.id, turn: t.person })).join('\n'),
  encoding: 'utf8',
  maxBuffer: 1 << 26,
});
const lines = out.stdout
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Record<string, unknown>);
if (lines[0]?.available !== true) throw new Error(`on-device model unavailable: ${out.stdout}`);
const fm = new Map(lines.slice(1).map((l) => [String(l.id), l]));

const picker = new PhrasePicker();
const rows = turns.map((t) => {
  const r = fm.get(t.id);
  const fixed = picker.pick(BRIDGE_ACKS);
  if (!r || r.error)
    return { ...t, fixed, line: fixed, used: 'error' as const, ms: Number(r?.totalMs ?? 0) };
  const built = buildReaction(r.kind as ReactKind, String(r.topic ?? ''), t.person, fixed);
  return { ...t, fixed, ...built, topic: r.topic, kind: r.kind, ms: Number(r.totalMs) };
});

const pct = (xs: number[], p: number) =>
  xs.length
    ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]
    : NaN;
const ok = rows.filter((r) => r.used !== 'error');
if (!ok.length)
  throw new Error(
    `the on-device model failed on every turn (${String(fm.values().next().value?.error ?? 'no output').slice(0, 200)})`,
  );
const used = rows.filter((r) => r.used === 'topic');
console.log(
  `${rows.length} turns from ${runId}: ${ok.length} answered by the on-device model, ${used.length} used the person's words`,
);
console.log(
  `  on-device time p50 ${pct(
    ok.map((r) => r.ms),
    50,
  )} ms, p90 ${pct(
    ok.map((r) => r.ms),
    90,
  )} ms`,
);
const why = new Map<string, number>();
for (const r of rows) why.set(r.used, (why.get(r.used) ?? 0) + 1);
console.log(`  ${[...why].map(([k, v]) => `${k} ${v}`).join(', ')}`);

const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          claims: { type: 'boolean' },
          misnames: { type: 'boolean' },
          better: { type: 'string', enum: ['reaction', 'fixed', 'same'] },
          why: { type: 'string' },
        },
        required: ['id', 'claims', 'misnames', 'better', 'why'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

let verdicts: { id: string; claims: boolean; misnames: boolean; better: string; why: string }[] =
  [];
if (!args.includes('--no-judge') && used.length) {
  const traceDir = mkdtempSync(join(tmpdir(), 'inloop-lab-react-'));
  try {
    const text = [
      'In a voice meeting, the app says a short line the instant the person stops talking, while Claude writes the real reply. Below, for each turn: what the person said, two candidate instant lines (FIXED and REACTION), and what Claude then actually said.',
      'For each id, judge the REACTION line:',
      "- claims: true if it answers, agrees, promises, decides or implies any fact, or anything Claude's reply then contradicts or doesn't support.",
      '- misnames: true if the words it repeats are not really what the person was talking about, or sound odd said back.',
      '- better: which line a person would rather hear right then, "same" if no real difference.',
      '- why: one short sentence.',
      '',
      ...used.map((r) =>
        [
          `id: ${r.id}`,
          `PERSON: ${r.person}`,
          `FIXED: ${r.fixed}`,
          `REACTION: ${r.line}`,
          `CLAUDE: ${r.claude.slice(0, 400)}`,
          '',
        ].join('\n'),
      ),
    ].join('\n');
    const config = ConfigSchema.parse(loadConfig());
    const a = await askModel({
      config,
      model: 'claude-opus-5-6',
      text,
      schema: SCHEMA,
      traceDir,
      role: 'react-judge',
      effort: 'medium',
    });
    verdicts = (a.structured as { items: typeof verdicts }).items;
    const c = (f: (v: (typeof verdicts)[number]) => boolean) => verdicts.filter(f).length;
    console.log(
      `  judge (${verdicts.length}): claims ${c((v) => v.claims)}, misnames ${c((v) => v.misnames)}; better: reaction ${c((v) => v.better === 'reaction')}, fixed ${c((v) => v.better === 'fixed')}, same ${c((v) => v.better === 'same')}`,
    );
    for (const v of verdicts.filter((x) => x.claims || x.misnames).slice(0, 8)) {
      const r = used.find((x) => x.id === v.id);
      console.log(`    ✗ "${r?.line}" ← "${r?.person.slice(0, 70)}": ${v.why}`);
    }
  } finally {
    rmSync(traceDir, { recursive: true, force: true });
  }
}

const dir = join(labDir(), 'react');
mkdirSync(dir, { recursive: true });
const file = join(dir, `${timeId('run')}.json`);
writeFileSync(file, `${JSON.stringify({ run: runId, rows, verdicts }, null, 2)}\n`);
console.log(`  saved ${file}`);
