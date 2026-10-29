import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { PACKAGE_ROOT } from '../version.js';

/**
 * What a project is: a website, an event, a business, a hobby, a goal. The loop is the same
 * (meet, work in between, show the work, decide); a kind sets its defaults, its first meeting's
 * questions, and what the builder makes between meetings (ADR-017).
 */

const KINDS_DIR = join(PACKAGE_ROOT, 'templates', 'kinds');

export const KindSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/),
  label: z.string(),
  blurb: z.string(),
  /** Preferences for this kind, laid over the shipped defaults. */
  defaults: z.record(z.string(), z.unknown()).default({}),
  firstMeeting: z.object({
    opening: z.string(),
    questions: z
      .array(
        z.object({
          // The first meeting's own segments are "opening" and "plan".
          id: z
            .string()
            .regex(/^[a-z][a-z0-9-]{1,30}$/)
            .refine((id) => !['opening', 'plan'].includes(id), {
              message: '"opening" and "plan" are taken by the first meeting itself',
            }),
          title: z.string(),
          ask: z.string(),
        }),
      )
      .min(1),
  }),
  /** What the builder makes between meetings, added to its prompt. */
  builder: z.string(),
});
export type Kind = z.infer<typeof KindSchema>;

/** Starters in the order they're offered: websites first, then the rest by name. */
export function listKinds(dir = KINDS_DIR): Kind[] {
  if (!existsSync(dir)) return [];
  const kinds = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => KindSchema.parse(JSON.parse(readFileSync(join(dir, f), 'utf8'))));
  const order = ['website', 'event', 'business', 'hobby', 'coaching'];
  const rank = (k: Kind) => (order.includes(k.id) ? order.indexOf(k.id) : order.length);
  return kinds.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

export function getKind(id: string | undefined): Kind {
  const kinds = listKinds();
  return kinds.find((k) => k.id === id) ?? kinds.find((k) => k.id === 'website')!;
}
