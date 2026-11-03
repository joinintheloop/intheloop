/**
 * Spike (docs/design/host-and-worker.md): Gemini as a text host with the five-tool schema, on the
 * synthetic Little Box Meals meeting. For every turn: time to the first streamed chunk, the first
 * spoken text, the first whole sentence, the first function call, and, when a tool came first,
 * the second call's first text (what the person would hear first).
 *
 *   npx tsx scripts/spikes/gemini-text-host.ts [--models a,b] [--repeat 2] [--thinking minimal|low]
 *
 * Free-tier key from the Keychain (never printed). Synthetic fixture only. Results go to
 * scratch/spikes/ (gitignored). Throwaway.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  contextFor,
  FIXTURE_TURNS,
  type FixtureTurn,
  geminiKey,
  HOST_TOOLS,
  LEAN_HOST_PROMPT,
  pct,
  scrub,
  toolResult,
} from './host-fixture.js';

const args = process.argv.slice(2);
const opt = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const models = (opt('--models') ?? 'gemini-3.8-flash,gemini-3.7-flash,gemini-3.5-flash-lite').split(
  ',',
);
const repeat = Number(opt('--repeat') ?? 2);
const thinking = opt('--thinking');
const gapMs = Number(opt('--gap') ?? 4500);
const API = 'https://generativelanguage.googleapis.com/v1beta/models';
let retries503 = 0;

interface Part {
  text?: string;
  thought?: boolean;
  functionCall?: { name: string; args?: unknown };
  thoughtSignature?: string;
}
interface Row {
  model: string;
  turn: string;
  kind: string;
  firstChunkMs?: number;
  firstTextMs?: number;
  firstSentenceMs?: number;
  firstCallMs?: number;
  doneMs: number;
  calls: string[];
  toolFirst: boolean;
  /** First spoken text, across the follow-up call when a tool came first. */
  firstWordsMs?: number;
  text: string;
  tokensIn?: number;
  tokensOut?: number;
  thoughts?: number;
  error?: string;
}

