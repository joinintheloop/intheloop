/**
 * How quickly each meeting host answers (ADR-076): for every turn the person takes, the time
 * from handing the turn to the host to (1) its first word streaming in, (2) its first whole
 * sentence, which is what the app starts speaking, and (3) the whole message. Runs scripted
 * meeting cases from evals/cases headlessly, with streaming on as in the app, so it measures the
 * model and the session, not the voice. First sound on the Mac is (2) plus the voice's own
 * start, which scripts/voice-timing.ts measures in the real app.
 *
 *   npx tsx scripts/host-latency.ts --host claude-haiku-5-5 [--runs 2] [case ...]
 *
 * Prints each turn and a summary (median, p90) and writes the raw numbers as JSON next to
 * `--out <file>` if given. Each run is a short host meeting, so a little plan usage.
 *
 * Where the wait goes (ADR-078): each turn also records when the model first did anything
 * (thinking or text), whether it called a tool before its first words (a second round trip),
 * and its thinking tokens. `--thinking off` and `--effort <level>` try the host without
 * thinking or at a lower effort, without touching config.json.
 */
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { loadConfig } from '../src/core/config.js';
import { loadCase } from '../src/core/evals/case.js';
import { layBuilt } from '../src/core/evals/runner.js';
import { ScriptedPerson } from '../src/core/evals/scripted.js';
import type { UserTurn } from '../src/core/meeting/channels.js';
import { runMeeting } from '../src/core/meeting/session.js';
import { commit } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { readTrace } from '../src/core/trace/reader.js';
import { tokensOf } from '../src/core/usage.js';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const host = opt('--host');
const thinking = opt('--thinking');
const effort = opt('--effort');
if (!host) throw new Error('usage: host-latency.ts --host <model> [--runs n] [case ...]');
const runs = Number(opt('--runs') ?? 1);
const out = opt('--out');
const named = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
// Scripted meetings with no live edits or builds, so every wait is the host's own.
const cases = named.length
  ? named
  : ['coach-does-not-do-the-work', 'report-with-receipts', 'board-meeting', 'onboarding-modes'];

interface Turn {
  case: string;
  run: number;
  turn: number;
  firstTokenMs?: number;
  firstSentenceMs?: number;
  messageMs?: number;
  /** The model's first sign of life: a thinking update, a tool call or text. */
  modelStartMs?: number;
  /** Tool calls made before the first words: each one is another round trip to the model. */
  toolsBeforeWords: number;
  thinkingTokens: number;
}

