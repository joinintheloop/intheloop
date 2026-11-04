import { hostName, isLocalUrl } from '../../hosts.js';
import { promptManifest } from '../../trace/prompt-version.js';
import { APP_VERSION } from '../../version.js';
import {
  type HostProvider,
  HostProviderError,
  type HostResponse,
  type HostRunRequest,
  type HostRunResult,
  type HostTool,
  MAX_FAILURES,
  slimToolNames,
} from '../host-provider.js';
import { hostTools } from '../host-tools.js';
import type { InboxItem } from '../inbox.js';
import {
  limiterFor,
  RateLimiter,
  scrub,
  THIRD_PARTY_HOST_NOTE,
  THIRD_PARTY_NOTE_HASH,
  thirdPartyText,
} from './gemini.js';
import { ToolDispatcher } from './tool-dispatch.js';

/**
 * Any OpenAI-compatible server as a text host (ADR-101): streaming Chat Completions with function
 * calling, mapped to `HostEvent`s exactly as `gemini-text` does. One provider covers OpenAI,
 * OpenRouter, Groq, Mistral, a local Ollama or LM Studio, and Gemini's own OpenAI endpoint (which
 * is how it's tested here, for free). Plain fetch and server-sent events: no SDK, so nothing
 * between the guard and the server.
 *
 * It runs on a test loop, or on any loop once the person set it up in Settings and agreed to
 * what leaves the Mac (`req.consented`). Fewer tools (by phase), no pictures, and only this
 * loop's files, as for every third-party host (ADR-097). A request with no words and no tool
 * call within `noOutputMs`, an HTTP error or a broken turn is a failure; the second in a meeting
 * hands it to Claude.
 */

export interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  /** Anything else the server put on the call (Gemini's thought signature), sent back as is. */
  [extra: string]: unknown;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: OpenAIToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface OpenAICompatOptions {
  baseUrl: string;
  model: string;
  /** The key; '' or undefined for a server that takes none (a local one). */
  key?: () => Promise<string | undefined>;
  /** For tests: the network. */
  fetch?: typeof fetch;
  /** Requests per minute to pace to (a free tier's); unset, no pacing. */
  rpm?: number;
  maxSteps?: number;
  maxOutputTokens?: number;
  /** `reasoning_effort`, for servers and models that take it. Unset: the server's default. */
  reasoningEffort?: string;
  /** History kept, in characters, after the first message (which carries the context). */
  historyChars?: number;
  requestMs?: number;
  retryDelayMs?: number;
}

interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

/** Finish reasons that mean the turn went wrong, when it left no words and no call. */
const BAD_FINISH = new Set(['content_filter', 'error']);

export class OpenAICompatProvider implements HostProvider {
  readonly id = 'openai-compatible' as const;
  readonly thirdParty = true;
  readonly model: string;
  readonly baseUrl: string;
  readonly limiter?: RateLimiter;
  failures = 0;
  requests = 0;
  private fetchImpl: typeof fetch;
  /** The server refused `stream_options` once: don't send it again. */
  noUsageOption = false;

  constructor(private o: OpenAICompatOptions) {
    this.model = o.model;
    this.baseUrl = o.baseUrl.trim().replace(/\/+$/, '');
    if (o.rpm) this.limiter = o.fetch ? new RateLimiter(o.rpm) : limiterFor(this.model, o.rpm);
    this.fetchImpl = o.fetch ?? fetch;
  }

