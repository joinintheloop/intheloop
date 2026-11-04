import type { SDKMessage, SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import type { Config } from '../config.js';
import { DEFAULT_GEMINI_MODEL, HOST_NOTICE_VERSION, hostOrigin, isLocalUrl } from '../hosts.js';
import type { ProjectStore } from '../project/store.js';
import type { RunMeta, RunOutcome } from '../runtime/claude.js';
import type { TraceWriter } from '../trace/writer.js';
import type { HostContext } from './host-tools.js';
import type { InboxItem, InboxReader } from './inbox.js';

/**
 * The host provider seam (ADR-097, design `docs/design/host-and-worker.md` §3). The meeting
 * (session.ts) owns everything a meeting is: the channel, the stage and its one position, the
 * phases, decisions, background jobs, the transcript, what's said and what isn't. A provider only
 * turns the host's inputs into words and tool calls, as `HostEvent`s.
 *
 * - `claude` is the Claude Agent SDK host the app has always had, unchanged; it runs its tools as
 *   an in-process MCP server behind the PreToolUse guard.
 * - `gemini-text` and `openai-compatible` (ADR-101) run on a test loop, or on any loop the person
 *   set them up for in Settings with their own key; `gemini-live` is the bench only. They run the
 *   same tools through `ToolDispatcher`, which calls the same guard and writes the same trace
 *   events.
 *
 * A third-party provider that fails twice in a meeting hands the rest of it to Claude, which picks
 * up the same meeting: the state never left the session, so nothing has to be rebuilt.
 */

export const HOST_PROVIDERS = [
  'claude',
  'gemini-text',
  'gemini-live',
  'openai-compatible',
] as const;
export type HostProviderId = (typeof HOST_PROVIDERS)[number];

/** Gemini's text model for hosting (research 2026-11-02-host-comparison): what its free tier sustains. */
export const DEFAULT_GEMINI_TEXT_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_LIVE_MODEL = 'gemini-3.8-live';

/** How long a host may go with no words and no tool call after an input before it has failed. */
export const NO_OUTPUT_MS = 12_000;
/** Failures in one meeting before Claude takes over. */
export const MAX_FAILURES = 2;

export type HostErrorKind = 'rate' | 'server' | 'timeout' | 'network' | 'malformed' | 'refused';

/** What a provider reports, before the meeting stamps it with its response and generation. */
export type HostEventBody =
  /** Something happened in the session (busy), not part of the host's own reply. */
  | { type: 'activity' }
  /** Part of the host's reply, with no words in it yet. */
  | { type: 'response-activity' }
  | { type: 'block-start'; block: string }
  | { type: 'text-delta'; block: string; text: string }
  /** One finished model message: its text blocks (possibly none, for a message of tool calls). */
  | { type: 'message'; blocks: string[] }
  | { type: 'tool-call'; call: string; name: string; args: unknown }
  | { type: 'tool-result'; call: string; isError: boolean }
  /** A voice model's own audio (Gemini Live): bytes of PCM at `rate`. */
  | { type: 'audio'; bytes: number; rate: number }
  /** Our own end of the person's speech, sent to a voice model (Gemini Live). */
  | { type: 'input-end' }
  | { type: 'response-end'; costUsd?: number }
  | { type: 'error'; kind: HostErrorKind; retryable: boolean; message: string };

export type HostEvent = HostEventBody & {
  /** The response (one input's reply, tool round trips included) this belongs to. */
  response: string;
  /** The interruption generation it was made in; a newer one makes its words stale. */
  gen: number;
  at: number;
};

/**
 * Stamps a provider's events with response ids and interruption generations. The meeting owns
 * it: `interrupt()` starts a new generation, and words from an older one are dropped. A response's
 * end and plain activity are never dropped, so the meeting always knows when the host is done.
 */
export class HostEvents {
  private n = 0;
  private current = 0;
  constructor(private sink: (e: HostEvent) => void) {}
  get gen(): number {
    return this.current;
  }
  interrupt(): number {
    return ++this.current;
  }
  /** A new response, in the current generation. */
  begin(): HostResponse {
    const id = `resp_${++this.n}`;
    const gen = this.current;
    let blocks = 0;
    return {
      id,
      gen,
      block: () => `${id}:b${++blocks}`,
      emit: (body) => {
        const stale = gen !== this.current;
        if (
          stale &&
          (body.type === 'text-delta' ||
            body.type === 'block-start' ||
            body.type === 'message' ||
            body.type === 'audio')
        )
          return;
        this.sink({ ...body, response: id, gen, at: Date.now() });
      },
    };
  }
}

export interface HostResponse {
  id: string;
  gen: number;
  block(): string;
  emit(body: HostEventBody): void;
}

/** A running host session, for the meeting to interrupt (a barge-in, a stall, a fallback). */
export interface HostSessionHandle {
  interrupt(): Promise<void>;
}

/** Everything a provider needs from the meeting. */
export interface HostRunRequest {
  trace: TraceWriter;
  config: Config;
  systemPrompt: string;
  model: string;
  /** The host's tools and their context (host-tools.ts). */
  ctx: HostContext;
  /** The project's canonical root, for the guard. */
  root: string;
  meta: RunMeta;
  inbox: InboxReader;
  events: HostEvents;
  /** The channel speaks: stream words as they're written. */
  streaming: boolean;
  noOutputMs: number;
  ledger: ToolLedger;
  /** This run takes over from another provider mid-meeting (the fallback). */
  takeover?: { from: HostProviderId; inputs: string[] };
  /** The loop is a test loop: synthetic, so a third-party host may see it. */
  testLoop: boolean;
  /**
   * The person set this host up in Settings with their own key and agreed to what leaves the
   * Mac (ADR-101), so it may host a real loop.
   */
  consented?: boolean;
  onHandle?: (h: HostSessionHandle) => void;
  /** The Claude provider only: every raw SDK message (the bench's old hook). */
  onSdkMessage?: (m: SDKMessage) => void;
}

export interface HostRunResult {
  outcome: RunOutcome;
  /** The provider gave up: Claude takes the rest of the meeting. */
  failover?: { reason: string; failures: number; unanswered: InboxItem[] };
}

export interface HostProvider {
  readonly id: HostProviderId;
  readonly model: string;
  /** Not Claude: sees only this loop, and only a test loop or one the person agreed to (ADR-101). */
  readonly thirdParty: boolean;
  run(req: HostRunRequest): Promise<HostRunResult>;
}

/** A provider failure, its message scrubbed of any key. */
export class HostProviderError extends Error {
  constructor(
    readonly kind: HostErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
  get retryable(): boolean {
    return this.kind !== 'refused';
  }
}

// ── tool execution: who runs a call, and never twice ─────────────────────────────────────────

/** One of the host's tools (host-tools.ts), whatever its argument shape. */
// biome-ignore lint/suspicious/noExplicitAny: the tools' shapes differ; each validates its own
export type HostTool = SdkMcpToolDefinition<any>;
type ToolResult = Awaited<ReturnType<HostTool['handler']>>;

export interface ExecutedAction {
  /** The inbox item (input) it was made for. */
  input: string;
  provider: HostProviderId;
  name: string;
  args: unknown;
  key: string;
  isError: boolean;
  text: string;
  at: string;
}

/** Arguments as a stable string, keys sorted, for "the same call". */
export function argsKey(name: string, args: unknown): string {
  const norm = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(norm)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as object)
              .filter((k) => k !== 'reason')
              .sort()
              .map((k) => [k, norm((v as Record<string, unknown>)[k])]),
          )
        : v;
  return `${name}:${JSON.stringify(norm(args ?? {}))}`;
}

