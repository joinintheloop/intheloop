/**
 * Spike (docs/design/host-and-worker.md): the same lean host as the Gemini spikes (prompt, five
 * tools, synthetic turns), on Claude through the Agent SDK, so the providers are compared on one
 * footing. One streaming session for the meeting, as in the app; each turn carries the meeting
 * state. Records per turn: first streamed text, first tool call, first whole sentence (across a
 * tool round trip), and the end of the response.
 *
 *   npx tsx scripts/spikes/claude-lean-host.ts [--model claude-haiku-5-5] [--repeat 2] [--effort low]
 *
 * Runs on the Claude plan (the person's login), like every host meeting: a little plan usage.
 * Throwaway.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  createSdkMcpServer,
  type EffortLevel,
  query,
  type SDKMessage,
  type SDKUserMessage,
  tool,
} from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { authEnv } from '../../src/core/auth.js';
import { loadConfig } from '../../src/core/config.js';
import { ISOLATION_SETTINGS } from '../../src/core/runtime/claude.js';
import { claudeCodeForRun } from '../../src/core/runtime/claude-bin.js';
import { contextFor, FIXTURE_TURNS, LEAN_HOST_PROMPT, pct, toolResult } from './host-fixture.js';

const args = process.argv.slice(2);
const opt = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const model = opt('--model') ?? 'claude-haiku-5-5';
const repeat = Number(opt('--repeat') ?? 2);
const effort = opt('--effort') as EffortLevel | undefined;

const result = (name: string) => async () => ({
  content: [{ type: 'text' as const, text: JSON.stringify(toolResult(name)) }],
});
const server = createSdkMcpServer({
  name: 'host',
  version: '0.0.0',
  tools: [
    tool(
      'show_segment',
      'Put a segment of the meeting plan on stage by its id.',
      { id: z.string() },
      result('show_segment'),
    ),
    tool(
      'capture_feedback',
      "Record one piece of feedback about the work, in the person's exact words.",
      { text: z.string(), segment: z.string().optional() },
      result('capture_feedback'),
    ),
    tool(
      'ask_decision',
      'Ask the planned decision; the app shows the card and says its words.',
      { segment_id: z.string() },
      result('ask_decision'),
    ),
    tool(
      'delegate',
      'Hand a substantive question to Claude, working in the background. Returns at once with a job id; the answer comes later as a [worker] message.',
      { question: z.string(), why: z.string() },
      result('delegate'),
    ),
    tool(
      'check_pending',
      "What Claude is still working on, with progress. Use when they ask if it's back.",
      {},
      result('check_pending'),
    ),
  ],
});

interface Row {
  run: number;
  turn: string;
  kind: string;
  firstTextMs?: number;
  firstCallMs?: number;
  firstSentenceMs?: number;
  doneMs: number;
  calls: string[];
  text: string;
}

/** A push-driven prompt stream: one session, a turn at a time. */
class Turns implements AsyncIterable<SDKUserMessage> {
  private next?: (r: IteratorResult<SDKUserMessage>) => void;
  private queued: SDKUserMessage[] = [];
  push(text: string) {
    const m: SDKUserMessage = {
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
    };
    if (this.next) {
      const n = this.next;
      this.next = undefined;
      n({ value: m, done: false });
    } else this.queued.push(m);
  }
  end() {
    this.next?.({ value: undefined, done: true });
  }
  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const q = this.queued.shift();
        if (q) return Promise.resolve({ value: q, done: false });
        return new Promise((r) => {
          this.next = r;
        });
      },
    };
  }
}

