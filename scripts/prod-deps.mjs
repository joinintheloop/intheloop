// Prints the folders (relative to the repo) of a package and everything it depends on at run
// time, for copying into the packaged app. Usage: node scripts/prod-deps.mjs <package>...
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const root = process.cwd();
const seen = new Set();
function find(name, from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const p = join(dir, 'node_modules', name);
    if (existsSync(join(p, 'package.json'))) return p;
    if (dir === root || dir === dirname(dir)) return undefined;
  }
}
function walk(dir) {
  if (seen.has(dir)) return;
  seen.add(dir);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
    const d = find(dep, dir);
    if (d) walk(d);
  }
}
for (const name of process.argv.slice(2)) {
  const d = find(name, root);
  if (!d) throw new Error(`not installed: ${name}`);
  walk(d);
}
for (const d of [...seen].sort()) console.log(relative(root, d));
