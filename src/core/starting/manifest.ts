import { z } from 'zod';
import { CHARTER_FIELDS, type CharterField } from '../project/charter.js';
import { LOOP_ID } from '../project/loops.js';
import { INVOLVES, ROLES, STEPS } from '../project/role-info.js';

/**
 * A starting point's optional manifest, `inloop.json` at the top of the repo (ADR-065; the format
 * for creators is in docs/starting-points.md). Everything in it is untrusted text from a stranger,
 * so every field is bounded, nothing else is accepted, and none of it is ever permission: it fills
 * in a charter draft, suggests a role and a step size, asks kickoff questions and seeds a
 * moodboard. A repo without one still works: Claude summarises the README into the same shape.
 */

export const MANIFEST_FILE = 'inloop.json';
export const MANIFEST_MAX_BYTES = 16_384;

/** A path inside the repo: forward slashes, no `..`, no leading slash or dot. */
const RepoPath = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_./ -]*$/, 'a plain path inside the repo')
  .refine((p) => !p.split('/').some((s) => s === '..' || s === '.' || s.startsWith('.')), {
    message: 'no "..", "." or dot-folders',
  });

const charterShape = Object.fromEntries(
  CHARTER_FIELDS.map((f) => [f, z.string().min(1).max(500).optional()]),
) as Record<CharterField, z.ZodOptional<z.ZodString>>;

export const StartingManifestSchema = z
  .object({
    /** The format's version. */
    inloop: z.literal(1),
    /** Its name on the card: "Household groceries". */
    name: z.string().min(1).max(40),
    /** One line on what it gives you. */
    promise: z.string().min(1).max(90),
    /** What you have after the first meeting. */
    after: z.string().min(1).max(100).optional(),
    /** Who it's for, in a line. */
    for: z.string().min(1).max(120).optional(),
    /** Who made it, as shown ("by Jack"). */
    author: z.string().min(1).max(60).optional(),
    /** The shipped loop it runs in (website, event…); the open loop when absent or unknown. */
    loop: z.string().regex(LOOP_ID).optional(),
    /** How Claude is involved, suggested on the kickoff's role card (ADR-055). */
    role: z.enum(ROLES).optional(),
    step: z.enum(STEPS).optional(),
    involve: z.enum(INVOLVES).optional(),
    /** Questions for the first meeting, asked as ideas rather than a checklist. */
    kickoff: z.array(z.string().min(1).max(200)).max(6).default([]),
    /** A draft of the loop charter, marked "from the starting point, check it". */
    charter: z.object(charterShape).strict().optional(),
    /** The kickoff's moodboard question, and pictures to pin to the new loop's moodboard. */
    moodboard: z
      .object({
        prompt: z.string().min(1).max(200).optional(),
        images: z
          .array(
            z.union([
              RepoPath,
              z.object({ file: RepoPath, why: z.string().min(1).max(200).optional() }).strict(),
            ]),
          )
          .max(8)
          .default([]),
      })
      .strict()
      .optional(),
    /** The folders that hold the work, copied into the new loop's `site/`. */
    work: z.array(RepoPath).max(4).default(['site']),
    /** The license, as an SPDX id ("MIT"); the LICENSE file is what counts. */
    license: z.string().min(1).max(40).optional(),
  })
  .strict();

export type StartingManifest = z.infer<typeof StartingManifestSchema>;

/** The manifest's moodboard pictures as `{ file, why? }`. */
export function seedImages(m: StartingManifest): { file: string; why?: string }[] {
  return (m.moodboard?.images ?? []).map((i) => (typeof i === 'string' ? { file: i } : i));
}

/**
 * Reads `inloop.json`'s text. Never throws: a broken manifest is a warning on the review card,
 * and the README carries the starting point instead.
 */
export function parseManifest(text: string | undefined): {
  manifest?: StartingManifest;
  problem?: string;
} {
  if (text === undefined) return {};
  if (Buffer.byteLength(text) > MANIFEST_MAX_BYTES) return { problem: 'inloop.json is too big' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { problem: 'inloop.json isn’t valid JSON' };
  }
  const r = StartingManifestSchema.safeParse(raw);
  if (r.success) return { manifest: r.data };
  const first = r.error.issues[0];
  return {
    problem: `inloop.json: ${first ? `${first.path.join('.') || 'the file'}: ${first.message}` : 'not in the expected shape'}`,
  };
}
