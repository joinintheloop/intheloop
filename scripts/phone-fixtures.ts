/**
 * Writes the companion protocol's fixtures to ios/Fixtures/ (ADR-040). The Swift tests decode
 * them; test/phone-protocol.test.ts checks they're current.
 *
 *   npx tsx scripts/phone-fixtures.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES } from '../src/phone/fixtures.js';
import { parseEnvelope } from '../src/phone/protocol.js';

const dir = join(import.meta.dirname, '..', 'ios', 'Fixtures');
mkdirSync(dir, { recursive: true });
for (const [name, env] of Object.entries(FIXTURES)) {
  if (!parseEnvelope(env)) throw new Error(`fixture ${name} doesn't match the protocol`);
  writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(env, null, 2)}\n`);
}
console.log(`wrote ${Object.keys(FIXTURES).length} fixtures to ${dir}`);
