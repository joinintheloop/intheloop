import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** B14: Connect Claude's install line has Open Terminal beside Copy the line. */
describe('Open Terminal beside the install line (B14)', () => {
  it('is offered next to the line, where the shell can open Terminal', () => {
    const panel = readFileSync('src/app/renderer/src/Onboarding.tsx', 'utf8');
    const guide = panel.slice(panel.indexOf('First, install Claude Code'));
    expect(guide.indexOf('<CopyLine text={CLAUDE_CODE_INSTALL} />')).toBeLessThan(
      guide.indexOf('<OpenTerminal open={api.app.openTerminal} />'),
    );
    expect(guide).toContain('api.app?.openTerminal &&');
  });

  it('is wired through the Mac shell, and only opens Terminal (never types into it)', () => {
    expect(readFileSync('mac/Sources/InLoop/WebShell.swift', 'utf8')).toContain(
      "openTerminal: () => call('app:open-terminal')",
    );
    const app = readFileSync('mac/Sources/InLoop/App.swift', 'utf8');
    const handler = app.slice(app.indexOf('case "app:open-terminal":'));
    const body = handler.slice(0, handler.indexOf('\n    case "'));
    expect(body).toContain('/System/Applications/Utilities/Terminal.app');
    expect(body).toContain('openApplication(at: terminal');
    expect(body).not.toMatch(/osascript|AppleScript|do script/i);
  });
});