/**
 * Every tool call a third-party host executed in this meeting. A call is owned by the provider
 * that made it and runs at most once per input: the same call again for the same input (a retried
 * request, or Claude taking over after a failure) gets the first one's result back instead of
 * capturing the feedback twice. The list also tells Claude, when it takes over, what was done.
 */
export class ToolLedger {
  readonly actions: ExecutedAction[] = [];
  find(input: string, key: string): ExecutedAction | undefined {
    return this.actions.find((a) => a.input === input && a.key === key);
  }
  record(a: Omit<ExecutedAction, 'at'>): ExecutedAction {
    const full = { ...a, at: new Date().toISOString() };
    this.actions.push(full);
    return full;
  }
  /** For Claude taking over: its call repeating one already made for these inputs isn't run. */
  guard(tools: HostTool[], inputs: string[], trace: TraceWriter): HostTool[] {
    const left = this.actions.filter((a) => inputs.includes(a.input));
    return tools.map((t) => ({
      ...t,
      handler: async (args: Record<string, unknown>, extra: unknown): Promise<ToolResult> => {
        const key = argsKey(t.name, args);
        const i = left.findIndex((a) => a.key === key);
        if (i >= 0) {
          const done = left.splice(i, 1)[0]!;
          trace.emit('host.duplicate', { name: t.name, from: done.provider, input: done.input });
          return {
            content: [
              {
                type: 'text',
                text: `Already done before you took over (same call, same input): ${done.text}`,
              },
            ],
            ...(done.isError && { isError: true }),
          };
        }
        return t.handler(args, extra);
      },
    }));
  }
}

// ── which provider hosts this meeting ────────────────────────────────────────────────────────

