import { z } from 'zod';
import { decide } from '../../guards/hooks.js';
import type { TraceWriter } from '../../trace/writer.js';
import { argsKey, type HostProviderId, type HostTool, type ToolLedger } from '../host-provider.js';

/** Gemini's function declaration, with the schema as JSON Schema (`parametersJsonSchema`). */
export interface FunctionDeclaration {
  name: string;
  description: string;
  parametersJsonSchema: Record<string, unknown>;
}

export interface ToolOutcome {
  text: string;
  isError: boolean;
  /** Already run for this input; this is the first run's result. */
  duplicate?: boolean;
}

const MAX_RESULT_CHARS = 4000;
/** Tool names in the trace match the Claude host's, so every reader sees one shape. */
const PREFIX = 'mcp__host__';

/**
 * Runs the host's tools for a provider that doesn't run them itself (ADR-097): the same tool
 * definitions as the Claude host's MCP server (host-tools.ts), the same guard (`decide`, the
 * PreToolUse hook's own function), the same argument checks (zod) and the same trace events
 * (`permission`, `tool.call`, `tool.result`). Each call is owned by the provider that made it and
 * runs at most once per input (`ToolLedger`).
 */
export class ToolDispatcher {
  private n = 0;
  private byName: Map<string, HostTool>;

  constructor(
    private o: {
      tools: HostTool[];
      root: string;
      trace: TraceWriter;
      ledger: ToolLedger;
      provider: HostProviderId;
    },
  ) {
    this.byName = new Map(o.tools.map((t) => [t.name, t]));
  }

  get names(): string[] {
    return [...this.byName.keys()];
  }

  /** Declarations for the tools offered now (all of them, or those named). */
  declarations(only?: Set<string>): FunctionDeclaration[] {
    return [...this.byName.values()]
      .filter((t) => !only || only.has(t.name))
      .map((t) => ({
        name: t.name,
        description: t.description,
        parametersJsonSchema: jsonSchema(t.inputSchema as z.ZodRawShape),
      }));
  }

  async run(
    call: { name: string; args: unknown; id?: string },
    input: string,
    offered?: Set<string>,
  ): Promise<ToolOutcome & { id: string }> {
    const { trace, ledger, provider } = this.o;
    const id = call.id ?? `${provider}_call_${++this.n}`;
    const traced = `${PREFIX}${call.name}`;
    const args = (call.args ?? {}) as Record<string, unknown>;
    const reason = typeof args.reason === 'string' ? args.reason : undefined;
    trace.emit('tool.call', {
      tool_use_id: id,
      name: traced,
      input: args,
      ...(reason && { reason }),
      reason_source: reason ? 'arg' : 'missing',
    });
    const started = Date.now();
    const done = (o: ToolOutcome) => {
      trace.emit('tool.result', {
        tool_use_id: id,
        is_error: o.isError,
        content: o.text.slice(0, MAX_RESULT_CHARS),
        latency_ms: Date.now() - started,
      });
      return { ...o, id };
    };

    const key = argsKey(call.name, args);
    const before = ledger.find(input, key);
    if (before) {
      trace.emit('host.duplicate', { name: call.name, from: before.provider, input });
      return done({ text: before.text, isError: before.isError, duplicate: true });
    }

    const verdict = decide(
      { role: 'host', projectRoot: this.o.root, allowedTools: [PREFIX] },
      traced,
      args,
    );
    trace.emit('permission', {
      tool: traced,
      tool_use_id: id,
      decision: verdict.ok ? 'allow' : 'deny',
      mechanism: 'hook',
      reason: verdict.ok ? 'passed guard' : verdict.reason,
    });
    const record = (o: ToolOutcome) => {
      ledger.record({ input, provider, name: call.name, args, key, ...o });
      return done(o);
    };
    if (!verdict.ok) return done({ text: verdict.reason, isError: true });
    const tool = this.byName.get(call.name);
    if (!tool || (offered && !offered.has(call.name)))
      return done({ text: `${call.name} isn't available right now.`, isError: true });
    const parsed = z.object(tool.inputSchema as z.ZodRawShape).safeParse(args);
    if (!parsed.success)
      return done({
        text: `Invalid arguments for ${call.name}: ${parsed.error.issues
          .map((i) => `${i.path.join('.') || '(args)'}: ${i.message}`)
          .join('; ')}`,
        isError: true,
      });
    try {
      const r = await tool.handler(parsed.data, {});
      const text = (r.content ?? [])
        .map((b) =>
          b.type === 'text'
            ? b.text
            : // No picture leaves the Mac for a third-party host (ADR-097).
              '[a picture, not shown to this host]',
        )
        .join('\n');
      return record({ text, isError: Boolean(r.isError) });
    } catch (err) {
      return record({ text: `${call.name} failed: ${(err as Error).message}`, isError: true });
    }
  }
}

/** A zod raw shape as plain JSON Schema for Gemini's `parametersJsonSchema`. */
export function jsonSchema(shape: z.ZodRawShape): Record<string, unknown> {
  const s = z.toJSONSchema(z.object(shape), { unrepresentable: 'any', io: 'input' }) as Record<
    string,
    unknown
  >;
  delete s.$schema;
  return s;
}