/** A scripted person who listens the way the app does: sentence by sentence, as it's written. */
class TimedPerson extends ScriptedPerson {
  turnAt = 0;
  firstToken = 0;
  firstSentence = 0;
  message = 0;
  modelStart = 0;
  toolsBeforeWords = 0;
  thinkingTokens = 0;
  timings: {
    at: number;
    firstToken: number;
    firstSentence: number;
    message: number;
    modelStart: number;
    toolsBeforeWords: number;
    thinkingTokens: number;
  }[] = [];
  private close() {
    if (this.turnAt)
      this.timings.push({
        at: this.turnAt,
        firstToken: this.firstToken,
        firstSentence: this.firstSentence,
        message: this.message,
        modelStart: this.modelStart,
        toolsBeforeWords: this.toolsBeforeWords,
        thinkingTokens: this.thinkingTokens,
      });
  }
  override async nextTurn(): Promise<UserTurn | null> {
    const t = await super.nextTurn();
    this.close();
    this.turnAt = t ? Date.now() : 0;
    this.firstToken = this.firstSentence = this.message = this.modelStart = 0;
    this.toolsBeforeWords = this.thinkingTokens = 0;
    return t;
  }
  sayAhead(_sentence: string): void {
    if (this.turnAt && !this.firstSentence) this.firstSentence = Date.now();
  }
  override async say(text: string, _opts?: { rest?: string }): Promise<void> {
    if (this.turnAt && !this.message) this.message = Date.now();
    // A reply short enough to have no sentence break is spoken whole, when it's done.
    if (this.turnAt && !this.firstSentence) this.firstSentence = Date.now();
    return super.say(text);
  }
  onMessage = (m: SDKMessage) => {
    if (!this.turnAt) return;
    const sub = m.type === 'system' ? (m as { subtype?: string }).subtype : undefined;
    if (sub === 'thinking_tokens') {
      this.thinkingTokens = (m as { estimated_tokens?: number }).estimated_tokens ?? 0;
      if (!this.modelStart) this.modelStart = Date.now();
    }
    if (m.type === 'stream_event' && m.parent_tool_use_id === null && !this.modelStart)
      this.modelStart = Date.now();
    if (
      m.type === 'assistant' &&
      m.parent_tool_use_id === null &&
      !this.firstSentence &&
      m.message.content.some((b) => b.type === 'tool_use')
    )
      this.toolsBeforeWords += m.message.content.filter((b) => b.type === 'tool_use').length;
    if (
      this.turnAt &&
      !this.firstToken &&
      m.type === 'stream_event' &&
      m.parent_tool_use_id === null &&
      m.event.type === 'content_block_delta' &&
      m.event.delta.type === 'text_delta'
    )
      this.firstToken = Date.now();
  };
  finish() {
    this.close();
    this.turnAt = 0;
  }
}

const loaded = loadConfig();
const config = {
  ...loaded,
  models: { ...loaded.models, host },
  meeting: {
    ...loaded.meeting,
    ...(thinking && { hostThinking: thinking as 'adaptive' | 'off' }),
  },
  effort: {
    ...loaded.effort,
    ...(effort && { host: effort as NonNullable<typeof loaded.effort.host> }),
  },
};
const rows: Turn[] = [];
const meetings: {
  case: string;
  run: number;
  input: number;
  output: number;
  cached: number;
  costUsd: number;
  durationMs: number;
}[] = [];
const root = join(import.meta.dirname, '..', 'evals', 'cases');

for (const name of cases) {
  const c = loadCase(join(root, name));
  if (!c.script) throw new Error(`${name} has no script`);
  for (let run = 1; run <= runs; run++) {
    const home = mkdtempSync(join(tmpdir(), `inloop-latency-${name}-`));
    let ok = false;
    try {
      const store = await createProject(name.slice(0, 60), home, {
        ...(c.loop && { loop: c.loop }),
        ...(c.about && { description: c.about }),
      });
      const homeSnapshot = join(c.dir, 'home');
      if (existsSync(homeSnapshot)) cpSync(homeSnapshot, home, { recursive: true });
      const snapshot = join(c.dir, 'project');
      if (existsSync(snapshot)) {
        cpSync(snapshot, store.dir, { recursive: true });
        await commit(store.dir, 'Latency starting snapshot', { 'InLoop-Event': 'eval-snapshot' });
      }
      if (c.mode) store.setMode({ mode: c.mode, quote: 'latency setup' });
      if (c.built) await layBuilt(store, c);
      const person = new TimedPerson(
        [...c.script.turns],
        [...c.script.choices],
        [...c.script.confirmations],
      );
      const started = Date.now();
      const m = await runMeeting(store, config, person, {
        liveEdits: false,
        onMessage: person.onMessage,
      });
      person.finish();
      // A session that errored (auth, an unknown model, a crash mid-meeting) isn't a timing: it's
      // left out of the numbers, and its home is kept to look at.
      if (m.outcome.isError) {
        console.log(
          `${name} #${run}: meeting failed (${m.outcome.subtype} ${m.outcome.errors.join('; ')})`,
        );
        process.exitCode = 1;
        continue;
      }
      const events = readTrace(m.tracePath);
      const end = [...events].reverse().find((e) => e.type === 'run.end');
      const cost = (end?.data as { total_cost_usd?: number } | undefined)?.total_cost_usd ?? 0;
      meetings.push({
        case: name,
        run,
        ...tokensOf(events),
        costUsd: cost,
        durationMs: Date.now() - started,
      });
      person.timings.forEach((t, i) => {
        const since = (x: number) => (x ? x - t.at : undefined);
        const row: Turn = {
          case: name,
          run,
          turn: i + 1,
          ...(t.firstToken && { firstTokenMs: since(t.firstToken) }),
          ...(t.firstSentence && { firstSentenceMs: since(t.firstSentence) }),
          ...(t.message && { messageMs: since(t.message) }),
          ...(t.modelStart && { modelStartMs: since(t.modelStart) }),
          toolsBeforeWords: t.toolsBeforeWords,
          thinkingTokens: t.thinkingTokens,
        };
        rows.push(row);
        console.log(
          `${name} #${run} turn ${i + 1}: model starts ${s(row.modelStartMs)}, first word ${s(row.firstTokenMs)}, first sentence ${s(row.firstSentenceMs)}, message ${s(row.messageMs)}; ${row.toolsBeforeWords} tool(s) first, ${row.thinkingTokens} thinking tokens`,
        );
      });
      ok = true;
    } finally {
      if (ok) rmSync(home, { recursive: true, force: true });
      else console.log(`kept ${home}`);
    }
  }
}

