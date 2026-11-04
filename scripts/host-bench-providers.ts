/**
 * The host providers on the labelled bench (ADR-097, design §5): which host runs each meeting of
 * `host-bench.ts set --provider claude-haiku|claude-sonnet|gemini-text[:<model>]|gemini-live|
 * openai:<model>`, what's measured beyond the set's own numbers, and the one comparison table
 * (`host-bench.ts compare-providers a.json b.json …`).
 *
 * Gemini, and any OpenAI-compatible server (`openai:<model>`, ADR-101; its address in
 * `INLOOP_OPENAI_BASE_URL`, default Gemini's own OpenAI endpoint on the same free key), only ever
 * run the committed synthetic set (evals/host-bench/set over evals/cases): a run against any
 * other folder refuses to start.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { hostKey } from '../src/core/host-keys.js';
import type { HostProvider } from '../src/core/meeting/host-provider.js';
import { geminiKey } from '../src/core/meeting/providers/gemini.js';
import { GeminiLiveProvider } from '../src/core/meeting/providers/gemini-live.js';
import { GeminiTextProvider } from '../src/core/meeting/providers/gemini-text.js';
import { OpenAICompatProvider } from '../src/core/meeting/providers/openai-compat.js';
import type { TraceEvent } from '../src/core/trace/events.js';

export const PROVIDER_NAMES = [
  'claude-haiku',
  'claude-sonnet',
  'gemini-text',
  'gemini-live',
] as const;
export type BenchProvider = (typeof PROVIDER_NAMES)[number] | 'claude';

/** Measured in the app (research 2026-11-01-fast-meeting-host): end of speech → words handed to the host, and the voice's first sound for a sentence. */
export const RECOGNITION_MS = 1300;
export const VOICE_START_MS = 1600;

/**
 * Free-tier limits for this key, as measured (research 2026-11-02-host-comparison) or as the 429
 * named them. Per minute is what the bench paces to; per day is what a run spends against.
 */
export const FREE_TIER: Record<string, { rpm?: number; rpd?: number; note: string }> = {
  // The 429 names it: GenerateRequestsPerMinutePerProjectPerModel-FreeTier=15. One under, since
  // the API's minute and ours don't line up exactly.
  'gemini-3.5-flash-lite': { rpm: 14, note: '15 a minute (the 429 says so); no daily limit hit' },
  // The 429 on 2026-11-03: GenerateRequestsPerDayPerProjectPerModel-FreeTier=20. A meeting is
  // 15 to 40 requests, so a bench or lab meeting on this model needs a paid key or flash-lite.
  'gemini-3.5-flash': { rpm: 10, rpd: 20, note: '20 a day on the free tier (the 429 says so)' },
  'gemini-3.8-live': { note: 'sessions; no limit reached' },
};

export interface ProviderSetup {
  label: string;
  /** The Claude host model, for a Claude row. */
  hostModel?: string;
  thirdParty: boolean;
  make?: () => HostProvider;
}

/**
 * Gemini's own OpenAI-compatible endpoint (ADR-101): the free way to run the `openai-compatible`
 * host, on the bench's free-tier key.
 */
export const GEMINI_OPENAI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';

