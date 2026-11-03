import { promptManifest } from '../../trace/prompt-version.js';
import { APP_VERSION } from '../../version.js';
import {
  DEFAULT_GEMINI_LIVE_MODEL,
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
  GEMINI_LIVE_URL,
  geminiKey,
  scrub,
  THIRD_PARTY_HOST_NOTE,
  THIRD_PARTY_NOTE_HASH,
  thirdPartyText,
} from './gemini.js';
import { ToolDispatcher } from './tool-dispatch.js';

/**
 * Gemini Live as the host: a bench-only experiment (ADR-097), never offered in the app until its
 * numbers earn it. One WebSocket per meeting; the person's turn goes in as speech with OUR end of
 * speech (`activityStart`/`activityEnd`, Gemini's own voice detection off: in the spike it
 * answered "What does one" before the person had finished), or as text. Gemini answers in its own
 * voice; its transcription is the host's words for the meeting (captions, transcript, the rules
 * on what's said twice), and its audio is measured, not played.
 *
 * Measured per turn (`turns`): our end of speech → its first audio, and whether any audio came
 * before our end of speech (talking over the person).
 */

export interface GeminiLiveOptions {
  model?: string;
  key?: () => Promise<string>;
  /** `audio`: the person's words as speech from `speech`; `text`: typed. */
  input?: 'audio' | 'text';
  /** 16 kHz mono 16-bit PCM of a line, said the way the person would (the bench uses `say`). */
  speech?: (text: string) => Promise<Buffer>;
  /** After a tool response, how long to wait for more words before the reply counts as over. */
  afterToolMs?: number;
  WebSocketImpl?: typeof WebSocket;
}

export interface LiveTurnTiming {
  input: string;
  lineId?: string;
  /** Our end of speech (or the text sent). */
  endAt: number;
  speechMs?: number;
  firstAudioAt?: number;
  firstToolAt?: number;
  /** Audio began before our end of speech. */
  early: boolean;
  calls: string[];
  said: string;
}

interface LiveMessage {
  setupComplete?: unknown;
  serverContent?: {
    modelTurn?: { parts?: { inlineData?: { data: string; mimeType?: string }; text?: string }[] };
    turnComplete?: boolean;
    interrupted?: boolean;
    outputTranscription?: { text?: string };
  };
  toolCall?: { functionCalls: { id: string; name: string; args?: Record<string, unknown> }[] };
  usageMetadata?: { promptTokenCount?: number; responseTokenCount?: number };
  goAway?: unknown;
  error?: unknown;
}

export class GeminiLiveProvider implements HostProvider {
  readonly id = 'gemini-live' as const;
  readonly thirdParty = true;
  readonly model: string;
  failures = 0;
  /** Sessions opened plus turns sent: what the free tier counts against. */
  requests = 0;
  sessions = 0;
  readonly turns: LiveTurnTiming[] = [];

  constructor(private o: GeminiLiveOptions = {}) {
    this.model = o.model ?? DEFAULT_GEMINI_LIVE_MODEL;
  }

