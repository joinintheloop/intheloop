// Writes one file with the licence text of every package bundled into the app's own code (the
// service and the window). esbuild and Vite fold these packages in, so their own LICENSE files
// aren't in the app, and Apache-2.0 and MIT ask for the text to go with the binary (#214).
// Fails, writing nothing, when a bundled package has no licence text to ship.
//
//   node scripts/bundled-licenses.mjs <out file> <inputs.json>...
//
// An inputs file is an esbuild metafile ({ "inputs": { "<path>": … } }, paths relative to the
// current folder) or a JSON list of module ids (the window's, written by electron.vite.config.ts).
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// Licences whose text names no copyright holder, so the standard text is the whole of it. Only
// these may stand in for a package that ships no licence file (Firebase's packages ship none).
const STANDARD = new Map([['Apache-2.0', join(here, 'licenses/Apache-2.0.txt')]]);
// A package that ships no licence file and whose licence names a holder gets its text here, written
// from the package's own source header: scripts/licenses/packages/<name, / as __>@<version>.txt.
// Keyed by version, so a new release is checked again by hand before it ships.
const kept = (name, version) =>
  join(here, 'licenses/packages', `${name.replace('/', '__')}@${version}.txt`);
const LICENCE_FILE = /^(licen[cs]e|copying|notice)([._-].*)?$/i;

// node_modules/<name> folders the given module paths come from.
export function packageDirs(paths, cwd = process.cwd()) {
  const dirs = new Set();
  for (const raw of paths) {
    // Vite's ids can start with \0 (a plugin's virtual module) and end in ?query.
    const path = raw.replace(/^\0+/, '').split('?')[0];
    const at = path.lastIndexOf('node_modules/');
    if (at < 0) continue;
    const parts = path.slice(at + 'node_modules/'.length).split('/');
    const name = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    dirs.add(resolve(cwd, path.slice(0, at), 'node_modules', name));
  }
  return [...dirs];
}

function licenceOf(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  return (pkg.licenses ?? []).map((l) => l.type ?? l).join(' OR ') || 'unknown';
}

// The text to ship, and the packages that have none.
export function collect(dirs) {
  const entries = new Map();
  const missing = [];
  for (const dir of dirs) {
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) {
      missing.push(`${dir} (no package.json)`);
      continue;
    }
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    const name = pkg.name ?? dir.split('node_modules/').pop();
    const key = `${name}@${pkg.version}`;
    if (entries.has(key)) continue;
    const licence = licenceOf(pkg);
    const files = readdirSync(dir)
      .filter((file) => LICENCE_FILE.test(file) && statSync(join(dir, file)).isFile())
      .sort(
        (a, b) => Number(/^notice/i.test(a)) - Number(/^notice/i.test(b)) || a.localeCompare(b),
      );
    const parts = files.map(
      (file) => `--- ${file}\n${readFileSync(join(dir, file), 'utf8').trim()}`,
    );
    if (!files.some((file) => !/^notice/i.test(file))) {
      if (existsSync(kept(name, pkg.version))) {
        parts.unshift(
          `--- The package ships no licence file; its ${licence} licence, from its source:\n${readFileSync(kept(name, pkg.version), 'utf8').trim()}`,
        );
      } else if (!STANDARD.has(licence)) {
        missing.push(`${key} (${licence}, no licence file)`);
        continue;
      } else {
        parts.unshift(
          `--- The package ships no licence file; the standard ${licence} text:\n${readFileSync(STANDARD.get(licence), 'utf8').trim()}`,
        );
      }
    }
    entries.set(
      key,
      `${'='.repeat(80)}\n${name} ${pkg.version} (${licence})\n\n${parts.join('\n\n')}\n`,
    );
  }
  const text = [...entries.keys()]
    .sort((a, b) => a.localeCompare(b))
    .map((key) => entries.get(key))
    .join('\n');
  return { text, count: entries.size, missing };
}

function inputsOf(file) {
  const json = JSON.parse(readFileSync(file, 'utf8'));
  return Array.isArray(json) ? json : Object.keys(json.inputs ?? {});
}

// Node runs the real path of a script reached through a symlink, so compare real paths.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [out, ...inputs] = process.argv.slice(2);
  if (!out || inputs.length === 0) {
    throw new Error('usage: bundled-licenses.mjs <out file> <inputs.json>...');
  }
  const { text, count, missing } = collect(packageDirs(inputs.flatMap(inputsOf)));
  if (missing.length) {
    for (const what of missing) console.error(`no licence text: ${what}`);
    process.exit(1);
  }
  writeFileSync(
    out,
    `Licences of the packages bundled into In the Loop's own code (the service and the window).\nPackages that ship in Resources/service/node_modules keep their own licence files there.\n\n${text}`,
  );
  console.log(`${count} bundled packages, licence texts in ${out}`);
}