export function providerSetup(
  name: string | undefined,
  o: {
    geminiModel?: string;
    liveModel?: string;
    liveInput?: 'audio' | 'text';
    rpm?: number;
    /** `openai:<model>`'s server; default `INLOOP_OPENAI_BASE_URL`, then Gemini's endpoint. */
    baseUrl?: string;
  },
): ProviderSetup {
  // `gemini-text:<model>` and `openai:<model>` name the model in the provider (ADR-101).
  const [base, ...rest] = (name ?? 'claude').split(':');
  const model = rest.join(':') || undefined;
  if (base === 'gemini-text' && model)
    return providerSetup('gemini-text', { ...o, geminiModel: model });
  if (base === 'openai') {
    if (!model) throw new Error('--provider openai:<model>, e.g. openai:gemini-3.5-flash');
    const baseUrl = o.baseUrl ?? process.env.INLOOP_OPENAI_BASE_URL?.trim() ?? GEMINI_OPENAI_URL;
    const google = new URL(baseUrl).hostname === 'generativelanguage.googleapis.com';
    // Paced to the free tier's minute on Google's endpoint, as gemini-text is.
    const rpm = o.rpm ?? (google ? (FREE_TIER[model]?.rpm ?? 10) : undefined);
    return {
      label: `openai-compatible (${model} @ ${new URL(baseUrl).hostname})`,
      thirdParty: true,
      make: () =>
        new OpenAICompatProvider({
          baseUrl,
          model,
          // Google's endpoint takes the Gemini key; any other server its own.
          key: async () =>
            google && !process.env.INLOOP_OPENAI_API_KEY
              ? geminiKey()
              : hostKey('openai-compatible', baseUrl),
          ...(rpm && { rpm }),
        }),
    };
  }
  switch (name ?? 'claude') {
    case 'claude':
      return { label: 'claude', thirdParty: false };
    case 'claude-haiku':
      return { label: 'claude-haiku', hostModel: 'claude-haiku-5-5', thirdParty: false };
    case 'claude-sonnet':
      return { label: 'claude-sonnet', hostModel: 'claude-sonnet-5-5', thirdParty: false };
    case 'gemini-text':
      return {
        label: `gemini-text (${o.geminiModel ?? 'gemini-3.5-flash-lite'})`,
        thirdParty: true,
        make: () =>
          new GeminiTextProvider({
            ...(o.geminiModel && { model: o.geminiModel }),
            rpm: o.rpm ?? FREE_TIER[o.geminiModel ?? 'gemini-3.5-flash-lite']?.rpm ?? 10,
          }),
      };
    case 'gemini-live':
      return {
        label: `gemini-live (${o.liveModel ?? 'gemini-3.8-live'}, ${o.liveInput ?? 'audio'} in)`,
        thirdParty: true,
        make: () =>
          new GeminiLiveProvider({
            ...(o.liveModel && { model: o.liveModel }),
            input: o.liveInput ?? 'audio',
            speech: async (text) => speech(text),
          }),
      };
    default:
      throw new Error(`--provider ${name}: one of ${PROVIDER_NAMES.join(', ')}`);
  }
}

/** Gemini sees only the committed synthetic set: the set folder and every case it names. */
export function assertSynthetic(repoRoot: string, setDir: string, cases: string[]): void {
  const set = relative(join(repoRoot, 'evals', 'host-bench', 'set'), resolve(setDir));
  if (set.startsWith('..') || resolve(setDir) !== join(repoRoot, 'evals', 'host-bench', 'set', set))
    throw new Error(
      `a third-party host only runs the committed synthetic set (evals/host-bench/set), not ${setDir}`,
    );
  for (const c of cases)
    if (!/^[a-z0-9-]+$/.test(c))
      throw new Error(`case "${c}" isn't one of evals/cases: a third-party host only runs those`);
}

/** 16 kHz mono 16-bit PCM of a line from the Mac's `say`: the person, for Gemini Live. */
export function speech(text: string): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'inloop-live-say-'));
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

export interface MeetingProviderMetrics {
  meeting: string;
  run: number;
  provider: string;
  /** The person's scripted lines, and how many the host heard before the meeting ended. */
  scripted: number;
  heard: number;
  /** Per turn, from `turn.timing`: who answered, and their first words. */
  turns: { provider: string; firstWordsMs?: number; toolFirst: boolean; delegated: boolean }[];
  decisionsPlanned: number;
  decisionsAsked: number;
  decisionsParked: number;
  segmentsPlanned: number;
  segmentsShown: number;
  reachedClose: boolean;
  errors: number;
  fallbacks: number;
  stalls: number;
  requests: number;
  rateLimited: number;
  /** Requests that waited for our own pacing to the free tier's per-minute limit, and how long. */
  paced: number;
  pacedMs: number;
  unavailable: number;
  quota?: string;
  tokens: { input: number; output: number };
  /** Gemini Live: our end of speech → its first audio, and audio before our end of speech. */
  live?: { firstAudioMs: number[]; early: number; turns: number; speech: boolean };
}

