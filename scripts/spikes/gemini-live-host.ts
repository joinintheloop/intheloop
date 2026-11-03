/**
 * Spike (docs/design/host-and-worker.md): Gemini Live as the host. Opens a Live session with the
 * lean host prompt and the five-tool schema and measures:
 *   - connect: WebSocket open, and setupComplete;
 *   - text in, audio out: a typed line → the first audio chunk, and any tool call;
 *   - audio in, audio out: a synthetic spoken line (macOS `say`, 16 kHz PCM) streamed at real
 *     time, then silence → the first audio chunk after the end of speech, which is what
 *     scripts/voice-timing.ts calls end of speech → first sound.
 *
 *   npx tsx scripts/spikes/gemini-live-host.ts [--model gemini-3.8-live] [--repeat 2]
 *
 * Free-tier key from the Keychain, sent as the URL's key parameter (WebSockets take no headers
 * here); the URL is never printed and errors are scrubbed. Synthetic lines only. Throwaway.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  FIXTURE_TURNS,
  geminiKey,
  HOST_TOOLS,
  LEAN_HOST_PROMPT,
  MEETING_CONTEXT,
  pct,
  scrub,
  toolResult,
} from './host-fixture.js';

const args = process.argv.slice(2);
const opt = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const model = opt('--model') ?? 'gemini-3.8-live';
const repeat = Number(opt('--repeat') ?? 2);
const URL_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const LINES = FIXTURE_TURNS.filter((t) => ['smalltalk', 'deep-numbers', 'nav'].includes(t.id));

/** 16 kHz mono 16-bit PCM of a line, from the Mac's `say` (a stand-in for the person). */
function speech(text: string): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'inloop-live-spike-'));
  try {
    const wav = join(dir, 'line.wav');
    execFileSync('say', ['-o', wav, '--data-format=LEI16@16000', text]);
    const b = readFileSync(wav);
    let i = 12;
    while (i < b.length - 8) {
      const id = b.toString('ascii', i, i + 4);
      const size = b.readUInt32LE(i + 4);
      if (id === 'data') return b.subarray(i + 8, i + 8 + size);
      i += 8 + size + (size % 2);
    }
    throw new Error('no data chunk in the WAV');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface Msg {
  setupComplete?: unknown;
  serverContent?: {
    modelTurn?: { parts?: { inlineData?: { data: string }; text?: string }[] };
    turnComplete?: boolean;
    outputTranscription?: { text?: string };
    inputTranscription?: { text?: string };
  };
  toolCall?: { functionCalls: { id: string; name: string; args?: unknown }[] };
  error?: unknown;
}

class Live {
  ws: WebSocket;
  listeners: ((m: Msg) => void)[] = [];
  closed?: string;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onmessage = (e) => {
      const raw = typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data);
      const m = JSON.parse(raw) as Msg;
      for (const l of this.listeners) l(m);
    };
    this.ws.onclose = (e) => {
      this.closed = `${e.code} ${e.reason}`;
    };
  }
  open() {
    return new Promise<void>((res, rej) => {
      this.ws.onopen = () => res();
      this.ws.onerror = () => rej(new Error(`socket error ${this.closed ?? ''}`));
    });
  }
  send(o: unknown) {
    this.ws.send(JSON.stringify(o));
  }
  until(pred: (m: Msg) => boolean, ms = 20000) {
    return new Promise<Msg>((res, rej) => {
      const t = setTimeout(() => rej(new Error(`timeout ${this.closed ?? ''}`)), ms);
      const l = (m: Msg) => {
        if (pred(m)) {
          clearTimeout(t);
          this.listeners = this.listeners.filter((x) => x !== l);
          res(m);
        }
      };
      this.listeners.push(l);
    });
  }
}

/**
 * text: a typed line. audio: speech with our own end-of-speech (manual activity start/end, as the
 * Mac shell's detector would drive it). audio-vad: speech with Gemini's own voice detection.
 */
type How = 'text' | 'audio' | 'audio-vad';

interface Row {
  run: number;
  line: string;
  how: How;
  openMs: number;
  setupMs: number;
  firstAudioMs?: number;
  toolCallMs?: number;
  calls: string[];
  said: string;
  heard?: string;
  speechMs?: number;
  error?: string;
}

