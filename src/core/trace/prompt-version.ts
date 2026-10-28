import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGE_ROOT } from '../version.js';
import type { PromptManifestT } from './events.js';

export const PROMPTS_DIR = join(PACKAGE_ROOT, 'prompts');

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

export function loadPrompt(name: string): string {
  return readFileSync(join(PROMPTS_DIR, name), 'utf8');
}

/**
 * Identifies exactly which prompts a run used. The content hash is primary because a packaged
 * app has no git checkout. The git sha and dirty flag are added in development, so a trace from
 * an uncommitted prompt edit is obvious.
 */
export function promptManifest(dir = PROMPTS_DIR): PromptManifestT {
  const files: Record<string, string> = {};
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)
      .filter((n) => n.endsWith('.md') && n !== 'README.md')
      .sort()) {
      files[f] = sha(readFileSync(join(dir, f), 'utf8'));
    }
  }
  const manifest: PromptManifestT = { files, hash: sha(JSON.stringify(files)) };
  try {
    manifest.git_sha = execFileSync('git', ['-C', PACKAGE_ROOT, 'rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const status = execFileSync('git', ['-C', PACKAGE_ROOT, 'status', '--porcelain', '--', dir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    manifest.dirty = status.trim().length > 0;
  } catch {
    // Not a git checkout (packaged app). The content hash still identifies the prompts.
  }
  return manifest;
}
