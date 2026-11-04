import type { HostTestResult } from '../../hosts.js';
import { promptManifest } from '../../trace/prompt-version.js';
import { APP_VERSION } from '../../version.js';
import {
  DEFAULT_GEMINI_TEXT_MODEL,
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
  GEMINI_API,
  geminiKey,
  httpError,
  limiterFor,
  RateLimiter,
  scrub,
  sseJson,
  THIRD_PARTY_HOST_NOTE,
  THIRD_PARTY_NOTE_HASH,
  thirdPartyText,
} from './gemini.js';
import { probe } from './openai-compat.js';
import { ToolDispatcher } from './tool-dispatch.js';

export interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
}
export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

export interface GeminiTextOptions {
  model?: string;
  /** The key; default `INLOOP_GEMINI_API_KEY`, then the Keychain. */
  key?: () => Promise<string>;
  /** For tests: the network. */
  fetch?: typeof fetch;
  /** The free tier's requests per minute for this model (paced, never exceeded). */
  rpm?: number;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  maxSteps?: number;
  maxOutputTokens?: number;
  /** History kept, in characters, after the first message (which carries the context). */
  historyChars?: number;
  /** A whole request's limit, words or not. */
  requestMs?: number;
  /** Before trying a failed request again (the first failure in a meeting). */
  retryDelayMs?: number;
}

interface Usage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
}

/** Finish reasons that mean the model's turn went wrong, not that it chose to say nothing. */
const BAD_FINISH = new Set([
  'MALFORMED_FUNCTION_CALL',
  'UNEXPECTED_TOOL_CALL',
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'OTHER',
]);

/**
 * Gemini as a text host (ADR-097): `streamGenerateContent` with function calling, the slimmed host
 * tools run through `ToolDispatcher`, the words streamed to the meeting as they come, so the
 * channel, stage, captions, plain speech and background jobs work as they do for Claude.
 *
 * A test loop, or any loop once the person set Gemini up in Settings with their own key and agreed
 * to what leaves the Mac (ADR-101; the session checks, and so does this). A request with no words
 * and no tool call within `noOutputMs`, an HTTP error, or a broken turn is a failure; the first is
 * tried once more, the second hands the meeting to Claude.
 */
export class GeminiTextProvider implements HostProvider {
  readonly id = 'gemini-text' as const;
  readonly thirdParty = true;
  readonly model: string;
  readonly limiter: RateLimiter;
  failures = 0;
  requests = 0;
  private fetchImpl: typeof fetch;

  constructor(private o: GeminiTextOptions = {}) {
    this.model = o.model ?? DEFAULT_GEMINI_TEXT_MODEL;
    this.limiter = o.fetch ? new RateLimiter(o.rpm ?? 15) : limiterFor(this.model, o.rpm ?? 14);
    this.fetchImpl = o.fetch ?? fetch;
  }

