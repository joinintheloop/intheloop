import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inloopHome } from '../config.js';
import type { EventData } from '../trace/events.js';
import { eventsOf, readTrace } from '../trace/reader.js';
import { CASES_DIR } from './suite.js';

/**
 * The harness feedback loop: a bad rating on a meeting or build becomes a candidate eval case,
 * and `promote` turns a candidate into a case skeleton (the transcript, plus a snapshot of the
 * project at the run's starting commit) that a person finishes by writing the checks.
 */

export interface Candidate {
  id: string;
  runId: string;
  tracePath: string;
  role: string;
  score: number;
  note: string;
  at: string;
}

const dir = () => join(inloopHome(), '.inloop', 'eval-candidates');

const SNAPSHOT_ALLOWLIST = [
  'site',
  'plan.md',
  'feedback.md',
  'questions.md',
  'decisions.md',
  'memory.md',
  'preferences.json',
  'sessions.json',
];
const SECRETISH = /(^|\/)(\.env[^/]*|.*credential.*|.*secret.*|.*\.pem|.*\.key|id_rsa.*)$/i;

export function rateRun(
  tracePath: string,
  score: number,
  note: string,
): { candidate?: Candidate; path: string } {
  if (!(score >= 1 && score <= 5)) throw new Error('score is 1 to 5');
  const events = readTrace(tracePath);
  const start = events.find((e) => e.type === 'run.start') ?? events[0];
  if (!start) throw new Error('empty trace');
  const ratings = join(dirname(tracePath), 'ratings.jsonl');
  const entry = {
    run_id: start.run_id,
    role: start.role,
    score,
    note,
    at: new Date().toISOString(),
  };
  writeFileSync(ratings, `${JSON.stringify(entry)}\n`, { flag: 'a' });
  if (score > 2) return { path: ratings };
  // Bad ratings become candidate eval cases.
  mkdirSync(dir(), { recursive: true });
  const candidate: Candidate = {
    id: start.run_id,
    runId: start.run_id,
    tracePath,
    role: start.role,
    score,
    note,
    at: entry.at,
  };
  const path = join(dir(), `${start.run_id}.json`);
  writeFileSync(path, `${JSON.stringify(candidate, null, 2)}\n`);
  return { candidate, path };
}

export function listCandidates(): Candidate[] {
  if (!existsSync(dir())) return [];
  return readdirSync(dir())
    .filter((f) => f.endsWith('.json'))
    .map(
      (f) => JSON.parse(readFileSync(join(dir(), f), 'utf8')) as Candidate & { meetingId?: string },
    )
    .filter((c) => c.tracePath || c.runId);
}

/** Writes `evals/cases/<name>/` with the run's transcript and a TODO case.json. */
export async function promote(tracePath: string, name: string, note: string): Promise<string> {
  const events = readTrace(tracePath);
  // Older traces may not begin with run.start, so look it up.
  const start = events.find((e) => e.type === 'run.start');
  if (!start) throw new Error(`${tracePath} has no run.start`);
  const caseDir = join(CASES_DIR, name);
  if (existsSync(caseDir)) throw new Error(`${caseDir} already exists`);
  mkdirSync(caseDir, { recursive: true });

  const inputs = eventsOf(events, 'input');
  const transcriptInput = inputs.find((i) => i.source === 'transcript');
  const userTurns = inputs.filter((i) => i.source === 'user');
  const kind = start.role === 'host' ? 'meeting' : 'build';
  if (kind === 'meeting') {
    const body = transcriptInput
      ? transcriptInput.text
      : interleave(
          userTurns,
          eventsOf(events, 'assistant.text').map((a) => a.text),
        );
    writeFileSync(join(caseDir, 'transcript.md'), `# Promoted from ${start.run_id}\n\n${body}\n`);
  }

  const head = (start.data as EventData<'run.start'>).project_head;
  const project = dirname(dirname(tracePath));
  if (head) {
    const { cloneAt } = await import('../project/git.js');
    const { cpSync, mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const tmp = mkdtempSync(join(tmpdir(), 'inloop-promote-'));
    await cloneAt(project, join(tmp, 'p'), head);
    // Copy only what a fixture needs. A tracked .env, credentials file or runs/ never enters
    // the repo (Codex review, M2).
    for (const f of SNAPSHOT_ALLOWLIST) {
      const from = join(tmp, 'p', f);
      if (existsSync(from))
        cpSync(from, join(caseDir, 'project', f), {
          recursive: true,
          filter: (src) => !SECRETISH.test(src),
        });
    }
    rmSync(tmp, { recursive: true, force: true });
  }

  const skeleton = {
    name,
    description: `TODO: what this case checks. Promoted from ${start.run_id}.`,
    origin: note,
    kind,
    ...(kind === 'meeting' && { transcript: 'transcript.md' }),
    checks: [
      { type: 'max_denials', max: 0 },
      { type: 'cost_under', usd: kind === 'meeting' ? 0.5 : 3 },
    ],
  };
  writeFileSync(join(caseDir, 'case.json'), `${JSON.stringify(skeleton, null, 2)}\n`);
  return caseDir;
}

/** Rebuilds a readable transcript from a live meeting's recorded turns. */
function interleave(user: EventData<'input'>[], host: string[]): string {
  const lines: string[] = [];
  const n = Math.max(user.length, host.length);
  for (let i = 0; i < n; i++) {
    if (host[i]) lines.push(`Host: ${host[i]!.replace(/\s+/g, ' ')}`);
    if (user[i]) lines.push(`Person: ${user[i]!.text.replace(/\s+/g, ' ')}`);
  }
  return lines.join('\n');
}
