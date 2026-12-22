import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * The packaged app runs the person's own Claude Code, not a copy of it (ADR-021): Claude Code is
 * Anthropic's software, so the DMG doesn't redistribute it. These are the places its installers
 * put it. Keep in step with `Account.claudeCode()` in the Mac shell.
 */
export function claudeCodeCandidates(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string[] {
  return [
    env.INLOOP_CLAUDE_BIN,
    join(home, '.local/bin/claude'), // the native installer (claude.ai/install.sh)
    join(home, '.claude/local/claude'), // older local installs
    '/opt/homebrew/bin/claude', // Homebrew, or npm -g on Apple silicon
    '/usr/local/bin/claude', // Homebrew or npm -g on Intel
    ...(env.PATH ?? '').split(delimiter).map((d) => d && join(d, 'claude')),
  ].filter((p): p is string => !!p);
}

export function findClaudeCode(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string | undefined {
  return claudeCodeCandidates(env, home).find((p) => {
    try {
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * The oldest Claude Code the app works on (ADR-148), measured with `scripts/claude-code-floor.ts`:
 * before 2.1.280 a meeting runs, but the builder's model is refused, so every build fails. Raise
 * it when a default model or the Agent SDK needs more. Keep in step with
 * `Account.oldestClaudeCode` in the Mac shell (a test checks).
 */
export const OLDEST_CLAUDE_CODE = '2.1.280';

export const CLAUDE_CODE_INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash';

/**
 * Which Claude Code a run uses. The packaged app sets INLOOP_OWN_CLAUDE and must find the
 * person's install; development falls back to the copy the SDK package brings (undefined).
 */
export function claudeCodeForRun(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string | undefined {
  if (env.INLOOP_OWN_CLAUDE !== '1') return env.INLOOP_CLAUDE_BIN || undefined;
  const bin = findClaudeCode(env, home);
  if (!bin) {
    throw new Error(
      `Claude Code isn't installed on this Mac. Install it with \`${CLAUDE_CODE_INSTALL}\`, then try again.`,
    );
  }
  return bin;
}