  async run(req: HostRunRequest): Promise<HostRunResult> {
    const { trace } = req;
    const started = Date.now();
    trace.emit('run.start', {
      model: this.model,
      provider: this.id,
      auth_mode: 'gemini-api-key',
      sdk_version: 'gemini-rest-v1beta',
      app_version: APP_VERSION,
      prompts: promptManifest(),
      options: {
        provider: this.id,
        model: this.model,
        thinkingLevel: this.o.thinkingLevel ?? 'default',
        noOutputMs: req.noOutputMs,
        rpm: this.limiter.rpm,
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

    // The session already refuses; this can't be skipped: a test loop, or the person's agreement.
    if (!req.testLoop && !req.consented) {
      this.failures = MAX_FAILURES;
      return failover('not a test loop, and not set up in Settings', []);
    }
    let key: string;
    try {
      key = await (this.o.key ?? geminiKey)();
    } catch (err) {
      this.failures = MAX_FAILURES;
      return failover((err as Error).message, []);
    }

    const dispatcher = new ToolDispatcher({
      tools: hostTools(req.ctx) as HostTool[],
      root: req.root,
      trace,
      ledger: req.ledger,
      provider: this.id,
    });
    const system = `${req.systemPrompt}${THIRD_PARTY_HOST_NOTE}`;
    const contents: GeminiContent[] = [];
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
      addUser(contents, thirdPartyText(item));
      const usage = { input: 0, output: 0, cached: 0 };
      let steps = 0;
      const maxSteps = this.o.maxSteps ?? 6;
      while (steps < maxSteps) {
        const offered = slimToolNames(req.ctx.state.phase, req.ctx.script?.kind);
        let step: Awaited<ReturnType<GeminiTextProvider['step']>>;
        try {
          step = await this.step(req, r, key, system, contents, dispatcher, offered, (c) => {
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
        usage.input +=
          (step.usage.promptTokenCount ?? 0) - (step.usage.cachedContentTokenCount ?? 0);
        usage.cached += step.usage.cachedContentTokenCount ?? 0;
        usage.output +=
          (step.usage.candidatesTokenCount ?? 0) + (step.usage.thoughtsTokenCount ?? 0);
        if (step.parts.length) contents.push({ role: 'model', parts: step.parts });
        r.emit({ type: 'message', blocks: step.text.trim() ? [step.text] : [] });
        if (step.text.trim()) trace.emit('assistant.text', { text: step.text });
        if (!step.calls.length) break;
        const responses: GeminiPart[] = [];
        for (const fc of step.calls) {
          r.emit({ type: 'tool-call', call: fc.id ?? '', name: fc.name, args: fc.args ?? {} });
          const out = await dispatcher.run(
            { name: fc.name, args: fc.args ?? {}, ...(fc.id && { id: fc.id }) },
            item.id,
            offered,
          );
          r.emit({ type: 'tool-result', call: out.id, isError: out.isError });
          responses.push({
            functionResponse: {
              name: fc.name,
              ...(fc.id && { id: fc.id }),
              response: out.isError ? { error: out.text } : { result: out.text },
            },
          });
        }
        contents.push({ role: 'user', parts: responses });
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

  /** One request: streams its words to the meeting, returns its parts and calls. */
  private async step(
    req: HostRunRequest,
    r: HostResponse,
    key: string,
    system: string,
    contents: GeminiContent[],
    dispatcher: ToolDispatcher,
    offered: Set<string>,
    setAborter: (c: AbortController) => void,
  ) {
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: trimHistory(contents, this.o.historyChars ?? 60_000),
      tools: [{ functionDeclarations: dispatcher.declarations(offered) }],
      generationConfig: {
        maxOutputTokens: this.o.maxOutputTokens ?? 800,
        ...(this.o.thinkingLevel && { thinkingConfig: { thinkingLevel: this.o.thinkingLevel } }),
      },
    };
    const queued = await this.limiter.take();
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
    const parts: GeminiPart[] = [];
    const calls: NonNullable<GeminiPart['functionCall']>[] = [];
    let text = '';
    let block = '';
    let usage: Usage = {};
    let finish: string | undefined;
    try {
      let res: Response;
      try {
        res = await this.fetchImpl(
          `${GEMINI_API}/models/${this.model}:streamGenerateContent?alt=sse`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify(body),
            signal: ctrl.signal,
          },
        );
      } catch (err) {
        this.requests++;
        req.trace.emit('host.request', {
          provider: this.id,
          model: this.model,
          status: 0,
          ms: Date.now() - sent,
          ...(queued && { queued_ms: queued }),
          kind: reason()?.kind ?? 'network',
        });
        throw reason() ?? new HostProviderError('network', scrub(String(err), key));
      }
      this.requests++;
      if (!res.ok || !res.body) {
        const e = httpError(res.status, await res.text().catch(() => ''), key);
        req.trace.emit('host.request', {
          provider: this.id,
          model: this.model,
          status: res.status,
          ms: Date.now() - sent,
          ...(queued && { queued_ms: queued }),
          kind: e.kind,
          ...(e.quota && { quota: e.quota }),
        });
        throw e;
      }
      req.trace.emit('host.request', {
        provider: this.id,
        model: this.model,
        status: res.status,
        ms: Date.now() - sent,
        ...(queued && { queued_ms: queued }),
      });
      const useful = () => clearTimeout(noOutput);
      try {
        for await (const raw of sseJson(res.body as unknown as AsyncIterable<Uint8Array>)) {
          const data = raw as {
            usageMetadata?: Usage;
            candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
          };
          if (data.usageMetadata) usage = data.usageMetadata;
          const cand = data.candidates?.[0];
          if (cand?.finishReason) finish = cand.finishReason;
          for (const p of cand?.content?.parts ?? []) {
            parts.push(p);
            if (p.thought) continue;
            if (p.functionCall) {
              useful();
              calls.push(p.functionCall);
            } else if (p.text) {
              useful();
              if (!block) {
                block = r.block();
                r.emit({ type: 'block-start', block });
              }
              r.emit({ type: 'text-delta', block, text: p.text });
              text += p.text;
            }
          }
        }
      } catch (err) {
        throw reason() ?? new HostProviderError('network', scrub(String(err), key));
      }
    } finally {
      clearTimeout(noOutput);
      clearTimeout(whole);
    }
    if (finish && BAD_FINISH.has(finish) && !text.trim() && !calls.length)
      throw new HostProviderError('malformed', `the model's turn ended with ${finish}`);
    return { parts: merged(parts), text, calls, usage };
  }
}

/** Adds the person's (or the app's) message, after a model turn or a tool response. */
function addUser(contents: GeminiContent[], text: string): void {
  const last = contents.at(-1);
  if (last?.role === 'user' && last.parts.every((p) => p.text !== undefined))
    last.parts.push({ text });
  else contents.push({ role: 'user', parts: [{ text }] });
}

/** Streamed text parts joined back into one, keeping calls and thought signatures. */
export function merged(parts: GeminiPart[]): GeminiPart[] {
  const keep: GeminiPart[] = [];
  for (const p of parts) {
    const last = keep.at(-1);
    if (
      p.text !== undefined &&
      !p.functionCall &&
      !p.thought &&
      last?.text !== undefined &&
      !last.functionCall &&
      !last.thought
    ) {
      last.text += p.text;
      if (p.thoughtSignature) last.thoughtSignature = p.thoughtSignature;
    } else keep.push({ ...p });
  }
  return keep;
}

const size = (c: GeminiContent) => JSON.stringify(c.parts).length;

/**
 * The conversation sent with a request: the first message (it carries the meeting's context) and
 * as much of the latest as fits in `maxChars`, starting at a message of the person's or the app's
 * (never between a tool call and its response). Each later message carries the meeting state, so
 * nothing current is lost.
 */
export function trimHistory(contents: GeminiContent[], maxChars: number): GeminiContent[] {
  const total = contents.reduce((a, c) => a + size(c), 0);
  if (contents.length < 3 || total <= maxChars) return contents;
  const first = contents[0]!;
  let budget = maxChars;
  let start = contents.length;
  for (let i = contents.length - 1; i >= 1; i--) {
    budget -= size(contents[i]!);
    if (budget < 0) break;
    const c = contents[i]!;
    if (c.role === 'user' && c.parts.every((p) => p.text !== undefined)) start = i;
  }
  if (start >= contents.length) {
    // Not even the last exchange fits: keep from the last plain message on.
    for (let i = contents.length - 1; i >= 1; i--) {
      const c = contents[i]!;
      if (c.role === 'user' && c.parts.every((p) => p.text !== undefined)) {
        start = i;
        break;
      }
    }
  }
  if (start <= 1) return contents;
  const tail = contents.slice(start);
  // Two user messages in a row become one.
  return [{ role: 'user', parts: [...first.parts, ...tail[0]!.parts] }, ...tail.slice(1)];
}

/**
 * Settings' Test for Gemini (ADR-101): one short streamed exchange with nothing of the person's
 * in it, timed to its first words. Errors come back in plain words, the key scrubbed.
 */
export async function probeGemini(o: {
  model: string;
  key: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): Promise<HostTestResult> {
  return probe('Gemini', false, o.model, o.key, async (onFirst) => {
    const started = Date.now();
    const res = await (o.fetch ?? fetch)(
      `${GEMINI_API}/models/${encodeURIComponent(o.model)}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': o.key },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: 'You are checking a connection. Answer in five words or fewer.' }],
          },
          contents: [{ role: 'user', parts: [{ text: 'Say hello.' }] }],
          generationConfig: { maxOutputTokens: 200 },
        }),
        signal: AbortSignal.timeout(o.timeoutMs ?? 20_000),
      },
    );
    if (!res.ok || !res.body) throw httpError(res.status, await res.text().catch(() => ''), o.key);
    let reply = '';
    for await (const raw of sseJson(res.body as unknown as AsyncIterable<Uint8Array>)) {
      const parts =
        (raw as { candidates?: { content?: { parts?: GeminiPart[] } }[] }).candidates?.[0]?.content
          ?.parts ?? [];
      for (const p of parts)
        if (p.text && !p.thought) {
          if (!reply) onFirst(Date.now() - started);
          reply += p.text;
        }
    }
    return reply;
  });
}