function s(ms?: number) {
  return ms === undefined ? 'n/a' : `${(ms / 1000).toFixed(2)} s`;
}
function pct(xs: number[], p: number) {
  if (!xs.length) return undefined;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}
const summary = Object.fromEntries(
  (['modelStartMs', 'firstTokenMs', 'firstSentenceMs', 'messageMs'] as const).map((k) => {
    const xs = rows.map((r) => r[k]).filter((x): x is number => x !== undefined);
    return [k, { n: xs.length, median: pct(xs, 50), p90: pct(xs, 90) }];
  }),
);
const perMeeting = {
  meetings: meetings.length,
  input: avg(meetings.map((m) => m.input)),
  output: avg(meetings.map((m) => m.output)),
  cached: avg(meetings.map((m) => m.cached)),
  costUsd: avg(meetings.map((m) => m.costUsd)),
  durationMs: avg(meetings.map((m) => m.durationMs)),
};
function avg(xs: number[]) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}
const label = `${host}${thinking ? ` thinking ${thinking}` : ''}${effort ? ` effort ${effort}` : ''}`;
console.log(`\nhost ${label}: ${rows.length} turns over ${meetings.length} meetings`);
const withTool = rows.filter((r) => r.toolsBeforeWords > 0);
const sentence = (rs: Turn[]) =>
  pct(
    rs.map((r) => r.firstSentenceMs).filter((x): x is number => x !== undefined),
    50,
  );
console.log(
  `  turns with a tool call before the first words: ${withTool.length}/${rows.length} (first sentence median ${s(sentence(withTool))}, vs ${s(sentence(rows.filter((r) => !r.toolsBeforeWords)))} without); thinking tokens median ${pct(
    rows.map((r) => r.thinkingTokens),
    50,
  )}`,
);
for (const [k, v] of Object.entries(summary))
  console.log(`  ${k.replace('Ms', '')}: median ${s(v.median)}, p90 ${s(v.p90)} (n=${v.n})`);
console.log(
  `  per meeting: ${Math.round(perMeeting.input)} in, ${Math.round(perMeeting.output)} out, ${Math.round(perMeeting.cached)} cached tokens; ~$${perMeeting.costUsd.toFixed(3)} at API prices; ${(perMeeting.durationMs / 1000).toFixed(0)} s`,
);
if (out)
  writeFileSync(
    out,
    `${JSON.stringify({ host, thinking, effort, rows, meetings, summary, perMeeting }, null, 2)}\n`,
  );
