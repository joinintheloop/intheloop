import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The preview's policy for a loop copied from an unreviewed link (ADR-065, Codex review): its
 * pages are a stranger's HTML and JavaScript, shown in the meeting and screenshotted, so they may
 * load only from their own site. No fetches out, no remote scripts, fonts, images or frames, no
 * forms posting elsewhere. Featured starting points were read by us, and Claude's own work in any
 * other loop keeps the network as before.
 */
export const ISOLATED_PREVIEW = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "form-action 'self'",
  "base-uri 'self'",
].join('; ');

/** The policy for the site of the project at `projectDir` (or `themeFrom`, a revision's loop). */
export function previewPolicy(projectDir: string, themeFrom?: string): string | undefined {
  for (const dir of [themeFrom, projectDir]) {
    if (!dir) continue;
    const file = join(dir, 'project.json');
    if (!existsSync(file)) continue;
    try {
      const j = JSON.parse(readFileSync(file, 'utf8')) as {
        startedFrom?: { tier?: unknown; kind?: unknown };
      };
      // Past work and ideas (ADR-064) share the field but are the person's own: only a starting
      // point that isn't featured is someone else's code. Any other kind is treated as one.
      const own = j.startedFrom?.kind === 'past-work' || j.startedFrom?.kind === 'idea';
      if (j.startedFrom && !own && j.startedFrom.tier !== 'featured') return ISOLATED_PREVIEW;
    } catch {
      // An unreadable project.json: if it says nothing we can read, nothing changes.
    }
    return undefined;
  }
  return undefined;
}
