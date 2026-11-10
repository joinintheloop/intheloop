import { z } from 'zod';

/**
 * The save inbox's shapes (ADR-056), with no file access, so the phone protocol can share them.
 * See inbox.ts for where the files live.
 */

export const INBOX_VERSION = 1;
/** The largest image a save may carry: 1.5 MB, decoded. */
export const MAX_SAVE_IMAGE_BYTES = 1_572_864;
/** Base64 of the largest image, with room for padding. */
export const MAX_SAVE_IMAGE_B64 = Math.ceil((MAX_SAVE_IMAGE_BYTES * 4) / 3) + 4;

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const name = z.string().regex(NAME);

export const SaveTarget = z
  .union([
    z.object({ account: z.literal(true) }).strict(),
    z.object({ project: name, sub: name.optional() }).strict(),
  ])
  .nullable();
export type SaveTarget = z.infer<typeof SaveTarget>;

const fields = {
  kind: z.enum(['image', 'link', 'text']),
  url: z.string().max(2000).optional(),
  title: z.string().max(300).optional(),
  text: z.string().max(5000).optional(),
  /** Why the person saved it, in their words. */
  note: z.string().max(500).optional(),
};

/**
 * What a phone sends with `moodboard:save` (args `[save]`): the inbox shape minus `v`, `id` and
 * `savedAt`, with the picture itself as base64 (JPEG or PNG, at most 1.5 MB decoded) instead of
 * an asset file name.
 */
export const PhoneSave = z
  .object({
    from: z.enum(['phone', 'share']).default('phone'),
    target: SaveTarget.default(null),
    ...fields,
    image: z.string().max(MAX_SAVE_IMAGE_B64).optional(),
  })
  .refine((s) => s.kind !== 'image' || Boolean(s.image || s.url), {
    message: 'An image save needs the picture or its link.',
  })
  .refine((s) => s.kind !== 'link' || Boolean(s.url), { message: 'A link save needs its link.' })
  .refine((s) => s.kind !== 'text' || Boolean(s.text?.trim()), {
    message: 'A text save needs some words.',
  });
export type PhoneSave = z.input<typeof PhoneSave>;

const ASSET = /^[A-Za-z0-9_-]{1,80}\.(?:jpg|png|pdf)$/;

export const InboxEntry = z.object({
  v: z.literal(INBOX_VERSION),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  savedAt: z.string().max(40),
  /** `brain`: sent from Brain, the person's notes app, on this Mac (ADR-108). */
  from: z.enum(['phone', 'share', 'mac', 'brain']),
  target: SaveTarget.default(null),
  ...fields,
  asset: z.string().regex(ASSET).optional(),
  /** Optional (ADR-108): the Brain note it came from, so the pin links back and Brain never copies it back. */
  brainNote: z
    .string()
    .regex(/^[\w-]{1,128}$/)
    .optional(),
  /** Optional: who saved it, when it wasn't the person (a kickoff meeting pins as 'claude'). */
  by: z.enum(['you', 'claude']).optional(),
  /** Optional: where it came from, said plainly ("your kickoff meeting"). */
  source: z.string().max(200).optional(),
});
export type InboxEntry = z.infer<typeof InboxEntry>;
