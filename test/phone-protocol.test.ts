import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURES } from '../src/phone/fixtures.js';
import { envelope, PHONE_METHODS, PROTOCOL, parseEnvelope } from '../src/phone/protocol.js';

describe('the companion protocol (ADR-040)', () => {
  it('accepts every fixture, and the checked-in copies are current', () => {
    for (const [name, env] of Object.entries(FIXTURES)) {
      expect(parseEnvelope(env), name).not.toBeNull();
      const disk = JSON.parse(
        readFileSync(join(import.meta.dirname, '..', 'ios', 'Fixtures', `${name}.json`), 'utf8'),
      );
      expect(
        disk,
        `ios/Fixtures/${name}.json is stale: run npx tsx scripts/phone-fixtures.ts`,
      ).toEqual(env);
    }
  });

  it('refuses what the phone may not ask, and malformed envelopes, without throwing', () => {
    const call = (method: string) => ({
      v: PROTOCOL,
      id: 'x',
      ts: 1,
      from: 'phone',
      body: { kind: 'call', method, args: [] },
    });
    expect(parseEnvelope(call('work:note'))).not.toBeNull();
    // Mac only, even with the phone doing everything else (ADR-067): developer tools, the
    // account, pairing and Connect, and reading past work's folders (one run at a time).
    for (const m of [
      'connectors:list',
      'trace:promote',
      'trace:runs',
      'phone:pair',
      'phone:rename',
      'connect:set',
      'connect:approve',
      'pastwork:read',
      'me:set',
      'work:preview',
    ])
      expect(parseEnvelope(call(m))).toBeNull();
    for (const bad of [null, 'x', 42, {}, { v: 1 }, { ...call('work:note'), v: 3 }])
      expect(parseEnvelope(bad)).toBeNull();
    expect(PHONE_METHODS).toContain('projects:create');
  });

  it('makes time-ordered unique ids', () => {
    const a = envelope(
      'mac',
      { kind: 'hello', mac: 'm', protocol: PROTOCOL, capabilities: [] },
      1000,
    );
    const b = envelope(
      'mac',
      { kind: 'hello', mac: 'm', protocol: PROTOCOL, capabilities: [] },
      2000,
    );
    expect(a.id < b.id).toBe(true);
    expect(new Set(Array.from({ length: 200 }, () => envelope('phone', a.body).id)).size).toBe(200);
  });
});
