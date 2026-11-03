/**
 * Writes Connect's shared crypto vectors to ios/Fixtures/crypto/ (ADR-041). The Swift
 * CryptoVectorTests open them; test/phone-crypto.test.ts checks they're current.
 *
 *   npx tsx scripts/crypto-vectors.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hkdfVectors, rejectVectors, sealVectors } from '../src/phone/crypto-vectors.js';

const dir = join(import.meta.dirname, '..', 'ios', 'Fixtures', 'crypto');
mkdirSync(dir, { recursive: true });
const files = { hkdf: hkdfVectors(), seal: sealVectors(), reject: rejectVectors() };
for (const [name, v] of Object.entries(files))
  writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(v, null, 2)}\n`);
console.log(`wrote ${Object.keys(files).length} vector files to ${dir}`);