  async run(req: HostRunRequest): Promise<HostRunResult> {
    const { trace } = req;
    const started = Date.now();
    trace.emit('run.start', {
      model: this.model,
      provider: this.id,
      auth_mode: 'own-api-key',
      sdk_version: 'openai-chat-completions',
      app_version: APP_VERSION,
      prompts: promptManifest(),
      options: {
        provider: this.id,
        model: this.model,
        // The server, never its key.
        server: hostName('openai-compatible', this.baseUrl),
        noOutputMs: req.noOutputMs,
        ...(this.limiter && { rpm: this.limiter.rpm }),
        ...(this.o.reasoningEffort && { reasoningEffort: this.o.reasoningEffort }),
        note: THIRD_PARTY_NOTE_HASH,
        systemPrompt: { type: 'custom', chars: req.systemPrompt.length },
      },
      ...(req.meta.inputs && { inputs: req.meta.inputs }),
      pid: process.pid,
    });
    const totals = { input: 0, output: 0, cached: 0, turns: 0 };
    const end = (subtype: string, errors: string[] = []) => {
      const outcome = {
        subtype,
        isError: subtype !== 'success',
        totalCostUsd: 0,
        numTurns: totals.turns,
        durationMs: Date.now() - started,
        deniedToolUseIds: [],
        errors,
      };
      trace.emit('run.end', {
        subtype,
        is_error: outcome.isError,
        num_turns: totals.turns,
        total_cost_usd: 0,
        duration_ms: outcome.durationMs,
        model_usage: {
          [this.model]: {
            inputTokens: totals.input,
            outputTokens: totals.output,
            cacheReadInputTokens: totals.cached,
          },
        },
        permission_denials: 0,
        ...(errors.length && { errors }),
      });
      return outcome;
    };
    const failover = (reason: string, unanswered: InboxItem[]): HostRunResult => ({
      outcome: end('error_fallback', [reason]),
      failover: { reason, failures: this.failures, unanswered },
    });

    // The session already checks; this can't be skipped.
    if (!req.testLoop && !req.consented) {
      this.failures = MAX_FAILURES;
      return failover('not a test loop, and not set up in Settings', []);
    }
    let key = '';
    try {
      key = (await this.o.key?.())?.trim() ?? '';
    } catch (err) {
      this.failures = MAX_FAILURES;
      return failover(scrub((err as Error).message, ''), []);
    }
    if (!key && !isLocalUrl(this.baseUrl)) {
      this.failures = MAX_FAILURES;
      return failover(`no key saved for ${hostName(this.id, this.baseUrl)}`, []);
    }

    const dispatcher = new ToolDispatcher({
      tools: hostTools(req.ctx) as HostTool[],
      root: req.root,
      trace,
      ledger: req.ledger,
      provider: this.id,
    });
    const messages: ChatMessage[] = [
      { role: 'system', content: `${req.systemPrompt}${THIRD_PARTY_HOST_NOTE}` },
    ];
    let aborter: AbortController | undefined;
    let interrupted = false;
    req.onHandle?.({
      interrupt: async () => {
        interrupted = true;
        req.events.interrupt();
        aborter?.abort(new HostProviderError('refused', 'interrupted'));
      },
    });

    for await (const item of req.inbox) {
      interrupted = false;
      const r = req.events.begin();
      addUser(messages, thirdPartyText(item));
      const usage = { input: 0, output: 0, cached: 0 };
      let steps = 0;
      const maxSteps = this.o.maxSteps ?? 6;
      while (steps < maxSteps) {
        const offered = slimToolNames(req.ctx.state.phase, req.ctx.script?.kind);
        let step: StepResult;
        try {
          step = await this.step(req, r, key, messages, dispatcher, offered, (c) => {
            aborter = c;
          });
        } catch (err) {
          if (interrupted) break;
          const e =
            err instanceof HostProviderError
              ? err
              : new HostProviderError('network', scrub(String((err as Error)?.message), key));
          this.failures++;
          r.emit({ type: 'error', kind: e.kind, retryable: e.retryable, message: e.message });
          trace.emit('error', {
            message: `${this.id} ${this.model}: ${scrub(e.message, key)}`,
            where: 'host provider',
          });
          if (this.failures >= MAX_FAILURES || !e.retryable)
            return failover(`${e.kind}: ${scrub(e.message, key)}`, [item]);
          await new Promise((res) => setTimeout(res, this.o.retryDelayMs ?? 1000));
          continue;
        }
        steps++;
        const cached = step.usage.prompt_tokens_details?.cached_tokens ?? 0;
        usage.input += (step.usage.prompt_tokens ?? 0) - cached;
        usage.cached += cached;
        usage.output += step.usage.completion_tokens ?? 0;
        if (step.text || step.calls.length)
          messages.push({
            role: 'assistant',
            content: step.text || null,
            ...(step.calls.length && { tool_calls: step.calls }),
          });
        r.emit({ type: 'message', blocks: step.text.trim() ? [step.text] : [] });
        if (step.text.trim()) trace.emit('assistant.text', { text: step.text });
        if (!step.calls.length) break;
        for (const call of step.calls) {
          let args: unknown = {};
          let bad: string | undefined;
          try {
            args = call.function.arguments.trim() ? JSON.parse(call.function.arguments) : {};
          } catch {
            bad = `The arguments for ${call.function.name} weren't valid JSON. Try the call again.`;
          }
          r.emit({ type: 'tool-call', call: call.id, name: call.function.name, args });
          const out = bad
            ? { id: call.id, text: bad, isError: true }
            : await dispatcher.run(
                { name: call.function.name, args, id: call.id },
                item.id,
                offered,
              );
          r.emit({ type: 'tool-result', call: out.id, isError: out.isError });
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: out.isError ? `Error: ${out.text}` : out.text,
          });
        }
      }
      totals.turns += steps;
      totals.input += usage.input;
      totals.output += usage.output;
      totals.cached += usage.cached;
      trace.emit('turn.end', {
        num_turns: steps,
        total_cost_usd: 0,
        usage: {
          input_tokens: usage.input,
          output_tokens: usage.output,
          cache_read_input_tokens: usage.cached,
        },
      });
      r.emit({ type: 'response-end', costUsd: 0 });
    }
    return { outcome: end('success') };
  }

  /** The request body for this server (a few servers want their own names for things). */
  body(messages: ChatMessage[], tools: unknown[] | undefined, maxTokens: number) {
    const openai = /(^|\.)openai\.com$/.test(safeHost(this.baseUrl));
    return {
      model: this.model,
      messages,
      stream: true,
      ...(!this.noUsageOption && { stream_options: { include_usage: true } }),
      ...(tools?.length && { tools }),
      // OpenAI's newer models take only max_completion_tokens; everyone else knows max_tokens.
      ...(openai ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
      ...(this.o.reasoningEffort && { reasoning_effort: this.o.reasoningEffort }),
    };
  }

  /** One request: streams its words to the meeting, returns its text and calls. */
  private async step(
    req: HostRunRequest,
    r: HostResponse,
    key: string,
    messages: ChatMessage[],
    dispatcher: ToolDispatcher,
    offered: Set<string>,
    setAborter: (c: AbortController) => void,
  ): Promise<StepResult> {
    const tools = dispatcher.declarations(offered).map((d) => ({
      type: 'function',
      function: { name: d.name, description: d.description, parameters: d.parametersJsonSchema },
    }));
    // OpenAI counts reasoning in the limit, so its models get more room.
    const maxTokens =
      this.o.maxOutputTokens ?? (/openai\.com$/.test(safeHost(this.baseUrl)) ? 4000 : 2048);
    const sendOnce = async () => {
      const body = this.body(
        trimMessages(messages, this.o.historyChars ?? 60_000),
        tools,
        maxTokens,
      );
      return this.stream(req, r, key, body, setAborter, true);
    };
    try {
      return await sendOnce();
    } catch (err) {
      // A server that doesn't know `stream_options` says so once; ask again without it.
      if (
        err instanceof HostProviderError &&
        err.kind === 'malformed' &&
        !this.noUsageOption &&
        /stream_options/i.test(err.message)
      ) {
        this.noUsageOption = true;
        return sendOnce();
      }
      throw err;
    }
  }

  private async stream(
    req: HostRunRequest,
    r: HostResponse,
    key: string,
    body: unknown,
    setAborter: (c: AbortController) => void,
    speak: boolean,
  ): Promise<StepResult> {
    const queued = (await this.limiter?.take()) ?? 0;
    const ctrl = new AbortController();
    setAborter(ctrl);
    const noOutput = setTimeout(
      () =>
        ctrl.abort(
          new HostProviderError('timeout', `no words or tool call in ${req.noOutputMs} ms`),
        ),
      req.noOutputMs,
    );
    const whole = setTimeout(
      () => ctrl.abort(new HostProviderError('timeout', 'the request took too long')),
      this.o.requestMs ?? 45_000,
    );
    const sent = Date.now();
    const reason = () =>
      ctrl.signal.reason instanceof HostProviderError ? ctrl.signal.reason : undefined;
    const traceRequest = (status: number, extra: Record<string, unknown> = {}) =>
      req.trace.emit('host.request', {
        provider: this.id,
        model: this.model,
        status,
        ms: Date.now() - sent,
        ...(queued && { queued_ms: queued }),
        ...extra,
      });
    let text = '';
    let block = '';
    let usage: Usage = {};
    let finish: string | undefined;
    const calls: OpenAIToolCall[] = [];
    try {
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'text/event-stream',
            ...(key && { authorization: `Bearer ${key}` }),
          },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
      } catch (err) {
        this.requests++;
        traceRequest(0, { kind: reason()?.kind ?? 'network' });
        throw reason() ?? new HostProviderError('network', scrub(String(err), key));
      }
      this.requests++;
      if (!res.ok || !res.body) {
        const e = chatHttpError(res.status, await res.text().catch(() => ''), key);
        traceRequest(res.status, { kind: e.kind });
        throw e;
      }
      traceRequest(res.status);
      const useful = () => clearTimeout(noOutput);
      try {
        for await (const data of sseData(res.body as unknown as AsyncIterable<Uint8Array>)) {
          let chunk: ChatChunk;
          try {
            chunk = JSON.parse(data) as ChatChunk;
          } catch {
            throw new HostProviderError('malformed', 'the server sent something that is not JSON');
          }
          if (chunk.error)
            throw chatHttpError(
              Number(chunk.error.code) || 500,
              JSON.stringify({ error: chunk.error }),
              key,
            );
          if (chunk.usage) usage = chunk.usage;
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finish = choice.finish_reason;
          const d = choice.delta ?? {};
          if (typeof d.content === 'string' && d.content) {
            useful();
            if (speak) {
              if (!block) {
                block = r.block();
                r.emit({ type: 'block-start', block });
              }
              r.emit({ type: 'text-delta', block, text: d.content });
            }
            text += d.content;
          }
          for (const tc of d.tool_calls ?? []) {
            useful();
            const i = typeof tc.index === 'number' ? tc.index : calls.length;
            const { index: _i, function: fn, id, type: _t, ...extra } = tc;
            const call = calls[i] ?? {
              id: '',
              type: 'function',
              function: { name: '', arguments: '' },
            };
            calls[i] = call;
            if (id) call.id = id;
            if (fn?.name) call.function.name += fn.name;
            if (fn?.arguments) call.function.arguments += fn.arguments;
            Object.assign(call, extra);
          }
        }
      } catch (err) {
        if (err instanceof HostProviderError) throw reason() ?? err;
        throw reason() ?? new HostProviderError('network', scrub(String(err), key));
      }
    } finally {
      clearTimeout(noOutput);
      clearTimeout(whole);
    }
    const done = calls
      .filter((c): c is OpenAIToolCall => Boolean(c?.function.name))
      .map((c, n) => ({ ...c, id: c.id || `call_${Date.now().toString(36)}_${n}` }));
    if (finish && BAD_FINISH.has(finish) && !text.trim() && !done.length)
      throw new HostProviderError('malformed', `the model's turn ended with ${finish}`);
    return { text, calls: done, usage };
  }
}

