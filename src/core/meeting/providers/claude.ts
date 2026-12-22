import {
  createSdkMcpServer,
  type Options,
  type Query,
  type SDKMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { authEnv } from '../../auth.js';
import { guardHook } from '../../guards/hooks.js';
import { ClaudeAgentRuntime } from '../../runtime/claude.js';
import type {
  HostEvents,
  HostProvider,
  HostResponse,
  HostRunRequest,
  HostRunResult,
  HostTool,
} from '../host-provider.js';
import { hostServer, hostToolAliases, hostTools } from '../host-tools.js';
import { sdkMessages } from '../inbox.js';

/**
 * The Claude host (ADR-097): the Agent SDK session the app has always used, behind the provider
 * seam. Its options, its in-process MCP tools and the PreToolUse guard are exactly what
 * session.ts built before the seam (test/host-provider-claude.test.ts holds it to that).
 */
export class ClaudeHostProvider implements HostProvider {
  readonly id = 'claude' as const;
  readonly thirdParty = false;
  constructor(readonly model: string) {}

  async run(req: HostRunRequest): Promise<HostRunResult> {
    const { config, ctx, trace } = req;
    // Taking over from a host that failed: a call it already made for the waiting line isn't
    // made twice (the ledger hands back the first result).
    const server = req.takeover
      ? createSdkMcpServer({
          name: 'host',
          version: '1.0.0',
          alwaysLoad: true,
          tools: req.ledger.guard(hostTools(ctx) as HostTool[], req.takeover.inputs, trace),
        })
      : hostServer(ctx);
    const aliases = hostToolAliases(ctx);
    const options: Options = {
      model: req.model,
      // A sooner first sentence (ADR-078): thinking off and a lower effort are settings.
      ...(config.meeting.hostThinking === 'off' && { thinking: { type: 'disabled' as const } }),
      ...(config.effort.host && { effort: config.effort.host }),
      systemPrompt: req.systemPrompt,
      tools: [],
      // Claude Code would keep its own copy of the session in ~/.claude/projects; the loop's folder
      // is the only record (README, privacy page).
      persistSession: false,
      settingSources: [],
      skills: [],
      mcpServers: { host: server },
      allowedTools: ['mcp__host__*'],
      toolAliases: aliases,
      permissionMode: 'dontAsk',
      hooks: {
        PreToolUse: [
          {
            hooks: [
              guardHook({
                role: 'host',
                projectRoot: req.root,
                // A bare name the SDK didn't map first is still only ever a host tool.
                allowedTools: ['mcp__host__', ...Object.keys(aliases)],
                trace,
              }),
            ],
          },
        ],
      },
      env: authEnv(config.auth),
      // A channel that speaks gets the reply as it's written, so speech starts with its first
      // sentence instead of after the last.
      ...(req.streaming && { includePartialMessages: true }),
    };
    const mapper = new ClaudeEventMapper(req.events);
    let query: Query | undefined;
    req.onHandle?.({
      interrupt: async () => {
        req.events.interrupt();
        await query?.interrupt().catch(() => {});
      },
    });
    const stall = stallWatch(req);
    const outcome = await new ClaudeAgentRuntime().run({
      trace,
      prompt: sdkMessages(stall.reader),
      options,
      meta: { ...req.meta, provider: 'claude' },
      onQuery: (q) => {
        query = q;
      },
      onMessage: (m) => {
        req.onSdkMessage?.(m);
        stall.output(m);
        mapper.map(m);
      },
    });
    stall.stop();
    return { outcome };
  }
}

/**
 * The SDK's messages as host events, in the order and with the meaning session.ts gave them
 * before the seam: a top-level stream event is part of the reply (a text block starting, words);
 * a top-level assistant message is one finished message (its text blocks, then its tool calls);
 * the result ends the response; anything else but `system` is activity.
 */
export class ClaudeEventMapper {
  private response: HostResponse | undefined;
  private block = '';
  constructor(private events: HostEvents) {}

  private current(): HostResponse {
    this.response ??= this.events.begin();
    return this.response;
  }

  map(m: SDKMessage): void {
    if (m.type === 'stream_event') {
      if (m.parent_tool_use_id !== null) {
        this.current().emit({ type: 'activity' });
        return;
      }
      const r = this.current();
      const e = m.event;
      if (e.type === 'content_block_start') {
        this.block = r.block();
        r.emit({ type: 'block-start', block: this.block });
      } else if (e.type === 'content_block_delta' && e.delta.type === 'text_delta')
        r.emit({ type: 'text-delta', block: this.block || r.block(), text: e.delta.text });
      else r.emit({ type: 'response-activity' });
      return;
    }
    if (m.type === 'assistant' && m.parent_tool_use_id === null) {
      const r = this.current();
      const content = m.message.content;
      // Claude Code's own message about a failed request (the plan's limit, no credit, signed
      // out): never the host's words, so it isn't said or shown as Claude's line.
      if (m.error) {
        const text = content
          .filter((b) => b.type === 'text')
          .map((b) => (b as { text: string }).text)
          .join(' ');
        r.emit({
          type: 'error',
          kind:
            m.error === 'rate_limit' || m.error === 'overloaded'
              ? 'rate'
              : m.error === 'server_error'
                ? 'server'
                : 'refused',
          retryable: false,
          message: `${m.error}: ${text}`.slice(0, 400),
        });
        return;
      }
      r.emit({
        type: 'message',
        blocks: content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text),
      });
      for (const b of content)
        if (b.type === 'tool_use')
          r.emit({ type: 'tool-call', call: b.id, name: b.name, args: b.input });
      return;
    }
    // What the session needs of a tool's result: a refusal gives the host the floor back.
    if (m.type === 'user' && m.parent_tool_use_id === null && Array.isArray(m.message.content)) {
      const results = m.message.content.flatMap((b) => (b.type === 'tool_result' ? [b] : []));
      if (results.length) {
        const r = this.current();
        for (const b of results)
          r.emit({ type: 'tool-result', call: b.tool_use_id, isError: b.is_error === true });
        return;
      }
    }
    if (m.type === 'result') {
      this.current().emit({ type: 'response-end', costUsd: m.total_cost_usd });
      this.response = undefined;
      this.block = '';
      return;
    }
    if (m.type !== 'system') this.current().emit({ type: 'activity' });
  }
}

/**
 * The "no useful output" watch for Claude: a host input with no words and no tool call after
 * `noOutputMs` is recorded (`host.stall`). Claude is the host every other one falls back to, so a
 * stall is telemetry here, never a hand-over.
 */
function stallWatch(req: HostRunRequest) {
  let timer: NodeJS.Timeout | undefined;
  let since = 0;
  const inner = req.inbox;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const reader = {
    stop: () => inner.stop(),
    [Symbol.asyncIterator]: () => {
      const it = inner[Symbol.asyncIterator]();
      return {
        next: async () => {
          const r = await it.next();
          if (!r.done) {
            clear();
            since = Date.now();
            const id = r.value.id;
            timer = setTimeout(() => {
              req.trace.emit('host.stall', {
                provider: 'claude',
                input: id,
                ms: Date.now() - since,
              });
            }, req.noOutputMs);
            timer.unref?.();
          }
          return r;
        },
      };
    },
  };
  return {
    reader,
    output(m: SDKMessage) {
      if (!timer) return;
      if (
        (m.type === 'stream_event' &&
          m.parent_tool_use_id === null &&
          m.event.type === 'content_block_delta') ||
        (m.type === 'assistant' && m.parent_tool_use_id === null) ||
        m.type === 'result'
      )
        clear();
    },
    stop: clear,
  };
}