const config = loadConfig();
const bin = claudeCodeForRun();
const rows: Row[] = [];
let tokens = { in: 0, out: 0, cached: 0 };
for (let run = 0; run < repeat; run++) {
  const turns = new Turns();
  let current: Row | undefined;
  let t0 = 0;
  let text = '';
  let resolveTurn: (() => void) | undefined;
  const session = (async () => {
    for await (const m of query({
      prompt: turns,
      options: {
        model,
        ...(effort && { effort }),
        systemPrompt: LEAN_HOST_PROMPT,
        tools: [],
        settingSources: [],
        skills: [],
        mcpServers: { host: server },
        allowedTools: ['mcp__host__*'],
        permissionMode: 'dontAsk',
        includePartialMessages: true,
        settings: ISOLATION_SETTINGS,
        env: authEnv(config.auth),
        ...(bin && { pathToClaudeCodeExecutable: bin }),
      },
    }) as AsyncIterable<SDKMessage>) {
      const now = performance.now() - t0;
      if (args.includes('--debug'))
        console.error(
          `${(now / 1000).toFixed(2)} ${m.type}${'subtype' in m ? `:${m.subtype}` : ''} ${m.type === 'system' && m.subtype !== 'init' ? JSON.stringify(m).slice(0, 300) : ''}`,
        );
      if (!current) continue;
      if (m.type === 'stream_event' && m.parent_tool_use_id === null) {
        const e = m.event;
        if (e.type === 'content_block_start' && e.content_block.type === 'tool_use') {
          current.firstCallMs ??= now;
          current.calls.push(e.content_block.name.replace('mcp__host__', ''));
        }
        if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') {
          current.firstTextMs ??= now;
          text += e.delta.text;
          if (/[.!?](\s|$)/.test(text)) current.firstSentenceMs ??= now;
        }
      } else if (m.type === 'result') {
        current.doneMs = now;
        current.text = text;
        tokens = {
          in: m.usage.input_tokens,
          out: m.usage.output_tokens,
          cached: m.usage.cache_read_input_tokens,
        };
        resolveTurn?.();
      }
    }
  })();
  for (const turn of FIXTURE_TURNS) {
    current = { run, turn: turn.id, kind: turn.kind, doneMs: 0, calls: [], text: '' };
    text = '';
    const done = new Promise<void>((r) => {
      resolveTurn = r;
      setTimeout(r, 90_000); // a stuck turn doesn't hold the spike forever
    });
    t0 = performance.now();
    turns.push(`${contextFor(turn)}\n\n${turn.text}`);
    await done;
    rows.push(current);
    const c = current;
    console.log(
      `${run} ${turn.id.padEnd(13)} text ${f(c.firstTextMs)} call ${f(c.firstCallMs)} sentence ${f(c.firstSentenceMs)} done ${f(c.doneMs)} [${c.calls.join(',')}] ${JSON.stringify(c.text.slice(0, 140))}`,
    );
  }
  turns.end();
  await session;
}

function f(x?: number) {
  return x === undefined ? '  -  ' : `${(x / 1000).toFixed(2)}s`;
}
const nums = (xs: (number | undefined)[]) => xs.filter((x): x is number => x !== undefined);
const sent = nums(rows.map((r) => r.firstSentenceMs));
const first = nums(rows.map((r) => Math.min(r.firstTextMs ?? Infinity, r.firstCallMs ?? Infinity)));
const deep = rows.filter((r) => r.kind === 'deep');
console.log(
  `\n${model}${effort ? ` effort ${effort}` : ''}: turns ${rows.length}, first output p50 ${f(pct(first, 50))}, first sentence p50 ${f(pct(sent, 50))} p95 ${f(pct(sent, 95))}, tool first ${rows.filter((r) => r.firstCallMs !== undefined && (r.firstTextMs === undefined || r.firstCallMs < r.firstTextMs)).length}/${rows.length}, delegated deep ${deep.filter((r) => r.calls.includes('delegate')).length}/${deep.length}; last result usage in/out/cached ${tokens.in}/${tokens.out}/${tokens.cached}`,
);
const dir = resolve(import.meta.dirname, '../../scratch/spikes');
mkdirSync(dir, { recursive: true });
const file = join(dir, `claude-lean-${model}-${effort ?? 'default'}-${Date.now()}.json`);
writeFileSync(file, JSON.stringify(rows, null, 2));
console.log(`raw: ${file}`);