  async run(req: HostRunRequest): Promise<HostRunResult> {
    const { trace } = req;
    const started = Date.now();
    const inputMode = this.o.input ?? (this.o.speech ? 'audio' : 'text');
    trace.emit('run.start', {
      model: this.model,
      provider: this.id,
      auth_mode: 'gemini-api-key',
      sdk_version: 'gemini-live-v1beta',
      app_version: APP_VERSION,
      prompts: promptManifest(),
      options: {
        provider: this.id,
        model: this.model,
        input: inputMode,
        noOutputMs: req.noOutputMs,
        note: THIRD_PARTY_NOTE_HASH,
        systemPrompt: { type: 'custom', chars: req.systemPrompt.length },
      },
      ...(req.meta.inputs && { inputs: req.meta.inputs }),
      pid: process.pid,
    });
    const usage = { input: 0, output: 0, turns: 0 };
    const end = (subtype: string, errors: string[] = []) => {
      const outcome = {
        subtype,
        isError: subtype !== 'success',
        totalCostUsd: 0,
        numTurns: usage.turns,
        durationMs: Date.now() - started,
        deniedToolUseIds: [],
        errors,
      };
      trace.emit('run.end', {
        subtype,
        is_error: outcome.isError,
        num_turns: usage.turns,
        total_cost_usd: 0,
        duration_ms: outcome.durationMs,
        model_usage: { [this.model]: { inputTokens: usage.input, outputTokens: usage.output } },
        permission_denials: 0,
        ...(errors.length && { errors }),
      });
      return outcome;
    };
    if (!req.testLoop) {
      this.failures = MAX_FAILURES;
      return {
        outcome: end('error_fallback', ['not a test loop']),
        failover: { reason: 'not a test loop', failures: this.failures, unanswered: [] },
      };
    }
    let key: string;
    try {
      key = await (this.o.key ?? geminiKey)();
    } catch (err) {
      this.failures = MAX_FAILURES;
      const reason = (err as Error).message;
      return {
        outcome: end('error_fallback', [reason]),
        failover: { reason, failures: this.failures, unanswered: [] },
      };
    }

    const dispatcher = new ToolDispatcher({
      tools: hostTools(req.ctx) as HostTool[],
      root: req.root,
      trace,
      ledger: req.ledger,
      provider: this.id,
    });
    // A Live session's tools are fixed at setup: the slimmed set for every phase of this kind.
    const kind = req.ctx.script?.kind;
    const offered = new Set([
      ...slimToolNames('opening', kind),
      ...slimToolNames('review', kind),
      ...slimToolNames('close', kind),
    ]);
    const Ws = this.o.WebSocketImpl ?? WebSocket;
    let ws: WebSocket | undefined;
    let listener: ((m: LiveMessage) => void) | undefined;
    let closed: string | undefined;
    /** The first message carries the meeting's context: sent again if the socket is reopened. */
    let context = '';

    const connect = async () => {
      closed = undefined;
      const sock = new Ws(`${GEMINI_LIVE_URL}?key=${encodeURIComponent(key)}`);
      sock.binaryType = 'arraybuffer';
      const opened = new Promise<void>((res, rej) => {
        const t = setTimeout(
          () => rej(new HostProviderError('timeout', 'Live: no socket')),
          10_000,
        );
        sock.onopen = () => {
          clearTimeout(t);
          res();
        };
        sock.onerror = () => {
          clearTimeout(t);
          rej(new HostProviderError('network', `Live: socket error ${closed ?? ''}`));
        };
      });
      sock.onclose = (e) => {
        closed = scrub(`${e.code} ${e.reason}`, key);
      };
      let setup: (() => void) | undefined;
      sock.onmessage = (e) => {
        const raw = typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data);
        const m = JSON.parse(raw) as LiveMessage;
        if (m.setupComplete) setup?.();
        if (m.usageMetadata) {
          usage.input += m.usageMetadata.promptTokenCount ?? 0;
          usage.output += m.usageMetadata.responseTokenCount ?? 0;
        }
        listener?.(m);
      };
      await opened;
      const ready = new Promise<void>((res, rej) => {
        const t = setTimeout(() => rej(new HostProviderError('timeout', 'Live: no setup')), 10_000);
        setup = () => {
          clearTimeout(t);
          res();
        };
      });
      sock.send(
        JSON.stringify({
          setup: {
            model: `models/${this.model}`,
            generationConfig: { responseModalities: ['AUDIO'] },
            systemInstruction: { parts: [{ text: `${req.systemPrompt}${THIRD_PARTY_HOST_NOTE}` }] },
            tools: [{ functionDeclarations: dispatcher.declarations(offered) }],
            outputAudioTranscription: {},
            realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
            contextWindowCompression: { slidingWindow: {} },
          },
        }),
      );
      const sent = Date.now();
      try {
        await ready;
      } finally {
        this.sessions++;
        this.requests++;
        trace.emit('host.request', {
          provider: this.id,
          model: this.model,
          status: closed ? 0 : 101,
          ms: Date.now() - sent,
          kind: 'session',
        });
      }
      ws = sock;
      if (context)
        sock.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: 'user', parts: [{ text: context }] }],
              turnComplete: false,
            },
          }),
        );
    };
    const send = (o: unknown) => {
      if (!ws || closed)
        throw new HostProviderError('network', `Live: socket closed ${closed ?? ''}`);
      ws.send(JSON.stringify(o));
    };
    const fail = (e: HostProviderError, r: HostResponse) => {
      this.failures++;
      r.emit({ type: 'error', kind: e.kind, retryable: e.retryable, message: e.message });
      trace.emit('error', {
        message: `${this.id} ${this.model}: ${scrub(e.message, key)}`,
        where: 'host provider',
      });
    };

    try {
      await connect();
    } catch (err) {
      this.failures = MAX_FAILURES;
      const reason = scrub((err as Error).message, key);
      return {
        outcome: end('error_fallback', [reason]),
        failover: { reason, failures: this.failures, unanswered: [] },
      };
    }

    for await (const item of req.inbox) {
      const r = req.events.begin();
      if (!context && item.prefix.includes('<context>')) context = item.prefix;
      if (!ws || closed) {
        try {
          await connect();
        } catch (err) {
          fail(err as HostProviderError, r);
          if (this.failures >= MAX_FAILURES) {
            ws?.close();
            const reason = scrub((err as Error).message, key);
            return {
              outcome: end('error_fallback', [reason]),
              failover: { reason, failures: this.failures, unanswered: [item] },
            };
          }
          r.emit({ type: 'response-end', costUsd: 0 });
          continue;
        }
      }
      const outcome = await this.turn(req, r, item, inputMode, send, dispatcher, offered, (l) => {
        listener = l;
      });
      usage.turns++;
      if (outcome.error) {
        fail(outcome.error, r);
        if (this.failures >= MAX_FAILURES) {
          ws?.close();
          const reason = `${outcome.error.kind}: ${scrub(outcome.error.message, key)}`;
          return {
            outcome: end('error_fallback', [reason]),
            failover: {
              reason,
              failures: this.failures,
              unanswered: outcome.answered ? [] : [item],
            },
          };
        }
      }
      trace.emit('turn.end', {
        num_turns: 1,
        total_cost_usd: 0,
        usage: { input_tokens: usage.input, output_tokens: usage.output },
      });
      r.emit({ type: 'response-end', costUsd: 0 });
    }
    ws?.close();
    return { outcome: end('success') };
  }

  /** One input and the reply to it, tool round trips included. */
  private async turn(
    req: HostRunRequest,
    r: HostResponse,
    item: InboxItem,
    inputMode: 'audio' | 'text',
    send: (o: unknown) => void,
    dispatcher: ToolDispatcher,
    offered: Set<string>,
    listen: (l: ((m: LiveMessage) => void) | undefined) => void,
  ): Promise<{ error?: HostProviderError; answered: boolean }> {
    const t: LiveTurnTiming = {
      input: item.id,
      ...(item.lineId && { lineId: item.lineId }),
      endAt: Number.POSITIVE_INFINITY,
      early: false,
      calls: [],
      said: '',
    };
    let block = '';
    let useful = false;
    let afterTool = false;
    let tools = 0;
    let settle: NodeJS.Timeout | undefined;
    let finish!: (e?: HostProviderError) => void;
    const over = new Promise<HostProviderError | undefined>((res) => {
      finish = (e) => {
        if (settle) clearTimeout(settle);
        res(e);
      };
    });
    const mark = () => {
      useful = true;
      afterTool = false;
    };
    listen((m) => {
      const now = Date.now();
      if (m.toolCall) {
        mark();
        for (const fc of m.toolCall.functionCalls) {
          t.firstToolAt ??= now;
          t.calls.push(fc.name);
          tools++;
          r.emit({ type: 'tool-call', call: fc.id, name: fc.name, args: fc.args ?? {} });
          void dispatcher
            .run({ name: fc.name, args: fc.args ?? {}, id: fc.id }, item.id, offered)
            .then((out) => {
              r.emit({ type: 'tool-result', call: out.id, isError: out.isError });
              try {
                send({
                  toolResponse: {
                    functionResponses: [
                      {
                        id: fc.id,
                        name: fc.name,
                        response: out.isError ? { error: out.text } : { result: out.text },
                      },
                    ],
                  },
                });
              } catch (err) {
                finish(err as HostProviderError);
                return;
              }
              tools--;
              afterTool = true;
              if (settle) clearTimeout(settle);
              settle = setTimeout(() => finish(), this.o.afterToolMs ?? 6000);
            });
        }
      }
      const sc = m.serverContent;
      const text = sc?.outputTranscription?.text;
      if (text) {
        mark();
        if (!block) {
          block = r.block();
          r.emit({ type: 'block-start', block });
        }
        r.emit({ type: 'text-delta', block, text });
        t.said += text;
      }
      for (const p of sc?.modelTurn?.parts ?? []) {
        if (!p.inlineData?.data) continue;
        mark();
        if (t.firstAudioAt === undefined) {
          t.firstAudioAt = now;
          if (now < t.endAt) t.early = true;
        }
        r.emit({
          type: 'audio',
          bytes: Math.floor((p.inlineData.data.length * 3) / 4),
          rate: 24_000,
        });
      }
      if (sc?.turnComplete && tools === 0 && !afterTool) finish();
    });

    const noOutput = () =>
      setTimeout(() => {
        if (!useful)
          finish(new HostProviderError('timeout', `no words or tool call in ${req.noOutputMs} ms`));
      }, req.noOutputMs);
    let timer: NodeJS.Timeout | undefined;
    try {
      const spoken =
        inputMode === 'audio' && item.spoken && this.o.speech ? item.spoken : undefined;
      if (spoken && this.o.speech) {
        const pcm = await this.o.speech(spoken);
        const text = thirdPartyText(item).replace(spoken, '(they say this aloud now)');
        send({
          clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: false },
        });
        t.speechMs = (pcm.length / 2 / 16_000) * 1000;
        send({ realtimeInput: { activityStart: {} } });
        const step = 3200; // 100 ms of 16 kHz 16-bit audio, at real time as a mic sends it
        for (let i = 0; i < pcm.length; i += step) {
          send({
            realtimeInput: {
              audio: {
                data: pcm.subarray(i, i + step).toString('base64'),
                mimeType: 'audio/pcm;rate=16000',
              },
            },
          });
          await new Promise((res) => setTimeout(res, 100));
        }
        send({ realtimeInput: { activityEnd: {} } });
      } else {
        send({
          clientContent: {
            turns: [{ role: 'user', parts: [{ text: thirdPartyText(item) }] }],
            turnComplete: true,
          },
        });
      }
      this.requests++;
      t.endAt = Date.now();
      r.emit({ type: 'input-end' });
      timer = noOutput();
      const hard = setTimeout(() => finish(), 45_000);
      const error = await over;
      clearTimeout(hard);
      return { ...(error && { error }), answered: Boolean(t.said.trim()) };
    } catch (err) {
      return {
        error:
          err instanceof HostProviderError
            ? err
            : new HostProviderError('network', String((err as Error)?.message)),
        answered: false,
      };
    } finally {
      if (timer) clearTimeout(timer);
      listen(undefined);
      this.turns.push(t);
      r.emit({ type: 'message', blocks: t.said.trim() ? [t.said.trim()] : [] });
      if (t.said.trim()) req.trace.emit('assistant.text', { text: t.said.trim() });
    }
  }
}