interface StepResult {
  text: string;
  calls: OpenAIToolCall[];
  usage: Usage;
}

interface ChatChunk {
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: {
        index?: number;
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
        [extra: string]: unknown;
      }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: Usage;
  error?: { message?: string; code?: string | number };
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** Adds the person's (or the app's) message; two in a row become one. */
function addUser(messages: ChatMessage[], text: string): void {
  const last = messages.at(-1);
  if (last?.role === 'user') last.content += `\n\n${text}`;
  else messages.push({ role: 'user', content: text });
}

/**
 * Server-sent events' `data:` payloads, as strings: `[DONE]` ends it, comments (OpenRouter's
 * ": PROCESSING") and other fields are skipped. Each `data:` line is one payload: every server
 * here sends a chunk per line, and a missing blank line between them doesn't merge two.
 */
export async function* sseData(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buf = '';
  const payload = (raw: string): string | undefined => {
    const l = raw.trim();
    return l.startsWith('data:') ? l.slice(5).trim() : undefined;
  };
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl = buf.indexOf('\n');
    while (nl >= 0) {
      const d = payload(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      nl = buf.indexOf('\n');
      if (d === '[DONE]') return;
      if (d) yield d;
    }
  }
  buf += decoder.decode();
  const d = payload(buf);
  if (d && d !== '[DONE]') yield d;
}

