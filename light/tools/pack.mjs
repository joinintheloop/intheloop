// Makes the zip the Chrome Web Store takes: `node light/tools/pack.mjs` writes
// light/dist/intheloop-chrome-<version>.zip. It is the extension folder with the manifest's `key`
// taken out: the key pins the unpacked extension's ID, and the store refuses an upload that
// carries one because it assigns its own. No dependencies; it uses the system's `zip`.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'intheloop-chrome-pack-'));
try {
  const staged = join(work, 'extension');
  cpSync(join(root, 'extension'), staged, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(staged, 'manifest.json'), 'utf8'));
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (manifest.version !== version) {
    throw new Error(`manifest.json says ${manifest.version}, package.json says ${version}`);
  }
  delete manifest.key;
  writeFileSync(join(staged, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const out = join(root, 'dist');
  mkdirSync(out, { recursive: true });
  const zip = join(out, `intheloop-chrome-${version}.zip`);
  rmSync(zip, { force: true });
  execFileSync('zip', ['-r', '-X', '-q', zip, '.', '-x', '.DS_Store', '*/.DS_Store'], {
    cwd: staged,
  });
  console.log(zip);
} finally {
  rmSync(work, { recursive: true, force: true });
}