export interface ProviderChoice {
  id: HostProviderId;
  model?: string;
  /** Asked for a third-party host but not allowed it here: why (it's Claude instead). */
  refused?: string;
  /** An OpenAI-compatible server's base URL. */
  baseUrl?: string;
  /** Where the request came from: `settings` is the person's own choice (ADR-101). */
  from: 'default' | 'env' | 'loop' | 'caller' | 'settings';
  /** Chosen from Settings, with the person's agreement on record. */
  consented?: boolean;
}

/**
 * What the person agreed to, as a string to compare (ADR-101): the notice's version and where
 * the words go. A new server, or a new notice, needs a new agreement; a new model on the same
 * server doesn't.
 */
export function consentKey(kind: 'gemini' | 'openai-compatible', baseUrl?: string): string {
  if (kind === 'gemini') return `v${HOST_NOTICE_VERSION}:gemini`;
  return `v${HOST_NOTICE_VERSION}:openai-compatible:${isLocalUrl(baseUrl) ? 'local:' : ''}${hostOrigin(baseUrl) ?? ''}`;
}

/**
 * The host the person turned on in Settings, if it's usable: their agreement is on record for
 * these settings. Undefined means Claude. Why not, when it's turned on but can't be used.
 */
export function settingsHost(
  config: Pick<Config, 'hosts'>,
):
  | { id: 'gemini-text' | 'openai-compatible'; model: string; baseUrl?: string }
  | { problem: string }
  | undefined {
  const h = config.hosts;
  if (!h || h.use === 'claude') return undefined;
  if (h.use === 'gemini') {
    if (h.gemini.consentFor !== consentKey('gemini'))
      return { problem: 'Gemini is turned on, but what leaves the Mac needs agreeing to again' };
    return { id: 'gemini-text', model: h.gemini.model || DEFAULT_GEMINI_MODEL };
  }
  const baseUrl = h.openai.baseUrl;
  if (!baseUrl || !h.openai.model)
    return { problem: 'the OpenAI-compatible host has no address or model' };
  if (h.openai.consentFor !== consentKey('openai-compatible', baseUrl))
    return {
      problem: 'the OpenAI-compatible host changed: what leaves the Mac needs agreeing to again',
    };
  return { id: 'openai-compatible', model: h.openai.model, baseUrl };
}

/**
 * Which host a meeting gets. Claude unless another host is asked for:
 * - by the loop's developer setting (`project.json` `dev.hostProvider`) or `INLOOP_HOST_PROVIDER`
 *   for bench and smoke runs, AND the loop is marked a test loop (`dev.testLoop`): the bench's
 *   Gemini key is on the free tier, where Google may use what it's sent, so it only ever sees
 *   synthetic meetings (ADR-097);
 * - or by the person in Settings › Who hosts › More hosts, on their own key, with their agreement
 *   to what leaves the Mac on record (ADR-101). That host may see any loop of theirs that isn't
 *   shared, and still only that loop's files.
 * Gemini Live is never chosen here: it's a bench experiment until its numbers earn a place.
 */
export function chooseHostProvider(
  store: Pick<ProjectStore, 'dev'>,
  env: NodeJS.ProcessEnv = process.env,
  opts: { shared?: boolean; requested?: HostProviderId; config?: Pick<Config, 'hosts'> } = {},
): ProviderChoice {
  const dev = store.dev();
  // The person's own choice, when nothing for the bench asks for another.
  if (!opts.requested && !env.INLOOP_HOST_PROVIDER?.trim() && !dev.hostProvider && opts.config) {
    const s = settingsHost(opts.config);
    if (s && 'problem' in s) return { id: 'claude', refused: s.problem, from: 'settings' };
    if (s) {
      if (opts.shared)
        return { id: 'claude', refused: 'a shared loop has other people in it', from: 'settings' };
      return { ...s, from: 'settings', consented: true };
    }
  }
  const raw = opts.requested ?? env.INLOOP_HOST_PROVIDER?.trim() ?? dev.hostProvider;
  const from: ProviderChoice['from'] = opts.requested
    ? 'caller'
    : env.INLOOP_HOST_PROVIDER?.trim()
      ? 'env'
      : dev.hostProvider
        ? 'loop'
        : 'default';
  const id: HostProviderId | undefined =
    !raw || raw === 'claude'
      ? 'claude'
      : raw === 'gemini' || raw === 'gemini-text'
        ? 'gemini-text'
        : raw === 'gemini-live'
          ? 'gemini-live'
          : raw === 'openai' || raw === 'openai-compatible'
            ? 'openai-compatible'
            : undefined;
  if (!id) return { id: 'claude', refused: `no host provider "${raw}"`, from };
  if (id === 'claude') return { id, from };
  if (id === 'gemini-live' && from !== 'caller')
    return { id: 'claude', refused: 'Gemini Live is a bench experiment, not in the app', from };
  if (!dev.testLoop)
    return {
      id: 'claude',
      refused: 'not a test loop: a third-party host only sees test loops',
      from,
    };
  if (opts.shared) return { id: 'claude', refused: 'a shared loop has other people in it', from };
  const model =
    env.INLOOP_HOST_MODEL?.trim() ||
    dev.hostModel ||
    (id === 'gemini-live'
      ? DEFAULT_GEMINI_LIVE_MODEL
      : id === 'openai-compatible'
        ? (opts.config?.hosts?.openai.model ?? '')
        : DEFAULT_GEMINI_TEXT_MODEL);
  const baseUrl =
    id === 'openai-compatible'
      ? env.INLOOP_OPENAI_BASE_URL?.trim() || opts.config?.hosts?.openai.baseUrl
      : undefined;
  // A provider the caller made has its own; one made here needs both.
  if (id === 'openai-compatible' && from !== 'caller' && (!model || !baseUrl))
    return {
      id: 'claude',
      refused: 'an OpenAI-compatible host needs a base URL and a model',
      from,
    };
  return { id, model, ...(baseUrl && { baseUrl }), from };
}

