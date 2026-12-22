import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { authEnv } from '../auth.js';
import { ANY_CLAUDE_CODE } from '../runtime/claude.js';
import { claudeCodeForRun } from '../runtime/claude-bin.js';

/**
 * The person's own connectors (Google Drive, Slack, Gmail…), reached through their own Claude
 * Code (ADR-022). The app adds no integrations of its own: whatever someone has connected in
 * Claude is what the app can use.
 *
 * This session never runs a model turn. It starts Claude Code with no tools and no prompt, and
 * calls connector tools over the SDK's control channel (`mcp_call`), so a call costs nothing,
 * passes the app's content through exactly, and no model ever holds these tools.
 */

export interface ConnectorServer {
  name: string;
  /** connected, pending, needs-auth, failed, disabled */
  status: string;
  /** Full tool names, as `call` takes them: `mcp__claude_ai_Google_Drive__create_file`. */
  tools: string[];
}

export interface Connectors {
  servers(): Promise<ConnectorServer[]>;
  /** Calls one tool, e.g. `mcp__claude_ai_Google_Drive__create_file`. Rejects with its error. */
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
  close(): void;
}

interface ControlQuery {
  request?: (req: Record<string, unknown>) => Promise<unknown>;
  mcpServerStatus(): Promise<
    { name: string; status: string; tools?: { name: string }[]; scope?: string }[]
  >;
  close(): void;
  [Symbol.asyncIterator](): AsyncIterator<unknown>;
}

export const CONNECTOR_SETTLE_MS = 15_000;
/** The longest one connector call may take (a big deck is one Slides batch). */
export const CONNECTOR_CALL_MS = 90_000;

/** Rejects if `p` hasn't settled in time, so a stalled request can't hold the session open. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} didn't answer in time.`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function openConnectors(
  opts: { env?: NodeJS.ProcessEnv; callMs?: number; query?: typeof query } = {},
): Connectors {
  let release!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });
  // A prompt that never sends anything: the session stays open until close(), with no turn.
  async function* nothing(): AsyncGenerator<SDKUserMessage> {
    await held;
    yield* [];
  }
  const bin = claudeCodeForRun(opts.env);
  const q = (opts.query ?? query)({
    prompt: nothing(),
    options: {
      tools: [],
      settingSources: [],
      persistSession: false,
      // Connectors need the person's claude.ai login, whatever runs the meetings: no model turn
      // happens here, so nothing is billed either way.
      env: authEnv({ mode: 'inherit-local-cli' }, opts.env),
      ...ANY_CLAUDE_CODE,
      settings: { syncClaudeAiSkills: false, syncClaudeAiPlugins: false },
      ...(bin && { pathToClaudeCodeExecutable: bin }),
    },
  }) as unknown as ControlQuery;
  // Drain messages so the session keeps going; nothing in them matters here.
  void (async () => {
    try {
      for await (const _ of q) {
      }
    } catch {}
  })();

  return {
    async servers() {
      // claude.ai connectors are fetched and connected a few seconds after the session starts:
      // first the list is empty, then they show as pending, then connected.
      const until = Date.now() + CONNECTOR_SETTLE_MS;
      for (;;) {
        const list = await within(
          q.mcpServerStatus(),
          Math.max(until - Date.now(), 2000),
          'Claude Code',
        );
        const settled = list.length > 0 && !list.some((s) => s.status === 'pending');
        if (settled || Date.now() > until) {
          return list.map((s) => ({
            name: s.name,
            status: s.status,
            tools: (s.tools ?? []).map((t) => toolName(s.name, t.name)),
          }));
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    },
    async call(tool, args) {
      if (typeof q.request !== 'function') {
        throw new Error('This version of Claude Code can’t call connectors directly. Update it.');
      }
      const res = (await within(
        q.request({ subtype: 'mcp_call', tool, arguments: args, result_not_for_model: true }),
        opts.callMs ?? CONNECTOR_CALL_MS,
        'The connector',
      )) as { response?: unknown };
      return toolResult(res.response ?? res);
    },
    close() {
      release();
      q.close();
    },
  };
}

/** A tool's result: its structured content, else its text (parsed when it's JSON). */
export function toolResult(r: unknown): unknown {
  const o = (r ?? {}) as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { type: string; text?: string }[];
  };
  const text = (o.content ?? [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('\n')
    .trim();
  if (o.isError) throw new Error(text || 'The connector reported an error.');
  if (o.structuredContent !== undefined) return o.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Claude Code's name for a server's tool: other characters in the server name become `_`. */
export const toolName = (server: string, tool: string) =>
  tool.startsWith('mcp__') ? tool : `mcp__${server.replace(/[^a-zA-Z0-9_-]/g, '_')}__${tool}`;

/** A friendly name for a connector server: "claude.ai Google Drive" → "Google Drive". */
export const connectorLabel = (name: string) => name.replace(/^claude\.ai\s+/i, '');
