// The packaged app's licence file for packages bundled into its own code (#214).
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = 'scripts/bundled-licenses.mjs';
let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'inloop-bundled-lic-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const pkg = (path: string, json: Record<string, unknown>, files: Record<string, string> = {}) => {
  mkdirSync(join(dir, path), { recursive: true });
  writeFileSync(join(dir, path, 'package.json'), JSON.stringify(json));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, path, name), text);
};
const run = (...inputs: string[]) =>
  spawnSync(process.execPath, [join(process.cwd(), script), 'out.txt', ...inputs], {
    cwd: dir,
    encoding: 'utf8',
  });

describe('licences of bundled packages', () => {
  it('collects each package once, from esbuild metafiles and Vite module lists', () => {
    pkg('node_modules/a', { name: 'a', version: '1.0.0', license: 'MIT' }, { LICENSE: 'A text' });
    pkg(
      'node_modules/a/node_modules/c',
      { name: 'c', version: '2.0.0', license: 'ISC' },
      { 'LICENSE.md': 'C text' },
    );
    pkg(
      'node_modules/@s/b',
      { name: '@s/b', version: '3.0.0', license: 'Apache-2.0' },
      { NOTICE: 'B notice' },
    );
    writeFileSync(
      join(dir, 'service.json'),
      JSON.stringify({
        inputs: {
          'src/own.ts': {},
          'node_modules/a/index.js': {},
          'node_modules/a/lib/more.js': {},
          'node_modules/a/node_modules/c/index.js': {},
        },
      }),
    );
    writeFileSync(
      join(dir, 'window.json'),
      JSON.stringify([
        `\0${join(dir, 'node_modules/@s/b/dist/b.js')}?commonjs-module`,
        join(dir, 'node_modules/a/index.js'),
        '\0commonjsHelpers.js',
      ]),
    );
    const result = run('service.json', 'window.json');
    expect(result.status, result.stderr).toBe(0);
    const out = readFileSync(join(dir, 'out.txt'), 'utf8');
    expect(out.match(/^a 1\.0\.0 \(MIT\)$/gm)).toHaveLength(1);
    expect(out).toContain('--- LICENSE\nA text');
    expect(out).toContain('c 2.0.0 (ISC)');
    expect(out).toContain('C text');
    // Apache-2.0 names no holder, so a package that ships no licence file gets the standard text,
    // and its NOTICE still goes with it.
    expect(out).toContain('@s/b 3.0.0 (Apache-2.0)');
    expect(out).toContain('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION');
    expect(out).toContain('--- NOTICE\nB notice');
  });

  it('fails, writing nothing, when a bundled package has no licence text to ship', () => {
    pkg('node_modules/ok', { name: 'ok', version: '1.0.0', license: 'MIT' }, { LICENSE: 'ok' });
    pkg('node_modules/bare', { name: 'bare', version: '1.0.0', license: 'MIT' }, { NOTICE: 'n' });
    writeFileSync(
      join(dir, 'meta.json'),
      JSON.stringify({ inputs: { 'node_modules/ok/i.js': {}, 'node_modules/bare/i.js': {} } }),
    );
    const result = run('meta.json');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no licence text: bare@1.0.0 (MIT, no licence file)');
    expect(existsSync(join(dir, 'out.txt'))).toBe(false);
  });

  it('still runs when reached through a symlink', () => {
    pkg('node_modules/ok', { name: 'ok', version: '1.0.0', license: 'MIT' }, { LICENSE: 'ok' });
    writeFileSync(
      join(dir, 'meta.json'),
      JSON.stringify({ inputs: { 'node_modules/ok/i.js': {} } }),
    );
    symlinkSync(join(process.cwd(), 'scripts'), join(dir, 'linked'));
    const result = spawnSync(
      process.execPath,
      [join(dir, 'linked/bundled-licenses.mjs'), 'out.txt', 'meta.json'],
      { cwd: dir, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(dir, 'out.txt'), 'utf8')).toContain('ok 1.0.0 (MIT)');
  });

  it('has a licence text for every package the service and the window bundle today', async () => {
    const opts = {
      bundle: true,
      platform: 'node' as const,
      format: 'esm' as const,
      target: 'node22',
      write: false,
      metafile: true,
      logLevel: 'silent' as const,
      external: ['@huggingface/transformers', 'onnxruntime-node'],
    };
    const service = await build({
      ...opts,
      entryPoints: ['src/service/stdio.ts'],
      external: [...opts.external, '@anthropic-ai/claude-agent-sdk', 'playwright', 'electron'],
    });
    const kokoro = await build({ ...opts, entryPoints: ['src/core/voice/kokoro-worker.ts'] });
    writeFileSync(join(dir, 'service.json'), JSON.stringify(service.metafile));
    writeFileSync(join(dir, 'kokoro.json'), JSON.stringify(kokoro.metafile));
    // The window's packages (a Vite build is too slow for a test; package-mac.sh runs the real list).
    const windowPackages = ['react', 'react-dom', 'scheduler', 'qrcode-generator'];
    writeFileSync(
      join(dir, 'window.json'),
      JSON.stringify(
        windowPackages.map((name) => join(process.cwd(), 'node_modules', name, 'x.js')),
      ),
    );
    const inputs = ['service.json', 'kokoro.json', 'window.json'].map((file) => join(dir, file));
    const result = spawnSync(process.execPath, [script, join(dir, 'out.txt'), ...inputs], {
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);
    const out = readFileSync(join(dir, 'out.txt'), 'utf8');
    for (const name of ['firebase', '@grpc/grpc-js', 'zod', 'marked', ...windowPackages]) {
      expect(out, name).toMatch(new RegExp(`^${name} \\S+ \\(`, 'm'));
    }
  }, 60_000);
});