// ── the slimmed tools a third-party host gets ────────────────────────────────────────────────

const ALWAYS = [
  'show_segment',
  'show_on_stage',
  'advance_phase',
  'save_note',
  'remember',
  'forget',
  'look_into',
  'check_pending',
  'share_result',
  'cancel_job',
];
const REVIEW = [
  'capture_feedback',
  'update_plan',
  'ask_decision',
  'answer_question',
  'queue_question',
  'put_back',
  'request_live_edit',
];
const KICKOFF = ['save_charter', 'set_role', 'set_mode', 'save_standard', 'save_loop'];
const CLOSE = ['request_confirmation', 'schedule_meeting', 'update_plan', 'ask_decision'];

/**
 * The host's tools by phase and kind of meeting (design §3, "The host's tools, slimmed"): fewer
 * schemas per request, and fewer wrong tool-first turns. A third-party host never gets
 * `look_at_screen` (no screenshots leave the Mac for it) or the loop picture.
 */
export function slimToolNames(phase: string, kind: string | undefined): Set<string> {
  const names = new Set(ALWAYS);
  if (['opening', 'review', 'feedback'].includes(phase)) for (const n of REVIEW) names.add(n);
  if (['close', 'schedule', 'ended'].includes(phase)) for (const n of CLOSE) names.add(n);
  if (phase === 'opening' || phase === 'review') names.add('request_confirmation');
  if (kind === 'onboarding') for (const n of KICKOFF) names.add(n);
  return names;
}

// ── the hand-over to Claude ──────────────────────────────────────────────────────────────────

export interface HandoverInput {
  from: HostProviderId;
  reason: string;
  /** The meeting so far, as the transcript has it. */
  transcript: string[];
  actions: ExecutedAction[];
  /** Inputs the failed host read and never finished answering. */
  unanswered: InboxItem[];
  /** Words it already said in reply to them. */
  alreadySaid?: string;
}

/**
 * What Claude is told when it takes over a meeting, after the meeting state and context (sent as
 * its prefix): everything it needs to carry on as if it had hosted from the start. The pending
 * decisions, background jobs and the stage are in the state block (the session never lost them);
 * the transcript, what the other host already did, and the line still waiting for an answer are
 * here.
 */
export function handoverBrief(h: HandoverInput): string {
  const actions = h.actions.slice(-30).map((a) => {
    const args = JSON.stringify(a.args ?? {}).slice(0, 200);
    return `- ${a.name} ${args} → ${a.isError ? 'refused: ' : ''}${a.text.replace(/\s+/g, ' ').slice(0, 160)}`;
  });
  const waiting = h.unanswered.map((u) => `- ${u.source}: ${u.body}`);
  return [
    `You are taking over hosting this meeting, now, from another host (${h.from}) that stopped working (${h.reason}). The person stays in the same meeting: don't greet them again, don't restart it, and don't mention the switch unless they ask (the app has told them in the chat). Everything above is current: the stage, what was shown, decisions asked and decided, and what's with Claude in the background.`,
    '',
    '## The meeting so far (transcript)',
    h.transcript.slice(-40).join('\n') || '(nothing yet)',
    '',
    '## Already done in this meeting by the other host (done; never do these again)',
    actions.join('\n') || '(nothing)',
    '',
    ...(waiting.length
      ? [
          '## Waiting for your answer (the other host never finished replying)',
          ...waiting,
          ...(h.alreadySaid
            ? [`It had already said, out loud: "${h.alreadySaid}". Don't say that again.`]
            : []),
          '',
          'Reply to that now, as the host, in one or two short spoken sentences.',
        ]
      : ['Nothing is waiting for an answer: say nothing until the person speaks.']),
  ].join('\n');
}
