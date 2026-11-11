import type { AccountStatus } from '../../shared/ipc.js';

/**
 * What still stands between this Mac and a meeting, in the order to fix it. A meeting needs the
 * person's own Claude Code (ADR-021) and a way to pay for Claude (ADR-002); checking a key alone
 * let people reach "You're set" and then fail at Join.
 */
export type ClaudeBlock = 'install' | 'connect' | 'sign-in';

export function claudeBlock(s: AccountStatus): ClaudeBlock | null {
  if (!s.claudeCode) return 'install';
  if (s.mode === 'none') return 'connect';
  // Their own login was chosen, but Claude Code has never been set up here.
  if (s.mode === 'login' && !s.loginLikely) return 'sign-in';
  return null;
}

/** One line for each, said wherever the person is stopped. */
export const BLOCK_LINE: Record<ClaudeBlock, string> = {
  install: 'Install Claude Code (above) to continue.',
  connect: 'Connect a key or your login to continue.',
  'sign-in':
    'Claude Code isn’t signed in on this Mac yet. Open Terminal, type claude and press Return to sign in, or use an API key.',
};