/** A 400 that's about the key (Google's endpoint says "API key not valid" with a 400). */
const KEY_REFUSED = /api[ _-]?key|unauthori[sz]ed|invalid.{0,20}key|authentication/i;

/** A failed response as a provider error, its body scrubbed of the key. */
export function chatHttpError(status: number, body: string, key: string): HostProviderError {
  const flat = scrub(body, key)
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, '<key>')
    .replace(/gsk_[A-Za-z0-9]{16,}/g, '<key>')
    .replace(/\s+/g, ' ');
  let message = flat.slice(0, 300);
  try {
    const j = JSON.parse(flat) as
      | { error?: { message?: string } | string; message?: string }
      | { error?: { message?: string } }[];
    const one = Array.isArray(j) ? j[0] : j;
    const m =
      typeof one?.error === 'string'
        ? one.error
        : (one?.error?.message ?? (one as { message?: string })?.message);
    if (m) message = String(m).slice(0, 300);
  } catch {
    // Not JSON: the first part of the body is the message.
  }
  const kind =
    status === 429
      ? 'rate'
      : status >= 500
        ? 'server'
        : status === 401 || status === 403 || (status === 400 && KEY_REFUSED.test(message))
          ? 'refused'
          : 'malformed';
  return new HostProviderError(kind, `${status} ${message}`.trim(), status);
}