/** One turn on a fresh session; times from the end of the person's input. */
async function turn(
  key: string,
  run: number,
  line: (typeof LINES)[number],
  how: How,
): Promise<Row> {
  const t0 = performance.now();
  const live = new Live(`${URL_BASE}?key=${encodeURIComponent(key)}`);
  await live.open();
  const openMs = performance.now() - t0;
  const setup = live.until((m) => !!m.setupComplete);
  live.send({
    setup: {
      model: `models/${model}`,
      generationConfig: { responseModalities: ['AUDIO'] },
      systemInstruction: { parts: [{ text: `${LEAN_HOST_PROMPT}\n\n${MEETING_CONTEXT}` }] },
      tools: [{ functionDeclarations: HOST_TOOLS }],
      outputAudioTranscription: {},
      ...(how !== 'text' && { inputAudioTranscription: {} }),
      ...(how === 'audio' && {
        realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
      }),
    },
  });
  await setup;
  const setupMs = performance.now() - t0;
  const row: Row = { run, line: line.id, how, openMs, setupMs, calls: [], said: '' };
  let end = 0;
  let heard = '';
  const done = new Promise<void>((res) => {
    live.listeners.push((m) => {
      const now = performance.now();
      if (m.toolCall) {
        row.toolCallMs ??= now - end;
        row.calls.push(...m.toolCall.functionCalls.map((c) => c.name));
        live.send({
          toolResponse: {
            functionResponses: m.toolCall.functionCalls.map((c) => ({
              id: c.id,
              name: c.name,
              response: toolResult(c.name),
            })),
          },
        });
      }
      const sc = m.serverContent;
      if (sc?.inputTranscription?.text) heard += sc.inputTranscription.text;
      if (sc?.outputTranscription?.text) row.said += sc.outputTranscription.text;
      // Measured from the end of speech; negative means it started talking before they finished.
      if (sc?.modelTurn?.parts?.some((p) => p.inlineData) && end) row.firstAudioMs ??= now - end;
      // A tool call ends a turn of its own; the words come in the turn after its response.
      if (sc?.turnComplete && end && (row.firstAudioMs !== undefined || !row.calls.length)) res();
    });
  });
  if (how === 'text') {
    end = performance.now();
    live.send({ realtimeInput: { text: line.text } });
  } else {
    const pcm = speech(line.text);
    row.speechMs = (pcm.length / 2 / 16000) * 1000;
    // The end of speech, known ahead, so a reply that starts early shows as negative.
    end = performance.now() + row.speechMs;
    if (how === 'audio') live.send({ realtimeInput: { activityStart: {} } });
    const step = 3200; // 100 ms of 16 kHz 16-bit audio
    const silence = Buffer.alloc(step);
    const chunk = (b: Buffer) =>
      live.send({
        realtimeInput: { audio: { data: b.toString('base64'), mimeType: 'audio/pcm;rate=16000' } },
      });
    for (let i = 0; i < pcm.length; i += step) {
      chunk(pcm.subarray(i, i + step));
      await new Promise((r) => setTimeout(r, 100));
    }
    if (how === 'audio') live.send({ realtimeInput: { activityEnd: {} } });
    // Keep sending silence, as an open mic would, until the reply starts or 4 s pass.
    for (let i = 0; i < 40 && row.firstAudioMs === undefined; i++) {
      chunk(silence);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  await Promise.race([done, new Promise((r) => setTimeout(r, 20000))]);
  row.heard = heard || undefined;
  live.ws.close();
  return row;
}

const key = await geminiKey();
const rows: Row[] = [];
for (let run = 0; run < repeat; run++) {
  for (const line of LINES) {
    for (const how of ['text', 'audio', 'audio-vad'] as const) {
      try {
        const r = await turn(key, run, line, how);
        rows.push(r);
        console.log(
          `${how.padEnd(5)} ${line.id.padEnd(13)} open ${f(r.openMs)} setup ${f(r.setupMs)} tool ${f(r.toolCallMs)} first audio ${f(r.firstAudioMs)} [${r.calls.join(',')}] ${JSON.stringify(r.said.slice(0, 120))}${r.heard ? ` heard ${JSON.stringify(r.heard.slice(0, 60))}` : ''}`,
        );
      } catch (err) {
        const msg = scrub(err instanceof Error ? err.message : String(err), key);
        rows.push({
          run,
          line: line.id,
          how,
          openMs: 0,
          setupMs: 0,
          calls: [],
          said: '',
          error: msg,
        });
        console.log(`${how} ${line.id} ERROR ${msg.slice(0, 200)}`);
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

function f(x?: number) {
  return x === undefined ? '  -  ' : `${(x / 1000).toFixed(2)}s`;
}
const ok = rows.filter((r) => !r.error);
const nums = (xs: (number | undefined)[]) => xs.filter((x): x is number => x !== undefined);
for (const how of ['text', 'audio', 'audio-vad'] as const) {
  const rs = ok.filter((r) => r.how === how);
  const fa = nums(rs.map((r) => r.firstAudioMs));
  console.log(
    `${model} ${how}: n=${rs.length} open p50 ${f(pct(nums(rs.map((r) => r.openMs)), 50))} setup p50 ${f(pct(nums(rs.map((r) => r.setupMs)), 50))} first audio p50 ${f(pct(fa, 50))} p95 ${f(pct(fa, 95))} delegated ${rs.filter((r) => r.line.startsWith('deep') && r.calls.includes('delegate')).length}/${rs.filter((r) => r.line.startsWith('deep')).length}`,
  );
}
const dir = resolve(import.meta.dirname, '../../scratch/spikes');
mkdirSync(dir, { recursive: true });
const file = join(dir, `gemini-live-${model}-${Date.now()}.json`);
writeFileSync(file, JSON.stringify(rows, null, 2));
console.log(`raw: ${file}`);
