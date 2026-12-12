// Cuts the standalone repository from this folder: `node light/tools/export.mjs <target-dir>`.
// The target gets everything a stranger needs and nothing from the Mac app: the command, the
// server, the extension, the README and licence, and the server's test with its path fixed. It
// only writes files; making the repository and pushing it is a separate, deliberate step.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2] && resolve(process.argv[2]);
if (!target) {
  console.error('Usage: node light/tools/export.mjs <target-dir>');
  process.exit(1);
}
if (existsSync(target) && readdirSync(target).some((name) => name !== '.git')) {
  console.error(`${target} isn't empty. Point this at a new folder or a fresh clone.`);
  process.exit(1);
}
mkdirSync(target, { recursive: true });

for (const name of [
  'bin',
  'server',
  'extension',
  'demo',
  'media',
  'README.md',
  'LICENSE',
  'STORE.md',
]) {
  cpSync(join(root, name), join(target, name), { recursive: true });
}
// Of the tools, only the store zip stands alone (the icons need the monorepo's Playwright).
cpSync(join(root, 'tools/pack.mjs'), join(target, 'tools/pack.mjs'));

// On its own the package also carries what the monorepo gave it: the test runner.
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
pkg.scripts = { ...pkg.scripts, test: 'vitest run' };
pkg.devDependencies = { vitest: '^5.0.5' };
writeFileSync(join(target, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

const test = readFileSync(join(root, '../test/light-channel.test.ts'), 'utf8');
mkdirSync(join(target, 'test'), { recursive: true });
writeFileSync(
  join(target, 'test/channel.test.ts'),
  test
    .replaceAll('light/server/channel.mjs', 'server/channel.mjs')
    .replaceAll('light/bin/hook.mjs', 'bin/hook.mjs'),
);
writeFileSync(
  join(target, 'test/review.test.ts'),
  readFileSync(join(root, '../test/light-review.test.ts'), 'utf8')
    .replaceAll('../light/server/', '../server/')
    .replaceAll("'light/server/", "'server/")
    .replaceAll("'light/bin/", "'bin/"),
);
writeFileSync(
  join(target, 'test/later.test.ts'),
  readFileSync(join(root, '../test/light-later.test.ts'), 'utf8')
    .replaceAll('../light/server/', '../server/')
    .replaceAll('../light/bin/', '../bin/')
    .replaceAll("'light/server/", "'server/")
    .replaceAll("'light/bin/", "'bin/"),
);
writeFileSync(join(target, '.gitignore'), 'node_modules/\ndist/\n.DS_Store\n');
console.log(`Wrote the standalone repository to ${target}`);