async function stream(
  model: string,
  key: string,
  contents: unknown[],
): Promise<{
  t0: number;
  firstChunk?: number;
  firstText?: number;
  firstSentence?: number;
  firstCall?: number;
  done: number;
  parts: Part[];
  usage?: Record<string, number>;
}> {
  const body = {
    systemInstruction: { parts: [{ text: LEAN_HOST_PROMPT }] },
    contents,
    tools: [{ functionDeclarations: HOST_TOOLS }],
    generationConfig: {
      maxOutputTokens: 400,
      ...(thinking && { thinkingConfig: { thinkingLevel: thinking } }),
    },
  };
  let t0 = performance.now();
  let res: Response | undefined;
  // The free tier answers 503 ("high demand") at busy times: two more tries, 5 s apart, counted.
  for (let attempt = 0; attempt < 3; attempt++) {
    t0 = performance.now();
    res = await fetch(`${API}/${model}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
      // A free-tier request has hung for minutes; a host that slow is a failed turn anyway.
      signal: AbortSignal.timeout(45_000),
    });
    if (res.status !== 503 || attempt === 2) break;
    retries503++;
    await res.text();
    await new Promise((r) => setTimeout(r, 5000));
  }
  if (!res?.ok || !res.body) {
    const detail = res ? await res.text() : '';
    const quota = detail.match(/Quota exceeded for metric: [^\n"]+/)?.[0];
    throw new Error(`${res?.status} ${quota ?? detail.replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  const out: Awaited<ReturnType<typeof stream>> = { t0, done: 0, parts: [] };
  let text = '';
  let buf = '';
  const decoder = new TextDecoder();
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    const now = performance.now() - t0;
    out.firstChunk ??= now;
    buf += decoder.decode(chunk, { stream: true });
    let nl = buf.indexOf('\n');
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      nl = buf.indexOf('\n');
      if (!line.startsWith('data:')) continue;
      const data = JSON.parse(line.slice(5));
      if (data.usageMetadata) out.usage = data.usageMetadata;
      for (const p of (data.candidates?.[0]?.content?.parts ?? []) as Part[]) {
        out.parts.push(p);
        if (p.functionCall) out.firstCall ??= now;
        if (p.text && !p.thought) {
          out.firstText ??= now;
          text += p.text;
          if (/[.!?](\s|$)/.test(text)) out.firstSentence ??= now;
        }
      }
    }
  }
  out.done = performance.now() - t0;
  return out;
}

/** Joins streamed text parts back into one, keeping calls and signatures, for the history. */
function merged(parts: Part[]): Part[] {
  const keep: Part[] = [];
  for (const p of parts) {
    const last = keep.at(-1);
    if (p.text !== undefined && !p.functionCall && last?.text !== undefined && !last.functionCall) {
      last.text += p.text;
      if (p.thoughtSignature) last.thoughtSignature = p.thoughtSignature;
    } else keep.push({ ...p });
  }
  return keep;
}

async function runTurn(model: string, key: string, turn: FixtureTurn): Promise<Row> {
  const contents: unknown[] = [
    { role: 'user', parts: [{ text: `${contextFor(turn)}\n\n${turn.text}` }] },
  ];
  const a = await stream(model, key, contents);
  const calls = a.parts.flatMap((p) => (p.functionCall ? [p.functionCall.name] : []));
  const spoken = a.parts
    .filter((p) => p.text && !p.thought)
    .map((p) => p.text)
    .join('');
  const toolFirst =
    a.firstCall !== undefined && (a.firstText === undefined || a.firstCall < a.firstText);
  const row: Row = {
    model,
    turn: turn.id,
    kind: turn.kind,
    firstChunkMs: a.firstChunk,
    firstTextMs: a.firstText,
    firstSentenceMs: a.firstSentence,
    firstCallMs: a.firstCall,
    doneMs: a.done,
    calls,
    toolFirst,
    firstWordsMs: a.firstSentence,
    text: spoken,
    tokensIn: a.usage?.promptTokenCount,
    tokensOut: a.usage?.candidatesTokenCount,
    thoughts: a.usage?.thoughtsTokenCount,
  };
  // A tool and no words: the person hears the second call's first sentence (as with Claude).
  if (calls.length && !spoken.trim()) {
    const b = await stream(model, key, [
      ...contents,
      { role: 'model', parts: merged(a.parts) },
      {
        role: 'user',
        parts: calls.map((name) => ({ functionResponse: { name, response: toolResult(name) } })),
      },
    ]);
    const more = b.parts
      .filter((p) => p.text && !p.thought)
      .map((p) => p.text)
      .join('');
    row.text = more;
    row.calls.push(...b.parts.flatMap((p) => (p.functionCall ? [`+${p.functionCall.name}`] : [])));
    row.firstWordsMs = b.firstSentence !== undefined ? a.done + b.firstSentence : undefined;
    row.doneMs = a.done + b.done;
  }
  return row;
}

const key = await geminiKey();
const rows: Row[] = [];
for (let r = 0; r < repeat; r++) {
  for (const model of models) {
    for (const turn of FIXTURE_TURNS) {
      try {
        const row = await runTurn(model, key, turn);
        rows.push(row);
        console.log(
          `${model} ${turn.id.padEnd(13)} chunk ${ms(row.firstChunkMs)} call ${ms(row.firstCallMs)} words ${ms(row.firstWordsMs)} [${row.calls.join(',')}] ${JSON.stringify(row.text.slice(0, 140))}`,
        );
      } catch (err) {
        const msg = scrub(err instanceof Error ? err.message : String(err), key);
        rows.push({
          model,
          turn: turn.id,
          kind: turn.kind,
          doneMs: 0,
          calls: [],
          toolFirst: false,
          text: '',
          error: msg,
        });
        console.log(`${model} ${turn.id} ERROR ${msg.slice(0, 200)}`);
      }
      await new Promise((r) => setTimeout(r, gapMs));
    }
  }
}

function ms(x?: number) {
  return x === undefined ? '   -  ' : `${(x / 1000).toFixed(2)}s`;
}

console.log(
  '\nmodel | turns | errors | first chunk p50/p95 | first call p50 | first words p50/p95 | tool first | delegated deep | tokens in/out (thoughts) per call',
);
for (const model of models) {
  const ok = rows.filter((r) => r.model === model && !r.error);
  const deep = ok.filter((r) => r.kind === 'deep');
  const n = (xs: (number | undefined)[]) => xs.filter((x): x is number => x !== undefined);
  const chunk = n(ok.map((r) => r.firstChunkMs));
  const words = n(ok.map((r) => r.firstWordsMs));
  const call = n(ok.map((r) => r.firstCallMs));
  const avg = (xs: number[]) =>
    xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0;
  console.log(
    `${model} | ${ok.length} | ${rows.filter((r) => r.model === model && r.error).length} | ${ms(pct(chunk, 50))}/${ms(pct(chunk, 95))} | ${ms(pct(call, 50))} | ${ms(pct(words, 50))}/${ms(pct(words, 95))} | ${ok.filter((r) => r.toolFirst).length}/${ok.length} | ${deep.filter((r) => r.calls.includes('delegate')).length}/${deep.length} | ${avg(n(ok.map((r) => r.tokensIn)))}/${avg(n(ok.map((r) => r.tokensOut)))} (${avg(n(ok.map((r) => r.thoughts)))})`,
  );
}

const dir = resolve(import.meta.dirname, '../../scratch/spikes');
mkdirSync(dir, { recursive: true });
const file = join(dir, `gemini-text-${thinking ?? 'default'}-${Date.now()}.json`);
writeFileSync(file, JSON.stringify(rows, null, 2));
console.log(`\nraw: ${file} (503 retries: ${retries503})`);
