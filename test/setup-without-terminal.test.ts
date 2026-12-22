import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BLOCK_LINE } from '../src/app/renderer/src/account-ready.js';
import { CLAUDE_CODE_INSTALL, OLDEST_CLAUDE_CODE } from '../src/core/runtime/claude-bin.js';

/** The handler for `method` in App.swift's `local(...)` switch. */
function handler(app: string, method: string): string {
  const from = app.slice(app.indexOf(`case "${method}":`));
  return from.slice(0, from.indexOf('\n    case "', 1));
}

/** B35: the app installs Claude Code and signs it in itself; Terminal is only the fallback. */
describe('Setup without Terminal (B35)', () => {
  const setup = readFileSync('mac/Sources/InLoop/ClaudeSetup.swift', 'utf8');
  const app = readFileSync('mac/Sources/InLoop/App.swift', 'utf8');
  const shell = readFileSync('mac/Sources/InLoop/WebShell.swift', 'utf8');
  const panel = readFileSync('src/app/renderer/src/Onboarding.tsx', 'utf8');

  it('bridges install, sign-in and cancel from the window to the shell', () => {
    expect(shell).toContain("installClaudeCode: () => call('account:install-claude')");
    expect(shell).toContain("signIn: () => call('account:sign-in')");
    expect(shell).toContain("cancelSignIn: () => call('account:cancel-sign-in')");
    expect(handler(app, 'account:install-claude')).toContain('ClaudeSetup.install');
    expect(handler(app, 'account:cancel-sign-in')).toContain('ClaudeSetup.cancelSignIn()');
  });

  it('chooses the login only after Claude Code says it signed in', () => {
    const signIn = handler(app, 'account:sign-in');
    expect(signIn).toContain('ClaudeSetup.signIn');
    // The failure reply returns before the mode changes.
    expect(signIn.indexOf('return reply(.failure')).toBeLessThan(
      signIn.indexOf('Account.mode = .login'),
    );
    const fn = setup.slice(setup.indexOf('static func signIn'));
    expect(fn).toContain('code == 0 && Account.claudeCodeSignedIn()');
  });

  it('knows the oldest Claude Code it works on, the same in both halves (ADR-148)', () => {
    const account = readFileSync('mac/Sources/InLoop/Account.swift', 'utf8');
    expect(account).toContain(`static let oldestClaudeCode = "${OLDEST_CLAUDE_CODE}"`);
    // "2.1.99" is older than "2.1.280": compared as numbers, not text.
    expect(account).toContain('compare(oldestClaudeCode, options: .numeric)');
    // An update that changed nothing says so, instead of asking for the same update again.
    expect(setup).toContain('Account.outdatedClaudeCode()');
  });

  it("runs Anthropic's own installer and Claude Code's own sign-in, with no terminal", () => {
    // The same installer the Terminal fallback shows.
    expect(setup).toContain(`static let installLine = "${CLAUDE_CODE_INSTALL}"`);
    expect(setup).toContain('curl -fsSL https://claude.ai/install.sh | /bin/bash');
    // A failed download fails the run instead of handing bash an empty script.
    expect(setup).toContain('set -o pipefail');
    expect(setup).toContain('["auth", "login", "--claudeai"]');
    expect(setup).toContain('p.standardInput = FileHandle.nullDevice');
  });

  it('never implements a login flow or reads Claude Code’s credentials (ADR-002)', () => {
    const code = setup.replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/oauth|credentials|SecItem|Keychain|access_token|setup-token/i);
  });

  it('offers Terminal only as the fallback, and says so nowhere else', () => {
    const guide = panel.slice(panel.indexOf('First, install Claude Code'));
    expect(guide.indexOf("? 'Installing Claude Code…'")).toBeLessThan(
      guide.indexOf('<CopyLine text={CLAUDE_CODE_INSTALL} />'),
    );
    expect(guide).toContain('(showTerminal || !acct.installClaudeCode) &&');
    expect(BLOCK_LINE['sign-in']).not.toMatch(/Terminal/);
    expect(BLOCK_LINE['sign-in']).toContain('Sign in with Claude');
  });
});
