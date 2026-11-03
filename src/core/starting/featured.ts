import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { PACKAGE_ROOT } from '../version.js';
import type { TarEntry } from './tar.js';

/**
 * Featured starting points (ADR-065): a list shipped with the app, each pinned and reviewed by
 * us against the checklist in docs/starting-points.md. A featured one is either a public repo at
 * a pinned commit, or (until its repo is published) a folder shipped inside the app, pinned by a
 * hash of its contents so an edit without a fresh review fails the tests. Either way it goes
 * through the same quarantine and scans as anyone's link: being featured changes the card's
 * words, never the rules.
 */

export const FEATURED_FILE = join(PACKAGE_ROOT, 'templates', 'starting-points', 'featured.json');

const Featured = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
    /** owner/repo on GitHub, where it lives (or will). */
    repo: z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/),
    /** The commit we reviewed. */
    sha: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .optional(),
    /** A folder inside the app, relative to it, and the hash of what we reviewed there. */
    bundled: z
      .object({
        dir: z.string().regex(/^[a-z0-9/-]+$/),
        contentHash: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .strict()
      .optional(),
    card: z
      .object({
        name: z.string().min(1).max(40),
        promise: z.string().min(1).max(90),
        after: z.string().min(1).max(100).optional(),
        /** A picture for the gallery tile, inside the bundled folder. */
        picture: z.string().max(200).optional(),
      })
      .strict(),
    reviewed: z
      .object({ by: z.string().min(1).max(60), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
      .strict(),
  })
  .strict()
  .refine((f) => f.sha || f.bundled, {
    message: 'a featured starting point needs a sha or a bundled folder',
  });
export type Featured = z.infer<typeof Featured>;

export function listFeatured(file = FEATURED_FILE): Featured[] {
  if (!existsSync(file)) return [];
  const j = JSON.parse(readFileSync(file, 'utf8')) as { featured?: unknown };
  return z.array(Featured).parse(j.featured ?? []);
}

export function featuredDir(f: Featured): string | undefined {
  return f.bundled ? join(PACKAGE_ROOT, f.bundled.dir) : undefined;
}

/** A content hash of a folder's entries: paths and bytes, in order, links included as links. */
export function contentHash(entries: TarEntry[]): string {
  const h = createHash('sha256');
  for (const e of [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    h.update(`${e.type}\0${e.path}\0${e.data.length}\0`);
    h.update(e.data);
  }
  return h.digest('hex');
}
