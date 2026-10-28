import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repo/package root, resolved from this file so it works from src/ under tsx and from dist/. */
export const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
  version: string;
};
export const APP_VERSION = pkg.version;
export const APP_ID = `intheloop/${APP_VERSION}`;

function readSdkVersion(): string {
  const direct = join(
    PACKAGE_ROOT,
    'node_modules',
    '@anthropic-ai',
    'claude-agent-sdk',
    'package.json',
  );
  try {
    return (JSON.parse(readFileSync(direct, 'utf8')) as { version: string }).version;
  } catch {
    try {
      const require = createRequire(import.meta.url);
      const sdkPkg = require.resolve('@anthropic-ai/claude-agent-sdk/package.json');
      return (JSON.parse(readFileSync(sdkPkg, 'utf8')) as { version: string }).version;
    } catch {
      return 'unknown';
    }
  }
}
export const SDK_VERSION = readSdkVersion();