/**
 * The conversation sent with a request: the system prompt, the first message (the meeting's
 * context) and as much of the latest as fits, starting at a plain message (never between a tool
 * call and its result). Each later message carries the meeting state, so nothing current is lost.
 */
export function trimMessages(messages: ChatMessage[], maxChars: number): ChatMessage[] {
  const size = (m: ChatMessage) => JSON.stringify(m).length;
  const total = messages.reduce((a, m) => a + size(m), 0);
  if (messages.length < 4 || total <= maxChars) return messages;
  const [system, first] = messages as [ChatMessage, ChatMessage];
  let budget = maxChars - size(system) - size(first);
  let start = messages.length;
  for (let i = messages.length - 1; i >= 2; i--) {
    budget -= size(messages[i]!);
    if (budget < 0) break;
    if (messages[i]!.role === 'user') start = i;
  }
  if (start >= messages.length)
    for (let i = messages.length - 1; i >= 2; i--)
      if (messages[i]!.role === 'user') {
        start = i;
        break;
      }
  // No plain message after the first to start from (one long tool exchange): send it whole.
  if (start <= 2 || start >= messages.length) return messages;
  const tail = messages.slice(start);
  const head = tail[0] as { role: 'user'; content: string };
  // The first message and the tail's first are both the person's: one message.
  return [
    system,
    { role: 'user', content: `${(first as { content: string }).content}\n\n${head.content}` },
    ...tail.slice(1),
  ];
}

/**
 * Settings' Test (ADR-101): one short exchange with nothing of the person's in it, streamed, so
 * it reports how soon the first words came. Errors come back in plain words.
 */
