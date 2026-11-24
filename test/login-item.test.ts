import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loginItemChecked, loginItemNote } from '../src/app/shared/login-item.js';

describe('Open at login (B9)', () => {
  it('is off until the person turns it on', () => {
    expect(loginItemChecked(null)).toBe(false);
    expect(loginItemChecked({ on: false, approval: false })).toBe(false);
    expect(loginItemNote({ on: false, approval: false })).toMatch(
      /^Open In the Loop when you log in/,
    );
  });

  it('reads as on when it is on, or waiting on macOS to allow it', () => {
    expect(loginItemChecked({ on: true, approval: false })).toBe(true);
    expect(loginItemNote({ on: true, approval: false })).toMatch(
      /^In the Loop opens when you log in/,
    );
    expect(loginItemChecked({ on: false, approval: true })).toBe(true);
    expect(loginItemNote({ on: false, approval: true })).toMatch(/Login Items/);
  });

  it('has no em dashes in what it says', () => {
    for (const s of [
      null,
      { on: true, approval: false },
      { on: false, approval: true },
      { on: false, approval: false },
    ])
      expect(loginItemNote(s)).not.toMatch(/—/);
  });

  it('is wired through the Mac shell, and the app never turns it on by itself', () => {
    const shell = readFileSync('mac/Sources/InLoop/WebShell.swift', 'utf8');
    for (const m of ['app:login-item', 'app:set-login-item', 'app:login-item-settings'])
      expect(shell).toContain(`'${m}'`);
    const app = readFileSync('mac/Sources/InLoop/App.swift', 'utf8');
    for (const m of ['app:login-item', 'app:set-login-item', 'app:login-item-settings'])
      expect(app).toContain(`case "${m}":`);
    // Only the switch registers it: nothing at launch does.
    const callers = ['App.swift', 'WebShell.swift', 'Service.swift', 'Voice.swift']
      .map((f) => readFileSync(`mac/Sources/InLoop/${f}`, 'utf8'))
      .join('\n');
    expect(callers).not.toMatch(/SMAppService\.mainApp\.register/);
    expect((callers.match(/LoginItem\.set\(/g) ?? []).length).toBe(1);
  });
});
