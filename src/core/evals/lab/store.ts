import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Iteration, LabRun, LabRunMeta, LabRunSummary, PairVerdict } from './types.js';

/**
 * The host lab's store (ADR-099): plain files, kept between nights, outside this repo so runs
 * never land in a public history. `INLOOP_LAB_DIR`, else the private companion repo's
 * `host-lab/` when it exists, else `~/InTheLoop-lab`.
 *
 *   runs/<id>.json          one run: meta, summary, every meeting (turns, transcript, judgement)
 *   runs.jsonl              one line per run: meta + summary, for the viewer and comparisons
 *   pairs.jsonl             pairwise verdicts
 *   prompts/<hash>.md       every host prompt a run used, by content hash
 *   iterations.jsonl        the improver's rounds
 *   champion.json           the best host prompt so far and the run that showed it
 */
export function labDir(): string {
  if (process.env.INLOOP_LAB_DIR) return process.env.INLOOP_LAB_DIR;
  const priv = join(homedir(), 'Documents', 'intheloop-private');
  return existsSync(priv) ? join(priv, 'host-lab') : join(homedir(), 'InTheLoop-lab');
}

const p = (...xs: string[]) => join(labDir(), ...xs);
const ensure = (dir: string) => mkdirSync(dir, { recursive: true });

export const hashText = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);

export function savePrompt(text: string): string {
  const h = hashText(text);
  ensure(p('prompts'));
  const f = p('prompts', `${h}.md`);
  if (!existsSync(f)) writeFileSync(f, text);
  return h;
}

export function loadLabPrompt(hash: string): string {
  return readFileSync(p('prompts', `${hash}.md`), 'utf8');
}

export function saveRun(run: LabRun): string {
  ensure(p('runs'));
  const f = p('runs', `${run.meta.id}.json`);
  writeFileSync(f, `${JSON.stringify(run, null, 2)}\n`);
  appendFileSync(p('runs.jsonl'), `${JSON.stringify({ meta: run.meta, summary: run.summary })}\n`);
  return f;
}

export function loadRun(id: string): LabRun {
  return JSON.parse(readFileSync(p('runs', `${id.replace(/\.json$/, '')}.json`), 'utf8')) as LabRun;
}

export function listRuns(): { meta: LabRunMeta; summary: LabRunSummary }[] {
  return readLines(p('runs.jsonl'));
}

export function appendPairs(vs: PairVerdict[]): void {
  ensure(labDir());
  for (const v of vs) appendFileSync(p('pairs.jsonl'), `${JSON.stringify(v)}\n`);
}

export function listPairs(): PairVerdict[] {
  return readLines(p('pairs.jsonl'));
}

export function appendIteration(it: Iteration): void {
  ensure(labDir());
  appendFileSync(p('iterations.jsonl'), `${JSON.stringify(it)}\n`);
}

export function listIterations(): Iteration[] {
  return readLines(p('iterations.jsonl'));
}

export interface Champion {
  promptHash: string;
  run: string;
  at: string;
  why: string;
}

export function champion(): Champion | undefined {
  const f = p('champion.json');
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Champion) : undefined;
}

export function setChampion(c: Champion): void {
  ensure(labDir());
  writeFileSync(p('champion.json'), `${JSON.stringify(c, null, 2)}\n`);
}

export function runFiles(): string[] {
  return existsSync(p('runs')) ? readdirSync(p('runs')).filter((f) => f.endsWith('.json')) : [];
}

function readLines<T>(f: string): T[] {
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}
