import type {
  HookCallback,
  HookJSONOutput,
  PreToolUseHookInput,
  StopHookInput,
} from '@anthropic-ai/claude-agent-sdk';
import type { TraceWriter } from '../trace/writer.js';
import { checkGlobPattern, checkPath, checkReadRoot, type PathVerdict } from './paths.js';

/**
 * The guard hooks. `PreToolUse` runs before every other permission step and its deny holds in
 * every permission mode, which is why the guards live here rather than in `canUseTool` (which
 * is never consulted for pre-approved tools, and never at all in `dontAsk` mode). See ADR-003.
 */

export interface GuardConfig {
  role: string;
  projectRoot: string;
  /** Exact built-in tool names, plus MCP prefixes like `mcp__builder__`. */
  allowedTools: string[];
  /**
   * Folders outside the project it may read (never write): other moodboards' pictures, and
   * folders the person shared with the loop (ADR-110).
   */
  readRoots?: string[];
  trace: TraceWriter;
}

const deny = (reason: string): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: reason,
  },
});

export function isToolAllowed(name: string, allowed: string[]): boolean {
  return allowed.some((a) => (a.endsWith('__') ? name.startsWith(a) : name === a));
}

/** Decides one tool call. Exported separately so it can be tested without the SDK. */
export function decide(
  cfg: Omit<GuardConfig, 'trace'>,
  tool: string,
  input: unknown,
): PathVerdict | { ok: true } {
  if (!isToolAllowed(tool, cfg.allowedTools)) {
    return { ok: false, reason: `${tool} is not available to the ${cfg.role}` };
  }
  const i = (input ?? {}) as Record<string, unknown>;
  switch (tool) {
    case 'Read': {
      const path = String(i.file_path ?? '');
      const inside = checkPath(cfg.projectRoot, path, 'read');
      if (inside.ok || !cfg.readRoots?.length) return inside;
      return checkReadRoot(cfg.readRoots, path) ?? inside;
    }
    case 'Write':
    case 'Edit':
      return checkPath(cfg.projectRoot, String(i.file_path ?? ''), 'write');
    case 'NotebookEdit':
      return checkPath(cfg.projectRoot, String(i.notebook_path ?? ''), 'write');
    case 'Glob':
    case 'Grep': {
      let base =
        i.path === undefined ? undefined : checkPath(cfg.projectRoot, String(i.path), 'read');
      // A search pointed at a folder the person shared (its secrets are behind deny rules).
      if (base && !base.ok && cfg.readRoots?.length)
        base = checkReadRoot(cfg.readRoots, String(i.path), true) ?? base;
      if (base && !base.ok) return base;
      const glob = checkGlobPattern((tool === 'Glob' ? i.pattern : i.glob) as string | undefined);
      return glob ?? { ok: true };
    }
    default:
      // Skill and our own MCP tools. MCP tools validate their own arguments in their handlers.
      return { ok: true };
  }
}

export function guardHook(cfg: GuardConfig): HookCallback {
  return async (input) => {
    const pre = input as PreToolUseHookInput;
    const verdict = decide(cfg, pre.tool_name, pre.tool_input);
    cfg.trace.emit('permission', {
      tool: pre.tool_name,
      tool_use_id: pre.tool_use_id,
      decision: verdict.ok ? 'allow' : 'deny',
      mechanism: 'hook',
      reason: verdict.ok ? 'passed guard' : verdict.reason,
    });
    // Allow returns {} rather than 'allow', so deny rules later in the chain still apply.
    return verdict.ok ? {} : deny(verdict.reason);
  };
}

/**
 * Blocks a run from ending until its contract is met: at most `maxBlocks` times, so a confused
 * agent can't loop forever. The runner re-checks the contract after the run regardless, because
 * hooks don't fire when maxTurns cuts a run off.
 */
export function stopHook(opts: {
  trace: TraceWriter;
  check: (lastMessage: string) => Promise<string | undefined>;
  maxBlocks?: number;
}): HookCallback {
  let blocks = 0;
  const max = opts.maxBlocks ?? 1;
  return async (input) => {
    const stop = input as StopHookInput;
    if (blocks >= max) return {};
    const reason = await opts.check(stop.last_assistant_message ?? '');
    if (!reason) return {};
    blocks++;
    opts.trace.emit('hook', { event: 'Stop', decision: 'block', reason });
    return { decision: 'block', reason };
  };
}

/** Absolute-form deny rules: a second, declarative layer evaluated before mode and allow rules. */
export function denyRules(projectRoot: string, readRoots: string[] = []): string[] {
  const r = `/${projectRoot}`; // `//abs/path` anchors at the filesystem root
  return [
    `Edit(${r}/.claude/**)`,
    `Edit(${r}/.git/**)`,
    `Edit(${r}/CLAUDE.md)`,
    `Edit(${r}/plan.md)`,
    `Edit(${r}/feedback.md)`,
    `Edit(${r}/questions.md)`,
    `Edit(${r}/decisions.md)`,
    `Edit(${r}/sessions.json)`,
    `Edit(${r}/memory.md)`,
    `Edit(${r}/preferences.json)`,
    // Read rules also govern Grep and Glob, which search files the hook never sees by name.
    `Read(${r}/.env*)`,
    `Read(${r}/**/.env*)`,
    `Read(${r}/.git/**)`,
    `Read(${r}/.inloop/**)`,
    ...readRoots.flatMap(readRootDenyRules),
  ];
}

/**
 * A read-only root's own rules: nothing in it is written, and its keys, passwords and git
 * internals aren't read, by Read or by a Grep or Glob that never names the file (ADR-110).
 */
export function readRootDenyRules(root: string): string[] {
  const r = `/${root}`;
  return [
    `Edit(${r}/**)`,
    `Read(${r}/.env*)`,
    `Read(${r}/**/.env*)`,
    `Read(${r}/.git/**)`,
    `Read(${r}/**/.git/**)`,
    ...['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.config/gcloud'].flatMap((d) => [
      `Read(${r}/${d}/**)`,
      `Read(${r}/**/${d}/**)`,
    ]),
    ...[
      '.npmrc',
      '.netrc',
      '.pgpass',
      '.git-credentials',
      '.pypirc',
      '.dockercfg',
      '.terraformrc',
      'credentials.json',
      'credentials.tfrc.json',
      'application_default_credentials.json',
      'service-account*.json',
      'service_account*.json',
      'client_secret*.json',
      'id_rsa*',
      'id_ed25519*',
      'id_ecdsa*',
      'id_dsa*',
    ].flatMap((f) => [`Read(${r}/${f})`, `Read(${r}/**/${f})`]),
    ...['pem', 'p8', 'p12', 'pfx', 'keychain', 'keychain-db', 'kdbx'].map(
      (e) => `Read(${r}/**/*.${e})`,
    ),
  ];
}