/** What the set's rows don't have: decisions, the agenda, errors, requests, and who answered. */
export function providerMetrics(
  meeting: string,
  run: number,
  provider: string,
  events: TraceEvent[],
  script: { segments: { id: string; stage: { kind: string } }[] } | undefined,
  host?: HostProvider,
  scripted?: number,
): MeetingProviderMetrics {
  const d = (e: TraceEvent) => e.data as Record<string, unknown>;
  const planned = (script?.segments ?? [])
    .filter((s) => s.stage.kind === 'decision')
    .map((s) => s.id);
  const segs = (script?.segments ?? []).map((s) => s.id);
  const asked = new Set<string>();
  const parked = new Set<string>();
  const shown = new Set<string>();
  for (const e of events) {
    if (e.type === 'tool.call') {
      const name = String(d(e).name);
      const input = (d(e).input ?? {}) as Record<string, unknown>;
      if (name.endsWith('ask_decision') && typeof input.segment_id === 'string')
        asked.add(input.segment_id);
      if (name.endsWith('look_into') && input.need === 'decision')
        parked.add(String(input.decision_id ?? ''));
    }
    if (e.type === 'stage.show' && typeof d(e).segment === 'string')
      shown.add(String(d(e).segment));
  }
  const reqs = events.filter((e) => e.type === 'host.request');
  const quoted = reqs.find((e) => d(e).quota);
  const live =
    host instanceof GeminiLiveProvider
      ? {
          firstAudioMs: host.turns
            .filter((t) => t.firstAudioAt !== undefined && Number.isFinite(t.endAt))
            .map((t) => t.firstAudioAt! - t.endAt),
          early: host.turns.filter((t) => t.early).length,
          turns: host.turns.length,
          speech: host.turns.some((t) => t.speechMs !== undefined),
        }
      : undefined;
  const runEnds = events.filter((e) => e.type === 'run.end');
  const tokens = { input: 0, output: 0 };
  for (const e of runEnds)
    for (const u of Object.values(
      (d(e).model_usage ?? {}) as Record<string, Record<string, number>>,
    )) {
      tokens.input += (u.inputTokens ?? 0) + (u.cacheReadInputTokens ?? 0);
      tokens.output += u.outputTokens ?? 0;
    }
  return {
    meeting,
    run,
    provider,
    scripted: scripted ?? 0,
    heard: events.filter(
      (e) =>
        e.type === 'transcript.line' &&
        d(e).speaker === 'person' &&
        !String(d(e).line_id).startsWith('answer-'),
    ).length,
    turns: events
      .filter((e) => e.type === 'turn.timing')
      .map((e) => ({
        provider: String(d(e).provider),
        ...(typeof d(e).first_words_ms === 'number' && {
          firstWordsMs: d(e).first_words_ms as number,
        }),
        toolFirst: Boolean(d(e).tool_first),
        delegated: Boolean(d(e).delegated),
      })),
    decisionsPlanned: planned.length,
    decisionsAsked: planned.filter((p) => asked.has(p)).length,
    decisionsParked: parked.size,
    segmentsPlanned: segs.length,
    segmentsShown: segs.filter((s) => shown.has(s)).length,
    reachedClose: events.some(
      (e) =>
        e.type === 'phase.transition' &&
        d(e).accepted === true &&
        ['close', 'schedule', 'ended'].includes(String(d(e).to)),
    ),
    errors: events.filter((e) => e.type === 'error' && d(e).where === 'host provider').length,
    fallbacks: events.filter((e) => e.type === 'host.fallback').length,
    stalls: events.filter((e) => e.type === 'host.stall').length,
    requests: reqs.length + (live ? live.turns : 0),
    rateLimited: reqs.filter((e) => d(e).status === 429).length,
    paced: reqs.filter((e) => Number(d(e).queued_ms ?? 0) > 0).length,
    pacedMs: reqs.reduce((a, e) => a + Number(d(e).queued_ms ?? 0), 0),
    unavailable: reqs.filter((e) => Number(d(e).status) >= 500).length,
    ...(quoted && { quota: String(d(quoted).quota) }),
    tokens,
    ...(live && { live }),
  };
}

function pct(xs: number[], p: number) {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
const sec = (ms?: number) => (ms === undefined ? 'n/a' : `${(ms / 1000).toFixed(1)} s`);
const pc = (x: number | null | undefined) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);

