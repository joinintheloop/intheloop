// Fails if a package that ships in the app is under a copyleft licence (GPL, LGPL, AGPL), so
// the MIT app can't quietly pick one up through a dependency (ADR-020). Usage:
//   node scripts/license-check.mjs <node_modules dir>
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
if (!root || !existsSync(root)) throw new Error(`usage: license-check.mjs <node_modules dir>`);

const found = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const p = join(dir, name);
    if (name.startsWith('@')) {
      walk(p);
      continue;
    }
    const pkg = join(p, 'package.json');
    if (!existsSync(pkg)) continue;
    const j = JSON.parse(readFileSync(pkg, 'utf8'));
    const lic =
      typeof j.license === 'string'
        ? j.license
        : (j.license?.type ?? JSON.stringify(j.licenses ?? 'unknown'));
    found.push({ name: j.name ?? name, lic });
    if (existsSync(join(p, 'node_modules'))) walk(join(p, 'node_modules'));
  }
}
walk(root);
// Any spelling: GPL-3.0, GPLv3, LGPL-2.1+, AGPL-3.0-only, "GNU General Public License".
const bad = found.filter((f) => /GPL|GNU (Lesser |Affero )?General Public/i.test(f.lic));
for (const f of bad) console.error(`copyleft: ${f.name} (${f.lic})`);
console.log(`${found.length} packages checked, ${bad.length} copyleft`);
process.exit(bad.length ? 1 : 0);
