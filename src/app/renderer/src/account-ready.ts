import type { AccountStatus } from '../../shared/ipc.js';

/**
 * What still stands between this Mac and a meeting, in the order to fix it. A meeting needs the
 * person's own Claude Code (ADR-021) and a way to pay for Claude (ADR-002); checking a key alone
 * let people reach "You're set" and then fail at Join.
 */
export type ClaudeBlock = 'install' | 'update' | 'connect' | 'sign-in';

export function claudeBlock(s: AccountStatus): ClaudeBlock | null {
  if (!s.claudeCode) return 'install';
  // Meetings may still work on an old one, but builds don't: stop here, not at a failed build.
  if (s.outdated) return 'update';
  if (s.mode === 'none') return 'connect';
  // Their own login was chosen, but Claude Code has never been set up here.
  if (s.mode === 'login' && !s.loginLikely) return 'sign-in';
  return null;
}

/** One line for each, said wherever the person is stopped. */
export const BLOCK_LINE: Record<ClaudeBlock, string> = {
  install: 'Install Claude Code (above) to continue.',
  update: 'Update Claude Code (above) to continue.',
  connect: 'Connect a key or your login to continue.',
  'sign-in':
    'Claude Code isn’t signed in on this Mac yet. Sign in with Claude (above), or use an API key.',
};
