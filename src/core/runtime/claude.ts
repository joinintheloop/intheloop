import {
  type Options,
  type Query,
  query,
  type SDKMessage,
  type SDKResultMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { promptManifest } from '../trace/prompt-version.js';
import type { TraceWriter } from '../trace/writer.js';
import { planUsageFromEvent, savePlanUsage } from '../usage.js';
import { APP_VERSION, SDK_VERSION } from '../version.js';
import { claudeCodeForRun } from './claude-bin.js';

/**
 * The one place that calls the Agent SDK's `query()`. Everything it sees becomes normalized trace
 * events; nothing downstream reads SDK message shapes (ADR-001).
 */

export interface RunMeta {
  model: string;
  /** Which host provider runs this session (ADR-097); recorded on run.start. */
  provider?: string;
  effort?: string;
  authMode: string;
  projectHead?: string;
  inputs?: Record<string, unknown>;
}

export interface RunRequest {
  trace: TraceWriter;
  prompt: string | AsyncIterable<SDKUserMessage>;
  options: Options;
  meta: RunMeta;
  /** Called for every SDK message, e.g. so a UI can stream text. Tracing doesn't depend on it. */
  onMessage?: (message: SDKMessage) => void;
  /**
   * Called once with the running query, so a caller can interrupt or close it (a background
   * worker's cancel and "answer now", ADR-093). Tracing doesn't depend on it.
   */
  onQuery?: (q: Query) => void;
}

export interface RunOutcome {
  subtype: string;
  isError: boolean;
  result?: string;
  totalCostUsd: number;
  numTurns: number;
  durationMs: number;
  sessionId?: string;
  deniedToolUseIds: string[];
  errors: string[];
  /** The run threw after its last good result (the process died mid-session): why. */
  died?: string;
}

export interface AgentRuntime {
  run(request: RunRequest): Promise<RunOutcome>;
}

const MAX_RESULT_CHARS = 4000;

/**
 * What a refusal of the model itself reads like: no access to it, a Claude Code too old for it, or
 * an organization with zero data retention, which Opus 5.6 doesn't allow (ADR-151). Not a usage
 * limit, a sign-in problem or an outage: another model wouldn't help with those.
 */
const MODEL_REFUSED =
  /issue with the selected model|does not support this model|must have data retention enabled|\bclaude-[\w.-]+\W{0,3}\s*(?:is restricted by your organization|is(?: not|n['’]t) available)|not have access to (?:the )?(?:model )?\W?claude-/i;

export function modelRefused(text: string): boolean {
  return MODEL_REFUSED.test(text);
}

/**
 * Applied to every session. When a run uses the person's own Claude login, Claude Code otherwise
 * attaches their claude.ai connectors (Gmail, Slack, Drive…), skills and plugins. That's private
 * to them, irrelevant to the project, and measured at 65–100k extra context tokens per session
 * (ADR-005). Claude Code's own memory for the folder (`~/.claude/projects/<folder>/memory/`) stays off
 * too: it holds notes from the person's own sessions, and a build would save its own there (#303).
 */
export const ISOLATION_SETTINGS = {
  disableClaudeAiConnectors: true,
  syncClaudeAiSkills: false,
  syncClaudeAiPlugins: false,
  autoMemoryEnabled: false,
} as const;

/** Set to `0` in the person's shell, this variable would turn auto memory back on over the setting. */
export const ISOLATION_ENV = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } as const;

/**
 * How settings and MCP servers reach Claude Code. The app runs the person's own (ADR-021), and one
 * older than 2.1.327 can't read them the SDK's newer way, over stdin: the session wouldn't start
 * (ADR-151). The command line is readable by other users of the Mac, so nothing secret goes in either.
 */
export const ANY_CLAUDE_CODE = {
  settingsDelivery: 'argv',
  mcpServersDelivery: 'argv',
} as const;

export class ClaudeAgentRuntime implements AgentRuntime {
  async run({ trace, prompt, options, meta, onMessage, onQuery }: RunRequest): Promise<RunOutcome> {
    trace.emit('run.start', {
      model: meta.model,
      ...(meta.provider && { provider: meta.provider }),
      ...(meta.effort && { effort: meta.effort }),
      auth_mode: meta.authMode,
      sdk_version: SDK_VERSION,
      app_version: APP_VERSION,
      prompts: promptManifest(),
      ...(meta.projectHead && { project_head: meta.projectHead }),
      options: snapshotOptions(options),
      ...(meta.inputs && { inputs: meta.inputs }),
      pid: process.pid,
    });

    const started = Date.now();
    const mapper = new MessageMapper(trace);
    let last: SDKResultMessage | undefined;
    let thrown: string | undefined;

    try {
      const settings =
        typeof options.settings === 'string'
          ? options.settings
          : { ...ISOLATION_SETTINGS, ...options.settings };
      // The packaged Mac app runs the person's own Claude Code (ADR-021).
      const bin = claudeCodeForRun();
      const attempt = async (o: Options) => {
        last = undefined;
        thrown = undefined;
        let worked = false;
        try {
          const q = query({
            prompt,
            options: {
              ...ANY_CLAUDE_CODE,
              ...o,
              settings,
              // `env` replaces process.env, so a session that gave none still starts from it.
              env: { ...(o.env ?? process.env), ...ISOLATION_ENV },
              ...(bin && { pathToClaudeCodeExecutable: bin }),
            },
          });
          onQuery?.(q);
          for await (const message of q) {
            onMessage?.(message);
            mapper.map(message);
            if (message.type === 'result') last = message;
            else if (message.type === 'assistant' && !message.error) worked = true;
          }
        } catch (err) {
          // query() throws after yielding an error result (max turns, budget). The result is what
          // matters; only record the throw when there was no result at all.
          thrown = err instanceof Error ? err.message : String(err);
          if (!last) trace.emit('error', { message: thrown, where: 'query' });
        }
        return worked;
      };
      const worked = await attempt(options);
      // Claude Code moves to `fallbackModel` itself for most refusals, but its docs leave some 400s
      // from Anthropic's own API out (ADR-151). Nothing has happened yet, so the same prompt starts
      // over on the fallback. A streamed prompt is already used up, so it can't.
      const refusal = refusedWith(last, thrown);
      if (
        !worked &&
        refusal &&
        typeof prompt === 'string' &&
        options.fallbackModel &&
        !options.abortController?.signal.aborted
      ) {
        trace.emit('error', {
          message: `${options.model} refused, trying ${options.fallbackModel}: ${refusal}`,
          where: 'model',
        });
        const { fallbackModel, ...rest } = options;
        await attempt({ ...rest, model: fallbackModel });
      }
    } catch (err) {
      thrown = err instanceof Error ? err.message : String(err);
      trace.emit('error', { message: thrown, where: 'query' });
    }

    const outcome: RunOutcome = last
      ? {
          subtype: last.subtype,
          isError: last.is_error,
          ...(last.subtype === 'success' && { result: last.result }),
          totalCostUsd: last.total_cost_usd,
          numTurns: last.num_turns,
          durationMs: Date.now() - started,
          sessionId: last.session_id,
          deniedToolUseIds: last.permission_denials.map((d) => d.tool_use_id),
          errors: last.subtype === 'success' ? [] : last.errors,
          ...(thrown && !last.is_error && { died: thrown }),
        }
      : {
          subtype: 'error_exception',
          isError: true,
          totalCostUsd: 0,
          numTurns: 0,
          durationMs: Date.now() - started,
          deniedToolUseIds: [],
          errors: [thrown ?? 'query ended without a result'],
        };

    trace.emit('run.end', {
      subtype: outcome.subtype,
      is_error: outcome.isError,
      num_turns: outcome.numTurns,
      total_cost_usd: outcome.totalCostUsd,
      duration_ms: outcome.durationMs,
      ...(last && { model_usage: last.modelUsage as Record<string, unknown> }),
      permission_denials: outcome.deniedToolUseIds.length,
      ...(outcome.errors.length && { errors: outcome.errors }),
      ...(outcome.result && { result: outcome.result.slice(0, MAX_RESULT_CHARS) }),
    });
    return outcome;
  }
}

/** The error text when a run ended because the model itself was refused. */
function refusedWith(last: SDKResultMessage | undefined, thrown?: string): string | undefined {
  if (last && !last.is_error) return undefined;
  const text = [last?.subtype === 'success' ? last.result : last?.errors.join(' '), thrown]
    .filter(Boolean)
    .join(' ');
  return modelRefused(text) ? text.slice(0, 300) : undefined;
}

/** Turns SDK messages into trace events. Separate class so it can be unit tested on fixtures. */
export class MessageMapper {
  private toolStarted = new Map<string, number>();
  private lastText = '';
  private reasonUses = 0;
  private lastThinking = '';
  /** The model response being read, and whether a tool result or user turn came since its start. */
  private responseId: string | undefined;
  private answered = false;
  private hookDenied = new Set<string>();

  constructor(private trace: TraceWriter) {
    trace.onEvent((e) => {
      if (e.type === 'permission') {
        const d = e.data as { decision: string; tool_use_id?: string };
        if (d.decision === 'deny' && d.tool_use_id) this.hookDenied.add(d.tool_use_id);
      }
    });
  }

  private resetReason(): void {
    this.lastText = '';
    this.lastThinking = '';
    this.reasonUses = 0;
    this.answered = false;
  }

  map(message: SDKMessage): void {
    if (message.type !== 'stream_event') this.trace.emit('sdk.message', { message });

    switch (message.type) {
      case 'system':
        if (message.subtype === 'init') {
          this.trace.setSessionId(message.session_id);
          this.trace.emit('session.init', {
            session_id: message.session_id,
            model: message.model,
            claude_code_version: message.claude_code_version,
            api_key_source: message.apiKeySource,
            permission_mode: message.permissionMode,
            tools: message.tools,
            mcp_servers: message.mcp_servers.map((s) => ({ name: s.name, status: s.status })),
            skills: message.skills,
          });
        }
        return;

      case 'assistant': {
        // Claude Code runs tools while the response is still arriving, so results land between
        // its blocks (ADR-151). Only a new response is a new decision that needs a new reason.
        const id = message.message.id;
        if (this.answered && (!id || id !== this.responseId)) this.resetReason();
        this.responseId = id;
        for (const block of message.message.content) {
          if (block.type === 'text' && block.text.trim()) {
            this.lastText = block.text;
            this.reasonUses = 0;
            this.trace.emit('assistant.text', { text: block.text });
          } else if (block.type === 'thinking' && block.thinking.trim()) {
            this.lastThinking = block.thinking;
          } else if (block.type === 'tool_use') {
            this.toolStarted.set(block.id, Date.now());
            const input = block.input as Record<string, unknown> | undefined;
            const argReason = typeof input?.reason === 'string' ? input.reason : undefined;
            const textReason = extractReason(this.lastText);
            // Models with always-on thinking often reason there, not in visible text. The
            // summarized thinking is kept as a labeled fallback, not passed off as a stated reason.
            const thinkingReason = textReason ? undefined : firstSentences(this.lastThinking);
            // One stated reason covers every call in the same model response (parallel reads,
            // say). The first call gets it as 'preceding_text', later ones as 'shared'.
            const source = argReason
              ? 'arg'
              : textReason
                ? this.reasonUses++ === 0
                  ? 'preceding_text'
                  : 'shared'
                : thinkingReason
                  ? 'thinking'
                  : 'missing';
            const why = argReason ?? textReason ?? thinkingReason;
            this.trace.emit('tool.call', {
              tool_use_id: block.id,
              name: block.name,
              input: block.input,
              ...(why && { reason: why }),
              reason_source: source,
            });
          }
        }
        return;
      }

      case 'user': {
        // The next response needs its own reason; the rest of this one doesn't (see 'assistant').
        this.answered = true;
        const content = message.message.content;
        if (typeof content === 'string') return;
        for (const block of content) {
          if (block.type !== 'tool_result') continue;
          const startedAt = this.toolStarted.get(block.tool_use_id);
          this.trace.emit('tool.result', {
            tool_use_id: block.tool_use_id,
            is_error: Boolean(block.is_error),
            content: stringifyToolContent(block.content),
            ...(startedAt && { latency_ms: Date.now() - startedAt }),
          });
        }
        return;
      }

      case 'rate_limit_event': {
        const u = planUsageFromEvent(message.rate_limit_info);
        if (u) {
          savePlanUsage(u);
          this.trace.emit('usage.plan', {
            ...(u.fiveHour && { five_hour: u.fiveHour.utilization }),
            ...(u.week && { week: u.week.utilization }),
            ...(u.status && { status: u.status }),
          });
        }
        return;
      }

      case 'result': {
        this.resetReason();
        const u = message.usage;
        this.trace.emit('turn.end', {
          num_turns: message.num_turns,
          total_cost_usd: message.total_cost_usd,
          usage: {
            input_tokens: u.input_tokens,
            output_tokens: u.output_tokens,
            cache_read_input_tokens: u.cache_read_input_tokens,
            cache_creation_input_tokens: u.cache_creation_input_tokens,
          },
        });
        // Denials the SDK settled itself (deny rules, dontAsk). Hook denials are already traced
        // by the guard, with a better reason.
        for (const d of message.permission_denials) {
          if (this.hookDenied.has(d.tool_use_id)) continue;
          this.hookDenied.add(d.tool_use_id);
          this.trace.emit('permission', {
            tool: d.tool_name,
            tool_use_id: d.tool_use_id,
            decision: 'deny',
            mechanism: 'sdk',
            reason: 'denied by SDK permission rules (deny rule or dontAsk)',
          });
        }
        return;
      }
    }
  }
}

/** Prefers an explicit `Reason:` line; otherwise the last line of the preceding text. */
export function extractReason(text: string): string | undefined {
  const t = text.trim();
  if (!t) return undefined;
  const explicit = t.match(/^\s*reason:\s*(.+)$/im);
  const line = explicit?.[1] ?? t.split('\n').filter(Boolean).at(-1) ?? t;
  return line.trim().slice(0, 300);
}

function firstSentences(text: string, max = 300): string | undefined {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!t) return undefined;
  const cut = t.match(/^(.{20,}?[.!?])(\s|$)/)?.[1] ?? t;
  return cut.slice(0, max);
}

function stringifyToolContent(content: unknown): string {
  if (typeof content === 'string') return content.slice(0, MAX_RESULT_CHARS);
  if (!Array.isArray(content)) return '';
  return content
    .map((b: { type?: string; text?: string }) =>
      b.type === 'text' ? (b.text ?? '') : `[${b.type ?? 'block'}]`,
    )
    .join('\n')
    .slice(0, MAX_RESULT_CHARS);
}

/** The serializable parts of the options, so a trace shows exactly how the agent was set up. */
function snapshotOptions(o: Options): Record<string, unknown> {
  const sp = o.systemPrompt;
  return {
    model: o.model,
    ...(o.fallbackModel && { fallbackModel: o.fallbackModel }),
    cwd: o.cwd,
    tools: o.tools,
    allowedTools: o.allowedTools,
    disallowedTools: o.disallowedTools,
    permissionMode: o.permissionMode,
    settingSources: o.settingSources,
    skills: o.skills,
    plugins: o.plugins?.map((p) => p.path),
    maxTurns: o.maxTurns,
    maxBudgetUsd: o.maxBudgetUsd,
    effort: o.effort,
    mcpServers: o.mcpServers ? Object.keys(o.mcpServers) : [],
    hooks: o.hooks ? Object.keys(o.hooks) : [],
    systemPrompt:
      typeof sp === 'string'
        ? { type: 'custom', chars: sp.length }
        : sp && !Array.isArray(sp)
          ? { type: sp.type, ...('append' in sp && { appendChars: sp.append?.length ?? 0 }) }
          : undefined,
  };
}
