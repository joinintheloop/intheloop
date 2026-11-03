import { describe, expect, it } from 'vitest';
import {
  ago,
  bannerLine,
  codeLeft,
  connectLine,
  phoneLine,
  qrPath,
} from '../src/app/renderer/src/phone-logic.js';

const NOW = Date.parse('2026-10-31T12:00:00Z');
const earlier = (ms: number) => new Date(NOW - ms).toISOString();
const phone = { id: '3f9a2c1e', name: 'Jack’s iPhone', pairedAt: earlier(0), away: false };

describe('the phone’s words in the Mac window', () => {
  it('says how long ago, briefly', () => {
    expect(ago(earlier(20_000), NOW)).toBe('just now');
    expect(ago(earlier(2 * 60_000), NOW)).toBe('2 min ago');
    expect(ago(earlier(60 * 60_000), NOW)).toBe('an hour ago');
    expect(ago(earlier(5 * 3600_000), NOW)).toBe('5 hours ago');
    expect(ago(earlier(26 * 3600_000), NOW)).toBe('yesterday');
    expect(ago(earlier(3 * 86400_000), NOW)).toBe('3 days ago');
    expect(ago(undefined, NOW)).toBe('');
  });

  it('says whether each phone is here, and where it works', () => {
    expect(phoneLine({ ...phone, connected: true, away: true }, true, NOW)).toBe(
      'Connected · On Wi-Fi and away from home',
    );
    expect(
      phoneLine({ ...phone, connected: false, lastSeen: earlier(3 * 60_000) }, false, NOW),
    ).toBe('Last seen 3 min ago · On Wi-Fi');
    // Paired before Connect was on: it says how to get it away from home too.
    expect(phoneLine({ ...phone, connected: false }, true, NOW)).toMatch(/Pair it again/);
    expect(phoneLine({ ...phone, id: 'c:uid', connected: false, away: true }, true, NOW)).toBe(
      'Away from home, through Connect',
    );
  });

  it('says what Connect is doing', () => {
    expect(connectLine({ on: false, running: false }, NOW)).toBe('');
    expect(connectLine({ on: false, running: false, busy: 'on' }, NOW)).toBe('Turning Connect on…');
    expect(connectLine({ on: true, running: true, lastSync: earlier(120_000) }, NOW)).toBe(
      'Connect on · last sync 2 min ago',
    );
    expect(connectLine({ on: true, running: false, problem: 'Can’t reach it.' }, NOW)).toBe(
      'Connect on · Can’t reach it.',
    );
    expect(connectLine({ on: true, running: false }, NOW)).toBe('Connect on · starting…');
  });

  it('says how long a code works, and which meeting is on the phone', () => {
    expect(codeLeft(NOW + 9.5 * 60_000, NOW)).toBe('for 10 more minutes');
    expect(codeLeft(NOW + 30_000, NOW)).toBe('for about a minute more');
    expect(bannerLine({ project: 'crumb', title: 'Crumb and Co' })).toBe(
      'Crumb and Co · Claude’s voice is off on the Mac',
    );
    expect(bannerLine({ project: 'crumb' })).toMatch(/^crumb · /);
  });
});

describe('the pairing QR code', () => {
  it('draws a whole code with its quiet zone, big enough for a pairing link', () => {
    const link = `inloop://pair?mac=Jacks-MacBook-Pro&hosts=192.168.1.24&port=47930&id=3f9a2c1e&secret=${'x'.repeat(43)}&cu=${'u'.repeat(28)}&cm=${'m'.repeat(24)}&ci=${'i'.repeat(43)}&ck=${'k'.repeat(43)}&cx=1793000000000`;
    const { size, d } = qrPath(link);
    // Version 2+ codes are 25+ modules; four modules of quiet zone each side.
    expect(size).toBeGreaterThanOrEqual(25 + 8);
    expect((size - 8 - 17) % 4).toBe(0);
    // The three finder patterns' top rows start where they should (inside the quiet zone).
    expect(d.startsWith('M4 4h7v1h-7z')).toBe(true);
    expect(d).toContain(`M${size - 11} 4h7v1h-7z`);
    // The same text always makes the same code.
    expect(qrPath(link).d).toBe(d);
  });
});
