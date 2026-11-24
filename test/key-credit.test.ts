import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { friendlyError, NO_CREDIT_KEY_LINE } from '../src/app/shared/errors.js';
import { stoppedText } from '../src/service/service.js';

/** What Anthropic answers an account with no credit (HTTP 400, invalid_request_error). */
const NO_CREDIT =
  'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.';

describe('a new API key with no credit (B3)', () => {
  it('is caught at the key field: the shell asks for one token and looks for that answer', () => {
    const account = readFileSync('mac/Sources/InLoop/Account.swift', 'utf8');
    expect(account).toMatch(/static func outOfCredit\(/);
    expect(account).toMatch(/status == 400 && body\.range\(of: "credit balance"/);
    // The phrase the shell looks for is the one the window calls billing.
    expect(NO_CREDIT.toLowerCase()).toContain('credit balance');
    expect(friendlyError(NO_CREDIT).kind).toBe('billing');
    const app = readFileSync('mac/Sources/InLoop/App.swift', 'utf8');
    const setKey = app.slice(app.indexOf('case "account:set-key":'));
    // Saved first, so adding credit in the Console is all that's left; then checked.
    expect(setKey.indexOf('Account.saveKey(key)')).toBeLessThan(
      setKey.indexOf('Account.outOfCredit(key)'),
    );
    expect(setKey).toContain('status["noCredit"] = true');
  });

  it('says so in the Claude account panel, with where to add credit', () => {
    const panel = readFileSync('src/app/renderer/src/Onboarding.tsx', 'utf8');
    expect(panel).toContain('setNoCredit(s.noCredit === true)');
    expect(panel).toContain('{NO_CREDIT_KEY_LINE}');
    expect(NO_CREDIT_KEY_LINE).toMatch(/no credit/);
    expect(NO_CREDIT_KEY_LINE).toMatch(/Billing/);
    expect(NO_CREDIT_KEY_LINE).not.toMatch(/—/);
  });

  it('looks again when the window comes back, so the line goes once credit is added', () => {
    const panel = readFileSync('src/app/renderer/src/Onboarding.tsx', 'utf8');
    expect(panel).toMatch(/\.then\(\(r\) => setNoCredit\(r\.noCredit\)\)/);
    expect(readFileSync('mac/Sources/InLoop/WebShell.swift', 'utf8')).toContain(
      "checkCredit: () => call('account:credit')",
    );
    const app = readFileSync('mac/Sources/InLoop/App.swift', 'utf8');
    const credit = app.slice(app.indexOf('case "account:credit":'));
    expect(credit.slice(0, credit.indexOf('case "account:use-login":'))).toContain(
      'Account.outOfCredit(key)',
    );
  });

  it('says a build stopped for want of credit, not only that it stopped', () => {
    const text = stoppedText(`API Error: 400 ${NO_CREDIT}`, 2);
    expect(text).toMatch(/out of credit/);
    expect(text).toMatch(/The build stopped after 2 changes\.$/);
    // The others are as they were.
    expect(stoppedText('rate_limit: usage limit', 1)).toMatch(/^Claude reached its usage limit/);
    expect(stoppedText('something odd', 0)).toBe('The build stopped after 0 changes.');
  });
});