export async function probeOpenAICompat(o: {
  baseUrl: string;
  model: string;
  key?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  firstWordsMs?: number;
  totalMs?: number;
  reply?: string;
  error?: string;
}> {
  const p = new OpenAICompatProvider({
    baseUrl: o.baseUrl,
    model: o.model,
    ...(o.fetch && { fetch: o.fetch }),
    requestMs: o.timeoutMs ?? 20_000,
  });
  const name = hostName('openai-compatible', o.baseUrl);
  return probe(name, isLocalUrl(o.baseUrl), o.model, o.key ?? '', async (onFirst) => {
    const send = async () => {
      const body = p.body(
        [
          {
            role: 'system',
            content: 'You are checking a connection. Answer in five words or fewer.',
          },
          { role: 'user', content: 'Say hello.' },
        ],
        undefined,
        /openai\.com$/.test(safeHost(p.baseUrl)) ? 2000 : 1024,
      );
      const started = Date.now();
      const res = await (o.fetch ?? fetch)(`${p.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          ...(o.key && { authorization: `Bearer ${o.key}` }),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(o.timeoutMs ?? 20_000),
      });
      if (!res.ok || !res.body)
        throw chatHttpError(res.status, await res.text().catch(() => ''), o.key ?? '');
      return { res, started };
    };
    let sent: Awaited<ReturnType<typeof send>>;
    try {
      sent = await send();
    } catch (err) {
      // As in a meeting: a server that doesn't know `stream_options` is asked again without it.
      if (!(err instanceof HostProviderError && /stream_options/i.test(err.message))) throw err;
      p.noUsageOption = true;
      sent = await send();
    }
    const { res, started } = sent;
    let reply = '';
    for await (const data of sseData(res.body as unknown as AsyncIterable<Uint8Array>)) {
      const c = JSON.parse(data) as ChatChunk;
      if (c.error) throw chatHttpError(Number(c.error.code) || 500, JSON.stringify(c), o.key ?? '');
      const t = c.choices?.[0]?.delta?.content;
      if (t) {
        if (!reply) onFirst(Date.now() - started);
        reply += t;
      }
    }
    return reply;
  });
}

/** Runs a probe and puts what went wrong in plain words. */
export async function probe(
  name: string,
  local: boolean,
  model: string,
  key: string,
  run: (onFirst: (ms: number) => void) => Promise<string>,
): Promise<{
  ok: boolean;
  firstWordsMs?: number;
  totalMs?: number;
  reply?: string;
  error?: string;
}> {
  const started = Date.now();
  let firstWordsMs: number | undefined;
  try {
    const reply = await run((ms) => {
      firstWordsMs = ms;
    });
    // Answered, but said nothing (a model that spent its allowance thinking): not working.
    if (!reply.trim())
      return {
        ok: false,
        error: `${name} answered, but with no words. Try another model, or one that thinks less.`,
      };
    return {
      ok: true,
      ...(firstWordsMs !== undefined && { firstWordsMs }),
      totalMs: Date.now() - started,
      reply: scrub(reply, key).trim().slice(0, 120),
    };
  } catch (err) {
    return { ok: false, error: plainError(err, name, local, model, key) };
  }
}

export function plainError(
  err: unknown,
  name: string,
  local: boolean,
  model: string,
  key: string,
): string {
  const e = err as HostProviderError & { name?: string };
  const status = e instanceof HostProviderError ? e.status : undefined;
  const said = scrub(String(e?.message ?? err), key).replace(/^\d{3}\s*/, '');
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError' || e?.kind === 'timeout')
    return `${name} didn't answer in time. Try again, or pick a faster model.`;
  if (status === 401 || status === 403 || (status === 400 && KEY_REFUSED.test(said)))
    return `${name} didn't accept the key. Check it was copied in full, and that it's for ${name}.`;
  if (status === 404)
    return `${name} doesn't know a model called ${model}, or the address is wrong.`;
  if (status === 429)
    return `${name} says too many requests: a limit on the key (a free tier's, often). Try again in a minute.`;
  if (status && status >= 500)
    return `${name} had a problem on its side (${status}). Try again in a moment.`;
  if (status) return `${name} turned the request down: ${said}`;
  return local
    ? `Couldn't reach ${name} on this Mac. Is it running?`
    : `Couldn't reach ${name}. Check the address and that you're online.`;
}