/** The comparison row for one bench result (`set` with `--provider`). */
export function providerRow(r: {
  name: string;
  provider?: string;
  summary: Record<string, number | null | undefined>;
  providers?: MeetingProviderMetrics[];
}) {
  const m = r.providers ?? [];
  const main = r.provider ?? 'claude';
  const id = main.split(' ')[0]!;
  const mainId = id.startsWith('claude') ? 'claude' : id;
  const turns = m.flatMap((x) => x.turns);
  const own = turns.filter((t) => t.provider === mainId);
  const fw = own.map((t) => t.firstWordsMs).filter((x): x is number => x !== undefined);
  const live = m.flatMap((x) => x.live?.firstAudioMs ?? []);
  const isLive = m.some((x) => x.live?.speech);
  // End of speech → first sound: measured for Live with our own end of speech; otherwise the
  // headless first words plus recognition and the voice's start as measured in the app.
  const sound = isLive ? live : fw.map((x) => x + RECOGNITION_MS + VOICE_START_MS);
  const sum = (f: (x: MeetingProviderMetrics) => number) => m.reduce((a, x) => a + f(x), 0);
  const planned = sum((x) => x.decisionsPlanned);
  const segs = sum((x) => x.segmentsPlanned);
  return {
    name: r.name,
    provider: main,
    meetings: m.length,
    turns: turns.length,
    answeredByOther: turns.length - own.length,
    firstWordsP50: pct(fw, 50),
    firstWordsP95: pct(fw, 95),
    soundP50: pct(sound, 50),
    soundP95: pct(sound, 95),
    soundMeasured: isLive,
    toolFirst: own.length ? own.filter((t) => t.toolFirst).length / own.length : null,
    recall: r.summary.recall ?? null,
    precision: r.summary.precision ?? null,
    neverInvents: r.summary.neverInvents ?? null,
    decisionsAsked: planned ? sum((x) => x.decisionsAsked) / planned : null,
    parked: r.summary.parked ?? null,
    adherence: segs ? sum((x) => x.segmentsShown) / segs : null,
    reachedClose: m.length ? m.filter((x) => x.reachedClose).length / m.length : null,
    endedEarly: m.filter((x) => x.scripted && x.heard < x.scripted).length,
    heard: sum((x) => x.heard),
    scripted: sum((x) => x.scripted),
    talkOver: isLive ? sum((x) => x.live?.early ?? 0) : null,
    errors: sum((x) => x.errors),
    fallbacks: sum((x) => x.fallbacks),
    stalls: sum((x) => x.stalls),
    requests: sum((x) => x.requests),
    rateLimited: sum((x) => x.rateLimited),
    paced: sum((x) => x.paced),
    pacedMs: sum((x) => x.pacedMs),
    unavailable: sum((x) => x.unavailable),
    quota: m.find((x) => x.quota)?.quota,
    tokensPerMeeting: m.length
      ? Math.round(sum((x) => x.tokens.input + x.tokens.output) / m.length)
      : 0,
  };
}

export function printProviderTable(
  results: Parameters<typeof providerRow>[0][],
): ReturnType<typeof providerRow>[] {
  const rows = results.map(providerRow);
  console.log(
    '\n| host | meetings / turns | end of speech → first sound p50 / p95 | first words (headless) p50 / p95 | tool first | hand-off recall / precision | never invents | planned decisions asked | decision parked | agenda shown | reached close | lines heard (ended early) | talked over | errors / fallbacks / stalls | requests (429 / 5xx; paced) | tokens / meeting |',
  );
  console.log(`|${' --- |'.repeat(16)}`);
  for (const x of rows)
    console.log(
      `| ${x.provider} | ${x.meetings} / ${x.turns}${x.answeredByOther ? ` (${x.answeredByOther} by Claude after a fallback)` : ''} | ${sec(x.soundP50)} / ${sec(x.soundP95)}${x.soundMeasured ? ' (measured)' : ' (est.)'} | ${sec(x.firstWordsP50)} / ${sec(x.firstWordsP95)} | ${pc(x.toolFirst)} | ${pc(x.recall)} / ${pc(x.precision)} | ${pc(x.neverInvents)} | ${pc(x.decisionsAsked)} | ${pc(x.parked)} | ${pc(x.adherence)} | ${pc(x.reachedClose)} | ${x.heard} / ${x.scripted}${x.endedEarly ? ` (${x.endedEarly})` : ''} | ${x.talkOver ?? 'n/a'} | ${x.errors} / ${x.fallbacks} / ${x.stalls} | ${x.requests} (${x.rateLimited} / ${x.unavailable}${x.paced ? `; ${x.paced} waited ${sec(x.pacedMs)}` : ''})${x.quota ? ` ${x.quota}` : ''} | ${x.tokensPerMeeting} |`,
    );
  console.log(
    `\nEnd of speech → first sound: Gemini Live is measured (our end of speech → its first audio). The text hosts are estimated: headless first words + ${RECOGNITION_MS / 1000} s recognition + ${VOICE_START_MS / 1000} s for the voice's first sound, as measured in the app (research 2026-11-01-fast-meeting-host).`,
  );
  return rows;
}
