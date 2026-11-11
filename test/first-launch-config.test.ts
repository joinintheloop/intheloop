import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/core/config.js';
import { tmp } from './helpers.js';

// The service reads config.json at every start. A file cut off by a full disk or a crash used to
// stop it starting for good ("Lost the connection", and Restart failed again).
describe('a damaged settings file', () => {
  const prev = process.env.INLOOP_HOME;
  afterEach(() => {
    if (prev === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = prev;
  });

  for (const [what, body] of [
    ['cut off halfway', '{"voice": {"claude": "af_he'],
    ['empty', ''],
    ['the wrong shape', '{"voice": "loud"}'],
  ] as const) {
    it(`${what}: set aside, and the app runs on its defaults`, () => {
      const home = tmp();
      process.env.INLOOP_HOME = home;
      writeFileSync(join(home, 'config.json'), body);
      const config = loadConfig();
      expect(config.voice.claude).toBeTruthy();
      expect(existsSync(join(home, 'config.json'))).toBe(false);
      expect(readdirSync(home).some((f) => f.startsWith('config.json.broken-'))).toBe(true);
    });
  }
});
